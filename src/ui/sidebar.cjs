"use strict";
const {t} = require("./i18n.cjs");

function clearAreaTags(plugin) {
    for (const item of plugin.areaTags.values()) {item.tag.remove(); item.name.classList.remove("lt-area-tagged-name");}
    plugin.areaTags.clear();
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
        for (const tag of document.querySelectorAll('.lt-area-auto-tag')) tag.remove();
        for (const name of document.querySelectorAll('.lt-area-tagged-name')) name.classList.remove("lt-area-tagged-name");
    }
}

function scanAreaTags(plugin) {
    const doc = typeof document !== "undefined" ? document : null;
    if (!plugin.active || !doc?.querySelectorAll) return;
    const found = new Set(), names = new Set();
    for (const row of doc.querySelectorAll('a[href*="/channels/"], [data-list-item-id^="channels___"], [data-list-item-id^="private-channels"], [data-list-item-id^="threads___"], [data-channel-id], [id^="channel-name-"]')) {
        if (row.closest('[id^="chat-messages-"], [data-yet-another-translator]')) continue;
        const listId = row.getAttribute("data-list-item-id") || "";
        const listChannel = /^(?:channels|threads|private-channels.*?)___(\d{1,22})$/.exec(listId)?.[1];
        if (!listChannel && !row.closest('nav, [role="navigation"], [class*="sidebar_"], [class*="sidebarList_"], [data-list-id="channels"]')) continue;
        const link = row.matches('a[href]') ? row : row.querySelector('a[href*="/channels/"]');
        let pathId;
        try {
            const url = new URL(link?.getAttribute("href") || "", "https://discord.com");
            if (/(^|\.)discord(?:app)?\.com$/.test(url.hostname)) pathId = /^\/channels\/(?:@me|\d+)\/(\d{1,22})(?:\/|$)/.exec(url.pathname)?.[1];
        } catch { /* A malformed link must not block the remaining sidebar. */ }
        const labelId = /^channel-name-(\d{1,22})$/.exec(row.id)?.[1];
        const id = listChannel || row.getAttribute("data-channel-id") || pathId || labelId;
        if (!id || !plugin.isAreaAutoEnabled(id)) continue;
        const labelled = (row.getAttribute("aria-labelledby") || link?.getAttribute("aria-labelledby") || "").split(/\s+/)
            .map(label => doc.getElementById(label)).find(node => node && row.contains(node));
        const name = (labelId && row) || row.querySelector('[id^="channel-name-"], [data-channel-name]') ||
            row.querySelector('[class*="name_"], [class*="channelName"], [class*="threadName"], [class*="overflow_"], [class~="name"], [dir="auto"]') || labelled ||
            [...row.querySelectorAll('span, div')].find(node => !node.childElementCount && node.textContent.trim() === plugin.areaName(id)) ||
            ([...row.children].every(node => node.classList.contains("lt-area-auto-tag")) && row.textContent.trim() ? row : null);
        if (!name?.parentNode || names.has(name)) continue;
        names.add(name); found.add(row);
        let item = plugin.areaTags.get(row);
        if (item && (item.id !== id || item.name !== name || item.tag.parentNode !== name)) {
            item.tag.remove(); item.name.classList.remove("lt-area-tagged-name"); plugin.areaTags.delete(row); item = null;
        }
        if (!item) for (const [owner, previous] of plugin.areaTags) {
            if (previous.id === id && previous.name === name && previous.tag.parentNode === name) {
                plugin.areaTags.delete(owner); plugin.areaTags.set(row, previous); item = previous; break;
            }
        }
        if (!item) {
            for (const orphan of name.querySelectorAll('.lt-area-auto-tag')) orphan.remove();
            const tag = doc.createElement("span"); tag.className = "lt-area-auto-tag";
            tag.setAttribute("role", "img"); tag.setAttribute("data-lt-area-auto", id);
            tag.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5M8 16l4-9 4 9m-6.7-3h5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            name.append(tag); item = {tag, name, id}; plugin.areaTags.set(row, item);
        }
        name.classList.add("lt-area-tagged-name");
        item.tag.title = t("areaAutoTag"); item.tag.setAttribute("aria-label", t("areaAutoTag"));
    }
    for (const [row, item] of plugin.areaTags) if (!found.has(row) || !row.isConnected) {
        item.tag.remove(); item.name.classList.remove("lt-area-tagged-name"); plugin.areaTags.delete(row);
    }
    const liveTags = new Set([...plugin.areaTags.values()].map(item => item.tag));
    for (const tag of doc.querySelectorAll('.lt-area-auto-tag')) if (!liveTags.has(tag)) {
        tag.parentElement?.classList.remove("lt-area-tagged-name"); tag.remove();
    }
}

module.exports = {clearAreaTags, scanAreaTags};
