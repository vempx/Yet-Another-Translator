[简体中文](README.md) | [English](README.en.md)

# Yet Another Translator

An LLM-powered BetterDiscord plugin for automatic message translation, individual translations, and translation before sending.

## Features

- **Automatic translation:** Enabled separately for each area, follows visible and new messages, and reuses cached results. Sidebar icons identify enabled areas.
- **Quick original/translation toggle:** Click the 文/A icon in a message’s hover toolbar to show or hide its translation. The same icon is used in every interface language.
- **Per-message language selection:** Click a source-language badge to change that message's target or permanently switch the global default.
- **Translate before sending:** Translates drafts while retaining replies and attachments. Optionally includes the original and an AI translation label in the target language.
- **Image text translation and summaries:** Right-click an image to translate its text and summarize key points, with selectable target languages.
- **Context and terminology:** Uses channel topics, nearby messages, quoted originals, and custom glossaries.
- **Message display:** Preserves Markdown, custom emoji, mentions, and spoilers hidden until revealed.
- **Manual translator:** Enter text, select a target language, and copy the result.
- **Localized interface:** Follows Discord's language, falling back to English for unsupported languages.

> **⚠️ Use with caution: image text translation and summarization may consume a large number of tokens.** Use it as needed, especially with large or tall images and repeated translations.

## Usage

### Install and configure an LLM

1. Download the main plugin ZIP (for example `Yet-Another-Translator-v0.11.5.zip`) from [Releases](https://github.com/vempx/Yet-Another-Translator/releases) and extract `YetAnotherTranslator.plugin.js`. Files with `-glossary-` in their names are optional. See the [v0.11.5 release notes](docs/releases/v0.11.5.md).
2. Open the plugins folder from BetterDiscord settings, place the file there, and enable it. When upgrading, retain your settings and glossaries, replace the old plugin, and keep only one copy.
3. Select Local, Online or the dedicated DeepSeek service type, then enter the API base URL, model ID and required API key. Local uses a loopback address and supports the service root or `/v1`. Online preserves provider paths such as `https://openrouter.ai/api/v1`; full `/chat/completions` URLs are also accepted. Online endpoints must support Chat Completions over HTTPS.
4. Test the connection using the current form without saving. Then choose Save and close in the modal footer to apply changes. Cancel or dismissing the window discards edits. Use context and output limits supported by your service.

**DeepSeek:** Enter the service URL, model ID, and key. Thinking is off by default; enable it to choose low, high, or maximum effort. Thinking and translation share the output budget, and only the final translation is displayed or sent. If a test reports insufficient budget, lower the effort or disable thinking before retrying.

### Translate messages

- Right-click a sidebar area or message to change automatic translation immediately. In settings, select **Save and close** to update the sidebar badge and translation queue. Each channel and thread has an independent switch. Use the message context menu to view originals.
- Since v0.11.0, the plugin reads both legacy maps and writes a single record per area on the next save. To roll back to v0.10.5, restore the previous plugin and its configuration together.
- Use the message context menu to translate an individual message or translate it again. Manual translations retain the original when automatic translation is off.
- The settings target language applies with Save and close. To remove per-message overrides, select the explicit apply-and-clear-overrides action before saving.
- Click a source-language badge, then a language name to retranslate just that message. The circular arrows save the incoming default and enable automatic translation in that area. Reselecting the default preserves caches and per-message overrides. Changing the incoming language or resetting overrides preserves active outgoing translations and their valid cached results.
- On upgrade, an enabled legacy global switch migrates only to the currently identifiable area. Other areas remain off. If the current area cannot be identified, enable it using a context menu.
- Show original during automatic translation is off by default. Enable it to keep the original above the translation. Saving updates existing translations without another model request.
- While you scroll through history, new automatic requests and translation updates pause. After about 350 ms of inactivity, the plugin batches visible translations and tries to keep your reading position stable. Returning to the bottom resumes live following. Manual translation stays available.
- Automatic translation leaves some messages in their original form when the language already matches the target with high confidence. You can still translate them manually. Common punctuation-only messages and code-only messages bypass the model.
- Open the manual translator from the context menu to translate text you enter yourself.

Local, generic online and DeepSeek services remember their own endpoint, model, API key, timeout and token limits, including DeepSeek thinking options. Switching restores each profile; Save and close persists all edits, while Cancel discards them. Existing settings are retained for the active service. Unconfigured services start with defaults; previously overwritten settings must be entered again.

The registration ID and configuration filename now use YetAnotherTranslator (YetAnotherTranslator.config.json). When the new namespace has no settings, existing legacy settings are imported once. Existing new settings are never overwritten, and glossary paths are preserved.

Skip my own messages during automatic translation is enabled by default, using the current account ID. Your messages stay original and remain available as context and reply references for others. Manual translation is unaffected. Disable the option in settings and save to include your own messages.

Incoming translations can use up to three earlier and two later messages loaded in the same channel, including messages outside the viewport. Live chat usually has no later messages yet. Drafts can use up to six earlier messages. Explicit replies are handled separately and deduplicated. Reference metadata uses temporary speaker labels and relative times, omitting message, channel and author IDs. Mentions, links and area names may still identify people or channels.

Timestamped neighbors must be within 30 minutes of the target message or draft. Messages without timestamps still have a count limit. Explicit same-channel replies can be older. When the plugin detects a cross-channel, conflicting or unverifiable reply, it retains only an unavailable marker. Without a usable quote or direct glossary match, standalone replies such as `yes`, `ok`, `yeah`, `sure` and `lol` usually include just the previous message. Questions and explicit replies may use more context. Tight input budgets can further reduce quotes, neighbors and terminology.

Settings are grouped into message translation, sending, model service, glossary, and debug/tools. Timeout and token limits are under Model service → Advanced parameters.

### Image text translation and summary

1. Use local llama-server with a vision model and matching mmproj, or select DeepSeek with `deepseek-flash` and configure its API URL and key.
2. Right-click an image in a message and choose Translate and summarize image text. Smaller muted text appears below that image, preserving the original.
3. The initial target follows the shared default used by automatic translation in that area. Click the ENG/JPN source-language badge to change this image’s target without changing global settings.

One vision API generation reads, translates and summarizes the image, with no separate OCR. References include area names, captions, nearby messages, replies and terms matched before the request; terms visible only in the image cannot be matched in advance. Local mode performs token-count preflight and optional model discovery; DeepSeek generates directly, uses the configured thinking options and reserves 1024 input tokens for the image. Target changes reuse image data, while completed language results and remounted messages restore without generation. Choosing the image action again refreshes context and terminology and retranslates. Images are processed only on manual request. Generic online image processing remains unsupported. DeepSeek requires `deepseek-flash` or its compatible legacy vision alias. Images and reference context are sent to the configured service; DeepSeek calls may incur charges.

Discord image attachments and Discord-proxied previews are supported, up to 8 MB, 8192 pixels per side and 16,777,216 total pixels per image. All supported formats are checked before decoding. Local WebP is converted to PNG; DeepSeek receives native WebP. Results are visible only to you and are cleared on disable or translation-configuration changes. See [image translation details](docs/IMAGE_TRANSLATION.md).

### Translate before sending

Before-send translation skips emoji-only, URL-only, filename-only and text-free image/attachment messages. They are sent unchanged without glossary lookup or model calls, including in bilingual mode. Surrounding prose is still translated, including Chinese directly adjacent to a URL or filename; no extra spaces are required.

1. Click the paper-plane icon with an A next to the message box to cycle through three modes: unlit sends the original, blue-violet sends only the translation, and teal sends both. Hover to see the current send mode.
2. Select the outgoing target language beside it. This is independent of the default language for incoming messages.
3. Type your message and press Enter or click Send. The plugin submits it using the selected mode.
4. Bilingual mode is linked to the include-original setting: button changes save immediately, while settings edits require Save and close. Bilingual messages include an AI translation label; its smaller gray styling applies only locally.

### Use a glossary

Glossaries are optional, separate ZIP files. Choose `glossary-arknights-endfield` (Arknights and Endfield combined), `glossary-wuthering-waves` or `glossary-silver-palace` in the filename. Back up any local edits first. Extract the contents directly into the **BetterDiscord plugins folder**. Each ZIP already contains the `YetAnotherTranslator-glossaries/` folder. You can also save a JSON file from the [glossary directory](glossaries/README.md).

Threads can resume inheritance while a parent glossary is disabled. The thread will use the parent glossary once it is enabled again. If a suggested game glossary is missing or unreadable, the plugin warns you and continues translating without it. The next translation retries the file. Read failures at other custom paths still report an error and preserve your path.

Exact names and explicit aliases take priority. Gameplay cues help identify lowercase and mixed-script abbreviations. Matching skips link destinations, code spans and some ordinary uses of ambiguous names. Some ambiguity remains. Tentative matches alone will not trigger automatic translation of text confidently identified as the target language. Selected terms and the glossary name go to the configured model, including online providers.

1. Enabling automatic translation adds the area to **Areas and glossaries** in settings. To use only a glossary, right-click the area and choose **Enable glossary here**.
2. Select **Use a custom glossary** and enter or confirm the full path to the glossary JSON file.
3. Check the glossary, then choose **Save and close**. Threads inherit the parent glossary until you set an override or disable it. Choose **Restore inheritance** to use the parent glossary again.

Turning automatic translation off keeps the glossary. Removing the area configuration disables automatic translation and removes the binding. The local file stays on disk.

Use the supplied [glossaries](glossaries/README.md), or create your own using the [generation prompt](GLOSSARY_GENERATION_PROMPT.md). New translations read saved glossary changes; manually retranslate existing results to refresh them. Configuring a glossary does not enable automatic translation.

Both modes merge some duplicates and filter out unmatched aliases. Economical glossary mode is off by default. Enabling it further reduces terms found only in nearby messages and shortens long notes. This can remove clues for interpreting abbreviations. Direct matches on ordinary words can still cost tokens. Request caches use the terminology actually sent, so editing an unselected entry alone does not regenerate a translation.

The live queue can skip several visible messages in one pass. It yields to the interface and stops when it starts a translation. History scrolling and outgoing request priorities remain unchanged.

See the [v0.11.2 audit (Chinese)](docs/AUDIT_v0.11.2.md) for regression tests, matching limitations and input token comparisons for live chat and history.

### Debug logs

Enable Debug logging in settings, enter an absolute local file path (for example `C:/Logs/YetAnotherTranslator.log`), then Save and close before reproducing a problem. Logging is off by default; disabling it stops recording.

Readable Markdown and structured JSON record timestamps, models, translation types, original text, full prompts, responses, durations, usage, cache hits and errors. Files rotate at about 10 MB with 3 backups; logging failures do not interrupt translation. API keys and reasoning text are excluded, but logs contain chats and context: review private content before sharing. See [Debug log details](docs/DEBUG_LOGGING.md).

## Notes

- Incoming translations are visible only to you. Translate-before-sending submits the final content to the conversation.
- Messages and selected context are sent to the configured model service. API keys are stored locally without encryption. Online translations and connection tests may incur charges; usage reporting lists them separately. Cancelling a request does not guarantee zero consumption.
- Changing the draft, reply, channel, or sending options during translation cancels the task. Failures, oversized messages, or incomplete formatting retain the draft without sending the original automatically. Attachment-only messages pass through; edits to existing messages do not use translate-before-sending.
- Translation quality depends on the model and available context. After testing the connection, try a short translation to check the result. Verify important content against the original.
