"use strict";
const {LANGUAGES} = require("../core/languages.cjs");
const {UI_MESSAGES} = require("../data.cjs");

const ZH_TEMPLATES = {
    areaManagement: "版面管理与术语表",
    areaManagementHelp: "开启自动翻译后，版面会列在这里。关闭自动翻译会保留术语表，移除版面配置会同时关闭自动翻译并清除绑定。修改后请点“保存并关闭”。",
    areaInherited: "正在使用上级版面 {name} 的术语表。",
    areaAwaitingParent: "当前没有可继承的术语表。上级版面启用后将自动继承。",
    glossaryUnavailable: "推荐术语表无法读取，已继续普通翻译。请检查文件 {path}。",
    areaInherit: "恢复继承",
    areaGlossaryOn: "启用此版面术语表",
    areaGlossaryOff: "停用此版面术语表",
    autoTranslateShowOriginal: "自动翻译时显示原文",
    autoTranslateShowOriginalHelp: "默认关闭，仅显示译文。开启后保留原文，并在下方显示译文；保存后生效，无需重新翻译。",
    messageToggleTranslation: "切换原文/译文",
    outgoingReferencesChanged: "译文新增了原文没有的提及或链接，已保留草稿，请检查后重试。",
    settingsRecovered: "已在内存中修复无效的非敏感设置。请检查后保存；服务地址、密钥和原配置文件未被自动覆盖。",
    imageTranslate: "翻译概括图片内文字", imageLoading: "正在识别并翻译图片…", imageNoText: "图片中未识别到可读文字。",
    imageProviderUnsupported: "图片翻译支持本地 llama-server 和 DeepSeek，请先选择对应服务。",
    imageDeepseekModel: "DeepSeek 图片翻译需要 deepseek-flash，请在模型服务中选择此模型。",
    deepseekVisionHelp: "图片翻译需使用 deepseek-flash。右键处理图片时会将图片和参考上下文发送至当前 DeepSeek 服务，可能产生费用并消耗较多 token。",
    imageInvalid: "无法读取此图片；请使用消息中的 Discord 图片附件或图片预览。",
    imageTooLarge: "图片超过 8 MB 或尺寸过大，请裁剪后重试。", imageFormat: "图片格式不受支持，请使用 PNG、JPEG、GIF 或 WebP。",
    imageModelError: "请确认所选模型支持图片输入、图片清晰且输出额度充足。",
    imageCancelled: "图片翻译已取消，可从图片右键菜单重试。", imageEmpty: "图片识别或翻译返回的格式无效、内容过长或输出不完整，请重试。",

    debugEnabled: "开启 Debug 日志", debugLogPath: "Debug 日志文件路径（.log）",
    debugHelp: "默认关闭。日志包含聊天原文、引用／上下文和完整提示词，请妥善保管；不记录 API Key 或思考正文。填写绝对 .log 文件路径，保存并关闭后生效。每份约 10 MB，保留 3 份轮转备份。",
    debugPathInvalid: "Debug 日志路径须为本地绝对 .log 文件路径。", debugWriteFailed: "Debug 日志写入失败（{code}），翻译仍继续；请检查日志路径和写入权限。",
    areaAutoLabel: "自动翻译此版面", areaAutoOn: "开启此版面自动翻译", areaAutoOff: "关闭此版面自动翻译",
    settingsMessages: "消息翻译", settingsOutgoing: "发送前翻译", settingsModel: "模型服务", settingsDiagnostics: "调试与工具", settingsAdvanced: "高级参数",
    skipOwnMessages: "自动翻译时跳过自己的消息", skipOwnMessagesHelp: "默认开启。自己的原文仍用于其他消息的上下文；手动翻译不受影响。",
    areaAutoTag: "此版面已开启自动翻译", areaAutoHelp: "按版面 ID 独立保存，频道与帖子各自设置。也可右键侧栏版面或版面内消息切换；右键切换立即保存，设置页修改在保存并关闭后生效。",
    glossaryEconomy: "术语节省用量",
    glossaryEconomyHelp: "默认关闭。开启后，短消息没有回复或明显指代时省略仅附近命中的术语；其它附近术语使用更小参考额度。合并重复条目，只保留命中别名，备注最多 96 字符，保留游戏、类别及角色消歧信息。可能减少辅助信息；修改后需保存并关闭。",
    connectionIncomplete: "接口已响应，但未在本次 {budget} token 测试上限内完成有效输出。如开启了思考，请降低思考强度或关闭思考后手动重试；提高翻译输出额度不会突破测试的固定上限。",
    translationUsage: "翻译用量：",
    testUsageCounts: "连接测试：生成请求 {requests}，模型列表检查 {modelChecks}，取消 {cancelled}，失败 {failures}。",
    testUsageActual: "服务返回的测试用量：输入 {promptTokens} tokens，输出 {completionTokens} tokens；{missing} 次测试生成请求未返回用量。",
    testUsageUnavailable: "测试实际 token 用量不可用：未收到服务返回的测试 usage（取消的请求也可能已消耗 tokens）。",
    testUsageEmpty: "尚无连接测试生成请求。",
    deepseekProvider: "DeepSeek", deepseekThinking: "开启思考模式", deepseekEffort: "思考强度",
    effortLow: "低", effortHigh: "高", effortMax: "最大",
    deepseekHelp: "思考模式默认关闭。开启后使用所选强度，输出 token 额度同时包含思考与译文；思考内容不会显示或发送。测试连接使用当前思考配置，思考开启时最多生成 2048 tokens。",
    deepseekModelHelp: "填写 DeepSeek 模型 ID，例如 deepseek-flash 或 deepseek-v4-pro；留空默认使用 deepseek-flash。",
    deepseekEffortInvalid: "DeepSeek 思考强度须为 low、high 或 max。",
    outgoingOriginalMode: "发送原文", outgoingTranslatedMode: "发送译文",
    outgoingBilingualMode: "发送原文及译文", outgoingSwitchBusy: "正在翻译，完成后发送",
    saveAndClose: "保存并关闭", settingsChangesHelp: "此页修改在点击“保存并关闭”后生效；点击“取消”或直接关闭窗口会丢弃修改。",
    providerMode: "模型服务类型", localProvider: "本地模型", onlineProvider: "在线模型（兼容 Chat Completions）",
    serviceAddress: "模型服务 API 地址",
    serviceHelp: "本地支持根地址或 /v1；在线填写服务商的 HTTPS API 基础地址，也可填写完整 /chat/completions 地址。保存并关闭后生效。",
    modelHelp: "填写服务商提供的模型 ID；留空时通过 /models 获取模型。在线模式已填写模型时，测试连接会发送一条简短测试消息。",
    transmissionNotice: "原文和选中的上下文会发送到配置的模型服务；在线服务可能产生费用。请按服务商要求填写 API Key。",
    httpsRequired: "在线模型的远程 API 地址必须使用 HTTPS。",
    providerInvalid: "模型服务类型无效。", invalidResponse: "服务未返回有效 JSON，请检查 API 地址和接口兼容性。",
    serverHint: "请检查模型服务状态、配额及接口兼容性。", connectionFailed: "无法连接模型服务，请检查地址、端口和网络。",
    onlineConnectionSuccess: "连接成功：模型 {model}。简短测试请求已完成。",
    openTranslator: "打开翻译器", manualTranslator: "翻译器",
    onlineContextHelp: "按服务商模型的实际上下文容量填写，包含输入与预留输出。预算使用保守估算，过长时减少参考内容，不截断正文。",
    outgoingMarkdownBoundary: "原文或译文含未闭合的代码／剧透标记或跨段引用，请调整格式或关闭附带原文后重试。草稿已保留。",
    includeOriginal: "发送时附带原文",
    includeOriginalHelp: "开关立即保存。开启后发送原文、换行和译文，并在译文末尾用目标语言标注“AI翻译”；关闭时只发送译文。",
    outgoingTooLong: "发送内容超过 Discord 消息长度限制，请缩短原文或关闭附带原文后重试。",
    unsupportedAiLabel: "附带原文时，请从发送目标语言菜单中选择支持的语言。",
    defaultLanguageHelp: "选择后立即保存并应用，清除单条语言覆盖并重新翻译，无需点击底部保存。自动翻译开关保持原状态；发送翻译的目标语言独立。",
    applyDefaultLanguage: "应用默认语言并清除单条覆盖",
    unknownUser: "未知用户", unknownRole: "未知身份组", unknownChannel: "未知频道",
    pluginDescription: "使用大语言模型（LLM）翻译 Discord 消息，支持自动翻译、单条翻译和发送前翻译。",
    settingsHeading: "LLM 消息翻译",
    settingsIntro: "支持自动翻译、单条翻译和发送前翻译。自动翻译默认只显示译文，右键可查看原文；点击语言标签可切换单条译文语言，环形箭头切换默认自动翻译语言。输入框旁的纸飞机开关控制发送前翻译。翻译可参考版区主题、聊天上下文、回复原文和自定义术语表。",
    validationRange: "{label}须为 {min}–{max} 的整数。", httpError: "服务返回 HTTP {status}：{hint}",
    usageCounts: "生成 {generations} 次（修复 {repairs} 次），缓存命中 {cacheHits} 次，跳过 {skipped} 次，取消 {cancelled} 次，失败 {failures} 次。",
    usageActual: "服务返回的实际用量：输入 {promptTokens} token，输出 {completionTokens} token；{missing} 次生成未返回用量。",
    usageEstimate: " 最近生成的输入估算 {estimated}，使用 UTF-8 字节的保守估算，包含提示词和模板余量，不是实际 token 数。计数仅保存在内存中，不记录正文或 API Key。",
    glossaryReadError: "无法读取术语表：{path}。{error}。请检查路径和文件是否存在。", glossaryJsonError: "术语表 JSON 格式错误：{error}",
    glossaryEntryError: "术语表第 {index} 条须填写有效的 en、zh 和可选 aliases 数组。",
    sourceLanguageHint: "本条消息原文语言：{language}；点击选择译文语言", translationHeading: "译文 · {language}",
    outgoingEnabled: "翻译发送已开启，点击切换", outgoingDisabled: "翻译发送已关闭，点击切换", outgoingFailed: "翻译发送失败，草稿保留：{error}",
    singleLanguage: "仅此条：翻译为{language}", permanentLanguage: "永久切换自动翻译为{language}",
    permanentLanguageHint: "将默认接收语言设为{language}并开启此版面自动翻译。重复选择当前默认语言会保留单条覆盖。",
    customAreaEnabled: "已为 {name} 启用术语表，可在插件设置中指定路径。", customAreaDisabled: "已停用 {name} 的术语表。",
    settingsSaved: "设置已保存。API 地址：{url}", connectionSuccess: "连接成功。可用模型：{models}。可打开翻译器测试生成效果。",
    glossaryValid: "术语表有效：{name}，共 {count} 条。", savedLanguage: "已保存：{language}", areaId: "版区 ID：{id}"
};
const I18n = (() => {
    let store, module, discovered = false, timer, lastLocale, storeListener;
    const listeners = new Set();
    function discover() {
        if (discovered) return;
        discovered = true;
        try {store = typeof BdApi !== "undefined" ? BdApi.Webpack?.getStore?.("LocaleStore") : null;}
        catch { /* Try the locale module even when store lookup fails. */ }
        if (!store?.getLocale) {
            try {module = typeof BdApi !== "undefined" ? BdApi.Webpack?.getModule?.(value => typeof value?.getLocale === "function") : null;}
            catch { /* Document language remains a safe compatibility fallback. */ }
        }
    }
    function rawLocale() {
        discover();
        try {
            const locale = store?.getLocale?.() || module?.getLocale?.();
            if (typeof locale === "string" && locale) return locale.replace(/_/g, "-");
        } catch { /* Missing Discord internals must not affect translation. */ }
        return typeof document !== "undefined" && document.documentElement?.lang ||
            (typeof navigator !== "undefined" && navigator.language) || "zh-CN";
    }
    function locale() {
        const value = rawLocale().toLowerCase();
        if (value.startsWith("zh")) return !value.includes("hans") && /tw|hk|hant|cht/.test(value) ? "zh-TW" : "zh-CN";
        const language = value.split("-")[0];
        return ["nb", "nn"].includes(language) ? "no" : language;
    }
    function notify() {
        const next = rawLocale();
        if (next === lastLocale) return;
        lastLocale = next;
        for (const listener of [...listeners]) listener();
    }
    function poll() {notify(); if (listeners.size) {timer = setTimeout(poll, 1000); timer.unref?.();}}
    function subscribe(listener) {
        discover(); listeners.add(listener);
        if (listeners.size === 1) {
            lastLocale = rawLocale();
            storeListener = notify; store?.addChangeListener?.(storeListener);
            timer = setTimeout(poll, 1000); timer.unref?.();
        }
        return () => {
            listeners.delete(listener);
            if (!listeners.size) {clearTimeout(timer); store?.removeChangeListener?.(storeListener); storeListener = null;}
        };
    }
    function translate(key, values = {}) {
        const language = locale();
        const text = language === "zh-CN" ? ZH_TEMPLATES[key] || key : UI_MESSAGES[language]?.[key] || UI_MESSAGES.en?.[key] || ZH_TEMPLATES[key] || key;
        return text.replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(values, name) ? String(uiText(values[name])) : match);
    }
    return {locale, rawLocale, subscribe, notify, translate};
})();
const t = (key, values) => I18n.translate(key, values);
const uiMessage = (key, values) => ({key, values});
const uiText = value => value && typeof value === "object" && value.key ? t(value.key, value.values) : value;
function uiError(key, values) {
    const error = new Error();
    error.uiMessage = uiMessage(key, values);
    Object.defineProperty(error, "message", {configurable: true, get: () => uiText(error.uiMessage)});
    return error;
}
const errorForUi = error => error?.uiMessage || error?.message || String(error);
function useUiLocale(React) {
    const [, update] = React.useState(0);
    React.useEffect(() => I18n.subscribe(() => update(value => value + 1)), []);
}
function languageLabel(value) {
    const entry = LANGUAGES.find(([name]) => name === value);
    if (!entry) return value;
    if (I18n.locale() === "zh-CN") return entry[1];
    const tags = {ENG: "en", CHS: "zh-Hans", CHT: "zh-Hant", JPN: "ja", KOR: "ko", FRA: "fr", DEU: "de", SPA: "es", POR: "pt", RUS: "ru", ITA: "it", ARA: "ar", HIN: "hi", THA: "th", VIE: "vi", IND: "id"};
    try {
        const displayLocale = UI_MESSAGES[I18n.locale()] ? I18n.rawLocale() : "en";
        if (languageLabel.lastLocale !== displayLocale) {
            languageLabel.formatter = new Intl.DisplayNames([displayLocale], {type: "language"});
            languageLabel.lastLocale = displayLocale;
        }
        const label = languageLabel.formatter.of(tags[entry[2]]);
        return label;
    } catch {return entry[0];}
}

module.exports = {ZH_TEMPLATES, I18n, t, uiMessage, uiText, uiError, errorForUi, useUiLocale, languageLabel};
