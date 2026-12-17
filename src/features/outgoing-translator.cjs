"use strict";
const {LANGUAGES} = require("../core/languages.cjs");
const {hasOutgoingText, spoilerCount, validateOutgoingReferences} = require("../discord/format.cjs");
const {outgoingMessageLimit, outgoingMessageText, outgoingSendMode} = require("../translation/outgoing.cjs");
const {errorForUi, languageLabel, t, uiError} = require("../ui/i18n.cjs");

const COMPOSE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 11 16 3l4 8M14 8h4"/><path d="m3 18 26-5-8 16-5-7-13-4Zm13 4 13-9M16 22l-1 7 4-3"/></svg>';

class OutgoingTranslator {
    constructor(plugin, environment = globalThis) {
        this.plugin = plugin;
        this.env = environment;
        this.controls = new Map();
        this.patches = new Map();
        this.pending = new Map();
        this.watchers = [];
    }

    start() {
        if (this.running || !this.env.document) return;
        this.running = true;
        for (const name of ["DraftStore", "PendingReplyStore", "SelectedChannelStore"]) {
            const store = BdApi.Webpack?.getStore?.(name);
            if (store?.addChangeListener && store?.removeChangeListener) {
                const listener = () => this.checkPending();
                store.addChangeListener(listener); this.watchers.push(() => store.removeChangeListener(listener));
            }
        }
        this.tick();
    }

    stop() {
        this.running = false;
        this.env.clearTimeout(this.timer);
        for (const {controller} of this.pending.values()) controller.abort();
        for (const release of this.watchers) release(); this.watchers = [];
        for (const [editor, {root, onInput}] of this.controls) {editor.removeEventListener?.("input", onInput); root.remove();}
        for (const [instance, unpatch] of this.patches) {unpatch?.(); instance.forceUpdate?.();}
        this.pending.clear(); this.controls.clear(); this.patches.clear();
    }

    cancel(affected = () => true) {
        for (const [id, job] of this.pending) if (affected(id)) job.controller.abort();
    }

    checkPending() {
        for (const job of this.pending.values()) {
            if (job.controller.signal.aborted) continue;
            if (!this.taskValid(job)) job.controller.abort();
        }
    }

    readDraft(editor, submission) {
        const result = {composer: {available: false}, store: {available: false}};
        // The live composer retains Discord's serialized textValue (mentions use
        // IDs). DraftStore.changeDraft publishes it before the React state update.
        try {
            const value = submission?.instance?.state?.textValue;
            if (typeof value === "string") result.composer = {available: true, value};
        } catch {}
        try {
            const store = BdApi.Webpack?.getStore?.("DraftStore");
            if (submission?.channelId && typeof store?.getDraft === "function") {
                const value = store.getDraft(submission.channelId, submission.draftType ?? 0);
                if (typeof value === "string") result.store = {available: true, value};
            }
        } catch {}
        return result; // Empty string is a readable empty draft, not an unavailable API.
    }

    taskValid(job) {
        if (job.controller.signal.aborted || !this.plugin.active || !this.plugin.settings.outgoingTranslate ||
            this.plugin.settings.outgoingLanguage !== job.targetLanguage ||
            (this.plugin.settings.outgoingIncludeOriginal === true) !== (job.includeOriginal === true)) return false;
        const editor = job.editor;
        if (editor && (!editor.isConnected || editor.textContent !== job.editorText)) return false;
        const current = editor && this.submission(editor);
        if (job.identityKnown && (!current || String(current.channelId) !== job.channelId ||
            (job.owner && current.instance !== job.owner))) return false;
        const draft = this.readDraft(editor, current);
        let serialized = false;
        for (const key of ["composer", "store"]) {
            const initial = job.draft[key];
            if (initial.available) {
                serialized = true;
                if (!draft[key].available || draft[key].value !== initial.value) return false;
            }
        }
        // DOM fallback only when neither serialized interface was readable at start.
        // If one becomes readable later, it must agree with the submitted source.
        if (!serialized && [draft.composer, draft.store].some(value => value.available && value.value !== job.source)) return false;
        return job.replySignature === undefined ||
            JSON.stringify(this.plugin.outgoingContext(job.channelId).reply || null) === job.replySignature;
    }

    tick() {
        if (!this.running) return;
        try {this.scan();} catch (error) {console.error("YetAnotherTranslator composer:", error);}
        finally {if (this.running) this.timer = this.env.setTimeout(() => this.tick(), 500);}
    }

    submission(editor) {
        let fiber;
        try {fiber = BdApi.ReactUtils?.getInternalInstance?.(editor);} catch {return null;}
        let callback, channelId, draftType;
        for (let depth = 0; fiber && depth < 60; depth++, fiber = fiber.return) {
            const props = fiber.memoizedProps;
            // The Slate callback takes positional strings; the composer callback
            // takes {value, uploads, stickers, ...}. Patch its owning method so
            // React can pass the replacement into the lower editor's closures.
            if (!callback && props?.channel?.id && "pendingReply" in props &&
                "textValue" in props && typeof props.onSubmit === "function") {
                callback = props.onSubmit; channelId = String(props.channel.id); draftType = props.type?.drafts?.type;
            }
            const instance = fiber.stateNode;
            if (callback && instance?.forceUpdate) {
                const key = Object.keys(instance).find(key => instance[key] === callback &&
                    Object.getOwnPropertyDescriptor(instance, key)?.writable !== false);
                if (key) return {instance, key, channelId, draftType};
            }
        }
        return null;
    }

    scan() {
        this.checkPending();
        const document = this.env.document;
        if (!document?.querySelectorAll) return;
        const currentInstances = new Set();
        const editors = new Set(document.querySelectorAll('[role="textbox"][contenteditable="true"][data-slate-editor="true"]'));
        for (const [editor, control] of this.controls) {
            if (!editors.has(editor) || !editor.isConnected || !control.root.isConnected) {
                editor.removeEventListener?.("input", control.onInput); control.root.remove(); this.controls.delete(editor);
            }
        }
        for (const editor of editors) {
            if (editor.closest('[id^="chat-messages-"]')) continue; // Editing an existing message is a separate action.
            const form = editor.closest('[class*="channelTextArea_"]');
            const buttons = form?.querySelector('[class*="buttons_"]');
            if (!buttons) continue;
            const props = this.submission(editor);
            if (props) {
                currentInstances.add(props.instance);
                if (!this.patches.has(props.instance)) {
                    this.patches.set(props.instance,
                        this.plugin.api.Patcher.instead(props.instance, props.key, (that, args, original) =>
                            this.submit(String(props.instance.props?.channel?.id || props.channelId), args, original, editor, props)));
                    props.instance.forceUpdate();
                }
            }
            let control = this.controls.get(editor);
            if (!control) {
                const root = document.createElement("span"); root.className = "lt-compose-controls";
                const toggle = document.createElement("button"); toggle.type = "button";
                toggle.innerHTML = COMPOSE_ICON;
                const language = document.createElement("select"); language.setAttribute("aria-label", t("翻译发送目标语言"));
                for (const [value, label, code] of LANGUAGES) {
                    const option = document.createElement("option"); option.value = value; option.textContent = code; option.title = languageLabel(value); language.append(option);
                }
                toggle.onclick = () => this.plugin.cycleOutgoingSendMode();
                language.onchange = () => this.plugin.setOutgoingTranslation(this.plugin.settings.outgoingTranslate, language.value);
                root.append(toggle, language); buttons.prepend(root);
                const onInput = () => this.checkPending();
                editor.addEventListener?.("input", onInput);
                control = {root, toggle, language, onInput}; this.controls.set(editor, control);
            }
            // Match the native toolbar's button slots and gap, including theme sizes.
            const nativeSlot = [...buttons.children].find(child => child !== control.root &&
                child.getBoundingClientRect().width >= 28 && child.getBoundingClientRect().width <= 64);
            if (nativeSlot) control.root.style.setProperty("--lt-compose-size", `${nativeSlot.getBoundingClientRect().width}px`);
            const nativeGap = this.env.getComputedStyle?.(buttons).columnGap;
            if (nativeGap && nativeGap !== "normal") control.root.style.setProperty("--lt-compose-gap", nativeGap);
            const busy = this.pending.has(props?.channelId);
            control.toggle.disabled = !props;
            control.toggle.setAttribute("aria-busy", String(busy));
            const mode = outgoingSendMode(this.plugin.settings);
            const modeTitle = t(mode === "original" ? "outgoingOriginalMode" : mode === "bilingual" ? "outgoingBilingualMode" : "outgoingTranslatedMode");
            control.toggle.setAttribute("data-send-mode", mode);
            control.toggle.setAttribute("aria-pressed", mode === "bilingual" ? "mixed" : String(mode === "translated"));
            control.toggle.setAttribute("aria-label", modeTitle);
            control.toggle.title = props ? busy ? t("outgoingSwitchBusy") : modeTitle : t("未找到兼容的发送接口，请重新打开频道");
            control.language.value = this.plugin.settings.outgoingLanguage;
            control.language.setAttribute?.("aria-label", t("翻译发送目标语言"));
            control.language.title = languageLabel(this.plugin.settings.outgoingLanguage);
            for (const option of Array.from(control.language.options || [])) option.title = languageLabel(option.value);
            control.language.disabled = busy || !props;
        }
        for (const [instance, unpatch] of this.patches) {
            if (!currentInstances.has(instance)) {unpatch?.(); this.patches.delete(instance); instance.forceUpdate?.();}
        }
    }

    async submit(channelId, args, original, editor, binding = null) {
        const payload = args[0];
        if (!this.plugin.settings.outgoingTranslate || typeof payload?.value !== "string") return original(...args);
        if (!hasOutgoingText(payload.value)) {
            this.pending.get(channelId)?.controller.abort();
            return original(...args);
        }
        const keepDraft = {shouldClear: false, shouldRefocus: true};
        if (this.pending.has(channelId)) return keepDraft;
        const controller = new AbortController();
        const initial = (editor && this.submission(editor)) || binding;
        const job = {controller, channelId: String(channelId), editor, editorText: editor?.textContent,
            owner: initial?.instance, identityKnown: Boolean(initial), draft: this.readDraft(editor, initial),
            source: payload.value, targetLanguage: this.plugin.settings.outgoingLanguage,
            includeOriginal: this.plugin.settings.outgoingIncludeOriginal === true};
        this.pending.set(channelId, job);
        const source = payload.value;
        const settings = {...this.plugin.settings, targetLanguage: this.plugin.settings.outgoingLanguage};
        try {
            // One UTF-16 code unit is the smallest possible nonempty translation.
            // Use the exact final formatter to validate language, source boundaries and overhead.
            if (job.includeOriginal && outgoingMessageText(source, "x", settings.targetLanguage, true).length > outgoingMessageLimit()) throw uiError("outgoingTooLong");
            const context = this.plugin.outgoingContext(channelId);
            job.replySignature = JSON.stringify(context.reply || null);
            const glossary = await this.plugin.getGlossary(channelId, source, context);
            if (!this.taskValid(job)) {controller.abort(); return keepDraft;}
            const validateTranslation = translated => {
                validateOutgoingReferences(source, translated);
                if (spoilerCount(translated) < spoilerCount(source)) throw uiError("译文未保留隐藏内容标记，已保留原消息，请重试。");
                const text = outgoingMessageText(source, translated, settings.targetLanguage, job.includeOriginal);
                if (text.length > outgoingMessageLimit()) throw uiError("outgoingTooLong");
                return text;
            };
            const translated = await this.plugin.client.translate(source, settings, controller.signal,
                {...context, areaTopic: this.plugin.getAreaTopic(channelId), glossary}, validateTranslation, {kind: "outgoing", channelId});
            // Keep the final check for skipped inference and transport adapters, and current limits.
            const outgoingText = validateTranslation(translated);
            // Same synchronous identity/draft/reply check as proactive cancellation.
            // Nothing asynchronous may run between this check and original().
            if (!this.taskValid(job)) {
                controller.abort();
                this.plugin.api.UI.showToast(t("草稿、回复或频道已变化，本次翻译未发送，请重新点击发送。"), {type: "info"});
                return keepDraft;
            }
            return await original({...payload, value: outgoingText}, ...args.slice(1));
        } catch (error) {
            this.plugin.api.UI.showToast(controller.signal.aborted ? t("翻译发送已取消，草稿保留。") : t("outgoingFailed", {error: errorForUi(error)}), {type: "error"});
            return keepDraft;
        } finally {
            if (this.pending.get(channelId) === job) this.pending.delete(channelId);
        }
    }
}

module.exports = {OutgoingTranslator};
