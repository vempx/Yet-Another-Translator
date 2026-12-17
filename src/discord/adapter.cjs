"use strict";
const {validAreaId} = require("../core/areas.cjs");
const {areaTopicFor, belongsToChannel, referenceContext, referenceExcerpt, sourceRecord, unavailableReply} = require("../translation/context.cjs");

function currentUserId(plugin) {
    try {return BdApi.Webpack?.getStore?.("UserStore")?.getCurrentUser?.()?.id || null;}
    catch {return null;}
}

function currentChannelId(plugin) {
    let selected;
    try {
        plugin.selectedChannelStore ||= BdApi.Webpack?.getStore?.("SelectedChannelStore");
        selected = plugin.selectedChannelStore?.getChannelId?.();
        if (validAreaId(selected)) return String(selected);
    } catch {}
    // Some Discord builds do not expose SelectedChannelStore in the settings modal.
    const routed = /^\/channels\/(?:@me|\d+)\/(\d{1,22})(?:\/|$)/.exec(globalThis.location?.pathname || "")?.[1];
    // An opaque store key can still be used to read metadata. Writes require a numeric ID.
    return routed || selected || null;
}

function areaName(plugin, channelId) {
    try {
        plugin.channelStore ||= BdApi.Webpack?.getStore?.("ChannelStore");
        const name = plugin.channelStore?.getChannel?.(channelId)?.name;
        if (name) return name;
    } catch {}
    return plugin.settings.areas?.[channelId]?.name || String(channelId);
}

function getAreaTopic(plugin, channelId) {
    try {
        plugin.channelStore ||= BdApi.Webpack?.getStore?.("ChannelStore");
        if (!channelId) channelId = plugin.currentChannelId();
        if (!channelId || !plugin.channelStore?.getChannel) return null;
        return areaTopicFor(channelId, id => plugin.channelStore.getChannel(id));
    } catch {return null;} // Missing Discord internals must not block translation.
}

function areaAncestry(plugin, channelId) {
    const ids = [];
    for (let id = String(channelId || ""); id && ids.length < 5 && !ids.includes(id);) {
        ids.push(id);
        try {
            plugin.channelStore ||= BdApi.Webpack?.getStore?.("ChannelStore");
            id = String(plugin.channelStore?.getChannel?.(id)?.parent_id || "");
        } catch {break;}
    }
    return ids;
}

function readMessage(plugin, channelId, messageId, onConflict = null) {
    try {
        const message = BdApi.Webpack?.getStore?.("MessageStore")?.getMessage?.(channelId, messageId);
        if (!message) return null;
        return belongsToChannel(message, channelId) && String(message.id) === String(messageId) ? message : onConflict;
    }
    catch {return null;}
}

function loadedMessages(plugin, channelId) {
    try {
        const collection = BdApi.Webpack?.getStore?.("MessageStore")?.getMessages?.(channelId);
        const messages = Array.isArray(collection) ? collection : collection?.toArray?.();
        return Array.isArray(messages) ? messages.filter(message => belongsToChannel(message, channelId)) : [];
    } catch {return [];}
}

function replyRecord(plugin, message, channelId, reference = null) {
    // Validate every representation before choosing one. Only the envelope
    // refers to this quote. A quoted message can itself reply to someone else.
    const envelopes = [message].flat().filter(Boolean);
    const messages = envelopes.map(item => item.message || item);
    const wrappers = envelopes.filter(item => item.message);
    const refs = [reference, ...wrappers.map(item => [item.messageReference, item.message_reference])].flat().filter(Boolean);
    const sources = [...refs, ...envelopes, ...messages];
    const ids = sources.flatMap(item => [item.messageId, item.message_id]);
    ids.push(...messages.map(item => item.id), ...wrappers.map(item => item.id));
    const keys = new Set(ids.filter(value => value != null).map(String));
    const [id] = keys;
    if (!id) return null;
    if (keys.size !== 1 || !channelId || sources.some(item => !belongsToChannel(item, channelId))) return unavailableReply(id);
    // A channel-scoped lookup can verify a quote with no channel metadata.
    // Unattributed preview text alone cannot establish the source.
    // A conflicting store result must also block fallback to the preview.
    const stored = plugin.readMessage(channelId, id, unavailableReply(id));
    const hasChannel = item => item.channel_id != null || item.channelId != null || item.channel?.id != null;
    const verifiedRef = refs.some(item => hasChannel(item) && String(item.messageId ?? item.message_id) === id);
    const original = stored || messages.find((item, index) => String(item.id) === id &&
        (verifiedRef || hasChannel(item) || hasChannel(envelopes[index])) && typeof (item.content ?? item.text) === "string");
    const record = sourceRecord(original, channelId);
    if (!record || record.id !== id) return unavailableReply(id);
    return {...record, text: referenceExcerpt(record.text, 3000), truncated: record.text.length > 3000};
}

function readReply(plugin, channelId, messageId) {
    const message = plugin.readMessage(channelId, messageId);
    if (!message || String(message.id) !== String(messageId) || !belongsToChannel(message, channelId)) return null;
    if (!message.referencedMessage && !message.referenced_message && !message.messageReference && !message.message_reference) return null;
    return plugin.replyRecord([message.referencedMessage, message.referenced_message], channelId,
        [message.messageReference, message.message_reference]);
}

function pendingReply(plugin, channelId) {
    try {return BdApi.Webpack?.getStore?.("PendingReplyStore")?.getPendingReply?.(channelId) || null;}
    catch {return null;}
}

function outgoingContext(plugin, channelId) {
    const pending = plugin.pendingReply(channelId);
    const reply = pending ? plugin.replyRecord(pending, channelId) : null;
    const references = [];
    if (typeof document !== "undefined") {
        for (const node of document.querySelectorAll('[id^="message-content-"]')) {
            const id = node.id.slice("message-content-".length);
            const row = node.closest?.('[id^="chat-messages-"]');
            if (row?.id !== `chat-messages-${channelId}-${id}`) continue;
            const message = plugin.readMessage(channelId, id);
            const text = message?.content ?? plugin.autoTranslator?.originalFor(id, channelId) ?? node.textContent;
            if (text?.trim()) references.push(message || {id, channelId, text});
        }
    }
    const speaker = BdApi.Webpack?.getStore?.("UserStore")?.getCurrentUser?.()?.id || "unknown";
    return referenceContext({channelId, sentAt: new Date().toISOString(), speaker},
        [...references, ...plugin.loadedMessages(channelId)], reply, true);
}

module.exports = {currentUserId, currentChannelId, areaName, getAreaTopic, areaAncestry, readMessage, loadedMessages, replyRecord, readReply, pendingReply, outgoingContext};
