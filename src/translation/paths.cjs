"use strict";

// UNC needs a host and a share. Exclude escaped dots, regular expression
// classes such as .\d+ and doubled escape examples such as \\n\\t.
const SOURCE_ROOT = /(?<![\w.\\/$])(?:[a-z]:\\|%[\w(). -]+%\\|\.{1,2}\\(?![dswb][+*?{])|\\\\(?=[^\s\\`"<>|?*]+\\[^\s\\`"<>|?*]))(?=[^\s\\`"<>|?*])/i;

function hasWindowsPath(text) {
    return text.includes("\\") && SOURCE_ROOT.test(text);
}

function originalPaths(text) {
    const paths = [];
    const roots = new RegExp(SOURCE_ROOT, "gi");
    let match;
    while ((match = roots.exec(text))) {
        const quote = text[match.index - 1];
        const quoted = quote === "`" || quote === '"';
        const tail = text.slice(roots.lastIndex);
        const rest = quoted ? /^[^`"\r\n<>|?*]+/.exec(tail) : /^[^\s`"<>|?*,;，。；]+/.exec(tail);
        if (!rest) continue;
        let end = roots.lastIndex + rest[0].length;
        if (!quoted) {
            // Accept spaces inside successive directory names, without
            // registering an incomplete prefix as an alternative path.
            while (text[end] === " " && text[end - 1] !== "\\") {
                const extra = /^ [^\\`"\r\n<>|?*:%]+(?<![\s.])\\[^\s`"<>|?*,;，。；]+/.exec(text.slice(end));
                if (!extra) break;
                end += extra[0].length;
            }
            while (end > roots.lastIndex && ".)]}".includes(text[end - 1])) end--;
        }
        if (end === roots.lastIndex) continue;
        paths.push({start: match.index, value: text.slice(match.index, end), lineEnd: text[end] === "\n" || text[end] === "\r"});
        roots.lastIndex = end;
    }
    // In mixed malformed JSON, a correctly encoded root-relative path can
    // look like an under-escaped UNC path. Reserve its original position.
    const relative = new Set(paths.filter(p => p.value.startsWith("\\\\")).map(p => p.value.slice(1)));
    if (relative.size) {
        for (const m of text.matchAll(/(?<![\w.\\/$])\\(?!\\)[^\s`"<>|?*,;，。；]+/g)) {
            if (relative.has(m[0])) paths.push({start: m.index, value: m[0], literal: JSON.stringify(m[0]).slice(1, -1)});
        }
        paths.sort((a, b) => a.start - b.start);
    }
    return paths;
}

// Preserve valid JSON whenever it already contains each original copy.
// Use a moving cursor so a repeated path cannot reuse the same occurrence.
function containsCopies(translation, paths) {
    let offset = 0;
    for (const {value} of paths) {
        const start = translation.indexOf(value, offset);
        if (start < 0) return false;
        offset = start + value.length;
    }
    return true;
}

function pathBoundary(raw, start, end, lineEnd) {
    if (raw[start - 1] === "`") return raw[end] === "`";
    if (raw.startsWith('\\"', start - 2)) return raw.startsWith('\\"', end);
    if (lineEnd && /^\\[rn]/.test(raw.slice(end))) return true;
    return /^(?:[\s`",.;:!?，。；：！？)\]}]|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Hangul}|\\"|\\[nrt](?=\W|[a-zA-Z]:\\))/u.test(raw.slice(end));
}

// Match one entire original path, permitting raw or JSON-escaped separators
// independently. The leading UNC pair is one unit, never two starting points.
function copiedEnd(raw, start, {value, lineEnd}) {
    let i = start;
    let damaged = false;
    const unc = value.startsWith("\\\\");
    if (unc) i += raw.startsWith("\\\\\\\\", start) ? 4 : 2;
    for (let j = unc ? 2 : 0; j < value.length; j++) {
        if (raw[i++] !== value[j]) return {damaged};
        if (value[j] !== "\\") continue;
        if (raw[i] !== "\\") {
            // A prefix decoded into a control character is unsafe to cache
            // if the rest of this path no longer matches the original.
            if (/[bfnrt]/.test(raw[i]) && raw[i] === value[j + 1] && raw[i + 1] === value[j + 2]) damaged = true;
            continue;
        }
        if (j === value.length - 1 && lineEnd && /[rn]/.test(raw[i + 1])) continue;
        i++;
    }
    return pathBoundary(raw, start, i, lineEnd) ? {end: i} : {damaged};
}

function parseTranslationJSON(json, source) {
    if (!json.startsWith("{") || !json.includes("\\") || !hasWindowsPath(source)) return JSON.parse(json);
    let data;
    try {data = JSON.parse(json);} catch { /* Check literal copies below. */ }
    if (data && typeof data.translation !== "string") return data;
    const paths = originalPaths(source);
    if (!paths.length || (typeof data?.translation === "string" && containsCopies(data.translation, paths))) return data;

    // Only the translation field is repairable. Stop at its closing quote,
    // including when a final raw path separator appeared to escape that quote.
    const header = /[,{]\s*"translation"\s*:\s*"/.exec(json);
    if (!header) return data;
    let i = header.index + header[0].length;
    let index = 0, boundary = true, offset = 0, result = "";
    while (i < json.length && json[i] !== '"' && index < paths.length) {
        const path = paths[index];
        if (boundary && path.literal && json.startsWith(path.literal, i)) {
            i += path.literal.length;
            index++;
            boundary = false;
            continue;
        }
        if (boundary && !path.literal && json.startsWith(path.value.slice(0, 2), i)) {
            const {end, damaged} = copiedEnd(json, i, path);
            if (damaged) return null;
            if (end) {
                const escaped = JSON.stringify(path.value).slice(1, -1);
                if (json.slice(i, end) !== escaped) {
                    result += json.slice(offset, i) + escaped;
                    offset = end;
                }
                index++;
                i = end;
                boundary = false;
                continue;
            }
        }
        if (json[i] === "\\") {
            boundary = /[nrt"]/.test(json[i + 1]);
            i += json[i + 1] === "u" ? 6 : 2;
        } else {
            boundary = !/[\w.\\/$]/.test(json[i++]);
        }
    }
    if (!offset) return data;
    const repaired = JSON.parse(result + json.slice(offset));
    if (typeof repaired.translation !== "string" || !containsCopies(repaired.translation, paths)) return null;
    return repaired;
}

module.exports = {hasWindowsPath, parseTranslationJSON};
