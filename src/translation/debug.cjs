"use strict";


class DebugLogger {
    constructor(currentSettings = null, onError = null, maxBytes = 10 * 1024 * 1024) {
        this.currentSettings = currentSettings; this.onError = onError; this.maxBytes = maxBytes;
        this.queue = Promise.resolve(); this.pending = 0; this.sequence = 0; this.lastError = null;
        this.session = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    }
    operation(settings, info) {
        const current = this.currentSettings?.() || settings;
        if (!current.debugEnabled || !current.debugLogPath) return null;
        const destination = current.debugLogPath, started = Date.now();
        const kind = ["manual", "outgoing", "automatic", "connection_test"].includes(info.kind) ? info.kind : "manual";
        const labels = {manual: "手动翻译 / Manual", outgoing: "发送翻译 / Outgoing", automatic: "自动翻译 / Automatic", connection_test: "连接测试 / Connection test"};
        const operation = {id: `${this.session}-${++this.sequence}`, model: settings.model || null, phase: "initial", requests: 0};
        operation.emit = (event, details = {}) => {
            try {
                const active = this.currentSettings?.() || settings;
                if (!active.debugEnabled || active.debugLogPath !== destination) return;
                const redact = value => {
                    if (typeof value === "string") {
                        if (/^data:image\/[^,]+;base64,/i.test(value)) return value.slice(0, value.indexOf(",") + 1) + "[IMAGE DATA OMITTED]";
                        for (const secret of new Set([settings.apiKey, active.apiKey].filter(Boolean))) value = value.split(secret).join("[REDACTED]");
                        return value;
                    }
                    if (Array.isArray(value)) return value.map(redact);
                    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) =>
                        [key, /^(?:authorization|api[-_]?key|reasoning_content)$/i.test(key) ? "[REDACTED]" : redact(item)]));
                    return value;
                };
                const now = new Date();
                // Evaluate diagnostic projections inside this boundary, never in the request path.
                const fields = typeof details === "function" ? details() : details;
                const record = redact({schemaVersion: 2, timestamp: now.toISOString(), localTime: now.toString(), operationId: operation.id,
                    translationType: kind, translationLabel: labels[kind], event, provider: settings.providerMode, endpoint: settings.baseUrl,
                    model: operation.model, targetLanguage: settings.targetLanguage, channelId: info.channelId || null, messageId: info.messageId || null,
                    ...(event === "operation_start" ? {originalText: info.originalText, task: info.task, image: info.image, imageId: info.imageId} : {}), phase: operation.phase, elapsedMs: Date.now() - started, ...fields});
                this.write(destination, record, () => {
                    const latest = this.currentSettings?.() || settings;
                    return latest.debugEnabled === true && latest.debugLogPath === destination;
                });
            } catch {this.failed("LOG_FORMAT_ERROR");}
        };
        operation.emit("operation_start"); return operation;
    }
    format(record) {
        const block = (text, language = "text") => {
            text = String(text); const longest = Math.max(2, ...(text.match(/`+/g) || []).map(value => value.length));
            const fence = "`".repeat(longest + 1); return `${fence}${language}\n${text}\n${fence}\n`;
        };
        let output = `\n## ${record.timestamp} | ${record.translationLabel} | ${record.event} | ${record.operationId}\n\n`;
        output += block(JSON.stringify(record, null, 2), "json");
        return output;
    }
    write(file, record, enabled) {
        if (this.pending >= 256) {this.failed("LOG_QUEUE_FULL"); return;}
        this.pending++;
        this.queue = this.queue.then(async () => {
            if (!enabled()) return;
            const hostFs = require("fs"), path = require("path");
            // BetterDiscord exposes a limited bridge without fs.promises or appendFile.
            // Keep serialization, using native promises where available and supported sync bridges otherwise.
            const call = async (method, fallback, ...args) => {
                try {
                    if (typeof hostFs.promises?.[method] === "function") return await hostFs.promises[method](...args);
                    if (typeof hostFs[fallback] !== "function") throw Object.assign(new Error("Unsupported filesystem operation"), {code: "LOG_API_UNAVAILABLE"});
                    return hostFs[fallback](...args);
                } catch (error) {
                    // Electron's bridge may preserve the message but drop Node error properties.
                    if (!error.code) error.code = String(error.message).match(/\b(ENOENT|EACCES|EPERM|ENOTDIR|EISDIR|EEXIST|ENOSPC|EROFS|EBUSY|EMFILE)\b/)?.[1];
                    throw error;
                }
            };
            const fs = {
                mkdir: (...args) => call("mkdir", "mkdirSync", ...args), lstat: (...args) => call("lstat", "lstatSync", ...args),
                unlink: (...args) => call("unlink", "unlinkSync", ...args), rename: (...args) => call("rename", "renameSync", ...args),
                appendFile: (target, text, options) => typeof hostFs.promises?.appendFile === "function"
                    ? call("appendFile", "appendFileSync", target, text, options)
                    : call("writeFile", "writeFileSync", target, text, {...options, flag: "a"})
            };
            const missing = error => {if (error.code !== "ENOENT") throw error; return null;};
            const bytes = this.format(record);
            await fs.mkdir(path.dirname(file), {recursive: true, mode: 0o700});
            const stat = await fs.lstat(file).catch(missing);
            if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw Object.assign(new Error("Invalid log file"), {code: "INVALID_LOG_FILE"});
            if (!enabled()) return;
            // BetterDiscord returns the Buffer constructor directly; Node returns {Buffer}.
            const bufferModule = require("buffer"), BufferType = bufferModule.Buffer || bufferModule;
            if (typeof BufferType.byteLength !== "function") throw Object.assign(new Error("UTF-8 byte counter unavailable"), {code: "LOG_BUFFER_UNAVAILABLE"});
            if (stat && stat.size + BufferType.byteLength(bytes, "utf8") > this.maxBytes) {
                // Only rotate the explicitly configured log and its three numbered backups.
                await fs.unlink(file + ".3").catch(missing);
                for (const index of [2, 1]) await fs.rename(file + "." + index, file + "." + (index + 1)).catch(missing);
                await fs.rename(file, file + ".1");
            }
            if (!enabled()) return;
            await fs.appendFile(file, bytes, {encoding: "utf8", mode: 0o600}); this.lastError = null;
        }).catch(error => this.failed(error.code || "LOG_WRITE_ERROR")).finally(() => {this.pending--;});
    }
    failed(code) {
        if (this.lastError === code) return;
        this.lastError = code;
        try {this.onError?.(code);} catch { /* Debug notifications must never break translation. */ }
    }
    flush() {return this.queue;}
}

module.exports = {DebugLogger};
