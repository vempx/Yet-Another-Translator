"use strict";
const {INPUT_PANEL_EVENTS} = require("./forms.cjs");
const {LANGUAGES} = require("../core/languages.cjs");
const {I18n, errorForUi, languageLabel, t, uiMessage, uiText, useUiLocale} = require("./i18n.cjs");

function openTranslator(plugin, text = "", autoStart = false) {
    if (!plugin.active) return;
    const channelId = plugin.currentChannelId();
    plugin.api.UI.alert(t("manualTranslator"), BdApi.React.createElement(plugin.translationComponent(), {initialText: text, autoStart, channelId, areaTopic: plugin.getAreaTopic(channelId)}));
}

function translationComponent(plugin) {
    const React = BdApi.React;
    const h = React.createElement;
    return function Translator({initialText, autoStart, channelId, areaTopic = null}) {
        useUiLocale(React);
        const [text, setText] = React.useState(initialText);
        const [language, setLanguage] = React.useState("English");
        const [result, setResult] = React.useState("");
        const [error, setError] = React.useState("");
        const [busy, setBusy] = React.useState(false);
        const [enabled, setEnabled] = React.useState(plugin.active);
        const request = React.useRef(null);
        const mounted = React.useRef(false);
        const translate = async () => {
            if (!plugin.active || request.current) return;
            const controller = new AbortController();
            request.current = controller;
            setBusy(true); setError(""); setResult("");
            try {
                const context = areaTopic ? {areaTopic} : {};
                const glossary = await plugin.getGlossary(channelId, text, context);
                if (controller.signal.aborted) return;
                if (glossary) context.glossary = glossary;
                const value = await plugin.client.translate(text, {...plugin.settings, targetLanguage: language}, controller.signal, context, null, {kind: "manual", channelId});
                if (mounted.current && !controller.signal.aborted) setResult(value);
            } catch (e) {
                if (mounted.current) setError(e.name === "AbortError" ? uiMessage("翻译已取消。") : errorForUi(e));
            } finally {
                request.current = null;
                if (mounted.current) setBusy(false);
            }
        };
        React.useEffect(() => {
            mounted.current = true;
            const stopped = () => {setEnabled(false); request.current?.abort();};
            plugin.listeners.add(stopped);
            if (autoStart) translate();
            return () => {mounted.current = false; request.current?.abort(); plugin.listeners.delete(stopped);};
        }, []);
        const copy = async () => {
            try {
                await navigator.clipboard.writeText(result);
                plugin.api.UI.showToast(t("译文已复制"), {type: "success"});
            } catch { if (mounted.current) setError(uiMessage("复制失败，请直接选中下方译文复制。")); }
        };
        return h("div", {className: "lt-panel", "data-yet-another-translator-panel": "true", dir: I18n.locale() === "ar" ? "rtl" : "ltr", ...INPUT_PANEL_EVENTS},
            h("p", {className: "lt-note"}, t("transmissionNotice")),
            h("label", null, t("原文"), h("textarea", {value: text, dir: "auto", maxLength: 12000, disabled: busy, onChange: e => setText(e.target.value)})),
            h("label", null, t("目标语言"), h("select", {value: language, disabled: busy, onChange: e => setLanguage(e.target.value)},
                LANGUAGES.map(([value]) => h("option", {key: value, value}, languageLabel(value))))),
            h("div", {className: "lt-actions"},
                h("button", {disabled: busy || !enabled || !text.trim(), onClick: translate}, busy ? t("正在翻译…") : t("翻译")),
                busy && h("button", {onClick: () => request.current?.abort()}, t("取消")),
                h("button", {disabled: !result, onClick: copy}, t("复制译文"))
            ),
            !enabled && h("p", {role: "status"}, t("插件已停用，请关闭此窗口。")),
            error && h("p", {role: "alert", className: "lt-error"}, uiText(error)),
            busy && h("p", {role: "status"}, t("正在翻译…")),
            result && h("div", {className: "lt-output", role: "status", tabIndex: 0, dir: "auto", "aria-label": t("译文")}, result)
        );
    };
}

module.exports = {openTranslator, translationComponent};
