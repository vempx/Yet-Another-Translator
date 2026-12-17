"use strict";
const {LANGUAGES, normalizeSourceLanguage} = require("../core/languages.cjs");
const {validateSettings} = require("../core/settings.cjs");
const {referenceContext, sourceRecord} = require("../translation/context.cjs");
const {discordImageUrl, imageIdentity, inspectImage, validateImageProvider} = require("../translation/images.cjs");
const {I18n, errorForUi, languageLabel, t, uiError, uiText} = require("../ui/i18n.cjs");

class ImageTranslator {
    constructor(plugin, environment = globalThis) {
        this.plugin = plugin; this.env = environment; this.entries = new Map(); this.imageCache = new Map(); this.imageCacheSize = 0; this.running = false;
        this.onContextMenu = event => {
            const image = this.imageElement(event.target, event), location = this.location(image);
            if (event.type === "contextmenu" || event.button === 2) this.captured = {location, urls: this.imageUrls(image), time: Date.now(), imageSeen: Boolean(image), targetTag: event.target?.tagName || null, rowId: image?.closest?.('[id^="chat-messages-"], [data-list-item-id^="chat-messages"]')?.id || null};
            else if (event.button === 0 && location) this.viewerOrigin = {key: location.key, time: Date.now()};
        };
    }
    start() {
        if (this.running || !this.env.document) return;
        this.running = true; this.captureTarget = this.env.document.defaultView || this.env.document;
        for (const type of ["pointerdown", "mousedown", "contextmenu"]) this.captureTarget.addEventListener(type, this.onContextMenu, true);
    }
    clear() {
        for (const entry of this.entries.values()) {entry.controller?.abort(); entry.output?.remove();}
        this.entries.clear(); this.imageCache.clear(); this.imageCacheSize = 0; this.captured = null; this.viewerOrigin = null;
        for (const output of this.env.document?.querySelectorAll?.(".lt-image-result") || []) output.remove();
    }
    invalidateGlossaries(affected) {
        for (const [key, entry] of this.entries) {
            if (!affected(entry.channelId)) continue;
            entry.controller?.abort();
            entry.output?.remove();
            this.entries.delete(key);
        }
    }
    stop() {
        this.running = false;
        for (const type of ["pointerdown", "mousedown", "contextmenu"]) this.captureTarget?.removeEventListener(type, this.onContextMenu, true);
        this.captureTarget = null; this.clear();
    }
    imageElement(target, point) {
        if (target?.nodeType === 3) target = target.parentElement;
        if (target?.tagName?.toLowerCase() === "img") return target;
        const wrappers = '[class*="imageWrapper"], [class*="imageContainer"], [class*="imageContent"], [class*="visualMediaItem"], [class*="mediaContainer"], [class*="clickableWrapper"], picture, a[href]';
        for (let node = target; node?.matches; node = node.parentElement) {
            if (!node.matches(wrappers)) continue;
            const images = [...node.querySelectorAll("img")];
            if (images.length === 1) return images[0];
            if (images.length > 1) {
                if (!point || !(point.clientX || point.clientY)) return null;
                const hits = images.filter(image => {const box = image.getBoundingClientRect(); return box.width > 0 && box.height > 0 && point.clientX >= box.left && point.clientX <= box.right && point.clientY >= box.top && point.clientY <= box.bottom;});
                return hits.length === 1 ? hits[0] : null;
            }
        }
        return null;
    }
    identities(values) {
        const result = new Set();
        for (const value of values) {try {if (typeof value === "string") result.add(imageIdentity(value));} catch { /* Non-media links never identify a downloadable picture. */ }}
        return [...result];
    }
    imageUrls(image) {return this.identities([image?.closest?.("a[href]")?.href, image?.currentSrc, image?.src]);}
    location(target) {
        try {
            const image = this.imageElement(target);
            if (!image?.isConnected || image.hidden || image.closest('.lt-image-result, [class*="avatar"], .emoji, [hidden]')) return null;
            let row, channelId, messageId;
            for (let node = image.parentElement; node; node = node.parentElement) {
                const match = node.id?.match(/^chat-messages-(\d{1,22})-(\d{1,22})$/)
                    || node.getAttribute("data-list-item-id")?.match(/^chat-messages___(?:chat-messages-)?(\d{1,22})-(\d{1,22})$/);
                const message = node.getAttribute("data-message-id"), channel = node.getAttribute("data-channel-id") || node.closest("[data-channel-id]")?.getAttribute("data-channel-id");
                if (match) {row = node; channelId = match[1]; messageId = match[2]; break;}
                if (/^\d{1,22}$/.test(message || "") && /^\d{1,22}$/.test(channel || "")) {row = node; channelId = channel; messageId = message; break;}
            }
            if (!row) return null;
            const spoiler = image.closest('[class*="spoilerContent"]');
            if (image.closest('[class*="spoilerHidden"], [class*="hiddenSpoiler"], [data-spoiler-hidden="true"]') || spoiler && /(?:^|\s)hidden(?:_|\s|$)/.test(spoiler.className)) return null;
            const href = image.closest("a[href]")?.href;
            let url; try {url = discordImageUrl(href);} catch {url = discordImageUrl(image.currentSrc || image.src);}
            const anchor = image.closest('[class*="visualMediaItemContainer"]') || image.closest('[class*="imageContainer"]') || image.closest('[class*="imageWrapper"]') || image.closest('[class*="mediaContainer"]') || image.closest("a[href]") || image;
            if (!row.contains(anchor)) return null;
            return {image, row, anchor, url, aliases: this.imageUrls(image), channelId, messageId, key: channelId + ":" + messageId + ":" + imageIdentity(url)};
        } catch {return null;}
    }
    locations() {
        const result = new Map();
        for (const image of this.env.document.querySelectorAll('[id^="chat-messages-"] img, [data-list-item-id^="chat-messages"] img, [data-message-id] img')) {
            const location = this.location(image); if (location) result.set(location.key, location);
        }
        return result;
    }
    menuLocation(props = {}, allowCaptured = true) {
        props ||= {};
        const targets = [props.target, props.event?.target, props.event?.nativeEvent?.target, props.nativeEvent?.target];
        const explicit = this.identities([props.src, props.original, props.href, props.imageUrl, props.attachment?.url, props.attachment?.proxy_url]);
        const capture = allowCaptured && this.captured && Date.now() - this.captured.time < 5000 ? this.captured : null;
        const targetUrls = targets.flatMap(target => this.imageUrls(this.imageElement(target)));
        const urls = explicit.length ? explicit : targetUrls.length ? targetUrls : capture?.urls || [];
        const direct = targets.map(target => this.location(target)).find(Boolean);
        if (!direct && !urls.length && !capture?.location) return null;
        const messageId = props.message?.id || props.messageId, channelId = props.channel?.id || props.message?.channel_id || props.channelId;
        const allowed = item => (!messageId || String(messageId) === item.messageId) && (!channelId || String(channelId) === item.channelId);
        const matchesUrl = item => !urls.length || item.aliases.some(url => urls.includes(url));
        const locations = this.locations();
        if (direct) return allowed(direct) && matchesUrl(direct) ? locations.get(direct.key) || direct : null;
        const matches = [...locations.values()].filter(item => allowed(item) && matchesUrl(item));
        if (urls.length && matches.length === 1) return matches[0];
        const origin = this.viewerOrigin && Date.now() - this.viewerOrigin.time < 60000 ? this.viewerOrigin.key : null;
        for (const key of [capture?.location?.key, urls.length ? origin : null]) {
            const item = locations.get(key); if (item && allowed(item) && matchesUrl(item)) return item;
        }
        return null;
    }
    diagnoseMenu(props, menuId) {
        try {
            const imageMenu = /(^|-)(image|media|attachment)($|-)/.test(menuId);
            const recent = this.captured && Date.now() - this.captured.time < 5000 ? this.captured : null;
            if (!imageMenu && !recent?.imageSeen) return;
            if (this.lastMenuMiss?.id === menuId && Date.now() - this.lastMenuMiss.time < 1000) return;
            this.lastMenuMiss = {id: menuId, time: Date.now()};
            const debug = this.plugin.client.debugLogger?.operation(this.plugin.settings, {kind: "manual", task: "image_menu_unmatched"});
            debug?.emit("operation_complete", () => ({modelInvoked: false, menu: {id: menuId, matched: false,
                propNames: Object.keys(props || {}), targetTag: props?.target?.tagName || recent?.targetTag || null,
                capturedImage: recent?.imageSeen === true, capturedRowId: recent?.rowId || null, recognizedImages: this.locations().size}}));
        } catch { /* Diagnostics must never change Discord's menu. */ }
    }
    scan() {
        if (!this.running) return;
        if (!this.entries.size) {for (const output of this.env.document.querySelectorAll(".lt-image-result")) output.remove(); return;}
        const locations = this.locations();
        for (const entry of this.entries.values()) {
            const location = locations.get(entry.key);
            if (!location) {entry.output?.remove(); entry.output = null; entry.controller?.abort(); continue;}
            this.render(entry, location);
        }
        const outputs = new Set([...this.entries.values()].map(entry => entry.output));
        for (const output of this.env.document.querySelectorAll(".lt-image-result")) if (!outputs.has(output)) output.remove();
    }
    render(entry, location) {
        const signature = JSON.stringify([entry.state, entry.text, entry.language, entry.sourceLanguage, I18n.locale()]);
        if (entry.output?.isConnected && entry.output.previousElementSibling === location.anchor && entry.rendered === signature) return;
        entry.output?.remove();
        const output = this.env.document.createElement("div"); output.className = "lt-image-result";
        output.setAttribute("data-state", entry.state); output.setAttribute("aria-live", "polite"); output.setAttribute("data-lt-image-key", entry.key);
        const badge = this.env.document.createElement("button"); badge.type = "button"; badge.className = "lt-source-language lt-image-language";
        const code = normalizeSourceLanguage(entry.sourceLanguage || "UNK"); badge.textContent = code;
        const label = LANGUAGES.find(([, , short]) => short === code)?.[0];
        badge.title = t("sourceLanguageHint", {language: label ? languageLabel(label) : t(code === "MUL" ? "混合语言" : "无法可靠识别")});
        badge.setAttribute("aria-label", badge.title); badge.setAttribute("aria-haspopup", "menu");
        badge.disabled = entry.state === "loading" && !entry.sourceLanguage;
        badge.onclick = event => {
            event.preventDefault(); event.stopPropagation();
            if (!this.running || this.entries.get(entry.key) !== entry) return;
            this.plugin.openMessageLanguageMenu(event, entry.language, language => {
                const current = this.locations().get(entry.key); if (current) void this.translate(current, language);
            }, false);
        };
        const text = this.env.document.createElement("div"); text.className = "lt-image-text";
        text.textContent = entry.state === "loading" ? t("imageLoading") : entry.empty ? t("imageNoText") : entry.text || "";
        output.append(badge, text); location.anchor.insertAdjacentElement("afterend", output); entry.output = output; entry.rendered = signature;
    }
    async prepare(image, signal, providerMode = "local") {
        if (signal.aborted) throw Object.assign(new Error("cancelled"), {name: "AbortError"});
        image = inspectImage(image, true);
        if (image.mime !== "image/webp" || providerMode === "deepseek") return image;
        return new Promise((resolve, reject) => {
            const bitmap = new this.env.Image(); let timer, settled = false;
            const finish = (error, value) => {if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener("abort", cancel); bitmap.onload = bitmap.onerror = null; bitmap.src = ""; if (error) reject(error); else resolve(value);};
            const cancel = () => finish(Object.assign(new Error("cancelled"), {name: "AbortError"}));
            if (signal.aborted) return cancel(); signal.addEventListener("abort", cancel, {once: true});
            timer = setTimeout(() => finish(uiError("imageInvalid")), 15000);
            bitmap.onerror = () => finish(uiError("imageFormat"));
            bitmap.onload = () => {
                try {
                    if (bitmap.naturalWidth !== image.width || bitmap.naturalHeight !== image.height) throw uiError("imageFormat");
                    const canvas = this.env.document.createElement("canvas"); canvas.width = bitmap.naturalWidth; canvas.height = bitmap.naturalHeight;
                    canvas.getContext("2d").drawImage(bitmap, 0, 0); const dataUrl = canvas.toDataURL("image/png");
                    finish(null, inspectImage({dataUrl, mime: "image/png"}));
                } catch (error) {finish(error);}
            };
            bitmap.src = image.dataUrl;
        });
    }
    async translate(location, language = this.plugin.settings.targetLanguage, {refresh = false} = {}) {
        if (!this.running || !this.plugin.active || !LANGUAGES.some(([value]) => value === language)) return;
        location = this.locations().get(location.key); if (!location) return;
        let entry = this.entries.get(location.key);
        if (entry?.controller && entry.language === language) return;
        if (!entry) {
            if (this.entries.size >= 100) {const key = this.entries.keys().next().value, old = this.entries.get(key); old.controller?.abort(); old.output?.remove(); this.entries.delete(key);}
            entry = {key: location.key, channelId: location.channelId, results: new Map()}; this.entries.set(entry.key, entry);
        }
        entry.controller?.abort();
        if (refresh) entry.results.clear();
        const controller = new AbortController(); entry.controller = controller;
        entry.language = language; entry.state = "loading"; entry.empty = false; this.render(entry, location);
        const valid = () => this.running && this.plugin.active && this.entries.get(entry.key) === entry && entry.controller === controller && !controller.signal.aborted;
        try {
            const settings = validateSettings({...this.plugin.settings, targetLanguage: language});
            validateImageProvider(settings);
            let result = entry.results.get(language);
            if (!result) {
                const info = {channelId: location.channelId, messageId: location.messageId, imageId: location.key};
                let image = this.imageCache.get(entry.key);
                if (!image) {
                    image = await this.plugin.client.downloadImage(location.url, settings, controller.signal);
                    if (!valid()) return; image = await this.prepare(image, controller.signal, settings.providerMode); if (!valid()) return;
                    // Bound retained payloads to 32 Mi characters (~64 MiB UTF-16), independently of result records.
                    while ((this.imageCache.size >= 100 || this.imageCacheSize + image.dataUrl.length > 32 * 1024 * 1024) && this.imageCache.size) {
                        const key = this.imageCache.keys().next().value;
                        this.imageCacheSize -= this.imageCache.get(key).dataUrl.length; this.imageCache.delete(key);
                    }
                    this.imageCache.set(entry.key, image); this.imageCacheSize += image.dataUrl.length;
                } else {this.imageCache.delete(entry.key); this.imageCache.set(entry.key, image);}
                const message = this.plugin.readMessage(location.channelId, location.messageId);
                const target = (message && sourceRecord(message, location.channelId)) || {id: location.messageId, channelId: location.channelId, text: "", sentAt: null, speaker: "unknown"};
                const context = referenceContext(target, this.plugin.loadedMessages(location.channelId), this.plugin.readReply(location.channelId, location.messageId));
                const topic = {...this.plugin.getAreaTopic(location.channelId), ...(target.text ? {imageCaption: target.text.slice(0, 1000)} : {})};
                // Match caption/context terms before the single vision generation; no separate OCR service or generation.
                const glossary = await this.plugin.getGlossary(location.channelId, [target.text, topic.channelName, topic.forumName, topic.threadTitle].filter(Boolean).join("\n"), context); if (!valid()) return;
                const translated = await this.plugin.client.translateImage(image, settings, controller.signal, {...context, areaTopic: topic, glossary}, info);
                if (!valid()) return;
                result = {empty: !translated.hasText, text: translated.hasText ? translated.translation + "\n\n" + translated.summary : "",
                    sourceLanguage: normalizeSourceLanguage(translated.sourceLanguage)};
                if (entry.results.size >= 4) entry.results.delete(entry.results.keys().next().value);
                entry.results.set(language, result);
            }
            if (!valid()) return; entry.state = "done"; entry.sourceLanguage = result.sourceLanguage; entry.text = result.text; entry.empty = result.empty === true;
        } catch (error) {
            if (entry.controller !== controller || !this.entries.has(entry.key)) return;
            entry.state = "error"; entry.text = error.name === "AbortError" ? t("imageCancelled") : uiText(errorForUi(error)) + (error.uiMessage?.key?.startsWith("image") ? "" : "\n" + t("imageModelError"));
        } finally {
            if (entry.controller === controller) {
                if (entry.state === "loading") {entry.state = "error"; entry.text = t("imageCancelled");}
                entry.controller = null; const current = this.locations().get(entry.key);
                if (current && this.running) this.render(entry, current);
            }
        }
    }
}

module.exports = {ImageTranslator};
