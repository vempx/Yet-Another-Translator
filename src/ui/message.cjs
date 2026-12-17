"use strict";
const {LANGUAGES, normalizeSourceLanguage} = require("../core/languages.cjs");
const {nativeOnlyMessage} = require("../discord/format.cjs");
const {MESSAGE_SELECTOR, isMessageBody} = require("../discord/messages.cjs");
const {languageLabel, t, uiText} = require("./i18n.cjs");
const {renderTranslatedMessage} = require("./markdown.cjs");

function renderLanguageBadge(auto, entry) {
    const language = entry.sourceLanguage;
    if (entry.state !== "done" || !language) return;
    // Keep the badge before the content root, outside React-managed children.
    const anchor = entry.output;
    if (!anchor) return;
    const attached = entry.languageBadge && (entry.languageBadge.parentNode === anchor || anchor.children?.includes?.(entry.languageBadge));
    if (attached && entry.languageAnchor === anchor) {
        const label = LANGUAGES.find(([, , code]) => code === language)?.[0];
        entry.languageBadge.title = t("sourceLanguageHint", {language: label ? languageLabel(label) : t(language === "MUL" ? "混合语言" : "无法可靠识别")});
        entry.languageBadge.setAttribute("aria-label", entry.languageBadge.title);
        return;
    }
    entry.languageBadge?.remove();
    const badge = auto.env.document.createElement("button");
    badge.type = "button";
    badge.className = "lt-source-language lt-source-language-inline";
    badge.textContent = normalizeSourceLanguage(language);
    const value = LANGUAGES.find(([, , code]) => code === language)?.[0];
    const label = value ? languageLabel(value) : t(language === "MUL" ? "混合语言" : "无法可靠识别");
    badge.title = t("sourceLanguageHint", {language: label});
    badge.setAttribute("aria-label", badge.title);
    badge.setAttribute("aria-haspopup", "menu");
    badge.setAttribute("data-yet-another-translator-language", "true");
    badge.onclick = event => {
        event.preventDefault(); event.stopPropagation();
        if (!auto.running || auto.entries.get(entry.node) !== entry || !auto.matches(entry) || !auto.wantsTranslation(entry)) return;
        auto.sources.openLanguageMenu?.(event, entry.targetLanguage || auto.settings.targetLanguage, (language, scope = "message") => {
            // Discord can remount message nodes while its native menu is open.
            // Resolve by channel/message identity, but reject edits, hidden translations and stale choices.
            if (!auto.running) return;
            const node = [...auto.env.document.querySelectorAll(MESSAGE_SELECTOR)].find(node =>
                node.id === entry.id && isMessageBody(node) && auto.snapshot(node).channelId === entry.channelId);
            if (!node || auto.snapshot(node).text !== entry.text) return;
            const current = auto.entries.get(node) || auto.channelHistory(entry.channelId).get(entry.id);
            if (!current || !auto.wantsTranslation({...current, channelId: entry.channelId}) || current.targetLanguage !== entry.targetLanguage) return;
            if (scope === "automatic") auto.sources.setAutomaticTargetLanguage?.(language, entry.channelId);
            else if (scope === "message") auto.refresh(entry.id.slice("message-content-".length), entry.channelId, language);
        });
    };
    anchor.prepend(badge);
    entry.languageBadge = badge; entry.languageAnchor = anchor;
}

function renderEntry(auto, entry, snapshot) {
    if (!auto.running || entry.state === "native" || !auto.matches(entry, snapshot) || !auto.wantsTranslation(entry)) return;
    // Messages with only mentions/links keep Discord's own rich rendering and interactions.
    if (entry.state === "done" && entry.result === entry.text && nativeOnlyMessage(entry.text)) {auto.clearOutput(entry); return;}
    const hideSource = auto.isAutoTranslationEnabled(entry.channelId) && !auto.settings.autoTranslateShowOriginal && entry.state === "done";
    if (entry.output?.isConnected && entry.outputState === entry.state && entry.sourceHidden === hideSource) {auto.renderLanguageBadge(entry); return;}
    auto.clearOutput(entry);
    const document = auto.env.document;
    const output = document.createElement("div");
    // Reuse Discord's message typography without the translation card styling.
    output.className = entry.state === "done" ? `${entry.node.className || ""} lt-message-text` : "lt-inline";
    output.setAttribute("data-yet-another-translator", "true");
    if (entry.state !== "done") {
        const title = document.createElement("div");
        title.className = "lt-inline-label";
        title.textContent = entry.state === "error" ? t("翻译失败") : t("translationHeading", {language: languageLabel(entry.targetLanguage || auto.settings.targetLanguage)});
        output.append(title);
    }
    const content = document.createElement("div");
    content.className = "lt-translation-content";
    if (entry.state === "done") entry.renderCleanup = renderTranslatedMessage(content, entry.result, entry, document);
    else content.textContent = entry.state === "waiting" ? t("等待翻译…") : entry.state === "loading" ? t("正在翻译…") : uiText(entry.result);
    output.append(content);
    if (entry.state === "error") {
        const retry = document.createElement("button");
        retry.textContent = t("重试");
        retry.onclick = () => {
            if (!auto.running) return;
            output.remove(); entry.output = null; entry.state = "waiting"; auto.cooldown = 0;
        };
        output.append(retry);
    }
    entry.node.insertAdjacentElement("afterend", output);
    entry.output = output;
    entry.outputState = entry.state;
    auto.renderLanguageBadge(entry);
    if (hideSource) {
        entry.node.classList.add("lt-original-hidden");
        entry.sourceHidden = true;
    }
}

module.exports = {renderLanguageBadge, renderEntry};
