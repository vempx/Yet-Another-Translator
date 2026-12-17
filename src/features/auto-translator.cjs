"use strict";
const {LANGUAGES, alreadyInTargetLanguage, detectSourceLanguage} = require("../core/languages.cjs");
const {nativeOnlyMessage, spoilerCount} = require("../discord/format.cjs");
const {MESSAGE_SELECTOR, contextFor, isMessageBody, messageTime, visible} = require("../discord/messages.cjs");
const {sourceTime} = require("../translation/context.cjs");
const {errorForUi, uiError} = require("../ui/i18n.cjs");
const {aiLabelSources} = require("../ui/markdown.cjs");
const {renderEntry, renderLanguageBadge} = require("../ui/message.cjs");
const {ChatViewport} = require("../ui/viewport.cjs");

class AutoTranslator {
    constructor(client, settings, environment = globalThis, getAreaTopic = () => null, getGlossary = async () => null, sources = {}) {
        this.client = client;
        this.settings = {...settings};
        this.env = environment;
        this.getAreaTopic = getAreaTopic;
        this.getGlossary = getGlossary;
        this.sources = sources;
        this.entries = new Map();
        // Discord can replace DOM nodes when messages arrive or the list is virtualized.
        // Keep independent LRU histories so a busy channel cannot evict another's results.
        this.history = new Map();
        this.running = false;
        this.pending = null;
        this.cooldown = 0;
        this.viewports = new Map();
        this.renderQueue = new Set();
    }

    start() {
        if (this.running || !this.env.document) return;
        this.running = true;
        this.tick();
    }

    stop() {
        this.running = false;
        this.env.clearTimeout(this.timer);
        if (this.skipTimer != null) this.env.clearTimeout(this.skipTimer);
        this.skipTimer = null;
        if (this.frame != null) (this.env.window || this.env).cancelAnimationFrame(this.frame);
        this.frame = null;
        this.renderQueue.clear();
        for (const view of this.viewports.values()) view.dispose();
        this.viewports.clear();
        this.pending?.controller.abort();
        for (const entry of this.entries.values()) this.clearOutput(entry);
        this.entries.clear();
        this.history.clear();
    }

    invalidateGlossaries(affected) {
        for (const id of this.history.keys()) if (affected(id)) this.history.delete(id);
        for (const [node, entry] of this.entries) {
            if (!affected(entry.channelId)) continue;
            this.clearOutput(entry);
            this.entries.delete(node);
            if (this.pending?.entry === entry) this.pending.controller.abort();
        }
    }

    createEntry(node, source) {
        const messages = this.channelHistory(source.channelId);
        const saved = messages.get(source.id);
        if (saved) {
            messages.delete(source.id);
            messages.set(source.id, saved);
        }
        return {node, ...source, state: "waiting", ...(saved?.text === source.text ? saved : {})};
    }

    channelHistory(channelId) {
        const messages = this.history.get(channelId) || new Map();
        this.history.delete(channelId);
        this.history.set(channelId, messages);
        if (this.history.size > 20) this.history.delete(this.history.keys().next().value);
        return messages;
    }

    remember(entry) {
        const messages = this.channelHistory(entry.channelId);
        messages.delete(entry.id);
        messages.set(entry.id, {text: entry.text, state: entry.state === "done" ? "done" : "waiting",
            result: entry.state === "done" ? entry.result : undefined, manual: entry.manual, sourceLanguage: entry.sourceLanguage,
            targetLanguage: entry.targetLanguage});
        if (messages.size > 500) messages.delete(messages.keys().next().value);
    }

    setAutoTranslation(enabled) {
        this.settings.autoTranslate = enabled === true;
        this.syncAutoTranslation();
    }

    isAutoTranslationEnabled(channelId) {
        return this.sources.isAutoTranslationEnabled ? this.sources.isAutoTranslationEnabled(channelId) === true : this.settings.autoTranslate === true;
    }

    syncAutoTranslation() {
        for (const entry of this.entries.values()) {
            if (!this.wantsTranslation(entry)) {
                this.clearOutput(entry);
                if (this.pending?.entry === entry) this.pending.controller.abort();
            } else if (entry.state === "done" || entry.state === "error" || entry.manual) this.requestRender(entry);
        }
        this.scan();
    }

    snapshot(node) {
        let labelSource = aiLabelSources.get(node);
        if (labelSource && !labelSource.cleanup.isValid()) {labelSource.cleanup(); labelSource = null;}
        const messageId = node.id.slice("message-content-".length);
        const rowId = node.closest?.('[id^="chat-messages-"]')?.id || "";
        const channelId = rowId.slice("chat-messages-".length, -(messageId.length + 1));
        const existing = this.entries.get(node);
        const sourceContent = labelSource?.originalContent ?? node.textContent;
        // Hidden elements expose different innerText whitespace. Keep the captured
        // source while unchanged; restore it before reading an actual Discord edit.
        const unchanged = existing?.sourceHidden && existing.id === node.id && existing.sourceContent === sourceContent;
        if (existing?.sourceHidden && !unchanged) this.restoreSource(existing);
        const message = this.sources.readMessage?.(channelId, messageId);
        const text = typeof message?.content === "string" ? message.content : unchanged ? existing.text : (labelSource?.originalText ?? node.innerText ?? sourceContent ?? "").trim();
        return {id: node.id, channelId, sentAt: message ? sourceTime(message) : messageTime(node),
            speaker: String(message?.author?.id || "unknown"), text, sourceContent};
    }

    restoreSource(entry) {
        if (entry?.sourceHidden) entry.node.classList.remove("lt-original-hidden");
        if (entry) entry.sourceHidden = false;
    }

    clearOutput(entry) {
        if (!entry) return;
        entry.renderCleanup?.(); entry.renderCleanup = null;
        this.restoreSource(entry);
        entry.languageBadge?.remove(); entry.languageBadge = null; entry.languageAnchor = null;
        entry.output?.remove();
        entry.output = null;
    }

    originalFor(messageId, channelId) {
        const id = `message-content-${messageId}`;
        for (const entry of this.entries.values()) {
            if (entry.id === id && (!channelId || entry.channelId === String(channelId)) &&
                entry.state === "done" && this.wantsTranslation(entry) && this.matches(entry)) return entry.text;
        }
        return null;
    }

    matches(entry, current = this.snapshot(entry.node)) {
        return entry.node.isConnected && isMessageBody(entry.node) && current.id === entry.id && current.channelId === entry.channelId && current.speaker === entry.speaker && current.text === entry.text;
    }

    isShown(node) {
        const entry = this.entries.get(node);
        return Boolean(entry && this.matches(entry) && this.wantsTranslation(entry) && entry.state !== "native" && (entry.manual === true || entry.state !== "waiting"));
    }

    skipsOwnMessage(entry) {
        if (this.settings.skipOwnMessages === false) return false;
        try {
            const userId = this.sources.currentUserId?.();
            return Boolean(userId && entry.speaker !== "unknown" && String(userId) === entry.speaker);
        } catch {return false;}
    }

    wantsTranslation(entry) {
        return entry.manual !== false && (entry.manual === true || (this.isAutoTranslationEnabled(entry.channelId) && !this.skipsOwnMessage(entry)));
    }

    toggle(node) {
        if (!this.running || !isMessageBody(node) || !node.isConnected) return;
        let entry = this.entries.get(node);
        if (!entry || !this.matches(entry)) {
            this.clearOutput(entry);
            entry = this.createEntry(node, this.snapshot(node));
            if (!entry.text) return;
            this.entries.set(node, entry);
        }
        // An untouched entry is shown only once auto translation has actually started.
        const showing = this.isShown(node);
        if (entry.state === "native") entry.state = "waiting";
        entry.manual = !showing;
        this.remember(entry);
        if (!entry.manual) {
            this.clearOutput(entry);
            if (this.pending?.entry === entry) this.pending.controller.abort();
        }
        this.scan();
    }

    refresh(messageId, channelId, targetLanguage) {
        if (!this.running || (targetLanguage !== undefined && !LANGUAGES.some(([value]) => value === targetLanguage))) return;
        const node = [...this.env.document.querySelectorAll(MESSAGE_SELECTOR)].find(node =>
            node.id === `message-content-${messageId}` && isMessageBody(node) && this.snapshot(node).channelId === String(channelId));
        if (!node) return;
        const previous = this.entries.get(node);
        const saved = this.channelHistory(String(channelId)).get(node.id);
        if (this.pending?.entry === previous) this.pending.controller.abort();
        this.clearOutput(previous);
        this.channelHistory(String(channelId)).delete(node.id);
        const entry = {...this.snapshot(node), node,
            manual: targetLanguage !== undefined && this.isAutoTranslationEnabled(channelId) && !this.skipsOwnMessage(this.snapshot(node)) ? previous?.manual ?? saved?.manual : true,
            targetLanguage: targetLanguage ?? previous?.targetLanguage ?? saved?.targetLanguage,
            state: "waiting", bypassCache: targetLanguage === undefined, debugKind: "manual"};
        this.remember(entry);
        this.entries.set(node, entry); this.cooldown = 0; this.scan();
    }

    tick() {
        if (!this.running) return;
        try { this.scan(); }
        finally { if (this.running) this.timer = this.env.setTimeout(() => this.tick(), 500); }
    }

    trackViewport(entry, geometry) {
        const row = entry.node.closest('[id^="chat-messages-"]');
        for (let el = row?.parentElement; el; el = el.parentElement) {
            if (!/^(auto|scroll|overlay)$/.test(geometry.get(el)?.style.overflowY) || !el.clientHeight) continue;
            let view = this.viewports.get(el);
            if (!view) {
                view = new ChatViewport(el, this.env, () => {if (this.running) this.scan();});
                this.viewports.set(el, view);
            }
            view.rows.set(row, row.id);
            return view;
        }
        return null;
    }

    paused(entry) {
        return entry.manual !== true && entry.debugKind !== "manual" && entry.viewport?.paused;
    }

    requestRender(entry) {
        if (entry.state === "native") return;
        if (!entry.viewport) return this.render(entry);
        if (this.paused(entry)) return;
        const hide = this.isAutoTranslationEnabled(entry.channelId) && !this.settings.autoTranslateShowOriginal && entry.state === "done";
        if (entry.output?.isConnected && entry.outputState === entry.state && entry.sourceHidden === hide) return;
        if (entry.state === "done" && entry.result === entry.text && nativeOnlyMessage(entry.text) && !entry.output) return;
        this.renderQueue.add(entry);
        if (this.frame != null) return;
        const win = this.env.window || this.env;
        this.frame = win.requestAnimationFrame(() => {
            this.frame = null;
            const batches = new Map(), geometry = new Map();
            for (const item of this.renderQueue) {
                const view = item.viewport;
                if (!this.running || this.entries.get(item.node) !== item || this.paused(item) || !this.wantsTranslation(item) ||
                    !view?.element.contains(item.node) || this.viewports.get(view.element) !== view ||
                    !visible(item.sourceHidden && item.output?.isConnected ? item.output : item.node, this.env.document, win, geometry)) continue;
                const snapshot = this.snapshot(item.node);
                if (!this.matches(item, snapshot)) continue;
                if (!batches.has(view)) batches.set(view, []);
                batches.get(view).push([item, snapshot]);
            }
            this.renderQueue.clear();
            for (const [view, batch] of batches) view.paint(batch, () => {
                for (const [item, snapshot] of batch) this.render(item, snapshot);
            });
        });
    }

    scan() {
        const {document} = this.env;
        if (!document?.querySelectorAll) return;
        if (this.skipTimer != null) {
            this.env.clearTimeout(this.skipTimer);
            this.skipTimer = null;
        }
        const window = this.env.window || this.env;
        const nodes = Array.from(document.querySelectorAll(MESSAGE_SELECTOR)).filter(isMessageBody);
        const mounted = new Set(nodes), snapshots = new Map(nodes.map(node => [node, this.snapshot(node)]));
        for (const [node, entry] of this.entries) {
            if (!mounted.has(node) || !this.matches(entry, snapshots.get(node))) {
                this.clearOutput(entry);
                this.entries.delete(node);
                if (this.pending?.entry === entry) this.pending.controller.abort();
            }
        }
        const candidates = [], geometry = new Map();
        for (const view of this.viewports.values()) view.rows.clear();
        const references = [...snapshots.values()];
        for (const node of nodes) {
            let entry = this.entries.get(node);
            if (entry?.sourceHidden && !entry.output?.isConnected) this.restoreSource(entry);
            const viewportNode = entry?.sourceHidden ? entry.output : node;
            if (!visible(viewportNode, document, window, geometry)) continue;
            if (!entry) {
                const source = snapshots.get(node);
                if (!source.text) continue;
                entry = this.createEntry(node, source);
                this.entries.set(node, entry);
            }
            entry.viewport = this.trackViewport(entry, geometry);
            if (!this.wantsTranslation(entry)) {
                this.clearOutput(entry);
                if (this.pending?.entry === entry) this.pending.controller.abort();
                continue;
            }
            if (entry.state === "done" || entry.state === "error" || entry.manual === true) this.requestRender(entry);
            candidates.push(entry);
        }
        for (const [el, view] of this.viewports) {
            if (view.rows.size || (el.isConnected && (document.hidden || nodes.some(node => el.contains(node))))) continue;
            view.dispose();
            this.viewports.delete(el);
        }
        // Only the current viewport is the queue; scrolling cannot accumulate background work.
        if (this.pending) {
            if (!this.wantsTranslation(this.pending.entry)) this.pending.controller.abort();
            else if (candidates.includes(this.pending.entry)) this.pending.invisibleSince = null;
            else {
                this.pending.invisibleSince ??= Date.now();
                if (Date.now() - this.pending.invisibleSince >= 1000) this.pending.controller.abort();
            }
        }
        if (this.pending || this.client.active >= 2 || Date.now() < this.cooldown) return;
        this.processVisible(candidates, references);
    }

    // A native-language skip needs no 500 ms network pacing. Reuse the
    // visible snapshot for a short burst, then yield and rescan from scratch.
    async processVisible(candidates, references) {
        const started = Date.now();
        for (let skipped = 0; this.running && !this.pending; skipped++) {
            if (this.client.active >= 2 || Date.now() < this.cooldown) return;
            const next = candidates.find(entry => entry.state === "waiting" && entry.manual === true)
                || candidates.find(entry => entry.state === "waiting" && !this.paused(entry) && this.wantsTranslation(entry));
            if (!next) return;
            if (skipped && (skipped >= 12 || Date.now() - started >= 10)) {
                if (this.skipTimer == null && this.env.setTimeout) {
                    this.skipTimer = this.env.setTimeout(() => {
                        this.skipTimer = null;
                        if (this.running) this.scan();
                    }, 0);
                }
                return;
            }
            // Async file reads may have outlived this row or its viewport.
            if (skipped && (this.entries.get(next.node) !== next || !this.matches(next) ||
                !visible(next.node, this.env.document, this.env.window || this.env))) return;
            const loaded = this.sources.loadedMessages?.(next.channelId) || [];
            const reply = this.sources.readReply?.(next.channelId, next.id.slice("message-content-".length));
            const context = contextFor(next, [...references, ...loaded], reply);
            context.detectLanguage = true;
            if (next.bypassCache) context.refresh = true;
            const areaTopic = this.getAreaTopic(next.channelId);
            if (areaTopic) context.areaTopic = areaTopic;
            await this.translate(next, context);
            if (next.state !== "native" && !(next.state === "done" && next.result === next.text && nativeOnlyMessage(next.text))) return;
        }
    }

    async translate(entry, context) {
        const controller = new AbortController();
        const job = {entry, controller};
        this.pending = job;
        entry.state = "loading";
        if (entry.manual === true || entry.targetLanguage) this.requestRender(entry);
        try {
            const glossary = await this.getGlossary(entry.channelId, entry.text, context);
            if (!this.running || controller.signal.aborted || !this.wantsTranslation(entry) || this.paused(entry)) return;
            if (glossary) context = {...context, glossary};
            const settings = entry.targetLanguage ? {...this.settings, targetLanguage: entry.targetLanguage} : this.settings;
            // Only confirmed target terms can override a confident language
            // match. Tentative names remain available when translation is needed.
            const targetMatch = glossary?.entries?.some((term, index) =>
                !term.possibleMatch && (glossary.priorities?.[index] ?? "direct") === "direct");
            if (!entry.manual && !entry.debugKind && !entry.targetLanguage && !targetMatch &&
                alreadyInTargetLanguage(entry.text, settings.targetLanguage)) {
                entry.state = "native";
                if (this.client.stats) this.client.stats.skipped++;
                return;
            }
            const translated = await this.client.translate(entry.text, settings, controller.signal, context, null,
                {kind: entry.manual === true || entry.debugKind === "manual" ? "manual" : "automatic", channelId: entry.channelId, messageId: entry.id.replace(/^message-content-/, "")});
            if (!this.running || controller.signal.aborted || !this.wantsTranslation(entry)) return;
            if (spoilerCount(translated) < spoilerCount(entry.text)) {
                entry.bypassCache = true;
                throw uiError("译文未保留隐藏内容标记，已保留原消息，请重试。");
            }
            // A response can finish just after navigation removes the old message node,
            // before the next scan. Save that completed result for the return visit.
            if (entry.node.isConnected && !this.matches(entry)) return;
            entry.state = "done";
            entry.result = translated;
            entry.sourceLanguage = detectSourceLanguage(entry.text) === null ? null :
                this.sources.sourceLanguage?.(entry.text) || detectSourceLanguage(entry.text);
            entry.bypassCache = false;
            this.remember(entry);
            this.requestRender(entry);
        } catch (error) {
            if (!this.running || controller.signal.aborted || !this.matches(entry)) return;
            entry.state = "error";
            entry.result = errorForUi(error);
            this.cooldown = Date.now() + 5000;
            this.requestRender(entry);
        } finally {
            if (entry.state === "loading") entry.state = "waiting";
            if (this.pending === job) this.pending = null;
        }
    }

    renderLanguageBadge(entry) {return renderLanguageBadge(this, entry);}
    render(entry, snapshot) {return renderEntry(this, entry, snapshot);}
}

module.exports = {AutoTranslator};
