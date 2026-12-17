"use strict";

const CSS = `
.lt-panel { color: var(--text-normal); font-size: 14px; line-height: 1.6; padding: 12px; }
.lt-panel * { box-sizing: border-box; }
.lt-panel label { display: block; margin: 12px 0; font-weight: 600; }
.lt-panel label > .lt-note { display: block; margin-top: 5px; overflow-wrap: anywhere; }
.lt-settings-section { margin: 24px 0; padding-top: 20px; border-top: 1px solid var(--background-modifier-accent, #444); }
.lt-settings-section:first-of-type { margin-top: 20px; padding-top: 0; border-top: 0; }
.lt-settings-section > h3 { margin: 0 0 14px; font-size: 16px; color: var(--header-primary, var(--text-normal)); }
.lt-settings-advanced { margin-top: 16px; }
.lt-settings-advanced > summary { cursor: pointer; font-weight: 600; padding: 6px 0; }
.lt-settings-advanced > summary:focus-visible { outline: 2px solid #7983f5; outline-offset: 2px; }
.lt-panel[data-lt-native-footer="true"] .lt-settings-footer { display: none; }
.lt-image-result { display: block; flex: 0 0 100%; grid-column: 1 / -1; width: 100%; max-width: 100%; min-width: 0; margin-top: 4px; color: var(--text-muted, #999); font-size: 0.875rem; line-height: 1.45; overflow-wrap: anywhere; }
.lt-image-text { white-space: pre-wrap; }
.lt-image-language { margin-bottom: 3px; }
.lt-image-result[data-state="error"] { color: var(--text-danger, #f58b8b); }
.lt-language-menu-row.lt-language-menu-row-single { grid-template-columns: 210px; }
.lt-ai-label { font-size: 0.75em; color: var(--text-muted, #999); font-weight: normal; line-height: inherit; }
.lt-area-tagged-name { position: relative !important; box-sizing: border-box; padding-inline-end: 21px !important; min-width: 0; }
.lt-area-auto-tag { position: absolute; inset-inline-end: 0; top: 50%; transform: translateY(-50%); display: inline-flex; width: 16px; height: 16px; color: var(--brand-360, #a3adff); }
.lt-markdown-subtext { display: block; color: var(--text-muted, #999); font-size: 0.85em; }
.lt-panel input, .lt-panel textarea, .lt-panel select { display: block; width: 100%; margin-top: 6px; padding: 10px; border: 1px solid var(--background-modifier-accent, #555); border-radius: 6px; background: var(--input-background, #202225); color: var(--text-normal, #eee); font: inherit; }
.lt-panel textarea { min-height: 120px; resize: vertical; }
.lt-panel input:focus, .lt-panel textarea:focus, .lt-panel select:focus, .lt-panel button:focus-visible { outline: 2px solid #7983f5; outline-offset: 2px; }
.lt-panel button { padding: 8px 14px; border: 0; border-radius: 6px; background: #5865f2; color: white; font: inherit; cursor: pointer; }
.lt-panel button:disabled { opacity: .5; cursor: default; }
.lt-modal-footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 12px; width: 100%; }
.lt-modal-footer .lt-modal-action { box-sizing: border-box; margin: 0 !important; width: auto !important; min-width: 100px; min-height: 40px; padding: 8px 14px !important; border: 0 !important; border-radius: 6px !important; background: #5865f2 !important; color: white !important; font: inherit; cursor: pointer; }
.lt-modal-footer .lt-modal-action:hover { background: #4752c4 !important; }
.lt-modal-footer .lt-modal-action:disabled { opacity: .5; cursor: default; }
.lt-modal-footer .lt-modal-action:focus-visible { outline: 2px solid #7983f5; outline-offset: 2px; }
.lt-panel .lt-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
.lt-panel .lt-note { color: var(--text-muted); font-weight: normal; font-size: 12px; }
.lt-area { margin: 12px 0; padding: 12px; border: 1px solid var(--background-modifier-accent, #555); border-radius: 6px; }
.lt-glossary-status { margin: 6px 0; min-height: 1.5em; overflow-wrap: anywhere; }
.lt-compose-controls { display: inline-flex; flex: 0 0 auto; align-items: center; gap: var(--lt-compose-gap, 0px); margin: 0; }
.lt-compose-controls button, .lt-compose-controls select { box-sizing: border-box; flex: 0 0 var(--lt-compose-size, 40px); width: var(--lt-compose-size, 40px); min-width: var(--lt-compose-size, 40px); height: var(--lt-compose-size, 40px); margin: 0; padding: 0; font: inherit; font-size: 12px; color: var(--interactive-normal, #b5bac1); background: transparent; border: 0; border-radius: 4px; cursor: pointer; }
.lt-compose-controls button { display: inline-flex; align-items: center; justify-content: center; }
.lt-compose-controls button[data-send-mode="translated"] { background: rgba(88, 101, 242, .18); color: #b4bdff; box-shadow: 0 0 8px rgba(88, 101, 242, .35); }
.lt-compose-controls button[data-send-mode="bilingual"] { background: rgba(46, 196, 182, .18); color: #7de1d5; box-shadow: 0 0 8px rgba(46, 196, 182, .35); }
.lt-compose-controls button:hover, .lt-compose-controls select:hover { color: var(--interactive-hover, #fff); background: var(--background-modifier-hover, rgba(255, 255, 255, .06)); }
.lt-compose-controls button[aria-busy="true"] svg { animation: lt-compose-pulse 1s ease-in-out infinite alternate; }
@keyframes lt-compose-pulse { from { opacity: .45; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .lt-compose-controls button[aria-busy="true"] svg { animation: none; } }
.lt-compose-controls select { appearance: none; text-align: center; text-align-last: center; font-weight: 600; letter-spacing: .2px; }
.lt-compose-controls select option { color: var(--text-normal, #eee); background: var(--background-secondary, #242429); }
.lt-compose-controls :disabled { opacity: .5; cursor: default; }
.lt-panel .lt-error { color: var(--text-danger, #fa777c); }
.lt-panel .lt-output { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 300px; overflow: auto; user-select: text; padding: 12px; border-radius: 6px; background: var(--background-secondary, #202225); }
.lt-panel input[type="checkbox"] { display: inline-block; width: auto; margin: 0 8px 0 0; }
.lt-inline { margin: 6px 0; padding: 6px 10px; border-left: 2px solid #7983f5; color: var(--text-normal, #eee); background: var(--background-secondary); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; font-size: 14px; line-height: 1.5; }
.lt-original-hidden { display: none !important; }
.lt-message-text { display: flex; align-items: baseline; column-gap: 6px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.lt-message-text > .lt-source-language-inline { flex: 0 0 auto; margin: 0; }
.lt-message-text > .lt-translation-content { flex: 1 1 auto; min-width: 0; }
.lt-message-text .lt-rendered-emoji { display: inline-block; width: 1.375em; height: 1.375em; vertical-align: -0.25em; object-fit: contain; }
.lt-rendered-mention { font: inherit; color: var(--mention-foreground, #c9cdfb); background: var(--mention-background, rgba(88,101,242,.15)); border: 0; border-radius: 3px; padding: 0 2px; }
button.lt-rendered-mention { cursor: pointer; }
button.lt-rendered-mention:focus-visible { outline: 2px solid #7983f5; }
.lt-spoiler-content[hidden], .lt-spoiler-reveal[hidden] { display: none !important; }
.lt-spoiler-reveal { display: inline; border: 0; border-radius: 3px; padding: 1px 6px; margin: 0 2px; font: inherit; color: var(--text-muted, #bbb); background: var(--background-modifier-accent, #444); cursor: pointer; }
.lt-spoiler-reveal:focus-visible { outline: 2px solid #7983f5; }
.lt-source-language { display: inline-block; margin-left: 6px; padding: 1px 4px; border: 0; border-radius: 3px; font-family: inherit; font-size: 10px; font-weight: 600; line-height: 14px; vertical-align: middle; cursor: pointer; color: var(--text-muted, #b5bac1); background: var(--background-modifier-accent, #35353c); }
.lt-source-language:hover { color: var(--text-normal, #fff); background: var(--background-modifier-hover, #45454c); }
.lt-source-language:focus-visible { outline: 2px solid var(--brand-500, #5865f2); outline-offset: 2px; }
.lt-source-language-inline { margin: 0 6px 0 0; }
.lt-language-menu-row { display: grid; grid-template-columns: 210px 28px; align-items: center; gap: 6px; padding: 2px 0; color: var(--text-normal, #dbdee1); }
.lt-language-menu-row button { display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 0; border-radius: 5px; padding: 4px; cursor: pointer; color: var(--interactive-normal, #b5bac1); background: transparent; }
.lt-language-menu-row button svg { width: 20px; height: 20px; pointer-events: none; }
.lt-language-menu-row button:hover { color: var(--interactive-hover, #fff); background: var(--background-modifier-hover, #45454c); }
.lt-language-menu-row button:focus-visible { outline: 2px solid var(--brand-500, #5865f2); outline-offset: 1px; }
.lt-language-menu-row button[aria-pressed="true"] { color: var(--brand-360, #a5adff); background: var(--brand-500, #5865f2); }
.lt-language-menu-row .lt-language-menu-name { width: 100%; min-width: 0; justify-content: flex-start; padding: 4px 8px; box-sizing: border-box; font-family: inherit; font-size: 13px; font-weight: 500; white-space: nowrap; color: var(--text-normal, #dbdee1); }
.lt-language-menu-row .lt-language-menu-name[aria-pressed="true"] { color: #fff; }
.lt-inline-label { color: var(--text-muted, #aaa); font-size: 11px; margin-bottom: 3px; }
.lt-inline button { margin-top: 6px; color: var(--text-link, #7983f5); background: transparent; cursor: pointer; }
.lt-message-button { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 32px; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--interactive-normal, #aaa); font-size: 16px; line-height: 1; cursor: pointer; pointer-events: auto; }
.lt-message-button > svg { display: block; flex: none; width: 24px; height: 24px; pointer-events: none; }
.lt-message-button:hover { color: var(--interactive-hover, #eee); background: var(--background-modifier-hover, #ffffff18); }
.lt-message-button[aria-checked="true"] { color: #a9b0ff; background: #5865f233; }
.lt-message-button:focus-visible { outline: 2px solid #7983f5; outline-offset: 2px; }
`;

module.exports = {CSS};
