"use strict";
const {compactReference} = require("./context.cjs");

class TranslationCache extends Map {
    key(text, settings, context, areaTopic, selected, detectLanguage) {
        // Draft age changes on retry. Keep its original reference timestamps
        // in the key but disregard the time when the user pressed send.
        const semanticContext = context?.target?.draft ? {...context, target: {...context.target, sentAt: null}} : compactReference(context);
        // File versions control local reloads, while only the glossary payload
        // actually sent to the model belongs in the semantic request cache.
        const semanticGlossary = selected.glossary?.entries?.length ? {name: selected.glossary.name, entries: selected.glossary.entries} : null;
        return JSON.stringify([{baseUrl: settings.baseUrl, model: settings.model, apiKey: settings.apiKey,
            providerMode: settings.providerMode, thinking: settings.providerMode === "deepseek" ? settings.deepseekThinking : undefined,
            reasoningEffort: settings.providerMode === "deepseek" && settings.deepseekThinking ? settings.deepseekReasoningEffort : undefined,
            targetLanguage: settings.targetLanguage, maxTokens: settings.maxTokens, contextTokens: settings.contextTokens},
            text, semanticContext, areaTopic, semanticGlossary, detectLanguage === true]);
    }

    lookup(key) {
        const result = this.get(key);
        if (!result || Date.now() - result.time < 5 * 60 * 1000) return result;
        this.delete(key);
    }

    set(key, value) {
        if (!this.has(key) && this.size >= 100) this.delete(this.keys().next().value);
        return super.set(key, value);
    }
}

module.exports = {TranslationCache};
