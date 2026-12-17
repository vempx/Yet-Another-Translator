"use strict";
const {HAN_LOOKUP} = require("../glossary/han.cjs");

const LANGUAGES = [
    ["English", "英语（English）", "ENG"], ["简体中文", "简体中文", "CHS"], ["繁體中文", "繁體中文", "CHT"],
    ["日本語", "日语（日本語）", "JPN"], ["한국어", "韩语（한국어）", "KOR"], ["Français", "法语（Français）", "FRA"],
    ["Deutsch", "德语（Deutsch）", "DEU"], ["Español", "西班牙语（Español）", "SPA"],
    ["Português", "葡萄牙语（Português）", "POR"], ["Русский", "俄语（Русский）", "RUS"],
    ["Italiano", "意大利语（Italiano）", "ITA"], ["العربية", "阿拉伯语（العربية）", "ARA"],
    ["हिन्दी", "印地语（हिन्दी）", "HIN"], ["ไทย", "泰语（ไทย）", "THA"], ["Tiếng Việt", "越南语（Tiếng Việt）", "VIE"],
    ["Bahasa Indonesia", "印度尼西亚语（Bahasa Indonesia）", "IND"]
];

const LANGUAGE_METADATA_PROMPT = ' Return only JSON {"translation":"...","sourceLanguage":"ENG"}. Identify the original message as ENG/CHS/CHT/JPN/KOR/FRA/DEU/SPA/POR/RUS/ITA/ARA/HIN/THA/VIE/IND, MUL if mixed, UNK if unsure.';

function normalizeSourceLanguage(value) {
    const code = String(value).trim().toUpperCase();
    const aliases = {EN: "ENG", JA: "JPN", JP: "JPN", KO: "KOR", FR: "FRA", DE: "DEU", ES: "SPA", PT: "POR", RU: "RUS", IT: "ITA", AR: "ARA", HI: "HIN", TH: "THA", VI: "VIE", ID: "IND", "ZH-CN": "CHS", "ZH-TW": "CHT"};
    const language = LANGUAGES.find(([value, label, short]) => short === code || value.toUpperCase() === code);
    return language?.[2] || aliases[code] || (["UNK", "MUL"].includes(code) ? code : "UNK");
}

function alreadyInTargetLanguage(source, language) {
    const text = source.trim();
    const code = normalizeSourceLanguage(language);
    // Han alone is ambiguous. Require common Chinese expressions and rule
    // out known traditional variants before skipping simplified Chinese.
    if (code === "CHS") return /^[\p{Script=Han}\s\p{P}\d]+$/u.test(text) &&
        /谢谢|收到|没事|大家好|你好|可以了|我们|我的|我觉得|[了吗呢吧啊]|这个|那个|还是|就是|应该|现在|已经|没有|什么|怎么|好的/.test(text) &&
        ![...text].some(c => HAN_LOOKUP.has(c));
    if (code === "JPN") return /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\s\p{P}\dー]+$/u.test(text) &&
        /[\p{Script=Hiragana}]{2}/u.test(text);
    if (code === "KOR") return /^[\p{Script=Hangul}\s\p{P}\d]+$/u.test(text) && /[가-힣]{2}/u.test(text);
    if (code === "ENG") return /^[a-z\s\p{P}\d]+$/iu.test(text) &&
        (text.match(/\b(?:the|is|are|this|that|with|your|you|and|have|will|would|should)\b/gi) || []).length >= 3;
    return false;
}

function detectSourceLanguage(source) {
    const text = source.replace(/```[\s\S]*?(?:```|$)|`[^`]*`|https?:\/\/\S+|<a?:[^>]+>|<[@#][^>]+>/g, " ");
    if (!/\p{L}/u.test(text)) return null;
    if (/[\u3040-\u30ff]/.test(text)) return "JPN";
    if (/[\uac00-\ud7af]/.test(text)) return "KOR";
    if (/[\u0400-\u04ff]/.test(text)) return "UNK"; // Cyrillic alone does not uniquely identify Russian.
    if (/[\u0600-\u06ff]/.test(text)) return "UNK"; // Arabic script is also used in other languages.
    if (/[\u0900-\u097f]/.test(text)) return "UNK";
    if (/[\u0e00-\u0e7f]/.test(text)) return "THA";
    if (/[\u4e00-\u9fff]/.test(text)) return "UNK";
    if ((text.match(/\b(?:the|is|are|this|that|with|your|you|and|have|will|would|should)\b/gi) || []).length >= 2) return "ENG";
    return "UNK";
}

module.exports = {LANGUAGES, LANGUAGE_METADATA_PROMPT, normalizeSourceLanguage, alreadyInTargetLanguage, detectSourceLanguage};
