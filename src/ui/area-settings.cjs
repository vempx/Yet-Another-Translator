"use strict";
const {glossarySwitchPatch, glossaryView} = require("../features/preferences.cjs");
const {t, uiText} = require("./i18n.cjs");

function areaSwitch(h, name, checked, disabled, update) {
    // Discord can consume the click used by React to synthesize onChange.
    // Reading the absolute value on both events also supports keyboard activation.
    const change = event => {
        const next = event.currentTarget?.checked ?? event.target.checked;
        // A second event can arrive after React committed the first update.
        // Do not interpret it as a new instruction to replace inheritance.
        if (checked !== next) update(next);
    };
    return h("input", {type: "checkbox", name, role: "switch", checked, disabled, onInput: change, onChange: change});
}

function renderAreaSettings(plugin, h, {areas, busy, updateArea, glossaryChecks, checkGlossary}) {
    return Object.entries(areas).map(([id, area]) => {
        const name = plugin.areaName(id);
        const {parent, inherits, waiting, hasParent, path} = glossaryView(plugin, areas, id);
        const enabled = inherits || area.glossaryEnabled === true;
        const setPath = event => {
            const glossaryPath = event.currentTarget.value;
            const patch = {glossaryPath, resumeInheritance: false};
            if (inherits || waiting) patch.glossaryEnabled = true;
            // An intentionally cleared suggestion must not look like a legacy
            // automatic-only row when the user first enables its glossary.
            else if (area.glossaryEnabled == null && !glossaryPath.trim()) patch.glossaryEnabled = false;
            updateArea(id, patch);
        };
        const result = glossaryChecks[id]?.path === path ? glossaryChecks[id] : null;
        return h("div", {key: id, className: "lt-area", "data-lt-area-id": id},
            h("strong", null, name === id ? area.name : name),
            h("div", {className: "lt-note"}, t("areaId", {id})),
            h("label", null, areaSwitch(h, "autoTranslate-" + id, area.autoTranslate, busy,
                autoTranslate => updateArea(id, {autoTranslate})), t("areaAutoLabel")),
            h("label", null, areaSwitch(h, "glossaryEnabled-" + id, enabled, busy || waiting,
                checked => updateArea(id, glossarySwitchPatch(plugin, areas, id, checked))), t("使用自定义术语表")),
            inherits && h("p", {className: "lt-note"}, t("areaInherited", {name: parent.name})),
            waiting && h("p", {className: "lt-note"}, t("areaAwaitingParent")),
            h("label", null, t("术语表路径（JSON）"), h("input", {type: "text", name: "glossary-" + id, value: path,
                dir: "ltr", disabled: busy, onInput: setPath, onChange: setPath})),
            h("div", {className: "lt-glossary-status " + (result?.failed ? "lt-error" : "lt-note"),
                role: result?.failed ? "alert" : "status", "aria-live": "polite"},
                uiText(result?.message) || t(enabled && !path.trim() ? "术语表请填写完整的本地绝对路径。" : "检查结果将在这里显示。")),
            h("div", {className: "lt-actions"},
                h("button", {type: "button", disabled: busy || !path.trim(), onClick: () => checkGlossary(id, path)}, t("检查术语表")),
                area.glossaryEnabled != null && hasParent && h("button", {type: "button", disabled: busy,
                    onClick: () => updateArea(id, {glossaryEnabled: null, resumeInheritance: true})}, t("areaInherit")),
                h("button", {type: "button", disabled: busy, onClick: () => updateArea(id, null)}, t("移除版区配置"))
            )
        );
    });
}

module.exports = {areaSwitch, renderAreaSettings};
