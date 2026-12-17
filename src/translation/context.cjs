"use strict";


function referenceExcerpt(text, size) {
    if (text.length <= size) return text;
    // Keep the conclusion as well as the introduction; never modify the target message.
    const marker = "\n…\n", head = Math.floor((size - marker.length) / 3);
    return text.slice(0, head) + marker + text.slice(-(size - marker.length - head));
}

// IDs stay local. Only the relationship between speakers matters in a prompt.
function compactReference(context) {
    if (!context) return null;
    const {target, reply} = context;
    const speakers = new Map();
    const speaker = row => {
        const id = row?.speaker;
        if (!id || id === "unknown") return null;
        if (!speakers.has(id)) speakers.set(id, String.fromCharCode(65 + speakers.size));
        return speakers.get(id);
    };
    const time = Date.parse(target?.sentAt);
    const seconds = row => {
        const delta = Date.parse(row.sentAt) - time;
        return Number.isFinite(delta) ? Math.round(delta / 1000) : null;
    };
    const data = {};
    if (target) data.target = {speaker: speaker(target), contentScope: target.contentScope};
    if (reply) data.reply = {speaker: speaker(reply), seconds: seconds(reply), text: reply.text,
        truncated: reply.truncated || undefined, missing: reply.missing || undefined, omittedForBudget: reply.omittedForBudget || undefined};
    for (const side of ["before", "after"]) {
        const rows = (context[side] || []).filter(row => row.text && row.reference !== "reply");
        if (rows.length) data[side] = rows.map(row => [speaker(row), seconds(row), row.text]);
    }
    return data.reply || data.before || data.after || target?.contentScope ? data : null;
}

function sourceTime(message) {
    const value = message.sentAt ?? message.timestamp;
    try {
        const parsed = value?.toISOString?.() || (value ? new Date(value).toISOString() : null);
        if (parsed) return parsed;
    } catch {} // Invalid or absent timestamps remain explicitly unknown.
    const id = String(message.id || "").replace(/^message-content-/, "");
    return /^\d{15,22}$/.test(id) ? new Date(Number((BigInt(id) >> 22n) + 1420070400000n)).toISOString() : null;
}

// Discord may expose either spelling, or omit the channel on embedded replies.
// When both forms exist they must agree with the channel that owns the request.
function belongsToChannel(message, channelId) {
    return (message?.channel_id == null || String(message.channel_id) === String(channelId)) &&
        (message?.channelId == null || String(message.channelId) === String(channelId)) &&
        (message?.channel?.id == null || String(message.channel.id) === String(channelId));
}

function unavailableReply(id) {
    return {id: String(id || ""), missing: true, sentAt: null, speaker: "unknown"};
}

function sourceRecord(message, channelId) {
    if (!message || !belongsToChannel(message, channelId)) return null;
    const text = message.content ?? message.text;
    if (typeof text !== "string" || !message.id) return null;
    return {id: String(message.id).replace(/^message-content-/, ""), channelId: String(message.channel_id || message.channelId || channelId),
        text, sentAt: sourceTime(message), speaker: String(message.author?.id || message.speaker || "unknown")};
}

function orderedReferences(records, channelId) {
    const unique = new Map();
    for (const record of records) {
        const normalized = sourceRecord(record, channelId);
        if (normalized && normalized.channelId === String(channelId)) unique.set(normalized.id, normalized);
    }
    return [...unique.values()].map((record, index) => ({record, index})).sort((a, b) => {
        if (a.record.sentAt && b.record.sentAt) {
            const time = a.record.sentAt.localeCompare(b.record.sentAt);
            if (time) return time;
            if (/^\d+$/.test(a.record.id) && /^\d+$/.test(b.record.id)) return BigInt(a.record.id) < BigInt(b.record.id) ? -1 : BigInt(a.record.id) > BigInt(b.record.id) ? 1 : 0;
        }
        if (Boolean(a.record.sentAt) !== Boolean(b.record.sentAt)) return a.record.sentAt ? -1 : 1;
        return a.index - b.index;
    }).map(item => item.record);
}

const REFERENCE_WINDOW_MS = 30 * 60 * 1000;

function referenceContext(target, records, reply = null, outgoing = false) {
    const channelId = target.channelId ?? target.channel_id;
    if (reply && (reply.missing || !channelId || (reply.channelId == null && reply.channel_id == null) ||
        !belongsToChannel(reply, channelId))) reply = unavailableReply(reply.id);
    // Historical messages use their own clock. Explicit same-channel quotes may
    // be much older. Keep the count limit as a fallback for unknown timestamps.
    const sentAt = sourceTime(target);
    const time = Date.parse(sentAt);
    const ordered = orderedReferences(records, channelId).filter(record => {
        if (reply?.missing && record.id === reply.id) return false;
        const delta = Date.parse(record.sentAt) - time;
        return !Number.isFinite(delta) || Math.abs(delta) <= REFERENCE_WINDOW_MS;
    });
    const id = String(target.id || "").replace(/^message-content-/, "");
    const index = outgoing ? ordered.length : ordered.findIndex(item => item.id === id);
    const reference = record => record.id === reply?.id && record.channelId === reply?.channelId
        ? {id: record.id, sentAt: record.sentAt, speaker: record.speaker, reference: "reply"}
        : {...record, text: referenceExcerpt(record.text, 1000), truncated: record.text.length > 1000};
    return {target: {id: id || null, sentAt, speaker: target.speaker || "unknown", ...(outgoing ? {draft: true} : {})},
        before: ordered.slice(Math.max(0, index - (outgoing ? 6 : 3)), Math.max(0, index)).map(reference),
        after: outgoing || index < 0 ? [] : ordered.slice(index + 1, index + 3).map(reference),
        ...(reply ? {reply} : {})};
}

function areaTopicFor(channelId, getChannel) {
    const channel = getChannel(channelId);
    // Private conversations have no named discussion area; do not send participant names.
    if (!channel || [1, 3].includes(channel.type)) return null;
    const name = value => typeof value === "string" ? value.trim().slice(0, 200) : "";
    const parent = channel.parent_id ? getChannel(channel.parent_id) : null;
    const thread = [10, 11, 12].includes(channel.type);
    const topic = {};
    const channelName = name(thread ? parent?.name : channel.name);
    if (channelName) topic.channelName = channelName;
    if (thread) {
        const threadTitle = name(channel.name);
        if (threadTitle) topic.threadTitle = threadTitle;
        if ([15, 16].includes(parent?.type) && channelName) topic.forumName = channelName;
    }
    const category = thread && parent?.parent_id ? getChannel(parent.parent_id) : parent;
    if (category?.type === 4 && name(category.name)) topic.categoryName = name(category.name);
    return Object.keys(topic).length ? topic : null;
}

module.exports = {referenceExcerpt, compactReference, belongsToChannel, unavailableReply, sourceTime, sourceRecord, orderedReferences, referenceContext, areaTopicFor};
