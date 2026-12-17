"use strict";
const {LANGUAGES} = require("../core/languages.cjs");
const {canonicalLink, codeSpanEnd, escapedAt, messageLinks, spoilerEnd} = require("../discord/format.cjs");
const {outgoingAiMarker} = require("../translation/outgoing.cjs");
const {t} = require("./i18n.cjs");

function resolveMessageMention(kind, id, source) {
    const originalTokens = new Set([...source.text.matchAll(/<(@!?|@&|#)(\d+)>/g)].map(match => `${match[1].replace("!", "")}:${match[2]}`));
    const trusted = originalTokens.has(`${kind.replace("!", "")}:${id}`);
    const store = name => {try {return typeof BdApi !== "undefined" ? BdApi.Webpack?.getStore?.(name) : null;} catch {return null;}};
    let label;
    if (trusted) {
        try {
            const channel = store("ChannelStore")?.getChannel?.(source.channelId);
            if (kind === "#") label = store("ChannelStore")?.getChannel?.(id)?.name;
            else if (kind === "@&") {
                const guild = store("GuildStore")?.getGuild?.(channel?.guild_id);
                const roles = store("GuildRoleStore")?.getRoles?.(channel?.guild_id) || guild?.roles;
                label = roles?.[id]?.name;
            } else {
                const user = store("UserStore")?.getUser?.(id);
                label = store("GuildMemberStore")?.getMember?.(channel?.guild_id, id)?.nick || user?.globalName || user?.global_name || user?.username;
            }
        } catch { /* Incomplete stores must not expose raw mention codes. */ }
    }
    let native;
    if (trusted) {
        const prefix = kind === "#" ? "#" : "@";
        for (const node of source.node?.querySelectorAll?.('[data-user-id], [data-role-id], [data-channel-id], a[href], [class*="mention"]') || []) {
            const attribute = kind === "#" ? "data-channel-id" : kind === "@&" ? "data-role-id" : "data-user-id";
            const explicit = node.getAttribute?.(attribute) === id || kind === "#" && /\/channels\//.test(node.getAttribute?.("href") || "") && (node.getAttribute("href").split(/[?#]/)[0].split("/").pop() === id);
            if (explicit || label && node.textContent === prefix + label) {native = node; break;}
        }
    }
    const prefix = kind === "#" ? "#" : "@";
    return {label: native?.textContent || prefix + (label || t(kind === "#" ? "unknownChannel" : kind === "@&" ? "unknownRole" : "unknownUser")), native};
}

function renderMessageEmoji(container, text, source, document, allowSpoilers = true) {
    if (!/<(?:a?:|[@#])/.test(text) && !text.includes("||")) {container.textContent = text; return;}
    const known = new Set([...source.text.matchAll(/<a?:[A-Za-z0-9_~]{1,32}:(\d{15,22})>/g)].map(match => match[1]));
    const images = new Map();
    for (const image of source.node?.querySelectorAll?.("img") || []) {
        const url = image.getAttribute?.("src") || image.src || "";
        const id = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/emojis\/(\d{15,22})\./.exec(url)?.[1];
        if (id) {images.set(id, image); known.add(id);}
    }
    let offset = 0;
    const flush = end => {if (end > offset) container.append(document.createTextNode(text.slice(offset, end)));};
    for (let index = 0; index < text.length;) {
        if (escapedAt(text, index)) {index++; continue;}
        if (text[index] === "`") {
            const end = codeSpanEnd(text, index);
            if (end !== null) {index = end; continue;}
            index += /^`+/.exec(text.slice(index))[0].length; continue;
        }
        if (allowSpoilers && text.startsWith("||", index)) {
            const end = spoilerEnd(text, index);
            if (end !== null) {
                flush(index);
                const spoiler = document.createElement("span"); spoiler.className = "lt-spoiler";
                const reveal = document.createElement("button"); reveal.type = "button"; reveal.className = "lt-spoiler-reveal";
                reveal.textContent = t("剧透"); reveal.setAttribute?.("aria-label", t("点击显示隐藏内容")); reveal.setAttribute?.("aria-expanded", "false");
                const hidden = document.createElement("span"); hidden.className = "lt-spoiler-content"; hidden.hidden = true;
                renderMessageEmoji(hidden, text.slice(index + 2, end), source, document, false);
                reveal.onclick = () => {hidden.hidden = false; hidden.tabIndex = 0; reveal.hidden = true; reveal.setAttribute?.("aria-expanded", "true"); hidden.focus?.();};
                spoiler.append(reveal, hidden); container.append(spoiler);
                index = end + 2; offset = index; continue;
            }
        }
        const mention = /^<(@!?|@&|#)(\d{1,22})>/.exec(text.slice(index, index + 80));
        if (mention) {
            flush(index);
            const resolved = resolveMessageMention(mention[1], mention[2], source);
            const node = document.createElement(resolved.native?.click ? "button" : "span");
            node.className = "lt-rendered-mention"; node.textContent = resolved.label;
            if (resolved.native?.click) {
                node.type = "button";
                node.onclick = event => {
                    event.preventDefault(); event.stopPropagation();
                    if (resolved.native.isConnected !== false) resolved.native.click();
                };
            }
            container.append(node);
            index += mention[0].length; offset = index; continue;
        }
        const match = /^<(a?):([A-Za-z0-9_~]{1,32}):(\d{15,22})>/.exec(text.slice(index, index + 80));
        if (match && known.has(match[3])) {
            flush(index);
            const id = match[3];
            const original = images.get(id);
            const image = original?.cloneNode?.(true) || document.createElement("img");
            if (!original) image.src = `https://cdn.discordapp.com/emojis/${id}.webp?size=48&quality=lossless${match[1] ? "&animated=true" : ""}`;
            image.removeAttribute?.("id");
            image.className = `${image.className || "emoji"} lt-rendered-emoji`;
            image.alt = original?.alt || `:${match[2]}:`;
            image.title = image.alt;
            image.draggable = false;
            image.onerror = () => {
                // Deleted/unavailable emoji: retain a readable name instead of an ID.
                const fallback = document.createElement("span"); fallback.textContent = image.alt;
                image.replaceWith(fallback);
            };
            container.append(image);
            index += match[0].length; offset = index; continue;
        }
        index++;
    }
    if (offset < text.length) container.append(document.createTextNode(text.slice(offset)));
}

let markdownRenderId = 0;
const aiLabelSources = new WeakMap();
function aiMarkerAtEnd(text) {
    const end = text.trimEnd();
    return LANGUAGES.map(([language]) => outgoingAiMarker(language)).find(marker => end.endsWith(marker)) || null;
}

function compatibilityMarkdown(markdown, React, text) {
    // Compatibility rules for Discord message syntax, not a substitute for its parser.
    const blockMatch = regex => (source, state) => state.inline ? null : regex.exec(source);
    const inline = (parse, text, state) => parse(text, {...state, inline: true});
    const heading = {...markdown.defaultRules.heading,
        match: blockMatch(/^ *(#{1,3})[ \t]+([^\n]*)(?:\n|$)/),
        parse: (capture, parse, state) => ({level: capture[1].length, content: inline(parse, capture[2], state)})};
    const subtext = {order: heading.order - 0.1,
        match: blockMatch(/^-#[ \t]+([^\n]*)(?:\n|$)/),
        parse: (capture, parse, state) => ({content: inline(parse, capture[1], state)}),
        react: (node, output, state) => React.createElement("small", {key: state.key, className: "lt-markdown-subtext"}, output(node.content, state))};
    const multilineQuote = {order: markdown.defaultRules.blockQuote.order - 0.1,
        match: blockMatch(/^>>>[ \t]+([\s\S]*)/),
        parse: (capture, parse, state) => ({content: parse(capture[1], {...state, inline: false})}),
        react: (node, output, state) => React.createElement("blockquote", {key: state.key}, output(node.content, state))};
    const paragraph = {...markdown.defaultRules.paragraph, match: (source, state) => {
        const capture = markdown.defaultRules.paragraph.match(source, state);
        if (!capture) return null;
        // These Discord block markers start a new block even without a blank line.
        const boundary = /\n(?=(?:#{1,3}|-#|>>>)[ \t])/.exec(capture[1]);
        return boundary ? [capture[0].slice(0, boundary.index + 1), capture[1].slice(0, boundary.index)] : capture;
    }};
    const underline = {order: (markdown.defaultRules.strong?.order ?? markdown.defaultRules.em.order) - 0.5,
        match: source => /^__([\s\S]+?)__(?!_)/.exec(source),
        parse: (capture, parse, state) => ({content: parse(capture[1], state)}),
        react: (node, output, state) => React.createElement("u", {key: state.key}, output(node.content, state))};
    const rules = {...markdown.defaultRules, heading, subtext, multilineQuote, paragraph, underline};
    return markdown.reactFor(markdown.ruleOutput(rules, "react"))(markdown.parserFor(rules)(text + "\n\n", {inline: false}));
}

function renderTranslatedMessage(container, text, source, document) {
    const cleanups = [];
    try {
        const markdown = typeof BdApi !== "undefined" ? BdApi.Webpack?.getByKeys?.("defaultReactOutput") : null;
        // parseTopic identifies the Discord message parser; reactParserFor belongs
        // to a generic Markdown wrapper and does not establish message rules.
        const parser = typeof BdApi !== "undefined" ? BdApi.Webpack?.getByKeys?.("parse", "parseTopic") : null;
        const React = typeof BdApi !== "undefined" ? BdApi.React : null;
        const ReactDOM = typeof BdApi !== "undefined" ? BdApi.ReactDOM : null;
        if (!(markdown?.defaultBlockParse && markdown?.defaultReactOutput || parser?.parse) || !React?.cloneElement || !ReactDOM?.createRoot) throw new Error("Markdown renderer unavailable");
        // Only display placeholders are passed through the native parser. Originals stay untouched.
        let prefix;
        do {prefix = `\uE000LT${++markdownRenderId}Z`;} while (text.includes(prefix));
        const fragments = new Map(); let prepared = "", offset = 0;
        const marker = aiMarkerAtEnd(text), markerIndex = marker ? text.trimEnd().length - marker.length : -1;
        const token = (index, length, kind) => {
            prepared += text.slice(offset, index);
            const id = `${prefix}${fragments.size}\uE001`;
            fragments.set(id, {text: text.slice(index, index + length), kind}); prepared += id;
            offset = index + length; return offset;
        };
        for (let index = 0; index < text.length;) {
            if (escapedAt(text, index)) {index++; continue;}
            if (text[index] === "`") {
                const end = codeSpanEnd(text, index);
                if (end !== null) {index = end; continue;}
            }
            if (text.startsWith("||", index)) {
                const end = spoilerEnd(text, index);
                if (end !== null) {index = token(index, end + 2 - index, "spoiler"); continue;}
            }
            if (index === markerIndex) {index = token(index, marker.length, "label"); continue;}
            const special = /^<(?:@!?\d{1,22}|@&\d{1,22}|#\d{1,22}|a?:[A-Za-z0-9_~]{1,32}:\d{15,22})>/.exec(text.slice(index, index + 80));
            if (special) {index = token(index, special[0].length, "special"); continue;}
            index++;
        }
        prepared += text.slice(offset);
        const replaceStrings = value => {
            if (Array.isArray(value)) return value.map(replaceStrings);
            if (typeof value === "string") return value.split(new RegExp(`(${prefix}\\d+\uE001)`, "g")).map((part, index) => {
                const fragment = fragments.get(part); if (!fragment) return part;
                return React.createElement("span", {key: part + index, className: fragment.kind === "label" ? "lt-ai-label" : undefined,
                    ref: node => {
                        if (!node) return;
                        if (fragment.kind === "label") {node.textContent = fragment.text; return;}
                        renderMessageEmoji(node, fragment.text, source, document);
                        if (fragment.kind === "spoiler") {
                            const hidden = node.querySelector?.(".lt-spoiler-content");
                            if (hidden) {hidden.replaceChildren(); cleanups.push(renderTranslatedMessage(hidden, fragment.text.slice(2, -2), source, document));}
                        }
                    }});
            });
            if (!value || typeof value !== "object" || !value.props) return value;
            const children = replaceStrings(value.props.children);
            const href = value.props.href || value.props.url;
            if (value.type === "img") return React.createElement("span", {key: value.key}, value.props.alt || children);
            if (value.props.dangerouslySetInnerHTML || typeof href === "string" &&
                (!/^https?:\/\//i.test(href) || !messageLinks(source.text || "").has(canonicalLink(href))))
                return React.createElement("span", {key: value.key}, children);
            return React.cloneElement(value, {}, children);
        };
        let parsed, engine;
        if (typeof parser?.parse === "function") {
            try {parsed = parser.parse(prepared, true, {channelId: source.channelId,
                messageId: source.id?.replace?.(/^message-content-/, ""), viewingChannelId: source.channelId,
                allowLinks: true, allowHeading: true, allowList: true}); engine = "discord-message";}
            catch {if (!markdown?.parserFor) throw new Error("Message parser unavailable");}
        }
        if (parsed == null) {
            if (markdown?.parserFor && markdown?.reactFor && markdown?.ruleOutput && markdown.defaultRules) parsed = compatibilityMarkdown(markdown, React, prepared);
            else parsed = markdown.defaultReactOutput(markdown.defaultBlockParse(prepared));
            engine = markdown?.defaultRules ? "discord-compatibility" : "generic-basic";
        }
        const output = replaceStrings(parsed);
        container.setAttribute?.("data-lt-markdown-engine", engine);
        const root = ReactDOM.createRoot(container); cleanups.push(() => root.unmount()); root.render(output);
    } catch {
        container.setAttribute?.("data-lt-markdown-engine", "plain-text");
        for (const cleanup of cleanups.splice(0).reverse()) cleanup();
        renderMessageEmoji(container, text, source, document);
        const cleanup = decorateAiLabel(container); if (cleanup) cleanups.push(cleanup);
    }
    return () => {for (const cleanup of cleanups.splice(0).reverse()) cleanup();};
}

function decorateAiLabel(node) {
    if (!node?.ownerDocument?.createTreeWalker || node.querySelector?.(".lt-ai-label")) return null;
    const text = node.textContent || "", marker = aiMarkerAtEnd(text); if (!marker) return null;
    const walker = node.ownerDocument.createTreeWalker(node, 4); let last, current;
    while ((current = walker.nextNode())) if (current.nodeValue?.trim()) last = current;
    if (!last || last.parentElement?.closest?.('code, pre, [class*="codeBlock"]') || !last.nodeValue.trimEnd().endsWith(marker)) return null;
    const original = last.nodeValue, prefix = original.slice(0, original.trimEnd().length - marker.length).trimEnd();
    const originalContent = node.textContent, originalText = node.innerText ?? originalContent;
    const label = node.ownerDocument.createElement("span"); label.className = "lt-ai-label"; label.textContent = marker;
    last.nodeValue = prefix + " "; last.parentNode.insertBefore(label, last.nextSibling);
    const displayText = node.textContent;
    const cleanup = () => {if (last.nodeValue === prefix + " ") last.nodeValue = original; label.remove(); if (aiLabelSources.get(node)?.cleanup === cleanup) aiLabelSources.delete(node);};
    cleanup.isValid = () => label.isConnected !== false && node.textContent === displayText;
    aiLabelSources.set(node, {originalText, originalContent, cleanup});
    return cleanup;
}

module.exports = {renderMessageEmoji, aiLabelSources, renderTranslatedMessage, decorateAiLabel};
