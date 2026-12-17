"use strict";
const {referenceContext} = require("../translation/context.cjs");

const MESSAGE_SELECTOR = '[id^="chat-messages-"] [id^="message-content-"]';

function isMessageBody(node) {
    const row = node.closest?.('[id^="chat-messages-"]');
    const id = node.id?.startsWith("message-content-") ? node.id.slice("message-content-".length) : "";
    // Reply previews can reuse the quoted message's content ID inside a different message row.
    if (!row || !id || !row.id.endsWith(`-${id}`)) return false;
    return !node.closest('[class*="repliedMessage"], [class*="repliedTextPreview"], [data-yet-another-translator]');
}

function messageTime(node) {
    // Discord snowflakes encode the original send time, including grouped messages without a time label.
    const id = /^message-content-(\d{15,22})$/.exec(node.id || "")?.[1];
    if (id) {
        const milliseconds = Number((BigInt(id) >> 22n) + 1420070400000n);
        if (Number.isFinite(milliseconds) && milliseconds <= 8640000000000000) return new Date(milliseconds).toISOString();
    }
    const value = node.closest?.('[id^="chat-messages-"]')?.querySelector?.("time[datetime]")?.getAttribute("datetime");
    const time = value ? Date.parse(value) : NaN;
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function contextFor(entry, candidates, reply = null) {
    return referenceContext(entry, candidates, reply);
}

function visible(node, document, window, geometry = new Map()) {
    if (!node.isConnected || document.hidden || !node.getClientRects().length) return false;
    const rect = node.getBoundingClientRect();
    let top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
    let left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right);
    for (let parent = node; parent; parent = parent.parentElement) {
        let cached = geometry.get(parent);
        if (!cached) {cached = {style: window.getComputedStyle(parent)}; geometry.set(parent, cached);}
        const style = cached.style;
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0" || parent.getAttribute("aria-hidden") === "true") return false;
        if (parent === node) continue;
        const bounds = cached.bounds ||= parent.getBoundingClientRect();
        if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
            top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
        }
        if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
            left = Math.max(left, bounds.left); right = Math.min(right, bounds.right);
        }
    }
    return bottom > top && right > left;
}

module.exports = {MESSAGE_SELECTOR, isMessageBody, messageTime, contextFor, visible};
