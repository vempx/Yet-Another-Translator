"use strict";
const {DebugLogger} = require("./debug.cjs");
const {abortError, hostFetch, requestJson} = require("./http.cjs");
const {uiError} = require("../ui/i18n.cjs");

class RequestScheduler {
    constructor(fetchImpl = hostFetch, debugSettings = null, debugError = null) {
        this.fetchImpl = fetchImpl;
        this.debugLogger = new DebugLogger(debugSettings, debugError);
        this.controllers = new Set();
        this.inflight = new Map();
        this.generationTasks = new Set();
        this.generationEpoch = 0;
        this.active = 0;
        this.sendWaiters = [];
    }

    modelIds(response) {
        return Array.isArray(response?.data)
            ? response.data.filter(item => typeof item?.id === "string" && item.id.trim()).map(item => item.id) : [];
    }

    cancelAll() {
        this.generationEpoch++;
        for (const waiter of [...this.sendWaiters]) waiter.cancel();
        for (const task of this.generationTasks) task.controller.abort();
        this.inflight.clear();
        for (const controller of this.controllers) controller.abort();
    }

    // Only sends wait; background work remains bounded by the two active slots.
    waitForSendSlot(signal, timeoutMs) {
        if (signal?.aborted) return Promise.reject(abortError());
        if (this.sendWaiters.length >= 8) return Promise.reject(uiError("已有两个请求正在运行，请等待完成后重试。"));
        return new Promise((resolve, reject) => {
            let timer, settled = false;
            const finish = error => {
                if (settled) return;
                settled = true; clearTimeout(timer); signal?.removeEventListener("abort", waiter.cancel);
                const index = this.sendWaiters.indexOf(waiter); if (index >= 0) this.sendWaiters.splice(index, 1);
                if (error) reject(error); else {this.active++; resolve();}
            };
            const waiter = {cancel: () => finish(abortError()), grant: () => finish()};
            this.sendWaiters.push(waiter);
            signal?.addEventListener("abort", waiter.cancel, {once: true});
            timer = setTimeout(() => finish(uiError("请求超时，可在设置中增加超时秒数。")), Math.min(30000, timeoutMs));
        });
    }

    drainSendWaiters() {
        while (this.active < 2 && this.sendWaiters.length) this.sendWaiters[0].grant();
    }

    async run(settings, signal, action, debug = null, outgoing = false) {
        const epoch = this.generationEpoch;
        const deadline = Date.now() + settings.timeoutSeconds * 1000;
        if (signal?.aborted) throw abortError();
        if (this.active >= 2 || this.sendWaiters.length) {
            if (!outgoing) throw uiError("已有两个请求正在运行，请等待完成后重试。");
            await this.waitForSendSlot(signal, settings.timeoutSeconds * 1000);
        } else this.active++;
        if (signal?.aborted || epoch !== this.generationEpoch) {
            this.active--; this.drainSendWaiters(); throw abortError();
        }
        const controller = new AbortController();
        const cancel = () => controller.abort();
        signal?.addEventListener("abort", cancel, {once: true});
        this.controllers.add(controller);
        // The deadline includes send waiting, model discovery and generation.
        const request = async (route, body) => {
            const requestId = debug ? `${debug.id}.${++debug.requests}` : null, started = Date.now();
            debug?.emit("api_request", {requestId, route, requestBody: body || null, referenceSelection: debug?.selection, modelInvoked: route === "/chat/completions"});
            try {
                const response = await requestJson(`${settings.baseUrl}${route}`, {
                    method: body === undefined ? "GET" : "POST", body, fetchImpl: this.fetchImpl,
                    apiKey: settings.apiKey, signal: controller.signal,
                    timeoutMs: Math.max(1, deadline - Date.now())
                });
                debug?.emit("api_response", () => {
                    const usage = response?.usage;
                    return {requestId, route, durationMs: Date.now() - started,
                        usage: usage ? {prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
                            reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens} : null,
                        finishReason: response?.choices?.[0]?.finish_reason || null, responseText: response?.choices?.[0]?.message?.content || null,
                        inputTokens: route === "/chat/completions/input_tokens" ? response?.input_tokens : undefined,
                        models: route === "/models" ? this.modelIds(response) : undefined};
                });
                return response;
            } catch (error) {
                debug?.emit("api_error", {requestId, route, durationMs: Date.now() - started, error: {name: error.name, code: error.code, message: error.message}});
                throw error;
            }
        };
        try {
            const result = await action(request);
            if (controller.signal.aborted) throw abortError();
            return result;
        }
        finally {
            this.controllers.delete(controller);
            signal?.removeEventListener("abort", cancel);
            this.active--; this.drainSendWaiters();
        }
    }

    sharedGeneration(key, signal, action, refresh = false) {
        if (signal?.aborted) return Promise.reject(abortError());
        let task = !refresh && this.inflight.get(key);
        if (!task || task.controller.signal.aborted) {
            task = {controller: new AbortController(), users: 0};
            this.generationTasks.add(task);
            if (!refresh) this.inflight.set(key, task);
            task.promise = Promise.resolve().then(() => action(task.controller.signal)).finally(() => {
                this.generationTasks.delete(task);
                if (this.inflight.get(key) === task) this.inflight.delete(key);
            });
        }
        task.users++;
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (error, value) => {
                if (settled) return;
                settled = true; signal?.removeEventListener("abort", cancel);
                if (--task.users === 0) task.controller.abort();
                if (error) reject(error); else resolve(value);
            };
            const cancel = () => finish(abortError());
            signal?.addEventListener("abort", cancel, {once: true});
            task.promise.then(value => finish(null, value), error => finish(error));
        });
    }
}

module.exports = {RequestScheduler};
