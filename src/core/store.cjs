"use strict";
const {areaRecord, normalizeAreas, validAreaId} = require("./areas.cjs");
const {LEGACY_NAME} = require("./metadata.cjs");
const {DEFAULTS, rememberProviderSettings, validateSettings} = require("./settings.cjs");
const {errorForUi} = require("../ui/i18n.cjs");

class SettingsStore {
    constructor() {
        this.value = {...DEFAULTS};
        this.listeners = new Set();
    }

    subscribe(callback) {
        this.listeners.add(callback);
        return () => this.listeners.delete(callback);
    }

    // A broken provider must not prevent turning off an active channel. Patch
    // just those switches in the original format until the user repairs it.
    disabledSnapshot(ids) {
        const stored = {...this.unrepaired};
        for (const id of ids) {
            if (stored.areas?.[id]) stored.areas = {...stored.areas, [id]: {...stored.areas[id], autoTranslate: false}};
            if (stored.autoTranslateAreas?.[id]) {
                stored.autoTranslateAreas = {...stored.autoTranslateAreas, [id]: {...stored.autoTranslateAreas[id], enabled: false}};
            }
        }
        if (!stored.areas && !stored.autoTranslateAreas) stored.autoTranslate = false;
        return stored;
    }

    commit(data, value, disabledIds = null) {
        const snapshot = disabledIds ? this.disabledSnapshot(disabledIds) : null;
        // Failed writes must leave both the running translator and the panel unchanged.
        data.save("settings", snapshot || value);
        this.unrepaired = snapshot;
        this.value = value;
        for (const callback of this.listeners) callback(value);
        return value;
    }
}

function loadSettings(plugin) {
    let stored = plugin.api.Data.load("settings"), migrated = false;
    if (stored == null && typeof BdApi !== "undefined" && BdApi.Data?.load) {
        const legacy = BdApi.Data.load(LEGACY_NAME, "settings");
        if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {stored = legacy; migrated = true;}
    }
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) stored = {};
    const candidate = {...DEFAULTS, ...stored};
    plugin.settingsLoadWarning = false; plugin.settingsLoadError = null;
    const reset = key => {candidate[key] = DEFAULTS[key]; plugin.settingsLoadWarning = true;};
    for (const [key, min, max] of [["timeoutSeconds", 5, 600], ["maxTokens", 128, candidate.providerMode === "deepseek" ? 393216 : 8192],
        ["contextTokens", 2048, candidate.providerMode === "deepseek" ? 1048576 : 262144]]) {
        const value = Number(candidate[key]);
        if (!Number.isInteger(value) || value < min || value > max) reset(key); else candidate[key] = value;
    }
    if (candidate.contextTokens <= candidate.maxTokens + 512) {reset("maxTokens"); reset("contextTokens");}
    for (const key of ["targetLanguage", "outgoingLanguage"]) {
        if (typeof candidate[key] !== "string" || !candidate[key].trim() || candidate[key].trim().length > 80) reset(key);
    }
    if (!["low", "high", "max"].includes(candidate.deepseekReasoningEffort)) reset("deepseekReasoningEffort");
    candidate.areas = normalizeAreas(stored, () => {plugin.settingsLoadWarning = true;});
    delete candidate.autoTranslateAreas;
    delete candidate.customAreas;
    if (stored.autoTranslate === true && !stored.autoTranslateAreas && !stored.areas) {
        const id = plugin.currentChannelId();
        if (validAreaId(id)) {
            candidate.areas[id] = areaRecord(id, {name: plugin.areaName(id), ...candidate.areas[id], autoTranslate: true});
            migrated = true;
        }
    }
    candidate.autoTranslate = false;
    try {plugin.settings = rememberProviderSettings(validateSettings(candidate));}
    catch (error) {
        plugin.settings = rememberProviderSettings(candidate);
        plugin.settingsLoadError = errorForUi(error);
    }
    plugin.settingsStore.unrepaired = plugin.settingsLoadWarning || plugin.settingsLoadError ? stored : null;
    // Ordinary dual-map configurations are upgraded in memory until the next save.
    if (migrated && !plugin.settingsLoadWarning && !plugin.settingsLoadError) {
        plugin.settingsStore.commit(plugin.api.Data, plugin.settings);
    }
}

module.exports = {SettingsStore, loadSettings};
