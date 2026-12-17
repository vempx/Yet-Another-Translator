"use strict";
const {changedGlossaries, resolveGlossary} = require("../core/areas.cjs");
const {rememberProviderSettings, validateSettings} = require("../core/settings.cjs");

const SHARED_REQUEST_FIELDS = [
    "providerMode", "baseUrl", "apiKey", "model", "maxTokens", "contextTokens",
    "deepseekThinking", "deepseekReasoningEffort", "glossaryEconomy"
];
const OUTGOING_FIELDS = ["outgoingTranslate", "outgoingLanguage", "outgoingIncludeOriginal"];

function commitTranslationSettings(plugin, settings, {restartTranslations = false, cancelRequests = false, disabledIds = null} = {}) {
    const previous = plugin.settings;
    const changedAreas = changedGlossaries(previous.areas || {}, settings.areas);
    const outgoingChanged = OUTGOING_FIELDS.some(key => settings[key] !== previous[key]);
    const affected = channelId => {
        const ids = plugin.areaAncestry(channelId);
        if (!ids.some(id => changedAreas.includes(id))) return false;
        return resolveGlossary(previous.areas, ids)?.glossaryPath !== resolveGlossary(settings.areas, ids)?.glossaryPath;
    };
    plugin.settingsStore.commit(plugin.api.Data, settings, disabledIds);
    if (!disabledIds) {
        plugin.settingsLoadWarning = false;
        plugin.settingsLoadError = null;
    }

    // The store is keyed by file and revalidates mtime/size on each load.
    // A binding change invalidates affected translations, not other files'
    // in-flight reads or their unavailable-file warning state.
    if (restartTranslations) plugin.imageTranslator?.clear();
    else if (changedAreas.length) plugin.imageTranslator?.invalidateGlossaries?.(affected);
    if (cancelRequests) plugin.client.cancelAll();
    else if (restartTranslations) {
        // An incoming reset invalidates message overrides, not validated drafts.
        for (const [key, result] of plugin.client.cache) {
            if (!result?.outgoing) plugin.client.cache.delete(key);
        }
    }
    if (cancelRequests || outgoingChanged) plugin.outgoingTranslator?.cancel();
    else if (changedAreas.length) plugin.outgoingTranslator?.cancel(affected);

    // All entry points use this same saved snapshot. Invalidating before scan
    // prevents an old glossary from being used for the first new request.
    try {plugin.scanAreaTags();}
    catch (error) {console.warn("YetAnotherTranslator sidebar refresh failed", error);}
    if (restartTranslations) plugin.restartAutoTranslation();
    else if (plugin.autoTranslator) {
        const auto = plugin.autoTranslator;
        // Per-area activation is resolved live through isAutoTranslationEnabled.
        // Keep the queue's own manual/standalone activation state intact.
        if (auto.settings) {
            for (const key of ["areas", "autoTranslateShowOriginal", "skipOwnMessages", "timeoutSeconds"]) {
                auto.settings[key] = settings[key];
            }
        }
        if (changedAreas.length) auto.invalidateGlossaries?.(affected);
        auto.syncAutoTranslation?.();
    }
    plugin.outgoingTranslator?.scan?.();
    return settings;
}

function saveSettings(plugin, input, {resetTargets = false} = {}) {
    const previous = plugin.settings;
    if (plugin.settingsStore.unrepaired && !resetTargets && input.areas &&
        Object.keys(input).every(key => key === "areas" || input[key] === previous[key])) {
        const ids = Object.keys(input.areas).filter(id => input.areas[id] !== previous.areas[id]);
        const onlyOff = ids.length && Object.keys(input.areas).length === Object.keys(previous.areas).length &&
            ids.every(id => previous.areas[id]?.autoTranslate && input.areas[id]?.autoTranslate === false &&
                Object.keys(input.areas[id]).every(key => key === "name" || key === "autoTranslate" || input.areas[id][key] === previous.areas[id][key]));
        if (onlyOff) {
            const areas = {...previous.areas};
            for (const id of ids) areas[id] = {...areas[id], autoTranslate: false};
            return commitTranslationSettings(plugin, {...previous, areas}, {disabledIds: ids});
        }
    }
    const value = rememberProviderSettings(validateSettings(input));
    const changed = SHARED_REQUEST_FIELDS.some(key => value[key] !== previous[key]);
    const restartTranslations = changed || resetTargets || value.targetLanguage !== previous.targetLanguage;
    return commitTranslationSettings(plugin, value, {restartTranslations, cancelRequests: changed});
}

module.exports = {commitTranslationSettings, saveSettings};
