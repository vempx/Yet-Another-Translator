"use strict";
const {glossaryDirectory} = require("../data.cjs");
const {normalizeTerm} = require("./han.cjs");
const {glossaryProse, termPattern, matchesNormalizedTerm, prepareGlossary} = require("./matching.cjs");
const {referenceExcerpt} = require("../translation/context.cjs");
const {errorForUi, uiError} = require("../ui/i18n.cjs");

// Only suppress guesses. Explicit names, aliases and possessives still win.
const COMMON_PREFIXES = new Set((
    "and are but can did end for get had has her him his how its let man may new not now old one our out " +
    "say see she the too use was way who why will you all any day more some that them then they this time " +
    "war what when were with your from have into just like look make need only over want been would could should"
).split(" "));

// These can also be ordinary words, even at the start of a sentence or in
// title case. Require a nearby character-specific cue before guessing.
const AMBIGUOUS_WORDS = new Set((
    "acid angel arch bag bass bean beans bee bees bell bent black came camel cant car card cart cat catch " +
    "chest cliff cold cord crack crow crown cut deep ear earth far flame flu glad gold grey heavy hell high " +
    "home honey life less met most mount night pass pen per pine pop prove pure raid ran range rock side sky " +
    "snow spots stew surf times under van win wind winds"
).split(" "));

function nameTokens(text, informal) {
    const input = text.normalize("NFKC");
    const tokens = new Map();
    for (const match of input.matchAll(/(?<![A-Za-z0-9_])[A-Za-z]{3,}(?![A-Za-z0-9_])/gu)) {
        const word = match[0], token = word.toLowerCase();
        if (!informal.has(token) || tokens.get(token)) continue;
        const left = input.slice(Math.max(0, match.index - 48), match.index);
        const right = input.slice(match.index + word.length, match.index + word.length + 48);
        const mixedCue = /(?:抽|抽到|抽了|练|养|用|培养|配队|攻略|教教我|想玩|玩)\s*$/u.test(normalizeTerm(left)) ||
            /^\s*(?:的)?(?:怎么玩|怎么配|怎么练|技能|配队|武器|专武|强度|值得|复刻|卡池|好用|还是|几命|几潜)/u.test(normalizeTerm(right));
        const joined = /[\p{L}\p{N}_]$/u.test(left) || /^[\p{L}\p{N}_]/u.test(right);
        if (joined && !mixedCue) continue;
        const characterCue = /\b(?:main|maining|pulled|pull|pull for|build|built|buff|nerf|recruit|reroll for|level up)\s+(?:my\s+)?$/i.test(left) ||
            /^(?:['’]s)?\s+(?:(?:is|looks|seems)\s+(?:my\s+|really\s+)?)?(?:main|strong|op|meta|build|kit|banner|rerun|weapon|skills?|dupes?|gear|dps|healer|rotation|constellations?|scales? with)\b/i.test(right);
        // Keep natural lowercase shorthand in comparisons and pull questions.
        const named = /^[A-Z]/.test(word) || (!left.trim() && /^[!?.\s]*$/.test(right)) ||
            /\b(?:is|with|versus|vs|or|how about|what about|who uses|got|like|love|need|use)\s+$/i.test(left) ||
            /\b(?:tips? (?:for|on)|advice (?:for|on)|play|playing|unlock(?:ed)?|pairs? with|invest in|guides? for|run|level)\s+$/i.test(left) ||
            /^(?:['’]s)?\s+team\b/i.test(right) ||
            /^\s+(?:or|vs|worth|good|is|works|paired)\b/i.test(right);
        tokens.set(token, mixedCue || characterCue || (named && !AMBIGUOUS_WORDS.has(token)));
    }
    return tokens;
}

class GlossaryStore {
    constructor() {
        this.fs = require("fs");
        this.path = require("path");
        this.cache = new Map();
        this.loading = new Map();
        this.warned = new Set();
    }

    defaultPath(name) {
        const folder = typeof BdApi !== "undefined" && BdApi.Plugins?.folder;
        return this.path.join(folder ? this.path.join(folder, "YetAnotherTranslator-glossaries") : glossaryDirectory(), name);
    }

    isRecommended(file) {
        if (!file) return false;
        const name = this.path.basename(file);
        return ["wuthering-waves.json", "arknights-endfield.json", "silver-palace.json"].includes(name) &&
            this.path.normalize(file) === this.path.normalize(this.defaultPath(name));
    }

    clear() {
        // A previous activation may still be reading from disk.
        this.cache = new Map();
        this.loading.clear();
        this.warned.clear();
    }

    async load(filePath) {
        // The first visible message and activation check can need the same
        // index at once. Still check file changes on each subsequent load.
        if (this.loading.has(filePath)) return this.loading.get(filePath);
        const pending = this.read(filePath);
        this.loading.set(filePath, pending);
        try {
            const data = await pending;
            if (this.loading.get(filePath) === pending) this.warned.delete(filePath);
            return data;
        } finally {
            if (this.loading.get(filePath) === pending) this.loading.delete(filePath);
        }
    }

    async read(filePath) {
        const cache = this.cache;
        if (!this.path.isAbsolute(filePath)) throw uiError("术语表请填写完整的本地绝对路径。");
        const resolved = this.path.normalize(filePath);
        let stat;
        try {
            stat = typeof this.fs.promises?.stat === "function" ? await this.fs.promises.stat(resolved) : this.fs.statSync(resolved);
        } catch (error) {throw uiError("glossaryReadError", {path: resolved, error: errorForUi(error)});}
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw uiError("术语表须为不超过 4 MB 的 JSON 文件。");
        const version = `${stat.mtimeMs}:${stat.size}`;
        const cached = cache.get(resolved);
        if (cached?.version === version) return cached.data;
        const buffer = typeof this.fs.promises?.readFile === "function" ? await this.fs.promises.readFile(resolved, "utf8") : this.fs.readFileSync(resolved, "utf8");
        if (buffer.length > 4 * 1024 * 1024) throw uiError("术语表超过 4 MB。");
        let data;
        try {data = JSON.parse(String(buffer).replace(/^\uFEFF/, ""));}
        catch (error) {throw uiError("glossaryJsonError", {error: errorForUi(error)});}
        if (!data || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > 20000) {
            throw uiError("术语表须包含 version: 1 和 entries 数组（最多 20000 条）。");
        }
        const entries = data.entries.map((entry, index) => {
            if (!entry || typeof entry.en !== "string" || typeof entry.zh !== "string" ||
                !entry.en.trim() || !entry.zh.trim() || entry.en.length > 200 || entry.zh.length > 200 ||
                (entry.aliases !== undefined && (!Array.isArray(entry.aliases) || entry.aliases.length > 30 ||
                    entry.aliases.some(alias => typeof alias !== "string" || !alias.trim() || alias.length > 100)))) {
                throw uiError("glossaryEntryError", {index: index + 1});
            }
            const value = {en: entry.en.trim(), zh: entry.zh.trim()};
            for (const key of ["game", "category", "character", "note"]) {
                if (typeof entry[key] === "string") value[key] = entry[key].slice(0, 240);
            }
            if (entry.aliases?.length) value.aliases = entry.aliases.map(alias => alias.trim());
            const keys = [value.en, value.zh, ...(value.aliases || [])].map(normalizeTerm);
            const patterns = keys.map(termPattern);
            return {value, keys, patterns};
        });
        // Index only complete single-word character names, not arbitrary skills/aliases.
        const informal = new Map();
        for (const entry of entries) {
            const name = normalizeTerm(entry.value.en);
            if (entry.value.category !== "character" || !/^[a-z]{4,}$/.test(name)) continue;
            const add = (token, reason) => {
                if (!informal.has(token)) informal.set(token, []);
                informal.get(token).push({entry, reason});
            };
            add(name + "s", "possible omitted possessive apostrophe");
            for (let size = 3; name.length >= 6 && size <= Math.min(12, name.length - 2); size++) {
                const prefix = name.slice(0, size);
                if (!COMMON_PREFIXES.has(prefix)) add(prefix, "possible shortened character name");
            }
        }
        const result = {informal, name: String(data.name || this.path.basename(resolved)).slice(0, 120), version, entries};
        if (cache.size >= 16) cache.delete(cache.keys().next().value);
        cache.set(resolved, {version, data: result});
        return result;
    }

    async select(filePath, text, context, onUnavailable) {
        let data;
        try {data = await this.load(filePath);}
        catch (error) {
            if (!onUnavailable || !this.isRecommended(filePath)) throw error;
            onUnavailable(filePath);
            return null;
        }
        const prose = glossaryProse(text);
        const source = normalizeTerm(prose);
        // Bound each reference independently so a long quote cannot hide the newest message.
        const references = [...(context?.reply ? [context.reply] : []), ...[...(context?.before || [])].reverse().slice(0, 6), ...(context?.after || []).slice(0, 2)];
        const nearby = normalizeTerm(references.map(item => referenceExcerpt(glossaryProse(item.text || ""), 1000)).join("\n"));
        const matchesText = (entry, value) => entry.patterns.some((pattern, index) => matchesNormalizedTerm(entry.keys[index], value, pattern));
        const matches = data.entries.map(entry => ({entry, score: matchesText(entry, source) ? 2 :
            matchesText(entry, nearby) ? 1 : 0}))
            .filter(item => item.score).sort((a, b) => b.score - a.score || b.entry.value.en.length - a.entry.value.en.length);
        const compact = prepareGlossary(text, context, {entries: matches.map(item => item.entry.value),
            priorities: matches.map(item => item.score === 2 ? "direct" : "nearby")}, false);
        const selected = [], priorities = [];
        let length = 0;
        for (let index = 0; index < compact.entries.length; index++) {
            const value = compact.entries[index];
            const size = JSON.stringify(value).length;
            if (selected.length >= 60) break;
            if (length + size > 12000) continue;
            selected.push(value); priorities.push(compact.priorities[index]); length += size;
        }
        // Target only: fuzzy expansion of surrounding messages would create unrelated candidates.
        // A name in a candidate reference may later be cropped. Only direct
        // matches can suppress a target abbreviation before budgeting.
        const direct = matches.filter(item => item.score === 2);
        const exactNames = new Set(direct.map(item => normalizeTerm(item.entry.value.en)));
        const possibleNames = new Set();
        let possibleSize = 0;
        for (const [token, plausibleName] of nameTokens(prose, data.informal)) {
            // An exact glossary spelling takes precedence over guesses for that spelling.
            if (direct.some(item => item.entry.keys.includes(token))) continue;
            const candidates = data.informal.get(token) || [];
            if (new Set(candidates.map(item => item.entry.value.en)).size > 3) continue;
            for (const {entry, reason} of candidates) {
                const name = normalizeTerm(entry.value.en);
                if (!plausibleName && token !== name + "s") continue;
                const identity = JSON.stringify([name, entry.value.zh, entry.value.game]);
                if (exactNames.has(name) || possibleNames.has(identity)) continue;
                const {en, zh, game, category} = entry.value;
                const value = {en, zh, game, category, possibleMatch: {text: token, reason}};
                const size = JSON.stringify(value).length;
                if (possibleNames.size >= 6 || selected.length >= 60 || possibleSize + size > 1800 || length + size > 12000) continue;
                selected.push(value); priorities.push("possible"); possibleNames.add(identity);
                possibleSize += size; length += size;
            }
        }
        return {name: data.name, version: data.version, entries: selected, priorities};
    }
}

module.exports = {GlossaryStore};
