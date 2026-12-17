"use strict";
const {LANGUAGES} = require("../core/languages.cjs");
const {glossaryView} = require("../features/preferences.cjs");
const {I18n, errorForUi, languageLabel, t, uiText} = require("../ui/i18n.cjs");

const MESSAGE_MENU = /(^|-)message($|-)/;
const AREA_MENU = /(^|-)(channel|thread|gdm|group-dm)($|-)/;
// Native image viewers and attachment menus use varying IDs; resolve real media targets before adding an item.
const IMAGE_MENU = /./;
// Search only React children; never traverse arbitrary Discord objects or execute components.
function findElement(tree, predicate, depth = 0) {
    if (!tree || depth > 20) return null;
    if (Array.isArray(tree)) {
        for (const child of tree) {
            const found = findElement(child, predicate, depth + 1);
            if (found) return found;
        }
        return null;
    }
    if (typeof tree !== "object" || !tree.props) return null;
    if (predicate(tree)) return tree;
    return findElement(tree.props.children, predicate, depth + 1);
}

function openMessageLanguageMenu(plugin, event, current, select, allowPermanent = true) {
    if (!plugin.active) return;
    const h = BdApi.React.createElement;
    const icon = () => h("svg", {viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7,
        strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: "false"},
            h("path", {d: "M3 12a9 9 0 0 1 15.36-6.36L21 9M21 3v6h-6"}),
            h("path", {d: "M21 12a9 9 0 0 1-15.36 6.36L3 15M3 21v-6h6"}));
    const activate = (event, language, scope) => {
        event.preventDefault(); event.stopPropagation();
        if (!plugin.active) return;
        plugin.api.ContextMenu.close();
        select(language, scope);
    };
    const menu = plugin.api.ContextMenu.buildMenu(LANGUAGES.map(([value, , code]) => {
        const label = languageLabel(value);
        return {
        type: "control", id: `yet-another-translator-language-${code}`,
        control: (props, reference) => h("div", {className: "lt-language-menu-row" + (allowPermanent ? "" : " lt-language-menu-row-single"), role: "group", "aria-label": label, dir: I18n.locale() === "ar" ? "rtl" : "ltr",
            onClick: event => event.stopPropagation(),
            ref: node => {
                if (reference) reference.ref = node ? {
                    focus: () => node.querySelector("button")?.focus(),
                    blur: () => node.querySelector("button:focus")?.blur(),
                    activate: () => node.querySelector("button")?.click()
                } : null;
            },
            onKeyDown: event => {
                if (["Tab", "Enter", " "].includes(event.key)) event.stopPropagation();
                if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
                    event.preventDefault(); event.stopPropagation();
                    event.currentTarget.querySelectorAll("button")[event.key === "ArrowLeft" || !allowPermanent ? 0 : 1]?.focus();
                }
            }},
            h("button", {type: "button", className: "lt-language-menu-name", "aria-label": t("singleLanguage", {language: label}), "aria-pressed": value === current,
                title: t("singleLanguage", {language: label}), onClick: event => activate(event, value, "message")}, label),
            allowPermanent && h("button", {type: "button", "aria-label": t("permanentLanguage", {language: label}),
                "aria-pressed": value === plugin.settings.targetLanguage,
                title: t("permanentLanguageHint", {language: label}),
                onClick: event => activate(event, value, "automatic")}, icon()))
    };}));
    plugin.api.ContextMenu.open(event, menu);
}

function runAreaAction(plugin, action) {
    if (!plugin.active) return;
    try {action();}
    catch (error) {plugin.api.UI.showToast(uiText(errorForUi(error)), {type: "error"});}
}

function patchAreaMenu(plugin, tree, props) {
    if (!plugin.active || !tree?.props) return;
    const channel = props?.channel || props?.thread;
    if (!channel?.id || channel.type === 4) return;
    const menu = findElement(tree, node => AREA_MENU.test(node.props.navId || "")) || tree;
    if (findElement(menu, node => node.props.id === "yet-another-translator-area-auto")) return;
    const items = [plugin.autoAreaMenuItem(String(channel.id), channel.name)];
    const waiting = glossaryView(plugin, plugin.settings.areas, channel.id).waiting;
    if (![1, 3].includes(channel.type)) items.push({
        id: "yet-another-translator-custom-area",
        label: t(waiting ? "areaAwaitingParent" : plugin.areaBinding(channel.id) ? "areaGlossaryOff" : "areaGlossaryOn"),
        disabled: waiting,
        action: () => runAreaAction(plugin, () => plugin.setCustomArea(channel))
    });
    const item = plugin.api.ContextMenu.buildItem({type: "group", items});
    const children = menu.props.children;
    menu.props.children = [...(Array.isArray(children) ? children : children == null ? [] : [children]), item];
}

function autoAreaMenuItem(plugin, channelId, name) {
    return {id: "yet-another-translator-area-auto", label: t(plugin.isAreaAutoEnabled(channelId) ? "areaAutoOff" : "areaAutoOn"),
        disabled: !/^\d{1,22}$/.test(String(channelId || "")),
        action: () => runAreaAction(plugin, () => plugin.setAutoTranslation(!plugin.isAreaAutoEnabled(channelId), channelId, name))};
}

function patchImageMenu(plugin, tree, props) {
    if (!plugin.active || !tree?.props) return;
    const menu = findElement(tree, node => typeof node.props.navId === "string") || tree;
    const location = plugin.imageTranslator?.menuLocation(props, /(^|-)(image|media|attachment|message)($|-)/.test(menu.props.navId || ""));
    if (!location) {plugin.imageTranslator?.diagnoseMenu(props, menu.props.navId || ""); return;}
    if (findElement(menu, node => node.props.id === "yet-another-translator-image")) return;
    const group = plugin.api.ContextMenu.buildItem({type: "group", items: [{id: "yet-another-translator-image", label: t("imageTranslate"),
        action: () => {if (plugin.active) void plugin.imageTranslator?.translate(location, plugin.imageTranslator.entries.get(location.key)?.language || plugin.settings.targetLanguage, {refresh: true});}}]});
    const children = menu.props.children;
    menu.props.children = [...(Array.isArray(children) ? children : children == null ? [] : [children]), group];
}

function patchMessageMenu(plugin, tree, props) {
    if (!plugin.active || !tree?.props) return;
    plugin.patchImageMenu(tree, props);
    const menu = findElement(tree, node => MESSAGE_MENU.test(node.props.navId || "")) || tree;
    if (findElement(menu, node => node.props.id === "yet-another-translator-compose")) return;
    const original = plugin.autoTranslator?.originalFor(props?.message?.id, props?.channel?.id ?? props?.message?.channel_id);
    const group = plugin.api.ContextMenu.buildItem({
        type: "group", items: [
            ...(original != null ? [{id: "yet-another-translator-original", label: t("查看原文"), action: () => {
                if (!plugin.active) return;
                plugin.api.UI.alert(t("消息原文"), BdApi.React.createElement("div", {className: "lt-panel"},
                    BdApi.React.createElement("div", {className: "lt-output", tabIndex: 0}, original)));
            }}] : []),
            {id: "yet-another-translator-compose", label: t("openTranslator"), action: () => plugin.openTranslator("", false)},
            {id: "yet-another-translator-refresh", label: t("重新翻译此消息"), action: () => {
                if (plugin.active) plugin.autoTranslator?.refresh(props?.message?.id, props?.channel?.id || props?.message?.channel_id);
            }},
            plugin.autoAreaMenuItem(String(props?.channel?.id || props?.message?.channel_id || ""), props?.channel?.name)
        ]
    });
    // A menu can have a single group, nested children or a frozen children array.
    // Group IDs are discarded by BetterDiscord.buildItem; deduplicate by the item ID above.
    const children = menu.props.children;
    menu.props.children = [...(Array.isArray(children) ? children : children == null ? [] : [children]), group];
}

module.exports = {MESSAGE_MENU, AREA_MENU, IMAGE_MENU, openMessageLanguageMenu, patchAreaMenu, autoAreaMenuItem, patchImageMenu, patchMessageMenu};
