"use strict";
const {normalizeTerm} = require("./han.cjs");
const {codeSpanEnd, escapedAt, networkDestination, technicalReferences} = require("../discord/format.cjs");

// Only the lookup copy is masked. Preserve Markdown labels and all original
// bytes of the text and context delivered to the translator.
function glossaryProse(text = "") {
    if (!/[`/.]/.test(text)) return text;
    if (text.includes("`")) {
        let copy = "", start = 0;
        for (let i = 0; i < text.length;) {
            if (text[i] !== "`" || escapedAt(text, i)) {i++; continue;}
            const end = codeSpanEnd(text, i);
            if (end == null) {i++; continue;}
            copy += text.slice(start, i) + "\n";
            start = i = end;
        }
        text = copy + text.slice(start);
    }
    if (!/\/|\.[\p{L}\p{N}]/u.test(text)) return text;
    let copy = "", start = 0;
    for (const item of technicalReferences(text)) {
        // URL parsers also accept decimal versions such as "3.0" as IPv4
        // shorthand. Keep these parts of item names in the lookup copy.
        if (item.kind === "dotted" && /^\d+(?:\.\d+)+$/.test(item.raw)) continue;
        if (item.kind !== "network" && !networkDestination(item)) continue;
        copy += text.slice(start, item.index) + "\n";
        start = item.index + item.raw.length;
    }
    return copy + text.slice(start);
}

function termPattern(key) {
    if (!/[a-z0-9]/.test(key)) return key;
    const escaped = key.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
    return new RegExp("(?<![a-z0-9_])" + escaped + "(?![a-z0-9_])", "u");
}

// Require a boundary or an adjacent gameplay cue for isolated Han names.
// Consider every occurrence so that an incidental use cannot hide a real one.
function matchesSingleHan(key, text) {
    for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i + 1)) {
        const left = text.slice(Math.max(0, i - 12), i), right = text.slice(i + 1, i + 13);
        if (!/[\p{Script=Han}\p{N}a-z_]$/u.test(left) && !/^[\p{Script=Han}\p{N}a-z_]/u.test(right)) return true;
        if (/(?:抽|抽到|抽了|养|练|培养|满潜|满命|干员|角色|共鸣者|合成|采集|购买|买|需要多少|材料[:：])\s*$/.test(left) ||
            /(?:抽|养|练|选|培养)\p{Script=Han}{1,5}(?:和|与|或|还是|、)$/u.test(left) ||
            /^\s*(?:的)?(?:技能|专武|武器|天赋|潜能|配队|装备|阵容|强度|复刻|卡池|培养|值得抽|怎么玩|怎么练|怎么配|怎么获得|怎么刷|值得练|精二|满潜)/.test(right)) return true;
    }
    return false;
}

// Restrict only unambiguous everyday constructions. Standalone keys and
// gameplay uses of the same names must stay available.
const MEAL_PHRASE = /\b(?:[a-z]+(?:, | and | with )){0,4}[a-z]+ for (?:breakfast|lunch|dinner|brunch|supper)\b/g;
const ORDINARY_USES = {
    may: /\bmay\s+(?:i|we|you|he|she|they|it|there)\b|\b(?:i|we|you|he|she|they|it|this|that) may (?:be|have|not|want|need|take|get|come|go)\b/g,
    key: /\b(?:send|give|pass|find|lost|forgot) (?:me )?(?:a|the|my|your) key\b|\bkey to (?:the|your|my|our|a) (?:door|house|room|car|office)\b/g,
    spot: /\b(?:a|the) spot (?:for|at|in|on)\b/g,
    card: /\b(?:paid|pay|paying) (?:with (?:a |my )?|by )card\b/g,
    signature: /\b(?:your|my|his|her|their) signature (?:looks|is) (?:nice|pretty|beautiful|cool|great|neat)\b|\b(?:email|e-mail|digital|handwritten) signature\b/g,
    milk: MEAL_PHRASE, rice: MEAL_PHRASE, salt: MEAL_PHRASE, sugar: MEAL_PHRASE, vinegar: MEAL_PHRASE
};

function matchesNormalizedTerm(key, text, pattern = termPattern(key)) {
    if (!key) return false;
    if (typeof pattern === "string") {
        if (!text.includes(key)) return false;
        return !/^\p{Script=Han}$/u.test(key) || matchesSingleHan(key, text);
    }
    if (!pattern.test(text)) return false;
    return !Object.hasOwn(ORDINARY_USES, key) || pattern.test(text.replace(ORDINARY_USES[key], " "));
}

function prepareGlossary(text, context, glossary, economy = true) {
    if (!glossary?.entries?.length) return glossary;
    const normalize = normalizeTerm;
    const matches = (term, source) => matchesNormalizedTerm(normalize(term), source);
    text = normalize(glossaryProse(text));
    const nearby = normalize([...(context?.before || []), ...(context?.after || [])].map(item => glossaryProse(item.text || "")).join("\n"));
    const reply = normalize(glossaryProse(context?.reply?.text || ""));
    const merged = new Map();
    glossary.entries.forEach((entry, index) => {
        const value = {en: entry.en, zh: entry.zh};
        for (const field of ["game", "category", "character"]) if (entry[field]) value[field] = entry[field];
        if (entry.note) value.note = economy && entry.note.length > 96 ? entry.note.slice(0, 95) + "…" : entry.note;
        const priority = entry.possibleMatch ? "possible" : glossary.priorities?.[index] === "nearby" ? "nearby" : "direct";
        if (entry.possibleMatch) value.possibleMatch = entry.possibleMatch;
        const terms = [entry.en, entry.zh, ...(entry.aliases || [])];
        const rank = priority === "possible" ? 3 : priority === "direct" ? 0 : terms.some(term => matches(term, reply)) ? 1 : 2;
        const {character, ...identity} = value;
        // Some games also list each playable character as an inventory item.
        // Merge only equal pairs with identical metadata, preserving distinctions
        // across games, skills, owners, notes and translations.
        const pair = !character && ["character", "resource"].includes(value.category);
        const key = JSON.stringify({...identity, en: normalize(value.en), zh: normalize(value.zh),
            category: pair ? "character-or-resource" : value.category});
        let item = merged.get(key);
        if (!item) {item = {value, priority, rank, aliases: new Map(), characters: new Set()}; merged.set(key, item);}
        if (pair && value.category === "character") item.value.category = "character";
        if (character) item.characters.add(character);
        if (priority === "direct") item.priority = "direct";
        item.rank = Math.min(item.rank, rank);
        for (const alias of entry.aliases || []) {
            if ([entry.en, entry.zh].some(name => normalize(name) === normalize(alias))) continue;
            if ([text, reply, nearby].some(body => matches(alias, body))) item.aliases.set(normalize(alias), alias);
        }
    });
    const items = [...merged.values()].sort((a, b) => a.rank - b.rank);
    for (const item of items) if (item.characters.size > 1) {
        const relevant = [...item.characters].filter(name => matches(name, text) || matches(name, reply));
        if (relevant.length === 1) item.value.character = relevant[0];
        else delete item.value.character; // Shared translation; conflicting translations keep separate identities.
    }
    return {...glossary, entries: items.map(item => ({...item.value, ...(item.aliases.size ? {aliases: [...item.aliases.values()]} : {})})),
        priorities: items.map(item => item.priority)};
}

module.exports = {glossaryProse, termPattern, matchesNormalizedTerm, prepareGlossary};
