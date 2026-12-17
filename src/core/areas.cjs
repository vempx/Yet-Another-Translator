"use strict";
const {uiError} = require("../ui/i18n.cjs");

function validAreaId(id) {
    return /^\d{1,22}$/.test(String(id ?? ""));
}

function areaRecord(id, value) {
    return {
        name: String(value.name || id).slice(0, 240),
        autoTranslate: value.autoTranslate === true,
        // null means no local override. An explicit false blocks parent lookup.
        glossaryEnabled: value.glossaryEnabled == null ? null : value.glossaryEnabled === true,
        // Keep explicit inheritance intent while waiting for a disabled parent.
        // Auto-only threads have no such intent and can still enable a local file.
        ...(value.glossaryEnabled !== true && value.resumeInheritance === true ? {resumeInheritance: true} : {}),
        glossaryPath: String(value.glossaryPath || "").trim()
    };
}

function normalizeAreas(input, recover) {
    const areas = {};
    const read = (key, convert) => {
        if (!Object.hasOwn(input, key)) return;
        const records = input[key];
        if (!records || typeof records !== "object" || Array.isArray(records)) {
            if (recover) return recover();
            throw uiError("自定义版区配置无效。");
        }
        for (const [id, item] of Object.entries(records)) {
            if (!validAreaId(id) || !item || typeof item !== "object" || Array.isArray(item)) {
                if (recover) {recover(); continue;}
                throw uiError("自定义版区 ID 或配置无效。");
            }
            areas[id] = areaRecord(id, {...areas[id], ...convert(item, areas[id])});
        }
    };
    read("autoTranslateAreas", item => ({name: item.name, autoTranslate: item.enabled}));
    read("customAreas", (item, previous) => ({
        name: item.name || previous?.name, glossaryEnabled: item.enabled === true, glossaryPath: item.glossaryPath
    }));
    read("areas", item => item);
    return areas;
}

function resolveGlossary(areas, ids) {
    for (const id of ids) {
        const binding = areas?.[id];
        if (binding?.glossaryEnabled != null) return binding.glossaryEnabled ? {id, ...binding} : null;
    }
    return null;
}

// Only enabled paths affect the request. Auto-only changes keep translated history.
function changedGlossaries(previous, next) {
    const signature = area => area?.glossaryEnabled == null ? null : area.glossaryEnabled ? area.glossaryPath : false;
    const ids = new Set([...Object.keys(previous), ...Object.keys(next)]);
    return [...ids].filter(id => signature(previous[id]) !== signature(next[id]));
}

// Merge individual fields against the latest saved state, including menu edits made
// while the settings dialog was open. A null edit explicitly removes a record.
function mergeAreaEdits(saved, edits, create) {
    const result = {...saved};
    for (const [id, patch] of edits) {
        if (patch === null) delete result[id];
        else result[id] = {...(result[id] || create(id)), ...patch};
    }
    return result;
}

module.exports = {validAreaId, areaRecord, normalizeAreas, resolveGlossary, changedGlossaries, mergeAreaEdits};
