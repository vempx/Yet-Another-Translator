"use strict";
const {I18n, t} = require("./i18n.cjs");

function bindSettingsFooter(panel, actions) {
    const modal = panel?.closest?.(".bd-addon-modal") || panel?.closest?.('[role="dialog"]');
    const confirm = [...(modal?.querySelectorAll?.('button[type="submit"]') || [])].find(node => !panel.contains(node));
    if (!confirm?.parentElement || !panel.ownerDocument) return null;
    const label = confirm.textContent, disabled = confirm.disabled, ariaLabel = confirm.getAttribute?.("aria-label");
    const cancel = confirm.cloneNode?.(false) || panel.ownerDocument.createElement("button");
    cancel.removeAttribute?.("id"); cancel.type = "button"; cancel.disabled = false;
    const footer = panel.ownerDocument.createElement("div"); footer.className = "lt-modal-footer";
    const parent = confirm.parentElement, anchor = confirm.nextSibling;
    confirm.classList?.add("lt-modal-action"); cancel.classList?.add("lt-modal-action");
    let bypass = false, closing = false;
    const close = () => {
        if (confirm.isConnected === false) return;
        const wasDisabled = confirm.disabled; confirm.disabled = false; bypass = true;
        try {confirm.click();} finally {bypass = false; confirm.disabled = wasDisabled;}
    };
    const refresh = () => {
        confirm.textContent = t("saveAndClose"); confirm.disabled = actions.current.busy === true;
        confirm.setAttribute("aria-label", t("saveAndClose"));
        cancel.textContent = t("取消"); cancel.setAttribute("aria-label", t("取消"));
    };
    const saveClick = event => {
        if (bypass) return;
        event.preventDefault(); event.stopImmediatePropagation();
        if (closing) return;
        if (!actions.current.busy && actions.current.save()) {
            closing = true; cancel.disabled = true;
            // HTML suppresses a recursive click while its activation is in progress.
            Promise.resolve().then(close);
        }
    };
    cancel.onclick = event => {event.preventDefault(); event.stopPropagation(); actions.current.cancel(); close();};
    confirm.addEventListener("click", saveClick, true);
    parent.insertBefore(footer, confirm); footer.append(cancel, confirm);
    panel.setAttribute("data-lt-native-footer", "true");
    const localeCleanup = I18n.subscribe(refresh); refresh();
    return {close, refresh, cleanup() {
        localeCleanup(); confirm.removeEventListener("click", saveClick, true); cancel.remove();
        if (anchor?.parentNode === parent) parent.insertBefore(confirm, anchor); else parent.append(confirm);
        confirm.classList?.remove("lt-modal-action"); footer.remove();
        confirm.textContent = label; confirm.disabled = disabled; panel.removeAttribute("data-lt-native-footer");
        if (ariaLabel == null) confirm.removeAttribute?.("aria-label"); else confirm.setAttribute("aria-label", ariaLabel);
    }};
}

// Keep typing shortcuts local while allowing the host to close with Escape.
const INPUT_PANEL_EVENTS = {
    onKeyDown: event => {if (event.key !== "Escape") event.stopPropagation();},
    onKeyUp: event => {if (event.key !== "Escape") event.stopPropagation();}
};

module.exports = {INPUT_PANEL_EVENTS, bindSettingsFooter};
