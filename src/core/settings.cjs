"use strict";
const {normalizeAreas} = require("./areas.cjs");
const {uiError, uiMessage} = require("../ui/i18n.cjs");

const DEFAULTS = Object.freeze({
    providerMode: "local",
    skipOwnMessages: true,
    providerProfiles: Object.freeze({}),
    deepseekThinking: false,
    deepseekReasoningEffort: "high",
    glossaryEconomy: false,
    debugEnabled: false,
    debugLogPath: "",
    baseUrl: "http://127.0.0.1:8080/v1",
    model: "",
    apiKey: "",
    targetLanguage: "简体中文",
    timeoutSeconds: 120,
    maxTokens: 2048,
    contextTokens: 8192,
    autoTranslate: false,
    autoTranslateShowOriginal: false,
    areas: Object.freeze({}),
    outgoingTranslate: false,
    outgoingIncludeOriginal: false,
    outgoingLanguage: "English"
});

function validateSettings(input) {
    const settings = {...DEFAULTS, ...input};
    if (!["local", "online", "deepseek"].includes(settings.providerMode)) throw uiError("providerInvalid");
    settings.deepseekThinking = settings.deepseekThinking === true;
    settings.glossaryEconomy = settings.glossaryEconomy === true;
    settings.debugEnabled = settings.debugEnabled === true;
    settings.debugLogPath = String(settings.debugLogPath || "").trim();
    if (settings.debugEnabled) {
        let valid = false;
        try {const path = require("path"); valid = path.isAbsolute(settings.debugLogPath) && path.extname(settings.debugLogPath).toLowerCase() === ".log";}
        catch {}
        if (!valid) throw uiError("debugPathInvalid");
    }
    if (!["low", "high", "max"].includes(settings.deepseekReasoningEffort)) throw uiError("deepseekEffortInvalid");
    settings.skipOwnMessages = settings.skipOwnMessages !== false;
    settings.autoTranslate = settings.autoTranslate === true;
    settings.autoTranslateShowOriginal = settings.autoTranslateShowOriginal === true;
    settings.areas = normalizeAreas(input || {});
    delete settings.customAreas;
    delete settings.autoTranslateAreas;
    settings.outgoingTranslate = settings.outgoingTranslate === true;
    settings.outgoingIncludeOriginal = settings.outgoingIncludeOriginal === true;
    settings.outgoingLanguage = String(settings.outgoingLanguage).trim();
    if (!settings.outgoingLanguage || settings.outgoingLanguage.length > 80) throw uiError("发送目标语言须为 1–80 个字符。");
    let url;
    try { url = new URL(String(settings.baseUrl).trim()); }
    catch { throw uiError("服务地址格式无效，例如 http://127.0.0.1:8080/v1"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw uiError("请填写不含账号、查询参数或片段的 HTTP 服务地址。");
    }
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (settings.providerMode === "local" && !loopback) {
        throw uiError("当前版本仅连接本机：请使用 127.0.0.1、localhost 或 [::1]。");
    }
    const basePath = url.pathname.replace(/\/+$/, "");
    if (settings.providerMode === "local") {
        if (!["", "/v1", "/v1/chat/completions"].includes(basePath)) throw uiError("请填写服务根地址、/v1 地址或完整的 /v1/chat/completions 地址。");
        url.pathname = "/v1";
    } else {
        if (!loopback && url.protocol !== "https:") throw uiError("httpsRequired");
        url.pathname = basePath.endsWith("/chat/completions") ? basePath.slice(0, -"/chat/completions".length) : basePath;
    }
    settings.baseUrl = url.toString().replace(/\/$/, "");
    settings.model = String(settings.model).trim();
    if (settings.providerMode === "deepseek" && !settings.model) settings.model = "deepseek-flash";
    settings.apiKey = String(settings.apiKey).trim();
    settings.targetLanguage = String(settings.targetLanguage).trim();
    if (!settings.targetLanguage || settings.targetLanguage.length > 80) throw uiError("目标语言须为 1–80 个字符。");
    for (const [key, min, max, label] of [
        ["timeoutSeconds", 5, 600, uiMessage("超时秒数")], ["maxTokens", 128, settings.providerMode === "deepseek" ? 393216 : 8192, uiMessage("最大输出 token 数")],
        ["contextTokens", 2048, settings.providerMode === "deepseek" ? 1048576 : 262144, uiMessage("模型上下文 token 容量")]
    ]) {
        settings[key] = Number(settings[key]);
        if (!Number.isInteger(settings[key]) || settings[key] < min || settings[key] > max) {
            throw uiError("validationRange", {label, min, max});
        }
    }
    if (settings.contextTokens <= settings.maxTokens + 512) throw uiError("上下文容量须比最大输出 token 数至少多 512，请按服务器每个槽位的实际容量设置。");
    return settings;
}

const PROVIDER_FIELDS = Object.freeze(["baseUrl", "model", "apiKey", "timeoutSeconds", "maxTokens", "contextTokens", "deepseekThinking", "deepseekReasoningEffort"]);
function providerProfile(input) {
    return Object.fromEntries(PROVIDER_FIELDS.filter(key => Object.hasOwn(input || {}, key) && ["string", "number", "boolean"].includes(typeof input[key])).map(key => [key, input[key]]));
}
function rememberProviderSettings(input) {
    const profiles = {};
    for (const mode of ["local", "online", "deepseek"]) {
        const profile = input.providerProfiles?.[mode];
        if (profile && typeof profile === "object" && !Array.isArray(profile)) profiles[mode] = providerProfile(profile);
    }
    if (["local", "online", "deepseek"].includes(input.providerMode)) profiles[input.providerMode] = providerProfile(input);
    return {...input, providerProfiles: profiles};
}
function switchProviderSettings(input, mode) {
    if (!["local", "online", "deepseek"].includes(mode)) throw uiError("providerInvalid");
    const remembered = rememberProviderSettings(input);
    const defaults = {...providerProfile(DEFAULTS), baseUrl: mode === "deepseek" ? "https://api.deepseek.com" : mode === "online" ? "" : DEFAULTS.baseUrl,
        model: mode === "deepseek" ? "deepseek-flash" : ""};
    return {...remembered, ...defaults, ...remembered.providerProfiles[mode], providerMode: mode};
}

module.exports = {PROVIDER_FIELDS, DEFAULTS, validateSettings, rememberProviderSettings, switchProviderSettings};
