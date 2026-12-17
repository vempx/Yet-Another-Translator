"use strict";
const {uiError, uiMessage} = require("../ui/i18n.cjs");

function abortError() {
    return Object.assign(uiError("已取消请求。"), {name: "AbortError"});
}

// Use the host-supported transport; plugin runtimes need not expose Node built-ins.
function hostFetch(url, options) {
    if (typeof BdApi === "undefined" || typeof BdApi.Net?.fetch !== "function") {
        throw uiError("此 BetterDiscord 版本未提供 BdApi.Net.fetch，请更新 BetterDiscord 后重试。");
    }
    return BdApi.Net.fetch(url, options);
}

function requestJson(url, {method = "GET", body, apiKey = "", timeoutMs = 120000, signal, fetchImpl = hostFetch} = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const controller = new AbortController();
        const headers = {Accept: "application/json"};
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        let settled = false;
        let timer;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
            if (error) reject(error); else resolve(value);
        };
        // Settle promptly even if an older host transport delays abort notification.
        const cancel = () => {finish(abortError()); controller.abort();};
        signal?.addEventListener("abort", cancel, {once: true});
        timer = setTimeout(() => {
            finish(uiError("请求超时，可在设置中增加超时秒数。"));
            controller.abort();
        }, timeoutMs);
        (async () => {
            try {
                const response = await fetchImpl(url, {
                    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
                    signal: controller.signal, timeout: timeoutMs,
                    redirect: "manual", maxRedirects: 0
                });
                if (settled) return;
                if (response.status < 200 || response.status >= 300) {
                    const hint = {401: uiMessage("API Key 无效。"), 403: uiMessage("API Key 无权访问。"), 404: uiMessage("请检查接口地址和模型名称。"), 503: uiMessage("模型可能仍在加载，请稍后重试。")}[response.status] || uiMessage("serverHint");
                    throw uiError("httpError", {status: response.status, hint});
                }
                const buffer = await response.arrayBuffer();
                if (settled) return;
                if (buffer.byteLength > 2 * 1024 * 1024) throw uiError("服务响应超过 2 MB，无法处理。");
                let value;
                try { value = JSON.parse(new TextDecoder().decode(buffer)); }
                catch { throw uiError("invalidResponse"); }
                finish(null, value);
            } catch (error) {
                const code = error?.code || error?.cause?.code;
                finish(code === "ECONNREFUSED"
                    ? uiError("connectionFailed") : error);
            }
        })();
    });
}

module.exports = {abortError, hostFetch, requestJson};
