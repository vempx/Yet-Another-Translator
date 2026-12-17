/**
 * @name YetAnotherTranslator
 * @author vempx
 * @authorLink https://github.com/vempx/Yet-Another-Translator
 * @website https://github.com/vempx/Yet-Another-Translator
 * @source https://github.com/vempx/Yet-Another-Translator/blob/main/YetAnotherTranslator.plugin.js
 * @version 0.11.3
 * @description LLM-powered Discord translation with automatic, per-message, and pre-send translation.
 */
"use strict";

const {resolveGlossary} = require("./core/areas.cjs");
const {DISPLAY_NAME, NAME} = require("./core/metadata.cjs");
const {SettingsStore, loadSettings} = require("./core/store.cjs");
const {areaAncestry, areaName, currentChannelId, currentUserId, getAreaTopic, loadedMessages, outgoingContext, pendingReply, readMessage, readReply, replyRecord} = require("./discord/adapter.cjs");
const {AREA_MENU, IMAGE_MENU, MESSAGE_MENU, autoAreaMenuItem, openMessageLanguageMenu, patchAreaMenu, patchImageMenu, patchMessageMenu} = require("./discord/menus.cjs");
const {commitTranslationSettings, saveSettings} = require("./features/apply-settings.cjs");
const {AutoTranslator} = require("./features/auto-translator.cjs");
const {ImageTranslator} = require("./features/image-translator.cjs");
const {MessageButtons} = require("./features/message-buttons.cjs");
const {OutgoingTranslator} = require("./features/outgoing-translator.cjs");
const {cycleOutgoingSendMode, defaultGlossaryPath, getGlossary, setAutomaticTargetLanguage, setDefaultTargetLanguage, setOutgoingIncludeOriginal, setOutgoingTranslation, toggleGlossary, updateAreaSettings} = require("./features/preferences.cjs");
const {GlossaryStore} = require("./glossary/store.cjs");
const {TranslationClient} = require("./translation/client.cjs");
const {I18n, t} = require("./ui/i18n.cjs");
const {getSettingsPanel} = require("./ui/settings.cjs");
const {clearAreaTags, scanAreaTags} = require("./ui/sidebar.cjs");
const {CSS} = require("./ui/styles.cjs");
const {openTranslator, translationComponent} = require("./ui/translator.cjs");

module.exports = class YetAnotherTranslator {
    constructor(meta = {}) {
        this.settingsStore = new SettingsStore();
        this.client = new TranslationClient(undefined, () => this.settings,
            code => this.api?.UI?.showToast?.(t("debugWriteFailed", {code}), {type: "error"}));
        this.active = false;
        this.listeners = new Set();
        this.areaTags = new Map();
        this.glossaryStore = new GlossaryStore();
        this.syncDisplayMetadata(meta);
    }

    syncDisplayMetadata(meta) {
        try {
            const addon = typeof BdApi !== "undefined" ? BdApi.Plugins?.get?.(meta.id || NAME) : null;
            if (!addon || (addon.id !== (meta.id || NAME) && addon.instance !== this)) return;
            // Current BetterDiscord ignores legacy metadata getters. Its public
            // addon record keeps the stable ID while exposing the display name.
            addon.name = DISPLAY_NAME;
            addon.author = "vempx";
            addon.authorLink = "https://github.com/vempx/Yet-Another-Translator";
            Object.defineProperty(addon, "description", {configurable: true, enumerable: true,
                get: () => t("pluginDescription"), set: () => {}});
        } catch { /* Legacy hosts can still use getName/getDescription below. */ }
    }

    // The registration ID and Data namespace match the current plugin filename.
    getName() {return DISPLAY_NAME;}
    getAuthor() {return "vempx";}

    getDescription() {
        // BetterDiscord's addon card accepts a string-like description and calls
        // toString on each render, rather than reading getDescription again.
        return {toString: () => t("pluginDescription"), toJSON: () => t("pluginDescription"),
            toLocaleLowerCase: (...args) => t("pluginDescription").toLocaleLowerCase(...args),
            toLowerCase: () => t("pluginDescription").toLowerCase(), [Symbol.toPrimitive]: () => t("pluginDescription")};
    }

    start() {
        if (this.active) return;
        this.installInputFocusGuard();
        this.api = new BdApi(NAME);
        this.loadSettings();
        this.active = true;
        this.api.DOM.addStyle(CSS);
        this.unpatch = this.api.ContextMenu.patch(MESSAGE_MENU, (tree, props) => this.patchMessageMenu(tree, props));
        this.unpatchAreas = this.api.ContextMenu.patch(AREA_MENU, (tree, props) => this.patchAreaMenu(tree, props));
        this.imageTranslator = new ImageTranslator(this); this.imageTranslator.start();
        this.unpatchImages = this.api.ContextMenu.patch(IMAGE_MENU, (tree, props) => this.patchImageMenu(tree, props));
        this.restartAutoTranslation();
        this.messageButtons = new MessageButtons(node => this.autoTranslator?.toggle(node), node => this.autoTranslator?.isShown(node) || false, globalThis, () => {this.scanAreaTags(); this.imageTranslator?.scan();});
        this.messageButtons.start();
        this.outgoingTranslator = new OutgoingTranslator(this);
        this.outgoingTranslator.start();
        this.localeCleanup = I18n.subscribe(() => {
            // Re-render cached UI only; changing Discord's language must not regenerate messages.
            for (const entry of this.autoTranslator?.entries.values() || []) {
                this.autoTranslator.clearOutput(entry); this.autoTranslator.render(entry);
            }
            if (this.messageButtons?.running) this.messageButtons.scan();
            if (this.outgoingTranslator?.running) this.outgoingTranslator.scan();
        });
    }

    releaseSettingsResources() {
        if (this.active || this.settingsMounts > 0) return;
        if (this.inputFocusGuard) {
            for (const type of ["focus", "blur", "focusin", "focusout"]) this.inputFocusTarget.removeEventListener(type, this.inputFocusGuard, true);
            this.inputFocusGuard = null; this.inputFocusTarget = null;
        }
        this.api?.DOM.removeStyle?.();
    }

    installInputFocusGuard() {
        if (this.inputFocusGuard || typeof document === "undefined") return;
        const belongs = node => Boolean(node?.closest?.('[data-yet-another-translator-panel]'));
        // The window capture phase precedes Discord's document focus scope,
        // even when the plugin is enabled while settings are already open.
        this.inputFocusGuard = event => {
            if (belongs(event.target) || belongs(event.relatedTarget)) event.stopImmediatePropagation();
        };
        this.inputFocusTarget = document.defaultView || document;
        for (const type of ["focus", "blur", "focusin", "focusout"]) this.inputFocusTarget.addEventListener(type, this.inputFocusGuard, true);
    }

    restartAutoTranslation() {
        this.autoTranslator?.stop();
        this.autoTranslator = null;
        if (this.active) {
            this.autoTranslator = new AutoTranslator(this.client, this.settings, globalThis, channelId => this.getAreaTopic(channelId),
                (channelId, text, context) => this.getGlossary(channelId, text, context), {
                    readMessage: (channelId, messageId) => this.readMessage(channelId, messageId),
                    readReply: (channelId, messageId) => this.readReply(channelId, messageId),
                    loadedMessages: channelId => this.loadedMessages(channelId),
                    currentUserId: () => this.currentUserId(),
                    sourceLanguage: text => this.client.sourceLanguageFor(text),
                    openLanguageMenu: (event, current, select) => this.openMessageLanguageMenu(event, current, select),
                    setAutomaticTargetLanguage: (language, channelId) => this.setAutomaticTargetLanguage(language, channelId),
                    isAutoTranslationEnabled: channelId => this.isAreaAutoEnabled(channelId)
                });
            this.autoTranslator.start();
        }
    }

    stop() {
        this.active = false;
        this.imageTranslator?.stop(); this.imageTranslator = null;
        this.unpatchImages?.(); this.unpatchImages = null;
        this.localeCleanup?.(); this.localeCleanup = null;
        this.outgoingTranslator?.stop(); this.outgoingTranslator = null;
        // Mounted settings remain usable while the translation features stop.
        // Their final unmount owns release of the shared style and focus guard.
        this.messageButtons?.stop();
        this.messageButtons = null;
        this.clearAreaTags();
        this.autoTranslator?.stop();
        this.autoTranslator = null;
        this.unpatch?.();
        this.unpatch = null;
        this.unpatchAreas?.(); this.unpatchAreas = null;
        this.glossaryStore.clear();
        this.client.cancelAll();
        for (const listener of this.listeners) listener();
        this.listeners.clear();
        this.releaseSettingsResources();
    }

    get settings() {return this.settingsStore.value;}
    set settings(value) {this.settingsStore.value = value;}

    isAreaAutoEnabled(id) {return this.settings.areas?.[id]?.autoTranslate === true;}
    areaBinding(id) {return resolveGlossary(this.settings.areas, this.areaAncestry(id));}
    setAutoTranslation(enabled, id = this.currentChannelId(), name) {
        return updateAreaSettings(this, id, name, {autoTranslate: enabled === true});
    }
    setCustomArea(channel) {return toggleGlossary(this, channel);}

    loadSettings() {return loadSettings(this);}
    commitTranslationSettings(...args) {return commitTranslationSettings(this, ...args);}
    saveSettings(...args) {return saveSettings(this, ...args);}

    setAutomaticTargetLanguage(...args) {return setAutomaticTargetLanguage(this, ...args);}
    setDefaultTargetLanguage(...args) {return setDefaultTargetLanguage(this, ...args);}
    setOutgoingTranslation(...args) {return setOutgoingTranslation(this, ...args);}
    cycleOutgoingSendMode() {return cycleOutgoingSendMode(this);}
    setOutgoingIncludeOriginal(...args) {return setOutgoingIncludeOriginal(this, ...args);}
    defaultGlossaryPath(...args) {return defaultGlossaryPath(this, ...args);}
    getGlossary(...args) {return getGlossary(this, ...args);}

    currentUserId() {return currentUserId(this);}
    currentChannelId() {return currentChannelId(this);}
    areaName(...args) {return areaName(this, ...args);}
    getAreaTopic(...args) {return getAreaTopic(this, ...args);}
    areaAncestry(...args) {return areaAncestry(this, ...args);}
    readMessage(...args) {return readMessage(this, ...args);}
    loadedMessages(...args) {return loadedMessages(this, ...args);}
    replyRecord(...args) {return replyRecord(this, ...args);}
    readReply(...args) {return readReply(this, ...args);}
    pendingReply(...args) {return pendingReply(this, ...args);}
    outgoingContext(...args) {return outgoingContext(this, ...args);}

    openMessageLanguageMenu(...args) {return openMessageLanguageMenu(this, ...args);}
    patchAreaMenu(...args) {return patchAreaMenu(this, ...args);}
    autoAreaMenuItem(...args) {return autoAreaMenuItem(this, ...args);}
    patchImageMenu(...args) {return patchImageMenu(this, ...args);}
    patchMessageMenu(...args) {return patchMessageMenu(this, ...args);}

    clearAreaTags() {return clearAreaTags(this);}
    scanAreaTags() {return scanAreaTags(this);}

    openTranslator(...args) {return openTranslator(this, ...args);}
    translationComponent() {return translationComponent(this);}

    getSettingsPanel() {return getSettingsPanel(this);}
};
