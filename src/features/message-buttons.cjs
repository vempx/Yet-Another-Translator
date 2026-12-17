"use strict";
const {MESSAGE_SELECTOR, isMessageBody} = require("../discord/messages.cjs");
const {t} = require("../ui/i18n.cjs");
const {decorateAiLabel} = require("../ui/markdown.cjs");

const MESSAGE_TRANSLATE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M17 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10"/><path stroke-width="1.35" d="M9.58 9.29L10.35 10.2M6.5 11.11H13.5M7.9 11.11C8.6 13.91 10.7 16.01 13.5 16.71M12.1 11.11C11.4 13.91 9.3 16.01 6.5 16.71"/><rect x="15" y="11" width="14" height="16" rx="2"/><path d="M18.5 22.5L22 15.5L25.5 22.5M19.7 20.1H24.3M20 4H26V8M23.8 6.2L26 8L28.2 6.2M12 28H6V24M3.8 25.8L6 24L8.2 25.8"/></svg>';

class MessageButtons {
    constructor(onToggle, isShown, environment = globalThis, updateAreas = null) {
        this.onToggle = onToggle;
        this.isShown = isShown;
        this.env = environment;
        this.updateAreas = updateAreas;
        this.buttons = new Map();
        this.aiLabels = new Map();
        this.running = false;
    }

    start() {
        if (this.running || !this.env.document) return;
        this.running = true;
        this.tick();
    }

    stop() {
        this.running = false;
        this.env.clearTimeout(this.timer);
        for (const {button} of this.buttons.values()) button.remove();
        for (const cleanup of this.aiLabels.values()) cleanup(); this.aiLabels.clear();
        this.buttons.clear();
    }

    tick() {
        if (!this.running) return;
        try { this.scan(); }
        finally { if (this.running) this.timer = this.env.setTimeout(() => this.tick(), 500); }
    }

    scan() {
        this.updateAreas?.();
        const nodes = new Set(Array.from(this.env.document.querySelectorAll(MESSAGE_SELECTOR))
            .filter(node => isMessageBody(node) && (node.innerText ?? node.textContent ?? "").trim()));
        for (const [node, cleanup] of this.aiLabels) if (!nodes.has(node) || !cleanup.isValid()) {cleanup(); this.aiLabels.delete(node);}
        for (const node of nodes) if (!this.aiLabels.has(node)) {const cleanup = decorateAiLabel(node); if (cleanup) this.aiLabels.set(node, cleanup);}
        for (const [node, entry] of this.buttons) {
            if (!nodes.has(node) || entry.id !== node.id || !entry.button.isConnected || entry.toolbar !== this.toolbar(node)) {
                entry.button.remove(); this.buttons.delete(node);
            }
        }
        for (const node of nodes) {
            if (this.buttons.has(node)) {
                this.update(this.buttons.get(node).button, node);
                continue;
            }
            const toolbar = this.toolbar(node);
            if (!toolbar) continue;
            const id = node.id;
            const button = this.env.document.createElement("button");
            button.type = "button";
            button.className = "lt-message-button";
            button.innerHTML = MESSAGE_TRANSLATE_ICON;
            button.setAttribute("role", "switch");
            button.setAttribute("data-yet-another-translator", "true");
            button.onclick = event => {
                event.preventDefault(); event.stopPropagation();
                if (!this.running || !node.isConnected || node.id !== id || !isMessageBody(node)) return;
                const text = (node.innerText ?? node.textContent ?? "").trim();
                if (text) this.onToggle(node);
                this.update(button, node);
            };
            this.update(button, node);
            toolbar.append(button);
            this.buttons.set(node, {id, button, toolbar});
        }
    }

    toolbar(node) {
        const row = node.closest?.('[id^="chat-messages-"]');
        const roots = row?.querySelectorAll?.('[role="toolbar"], [class*="buttons_"]') || [];
        for (const root of roots) {
            // A native action may itself have a tooltip/focus wrapper. Find the
            // common row of distinct actions, not the immediate parent of More.
            const candidates = Array.from(root.querySelectorAll('button, [role="button"]'))
                .filter(action => !action.closest('[data-yet-another-translator]'));
            const actions = candidates.filter(action => !candidates.some(other => other !== action && action.contains?.(other)));
            const last = actions[actions.length - 1];
            const previous = actions[actions.length - 2];
            if (!previous || !last) continue;
            for (let parent = last.parentElement; parent; parent = parent.parentElement) {
                if (parent.contains(previous)) return parent;
                if (parent === root) break;
            }
        }
        return null;
    }

    update(button, node) {
        const shown = this.isShown(node);
        button.setAttribute("aria-checked", String(shown));
        button.setAttribute("aria-label", shown ? t("隐藏这条消息的译文") : t("显示这条消息的译文"));
        button.title = t("messageToggleTranslation");
    }
}

module.exports = {MessageButtons};
