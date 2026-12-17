"use strict";
const {DOMAIN_ROOTS} = require("../data.cjs");
const {uiError} = require("../ui/i18n.cjs");

function escapedAt(text, index) {
    let count = 0;
    while (index > 0 && text[--index] === "\\") count++;
    return count % 2 === 1;
}

function codeSpanEnd(text, start) {
    const length = /^`+/.exec(text.slice(start))?.[0].length;
    if (!length) return null;
    const fence = length >= 3;
    for (let index = start + length; index < text.length;) {
        if (!fence && text[index] === "\n") return null;
        if (text[index] !== "`") {index++; continue;}
        const run = /^`+/.exec(text.slice(index))[0].length;
        if (fence ? run >= length : run === length) return index + run;
        index += run;
    }
    return fence ? text.length : null;
}

function spoilerEnd(text, start) {
    for (let index = start + 2; index < text.length;) {
        if (escapedAt(text, index)) {index++; continue;}
        if (text[index] === "`") {
            const end = codeSpanEnd(text, index);
            if (end !== null) {index = end; continue;}
        }
        if (text.startsWith("||", index)) return index > start + 2 ? index : null;
        index++;
    }
    return null;
}

function spoilerCount(text) {
    let count = 0;
    for (let index = 0; index < text.length;) {
        if (escapedAt(text, index)) {index++; continue;}
        if (text[index] === "`") {
            const end = codeSpanEnd(text, index);
            if (end !== null) {index = end; continue;}
        }
        if (text.startsWith("||", index)) {
            const end = spoilerEnd(text, index);
            if (end !== null) {count++; index = end + 2; continue;}
        }
        index++;
    }
    return count;
}

function nativeOnlyMessage(text) {
    return !hasOutgoingText(text);
}

function trimLinkCandidate(raw) {
    raw = raw.replace(/[,.!?;:，。！？；：]+$/u, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
        const count = char => [...raw].filter(value => value === char).length;
        while (raw.endsWith(close) && count(close) > count(open)) raw = raw.slice(0, -1);
    }
    return raw;
}

// Percent-hex case does not change a destination. Do not decode reserved
// characters or normalize Unicode composition: servers may distinguish them.
function canonicalLink(value) {
    return new URL(value).href.replace(/%[0-9a-f]{2}/gi, escape => escape.toUpperCase());
}

function unwrappedNetworkTarget(raw) {
    const value = trimLinkCandidate(raw);
    // A recognized ASCII host followed only by Han prose has no path/query
    // component that could own that prose. A subsequent dot keeps the complete
    // Unicode authority, preventing approved-host prefix impersonation.
    const adjacent = /^(https?:\/\/|www\.)([a-z0-9.-]+(?::\d{1,5})?)([\p{Script=Han}]+)$/iu.exec(value);
    if (adjacent) {
        const hostText = adjacent[1] + adjacent[2];
        try {
            const host = new URL(/^https?:/i.test(hostText) ? hostText : "https://" + hostText).hostname;
            if (DOMAIN_ROOTS.has(host.split(".").at(-1)) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return hostText;
        } catch {}
    }
    // Only explicit prose connectors at the end of an unwrapped path are split.
    // Unicode path text is otherwise retained in full; query/fragment values
    // never use this heuristic. Delimited URLs bypass this function entirely.
    if (!/[?#]/.test(value)) {
        const prose = /(?:然后|请看|请改)[\p{Script=Han}]+$/u.exec(value);
        if (prose && prose.index > 0 && /[\p{Script=Latin}\p{N}._~%-]/u.test(value[prose.index - 1])) return value.slice(0, prose.index);
    }
    return value;
}

// Shared lexical boundaries for send filtering and reference validation.
// Read Unicode URLs before applying the narrow unwrapped-Han prose policy.
// No URL may be reduced to an ASCII prefix solely because it contains Unicode.
function technicalReferences(text) {
    const references = [];
    const add = (raw, index, kind) => {
        raw = trimLinkCandidate(raw);
        if (!raw || references.some(item => index < item.index + item.raw.length && index + raw.length > item.index)) return;
        references.push({raw, index, kind});
    };
    // Explicit delimiters make Unicode destination boundaries unambiguous.
    for (const match of text.matchAll(/<((?:https?:\/\/|www\.)[^\s<>]+)>/gi)) add(match[1], match.index + 1, "network");
    for (const match of text.matchAll(/\]\((https?:\/\/[^\s<>"`]+)\)/gi)) add(match[1], match.index + 2, "network");
    for (const match of text.matchAll(/(["'`])(https?:\/\/[^\s<>"'`]+)\1/gi)) add(match[2], match.index + 1, "network");
    const explicit = /https?:\/\/[^\s<>"`\\]+|(?<![a-z0-9_@.-])www\.[^\s<>"`\\]+/giu;
    for (const match of text.matchAll(explicit)) add(unwrappedNetworkTarget(match[0]), match.index, "network");
    const paths = /[a-z]:[\\/][a-z0-9_.~+%()\[\]@!$&'*,;=\\/-]+|(?<![a-z0-9_:/])(?:\.{1,2}\/|~\/|\/(?!\/))[a-z0-9_.~+%()\[\]@!$&'*,;=\/-]+/gi;
    for (const match of text.matchAll(paths)) add(match[0], match.index, "path");
    const dotted = /(?<![a-z0-9_@.-])(?:[a-z0-9_+-]+\.)+[a-z0-9_+-]+(?::\d{1,5})?(?:[/?#][^\s<>"`\\]*)?/giu;
    for (const match of text.matchAll(dotted)) add(unwrappedNetworkTarget(match[0]), match.index, "dotted");
    // Preserve standalone Unicode public hosts without absorbing an ASCII token
    // already identified inside surrounding CJK prose.
    const unicodeHost = /(?<![\p{L}\p{N}_@])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?/gu;
    for (const match of text.matchAll(unicodeHost)) {
        if (!/[^\x00-\x7f]/.test(match[0])) continue;
        try {if (DOMAIN_ROOTS.has(new URL("https://" + match[0]).hostname.split(".").at(-1))) add(match[0], match.index, "dotted");}
        catch {}
    }
    for (const match of text.matchAll(/(?<![a-z0-9_.])\.[a-z0-9_][a-z0-9_.-]*/gi)) add(match[0], match.index, "file");
    return references.sort((left, right) => left.index - right.index);
}

// Network syntax wins. Only registered roots/IPs make an otherwise ambiguous
// dotted name a bare host. Unknown file extensions need no special-case list.
function networkDestination({raw, kind}) {
    if (kind === "path" || kind === "file") return null;
    try {
        const url = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw);
        const host = url.hostname.toLowerCase(), root = host.split(".").at(-1);
        const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
        const networkSyntax = kind === "network" || /:\d{1,5}(?:[/?#]|$)/.test(raw) || /[/?#]/.test(raw);
        return networkSyntax || ipv4 || DOMAIN_ROOTS.has(root) ? canonicalLink(url.href) : null;
    } catch {return null;} // Unparseable strings never become trusted destinations.
}

function messageLinks(text) {
    return new Set(technicalReferences(text).map(networkDestination).filter(Boolean));
}

function messageMentions(text) {
    // Code/escaped mentions cannot authorize an active notification in the output.
    let activeText = "";
    for (let index = 0; index < text.length;) {
        if (text[index] === "`" && !escapedAt(text, index)) {
            const end = codeSpanEnd(text, index);
            if (end !== null) {activeText += " "; index = end; continue;}
        }
        activeText += escapedAt(text, index) && /[@<]/.test(text[index]) ? " " : text[index]; index++;
    }
    text = activeText;
    const counts = new Map();
    // Only exact lowercase mass mentions authorize Discord notification tokens.
    for (const match of text.matchAll(/@(?:everyone|here)\b|<(@!?|@&|#)(\d+)>/g)) {
        const key = match[1] ? `<${match[1].replace("!", "")}${match[2]}>` : match[0];
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
}
function validateOutgoingReferences(source, translated) {
    const mentions = messageMentions(source), links = messageLinks(source);
    if ([...messageMentions(translated)].some(([key, count]) => count > (mentions.get(key) || 0)) ||
        [...messageLinks(translated)].some(link => !links.has(link))) throw uiError("outgoingReferencesChanged");
}

function hasOutgoingText(text) {
    // Remove only recognized technical ranges from a copy. The original payload
    // and model target are untouched; surrounding Chinese must remain eligible.
    text = text.replace(/\|\|([\s\S]*?)\|\|/g, "$1");
    // Preserve numeric messages, emoticons, and text outside code spans.
    const trimmed = text.trim();
    if (/^[.!?…。！？、，,～~\s]+$/u.test(trimmed)) return false;
    if (trimmed.startsWith("`") && trimmed.endsWith("`") && codeSpanEnd(trimmed, 0) === trimmed.length) return false;
    const references = technicalReferences(text);
    let remaining = "", offset = 0;
    for (const reference of references) {remaining += text.slice(offset, reference.index); offset = reference.index + reference.raw.length;}
    remaining += text.slice(offset);
    remaining = remaining.replace(/<a?:[A-Za-z0-9_~]{1,32}:\d{15,22}>|<@!?\d+>|<@&\d+>|<#\d+>/gi, "")
        .replace(/(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*(?:[\u{E0020}-\u{E007E}]+\u{E007F})?)/gu, "");
    if (references.length && !/[\p{L}\p{N}]/u.test(remaining)) return false;
    return Boolean(remaining.trim());
}

module.exports = {hasOutgoingText, escapedAt, codeSpanEnd, spoilerEnd, spoilerCount, nativeOnlyMessage, canonicalLink, technicalReferences, networkDestination, messageLinks, messageMentions, validateOutgoingReferences};
