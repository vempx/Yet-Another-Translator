"use strict";
const {areaRecord, resolveGlossary, validAreaId} = require("../core/areas.cjs");
const {LANGUAGES} = require("../core/languages.cjs");
const {validateSettings} = require("../core/settings.cjs");
const {outgoingSendMode} = require("../translation/outgoing.cjs");
const {t, uiError} = require("../ui/i18n.cjs");

function setAutomaticTargetLanguage(plugin, language, channelId = plugin.currentChannelId()) {
    if (!plugin.active || !LANGUAGES.some(([value]) => value === language)) return;
    if (language === plugin.settings.targetLanguage) {
        if (validAreaId(channelId) && !plugin.isAreaAutoEnabled(channelId)) return plugin.setAutoTranslation(true, channelId);
        return plugin.settings;
    }
    const areas = {...plugin.settings.areas};
    if (validAreaId(channelId)) areas[channelId] = {...areaDefaults(plugin, channelId), ...areas[channelId], autoTranslate: true};
    const settings = validateSettings({...plugin.settings, targetLanguage: language, areas});
    plugin.commitTranslationSettings(settings, {restartTranslations: true});
}

function setDefaultTargetLanguage(plugin, language) {
    if (!LANGUAGES.some(([value]) => value === language)) throw uiError("目标语言须为 1–80 个字符。");
    if (language === plugin.settings.targetLanguage) return plugin.settings;
    // Persist this one field from saved settings, independently of other unsaved inputs.
    const settings = validateSettings({...plugin.settings, targetLanguage: language});
    return plugin.commitTranslationSettings(settings, {restartTranslations: true});
}

function setOutgoingTranslation(plugin, enabled, language = plugin.settings.outgoingLanguage) {
    plugin.saveSettings({...plugin.settings, outgoingTranslate: enabled === true, outgoingLanguage: language});
}

function cycleOutgoingSendMode(plugin) {
    const mode = outgoingSendMode(plugin.settings);
    plugin.saveSettings({...plugin.settings, outgoingTranslate: mode !== "bilingual", outgoingIncludeOriginal: mode === "translated"});
}

function setOutgoingIncludeOriginal(plugin, enabled) {
    plugin.saveSettings({...plugin.settings, outgoingIncludeOriginal: enabled === true});
}

function defaultGlossaryPath(plugin, name) {
    if (/wuthering\s*waves|鸣潮|鳴潮|wuwa/i.test(name)) return plugin.glossaryStore.defaultPath("wuthering-waves.json");
    if (/arknights|endfield|明日方舟|终末地|終末地|ak\s*\+/i.test(name)) return plugin.glossaryStore.defaultPath("arknights-endfield.json");
    if (/silver[\s_-]*palace|白银之城|白銀之城/i.test(name)) return plugin.glossaryStore.defaultPath("silver-palace.json");
    return "";
}

async function getGlossary(plugin, channelId, text, context) {
    const binding = plugin.areaBinding(channelId);
    if (!binding?.glossaryPath) return null;
    return plugin.glossaryStore.select(binding.glossaryPath, text, context,
        file => {if (plugin.active) warnMissingGlossary(plugin, channelId, file);});
}

function warnMissingGlossary(plugin, id, file) {
    if (plugin.areaBinding(id)?.glossaryPath !== file || plugin.glossaryStore.warned.has(file)) return;
    plugin.glossaryStore.warned.add(file);
    plugin.api?.UI?.showToast?.(t("glossaryUnavailable", {path: file}), {type: "warning"});
}

async function checkRecommendedGlossary(plugin, id, announce = false) {
    const file = plugin.areaBinding(id)?.glossaryPath;
    if (!plugin.glossaryStore.isRecommended(file)) return;
    const saved = plugin.settings.areas[id];
    try {await plugin.glossaryStore.load(file);}
    catch {
        if (plugin.settings.areas[id] === saved && (!announce || plugin.active)) warnMissingGlossary(plugin, id, file);
        return;
    }
    if (announce && plugin.active && plugin.settings.areas[id] === saved && plugin.areaBinding(id)?.glossaryPath === file) {
        plugin.api.UI.showToast(t("customAreaEnabled", {name: saved.name}), {type: "success"});
    }
}

function areaDefaults(plugin, id, label) {
    const name = label || plugin.areaName(id);
    return areaRecord(id, {name, glossaryPath: plugin.defaultGlossaryPath(name)});
}

function glossaryView(plugin, areas, id) {
    const area = areas[id];
    const parents = plugin.areaAncestry(id).slice(1);
    const parent = resolveGlossary(areas, parents);
    const inherits = area?.glossaryEnabled == null && !!parent;
    const waiting = area?.glossaryEnabled == null && area?.resumeInheritance === true && !parent;
    return {parent, inherits, waiting, hasParent: parents.length > 0,
        path: inherits ? parent.glossaryPath : area?.glossaryPath || ""};
}

function glossarySwitchPatch(plugin, areas, id, enabled, label) {
    const area = areas[id];
    const {parent, inherits} = glossaryView(plugin, areas, id);
    if (!enabled) return {glossaryEnabled: false, resumeInheritance: inherits};
    if (area?.resumeInheritance || (parent && !area?.glossaryPath)) {
        return {glossaryEnabled: null, resumeInheritance: true};
    }
    const patch = {glossaryEnabled: true, resumeInheritance: false};
    // Legacy automatic-only rows have no path yet. Never replace a saved
    // custom file or repopulate a deliberately cleared local binding.
    if (area?.glossaryEnabled == null && !area?.glossaryPath) {
        const suggested = plugin.defaultGlossaryPath(label || plugin.areaName(id));
        if (suggested) patch.glossaryPath = suggested;
    }
    return patch;
}

function updateAreaSettings(plugin, id, label, patch) {
    if (!validAreaId(id)) return;
    const previous = plugin.settings.areas[id] || areaDefaults(plugin, id, label);
    const record = {...previous, name: label || plugin.areaName(id), ...patch};
    return plugin.saveSettings({...plugin.settings, areas: {...plugin.settings.areas, [id]: record}});
}

function toggleGlossary(plugin, channel) {
    const id = String(channel.id);
    if (glossaryView(plugin, plugin.settings.areas, id).waiting) {
        return plugin.api.UI.showToast(t("areaAwaitingParent"), {type: "info"});
    }
    const enabled = !plugin.areaBinding(id);
    const patch = glossarySwitchPatch(plugin, plugin.settings.areas, id, enabled, channel.name);
    const saved = updateAreaSettings(plugin, id, channel.name, patch);
    if (saved && enabled) {
        const binding = plugin.areaBinding(id);
        if (!binding) return plugin.api.UI.showToast(t("areaAwaitingParent"), {type: "info"});
        if (!binding.glossaryPath) return plugin.api.UI.showToast(t("术语表请填写完整的本地绝对路径。"), {type: "warning"});
        if (plugin.glossaryStore.isRecommended(binding.glossaryPath)) return checkRecommendedGlossary(plugin, id, true);
    }
    if (saved) plugin.api.UI.showToast(t(enabled ? "customAreaEnabled" : "customAreaDisabled", {name: saved.areas[id].name}), {type: "success"});
}

module.exports = {setAutomaticTargetLanguage, setDefaultTargetLanguage, setOutgoingTranslation, cycleOutgoingSendMode, setOutgoingIncludeOriginal, defaultGlossaryPath, getGlossary, checkRecommendedGlossary, areaDefaults, glossaryView, glossarySwitchPatch, updateAreaSettings, toggleGlossary};
