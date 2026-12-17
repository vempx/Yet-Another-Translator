"use strict";
const {normalizeSourceLanguage} = require("../core/languages.cjs");
const {codeSpanEnd, escapedAt} = require("../discord/format.cjs");
const {uiError} = require("../ui/i18n.cjs");

const outgoingSendMode = settings => !settings.outgoingTranslate ? "original" : settings.outgoingIncludeOriginal ? "bilingual" : "translated";
function validateOutgoingSection(text) {
    let code = null, spoiler = false;
    for (let index = 0; index < text.length;) {
        if (!code && escapedAt(text, index)) {index++; continue;}
        if (text[index] === "`") {
            const length = /^`+/.exec(text.slice(index))[0].length;
            if (!code) code = {length, fence: length >= 3};
            else if (code.fence ? length >= code.length : length === code.length) code = null;
            index += length; continue;
        }
        if (code) {
            if (!code.fence && text[index] === "\n") throw uiError("outgoingMarkdownBoundary");
            index++; continue;
        }
        // Discord's >>> quote extends to the end of the entire message, across blank lines.
        if ((index === 0 || text[index - 1] === "\n") && /^[ \t]*(?:>[ \t]+)*>>>/.test(text.slice(index))) throw uiError("outgoingMarkdownBoundary");
        if (text.startsWith("||", index)) {spoiler = !spoiler; index += 2; continue;}
        index++;
    }
    if (code || spoiler) throw uiError("outgoingMarkdownBoundary");
}

function outgoingAiMarker(language) {
    const code = normalizeSourceLanguage(language);
    const labels = {ENG: "AI translation", CHS: "AI翻译", CHT: "AI翻譯", JPN: "AI翻訳", KOR: "AI 번역",
        FRA: "Traduction par IA", DEU: "KI-Übersetzung", SPA: "Traducción por IA", POR: "Tradução por IA",
        RUS: "Перевод ИИ", ITA: "Traduzione IA", ARA: "ترجمة بالذكاء الاصطناعي", HIN: "एआई अनुवाद",
        THA: "แปลโดย AI", VIE: "Bản dịch AI", IND: "Terjemahan AI"};
    if (!labels[code]) throw uiError("unsupportedAiLabel");
    return ["CHS", "CHT", "JPN"].includes(code) ? `（${labels[code]}）` : `(${labels[code]})`;
}

function outgoingMessageText(source, translated, language, includeOriginal) {
    if (!includeOriginal) return translated;
    const marker = outgoingAiMarker(language);
    validateOutgoingSection(source); validateOutgoingSection(translated);
    // Put the translation on the next line; separate a trailing block from the AI marker.
    const blockEnding = /`{3,}|^[ \t]*(?:>|[-*+]\s|\d+[.)]\s)/m.test(translated);
    return `${source}\n${translated}${blockEnding ? "\n\n" : " "}${marker}`;
}

function outgoingMessageLimit() {
    const user = BdApi.Webpack?.getStore?.("UserStore")?.getCurrentUser?.();
    return user?.premiumType === 2 ? 4000 : 2000;
}

module.exports = {outgoingSendMode, outgoingAiMarker, outgoingMessageText, outgoingMessageLimit};
