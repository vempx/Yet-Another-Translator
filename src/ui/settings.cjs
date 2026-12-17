"use strict";
const {mergeAreaEdits, validAreaId} = require("../core/areas.cjs");
const {LANGUAGES} = require("../core/languages.cjs");
const {NAME} = require("../core/metadata.cjs");
const {PROVIDER_FIELDS, switchProviderSettings} = require("../core/settings.cjs");
const {areaDefaults, checkRecommendedGlossary, glossaryView} = require("../features/preferences.cjs");
const {areaSwitch, renderAreaSettings} = require("./area-settings.cjs");
const {INPUT_PANEL_EVENTS, bindSettingsFooter} = require("./forms.cjs");
const {I18n, errorForUi, languageLabel, t, uiMessage, uiText, useUiLocale} = require("./i18n.cjs");
const {CSS} = require("./styles.cjs");

function getSettingsPanel(plugin) {
    // BetterDiscord allows opening settings while the plugin is disabled.
    if (!plugin.api) {
        plugin.api = new BdApi(NAME);
        plugin.loadSettings();
    }
    // Repeated host renders must reuse the same component type, otherwise
    // React remounts the inputs and drops their focus and unsaved draft.
    if (plugin.settingsPanelComponent) return BdApi.React.createElement(plugin.settingsPanelComponent);
    const React = BdApi.React;
    const h = React.createElement;
    function Settings() {
        const useFooterEffect = React.useLayoutEffect || React.useEffect;
        useUiLocale(React);
        const [draft, setDraft] = React.useState({...plugin.settings});
        const [status, setStatus] = React.useState("");
        const [error, setError] = React.useState("");
        const [busy, setBusy] = React.useState(false);
        const [connectionFeedback, setConnectionFeedback] = React.useState(null);
        const [glossaryChecks, setGlossaryChecks] = React.useState({});
        const checks = React.useRef(new Map());
        const draftRef = React.useRef({...plugin.settings});
        const dirtyFields = React.useRef(new Set());
        const areaEdits = React.useRef(new Map());
        const currentAreaId = React.useRef(plugin.currentChannelId()).current;
        const resetTargets = React.useRef(false);
        const panel = React.useRef(null), footer = React.useRef(null), actions = React.useRef(null);
        const mounted = React.useRef(false);
        const request = React.useRef(null);
        const edit = (key, value) => {
            setConnectionFeedback(null);
            dirtyFields.current.add(key);
            draftRef.current = {...draftRef.current, [key]: value};
            setDraft(previous => ({...previous, [key]: value}));
        };
        const mergeDraft = saved => {
            const input = {...saved, areas: mergeAreaEdits(saved.areas, areaEdits.current, id => areaDefaults(plugin, id))};
            for (const key of dirtyFields.current) input[key] = draftRef.current[key];
            return input;
        };
        const replaceDraft = next => {
            // Parent changes and external menu edits can also change a child's
            // effective path. Discard completed results and any late responses.
            for (const [id, check] of checks.current) {
                if (!next.areas[id] || glossaryView(plugin, next.areas, id).path !== check.path) {
                    checks.current.delete(id);
                    setGlossaryChecks(previous => {
                        const remaining = {...previous}; delete remaining[id]; return remaining;
                    });
                }
            }
            draftRef.current = next;
            setDraft(next);
        };
        const save = () => {
            try {
                const input = mergeDraft(plugin.settings);
                const value = plugin.saveSettings(input, {resetTargets: resetTargets.current});
                for (const [id, patch] of areaEdits.current) {
                    if (patch && ("glossaryEnabled" in patch || "glossaryPath" in patch)) void checkRecommendedGlossary(plugin, id);
                }
                dirtyFields.current.clear(); areaEdits.current.clear(); resetTargets.current = false;
                replaceDraft({...value}); setStatus(uiMessage("settingsSaved", {url: value.baseUrl})); setError("");
                return true;
            } catch (error) {setError(errorForUi(error)); setStatus(""); return false;}
        };
        const cancel = () => {
            request.current?.abort(); dirtyFields.current.clear(); areaEdits.current.clear(); resetTargets.current = false;
            replaceDraft({...plugin.settings}); setError(""); setStatus("");
        };
        actions.current = {save, cancel, busy};
        useFooterEffect(() => {
            mounted.current = true;
            plugin.settingsMounts = (plugin.settingsMounts || 0) + 1;
            plugin.installInputFocusGuard(); plugin.api.DOM.addStyle(CSS);
            const stopped = () => {request.current?.abort();};
            plugin.listeners.add(stopped);
            const unsubscribe = plugin.settingsStore.subscribe(saved => replaceDraft(mergeDraft(saved)));
            footer.current = bindSettingsFooter(panel.current, actions);
            return () => {
                unsubscribe();
                mounted.current = false; request.current?.abort(); footer.current?.cleanup(); plugin.listeners.delete(stopped);
                plugin.settingsMounts--; plugin.releaseSettingsResources();
            };
        }, []);
        useFooterEffect(() => {footer.current?.refresh();}, [busy, I18n.locale()]);
        React.useEffect(() => {if (error) panel.current?.querySelector('[role="alert"]')?.scrollIntoView?.({block: "nearest"});}, [error]);
        const test = async () => {
            if (request.current) return;
            const controller = new AbortController(); request.current = controller;
            setBusy(true); setStatus(""); setError(""); setConnectionFeedback(null);
            try {
                const result = await plugin.client.testConnection({...draftRef.current}, controller.signal);
                if (mounted.current && !controller.signal.aborted) setConnectionFeedback({message: result.generated ? uiMessage("onlineConnectionSuccess", {model: result.models[0]}) : uiMessage("connectionSuccess", {models: result.models.join(", ")})});
            } catch (error) {if (mounted.current && !controller.signal.aborted) setConnectionFeedback({failed: true, message: errorForUi(error)});}
            finally {request.current = null; if (mounted.current) setBusy(false);}
        };
        const updateField = key => event => edit(key, event.currentTarget?.value ?? event.target.value);
        const changeProvider = event => {
            const mode = event.currentTarget?.value ?? event.target.value;
            const next = switchProviderSettings(draftRef.current, mode);
            for (const key of ["providerMode", "providerProfiles", ...PROVIDER_FIELDS]) dirtyFields.current.add(key);
            draftRef.current = next; setDraft(next); setError(""); setStatus(""); setConnectionFeedback(null);
        };
        const changeDefaultLanguage = updateField("targetLanguage");
        const field = (key, label, note, type = "text", extra = {}) => {
            const update = updateField(key);
            return h("label", {key}, label,
                h("input", {type, name: key, value: draft[key], dir: "ltr", ...extra, disabled: busy,
                    onInput: update, onChange: update}),
                note && h("span", {className: "lt-note"}, note));
        };
        const updateArea = (id, patch) => {
            if (!validAreaId(id)) return;
            const edits = areaEdits.current;
            edits.set(id, patch === null ? null : {...edits.get(id), ...patch});
            replaceDraft(mergeDraft(plugin.settings));
        };
        const checkGlossary = async (id, filePath) => {
            if (busy) return;
            setBusy(true);
            const check = {path: filePath};
            checks.current.set(id, check);
            const result = (message, failed = false) => {
                if (checks.current.get(id) !== check) return;
                setGlossaryChecks(previous => ({...previous, [id]: {path: filePath, message, failed}}));
            };
            result(uiMessage("正在检查术语表…"));
            try {
                const data = await plugin.glossaryStore.load(filePath);
                if (mounted.current) result(uiMessage("glossaryValid", {name: data.name, count: data.entries.length}));
            } catch (e) {if (mounted.current) result(errorForUi(e), true);}
            finally {if (mounted.current) setBusy(false);}
        };
        return h("div", {className: "lt-panel", ref: panel, "data-yet-another-translator-panel": "true", dir: I18n.locale() === "ar" ? "rtl" : "ltr", ...INPUT_PANEL_EVENTS},
            h("h2", null, t("settingsHeading")),
            h("p", null, t("settingsIntro")),
            plugin.settingsLoadWarning && h("p", {role: "status", className: "lt-note"}, t("settingsRecovered")),
            plugin.settingsLoadError && h("p", {role: "alert", className: "lt-error"}, uiText(plugin.settingsLoadError)),
            h("section", {className: "lt-settings-section", "data-lt-settings-section": "messages", "aria-labelledby": "lt-settings-messages"},
                h("h3", {id: "lt-settings-messages"}, t("settingsMessages")),
                h("label", null,
                    areaSwitch(h, "autoTranslateCurrentArea", draft.areas[currentAreaId]?.autoTranslate === true,
                        busy || !validAreaId(currentAreaId), autoTranslate => updateArea(currentAreaId, {autoTranslate})),
                    t("areaAutoLabel") + (currentAreaId ? ` · ${plugin.areaName(currentAreaId)}` : ""),
                    h("div", {className: "lt-note"}, t("areaAutoHelp"))
                ),
                h("label", null, h("input", {type: "checkbox", name: "autoTranslateShowOriginal", role: "switch", checked: draft.autoTranslateShowOriginal === true, disabled: busy,
                    onChange: event => edit("autoTranslateShowOriginal", event.target.checked)}), t("autoTranslateShowOriginal"), h("span", {className: "lt-note"}, t("autoTranslateShowOriginalHelp"))),
                h("label", null, h("input", {type: "checkbox", name: "skipOwnMessages", role: "switch", checked: draft.skipOwnMessages !== false, disabled: busy,
                    onChange: event => edit("skipOwnMessages", event.target.checked)}), t("skipOwnMessages"), h("span", {className: "lt-note"}, t("skipOwnMessagesHelp"))),
                h("label", null, t("默认目标语言"),
                    h("select", {name: "targetLanguage", value: draft.targetLanguage, disabled: busy,
                        onInput: changeDefaultLanguage, onChange: changeDefaultLanguage},
                        h("option", {value: "简体中文"}, languageLabel("简体中文")),
                        LANGUAGES.filter(([value]) => value !== "简体中文").map(([value]) => h("option", {key: value, value}, languageLabel(value))),
                        !LANGUAGES.some(([value]) => value === draft.targetLanguage) &&
                            h("option", {value: draft.targetLanguage}, t("savedLanguage", {language: draft.targetLanguage}))),
                    h("span", {className: "lt-note"}, t("settingsChangesHelp")),
                    h("div", {className: "lt-actions"}, h("button", {type: "button", disabled: busy, onClick: () => {resetTargets.current = true; dirtyFields.current.add("targetLanguage"); setStatus(uiMessage("settingsChangesHelp"));}}, t("applyDefaultLanguage")))),
            ),
            h("section", {className: "lt-settings-section", "data-lt-settings-section": "outgoing", "aria-labelledby": "lt-settings-outgoing"},
                h("h3", {id: "lt-settings-outgoing"}, t("settingsOutgoing")),
                h("label", null, t("翻译发送目标语言"),
                    h("select", {name: "outgoingLanguage", value: draft.outgoingLanguage, disabled: busy,
                        onChange: updateField("outgoingLanguage")},
                        LANGUAGES.map(([value]) => h("option", {key: value, value}, languageLabel(value)))),
                    h("span", {className: "lt-note"}, t("settingsChangesHelp"))),
                h("label", null,
                    h("input", {type: "checkbox", name: "outgoingIncludeOriginal", role: "switch", checked: draft.outgoingIncludeOriginal === true, disabled: busy,
                        onChange: event => edit("outgoingIncludeOriginal", event.target.checked)}), t("includeOriginal"), h("span", {className: "lt-note"}, t("settingsChangesHelp"))),
            ),
            h("section", {className: "lt-settings-section", "data-lt-settings-section": "model", "aria-labelledby": "lt-settings-model"},
                h("h3", {id: "lt-settings-model"}, t("settingsModel")),
                h("label", null, t("providerMode"), h("select", {name: "providerMode", value: draft.providerMode || "local", disabled: busy,
                    onChange: changeProvider}, h("option", {value: "local"}, t("localProvider")), h("option", {value: "online"}, t("onlineProvider")), h("option", {value: "deepseek"}, t("deepseekProvider")))),
                field("baseUrl", t("serviceAddress"), t("serviceHelp")),
                field("model", t("模型名称 / 别名"), t(draft.providerMode === "deepseek" ? "deepseekModelHelp" : "modelHelp")),
                draft.providerMode === "deepseek" && h("p", {className: "lt-note"}, t("deepseekVisionHelp")),
                draft.providerMode !== "local" && h("p", {className: "lt-note"}, t("transmissionNotice")),
                field("apiKey", t("API Key（可选）"), t("仅在服务器启用鉴权时填写；该值保存在 BetterDiscord 本地配置中，未加密。"), "password", {autoComplete: "off"}),
                draft.providerMode === "deepseek" && h("div", null,
                    h("label", null, h("input", {type: "checkbox", name: "deepseekThinking", checked: draft.deepseekThinking === true, disabled: busy,
                        onChange: event => edit("deepseekThinking", event.target.checked)}), t("deepseekThinking")),
                    h("label", null, t("deepseekEffort"), h("select", {name: "deepseekReasoningEffort", value: draft.deepseekReasoningEffort || "high", disabled: busy || !draft.deepseekThinking,
                        onChange: updateField("deepseekReasoningEffort")},
                        [["low", "effortLow"], ["high", "effortHigh"], ["max", "effortMax"]].map(([value, label]) => h("option", {key: value, value}, t(label))))),
                    h("p", {className: "lt-note"}, t("deepseekHelp"))),
                h("div", {className: "lt-actions"},
                    h("button", {onClick: test, disabled: busy}, busy && request.current ? t("连接中…") : t("测试连接"))
                ),
                connectionFeedback && h("p", {"data-lt-connection-result": "true", role: connectionFeedback.failed ? "alert" : "status", className: connectionFeedback.failed ? "lt-error" : "lt-note"}, uiText(connectionFeedback.message)),
                h("details", {className: "lt-settings-advanced"},
                    h("summary", null, t("settingsAdvanced")),
                    field("timeoutSeconds", t("超时秒数"), t("首次加载或 CPU 推理较慢时可增加，范围 5–600。"), "number", {min: 5, max: 600, step: 1, inputMode: "numeric"}),
                    field("maxTokens", t("最大输出 token 数"), draft.providerMode === "deepseek" ? t("deepseekHelp") : t("译文过长时可增加，范围 128–8192。"), "number", {min: 128, max: draft.providerMode === "deepseek" ? 393216 : 8192, step: 1, inputMode: "numeric"}),
                    field("contextTokens", t("模型上下文 token 容量"), draft.providerMode !== "local" ? t("onlineContextHelp") : t("按 llama-server 每个槽位的实际上下文容量填写。默认 8192；包含输入与输出，插件为最大输出预留空间。预算使用保守估算，过长时先减少参考内容，不截断正文。"), "number", {min: 2048, max: draft.providerMode === "deepseek" ? 1048576 : 262144, step: 1, inputMode: "numeric"}),
                ),
            ),
            h("section", {className: "lt-settings-section", "data-lt-settings-section": "glossary", "aria-labelledby": "lt-settings-glossary"},
                h("h3", {id: "lt-settings-glossary"}, t("areaManagement")),
                h("label", null, h("input", {type: "checkbox", name: "glossaryEconomy", checked: draft.glossaryEconomy === true, disabled: busy,
                    onChange: event => edit("glossaryEconomy", event.target.checked)}), t("glossaryEconomy"), h("span", {className: "lt-note"}, t("glossaryEconomyHelp"))),
                h("p", {className: "lt-note"}, t("areaManagementHelp")),
                !Object.keys(draft.areas).length && h("p", {className: "lt-note"}, t("尚未添加版区。")),
                renderAreaSettings(plugin, h, {areas: draft.areas, busy, updateArea, glossaryChecks, checkGlossary})
            ),
            h("section", {className: "lt-settings-section", "data-lt-settings-section": "diagnostics", "aria-labelledby": "lt-settings-diagnostics"},
                h("h3", {id: "lt-settings-diagnostics"}, t("settingsDiagnostics")),
                h("label", null, h("input", {type: "checkbox", name: "debugEnabled", checked: draft.debugEnabled === true, disabled: busy, onChange: event => edit("debugEnabled", event.target.checked)}), t("debugEnabled"), h("span", {className: "lt-note"}, t("debugHelp"))),
                draft.debugEnabled && field("debugLogPath", t("debugLogPath"), null),
                draft.debugEnabled && plugin.client.debugLogger?.lastError && h("p", {className: "lt-error", role: "alert"}, t("debugWriteFailed", {code: plugin.client.debugLogger?.lastError})),
                h("div", {className: "lt-actions"},
                    h("button", {onClick: () => setStatus(plugin.client.usageSummary())}, t("查看请求用量")),
                    h("button", {onClick: () => plugin.openTranslator(), disabled: busy || !plugin.active}, t("openTranslator"))
                ),
            ),
            h("div", {className: "lt-actions lt-settings-footer"},
                h("button", {type: "button", disabled: busy, onClick: () => {if (save()) footer.current?.close();}}, t("saveAndClose")),
                h("button", {type: "button", onClick: () => {cancel(); footer.current?.close();}}, t("取消"))),
            status && h("p", {role: "status"}, uiText(status)),
            error && h("p", {role: "alert", className: "lt-error"}, uiText(error)),
            !plugin.active && h("p", {role: "status"}, t("插件未启用，仍可保存设置和测试连接；启用后可打开翻译器。")),
            h("p", {className: "lt-note"}, t("请求缓存最多 100 条、有效期 5 分钟；自动翻译按频道保留译文，返回频道时直接恢复，不受相邻消息上下文变化影响。最多保留最近 20 个频道，每个频道 500 条消息；修改翻译配置或停用插件后清空。"))
        );
    }
    plugin.settingsPanelComponent = Settings;
    return h(Settings);
}

module.exports = {getSettingsPanel};
