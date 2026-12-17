"use strict";
// Run both source and distributable through the same real React form and message queue.
// Only the Discord stores, persistence and translation transport are simulated.
const assert = require("node:assert/strict");
const path = require("node:path");
const dependencies = require("node:module").createRequire(path.resolve(__dirname, "../.local/markdown-verify/package.json"));
const {JSDOM} = dependencies("jsdom");
const dom = new JSDOM('<html lang="zh-CN"><body></body></html>', {
    url: "https://discord.com/channels/12/101", pretendToBeVisual: true
});
global.window = dom.window;
global.document = window.document;
global.location = window.location;
const React = dependencies("react");
const {createRoot} = dependencies("react-dom/client");
const {flushSync} = dependencies("react-dom");
const query = selector => document.querySelector(selector);
const field = name => query('[name="' + name + '"]');
const click = element => flushSync(() => element.click());
const wait = () => new Promise(resolve => setImmediate(resolve));

async function verify(entry) {
    document.body.innerHTML = [
        '<nav><a href="/channels/12/101"><span class="name_test">Alpha</span></a>',
        '<div data-list-item-id="threads___202"><span id="channel-name-202">Wuthering Waves</span></div></nav>',
        '<div id="chat-messages-101-111"><div id="message-content-111">good morning</div></div>',
        '<div class="bd-addon-modal"><main></main><footer><button type="submit">Done</button></footer></div>'
    ].join("");
    const message = query("#message-content-111");
    message.getClientRects = () => [{}];
    message.getBoundingClientRect = () => ({top: 0, left: 0, bottom: 40, right: 150});
    const channels = {"101": {id: "101", name: "Alpha", type: 0}, "202": {id: "202", name: "Wuthering Waves", type: 11}};
    let selected = null, stored = {}, writes = 0;
    const stores = {
        ChannelStore: {getChannel: id => channels[id]},
        SelectedChannelStore: {getChannelId: () => selected}
    };
    global.BdApi = class {
        static React = React;
        static Webpack = {getStore: name => stores[name]};
        Data = {load: () => stored, save: (key, value) => {
            assert.equal(key, "settings");
            stored = structuredClone(value);
            writes++;
        }};
        DOM = {addStyle() {}, removeStyle() {}};
        UI = {showToast() {}};
        ContextMenu = {buildItem: props => ({props})};
    };
    const Plugin = require(entry);
    const plugin = new Plugin(), calls = [];
    plugin.api = new BdApi();
    plugin.loadSettings();
    plugin.active = true;
    plugin.client.translate = async (text, settings, signal, context, validate, info) => {
        calls.push([text, info.channelId]);
        return "早上好";
    };
    plugin.restartAutoTranslation();
    const open = () => {
        const root = createRoot(query("main"));
        flushSync(() => root.render(plugin.getSettingsPanel()));
        return () => flushSync(() => root.unmount());
    };
    const save = async () => {
        click(query('.lt-modal-footer button[type="submit"]'));
        await wait();
        assert.equal(query(".lt-panel [role=alert]"), null);
    };
    const toggle = id => {
        const tree = {props: {navId: "thread-context", children: []}};
        plugin.patchAreaMenu(tree, {channel: channels[id]});
        const item = tree.props.children[0].props.items.find(item => item.id === "yet-another-translator-area-auto");
        flushSync(() => item.action());
    };
    let close;
    try {
        close = open();
        // SelectedChannelStore is missing its selection. The Discord route still identifies Alpha.
        assert.equal(field("autoTranslateCurrentArea").disabled, false);
        selected = "202";
        const current = field("autoTranslateCurrentArea");
        current.addEventListener("click", event => event.stopPropagation(), {once: true});
        click(current);
        assert.equal(field("autoTranslate-101").checked, true);
        assert.equal(writes, 0);
        assert.equal(query(".lt-area-auto-tag"), null);
        assert.deepEqual(calls, []);
        await save();
        assert.equal(writes, 1);
        assert.equal(stored.areas["101"].autoTranslate, true);
        assert.equal(plugin.isAreaAutoEnabled("202"), false);
        assert.ok(query('nav [data-lt-area-auto="101"]'));
        assert.deepEqual(calls, [["good morning", "101"]]);
        assert.equal(query(".lt-translation-content").textContent, "早上好");
        close();

        toggle("202");
        assert.ok(query("#channel-name-202 .lt-area-auto-tag"));
        close = open();
        assert.equal(field("autoTranslateCurrentArea").checked, true);
        assert.equal(field("glossaryEnabled-202").checked, false);
        assert.equal(path.basename(field("glossary-202").value), "wuthering-waves.json");
        click(field("glossaryEnabled-202"));
        flushSync(() => {
            field("glossary-202").value = "C:/terms/game.json";
            field("glossary-202").dispatchEvent(new window.Event("input", {bubbles: true}));
        });
        toggle("202");
        assert.equal(field("autoTranslateCurrentArea").checked, false);
        assert.equal(field("autoTranslate-202").checked, false);
        assert.equal(field("glossary-202").value, "C:/terms/game.json");
        await save();
        assert.equal(stored.areas["202"].autoTranslate, false);
        assert.equal(plugin.areaBinding("202").glossaryPath, "C:/terms/game.json");
        assert.equal(query("#channel-name-202 .lt-area-auto-tag"), null);
        assert.equal(calls.length, 1);
        close();

        close = open();
        click(field("autoTranslate-101"));
        click(query('.lt-modal-footer button[type="button"]'));
        close();
        assert.ok(query('nav [data-lt-area-auto="101"]'));
        close = open();
        click(field("autoTranslate-101"));
        await save();
        assert.equal(query('nav [data-lt-area-auto="101"]'), null);
        assert.equal(query(".lt-translation-content"), null);
        assert.equal(message.classList.contains("lt-original-hidden"), false);
        close();
        close = null;
        const reloaded = new Plugin();
        reloaded.api = new BdApi();
        reloaded.loadSettings();
        assert.equal(reloaded.isAreaAutoEnabled("101"), false);
        assert.equal(reloaded.areaBinding("202").glossaryPath, "C:/terms/game.json");
        assert.equal(plugin.settingsStore.listeners.size, 0);
        console.log("PASS: settings, native footer, menu, sidebar, live queue, glossary, cancel and reload in " + entry);

        channels["303"] = {id: "303", name: "Forum", type: 15};
        channels["404"] = {id: "404", name: "Thread", type: 11, parent_id: "303"};
        plugin.saveSettings({...plugin.settings, areas: {...plugin.settings.areas,
            "303": {name: "Forum", glossaryEnabled: true, glossaryPath: "/old.json"},
            "404": {name: "Thread", glossaryEnabled: null, glossaryPath: "/local.json"}
        }});
        close = open();
        const thread = query('[data-lt-area-id="404"]');
        const status = () => thread.querySelector(".lt-glossary-status").textContent;
        const check = thread.querySelector(".lt-actions button");
        plugin.glossaryStore.load = async () => ({name: "OLD_FILE", entries: []});
        click(check);
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.ok(status().includes("OLD_FILE"));
        flushSync(() => {
            field("glossary-303").value = "/new.json";
            field("glossary-303").dispatchEvent(new window.Event("input", {bubbles: true}));
        });
        assert.equal(field("glossary-404").value, "/new.json");
        assert.ok(!status().includes("OLD_FILE"));
        click(field("glossaryEnabled-404"));
        assert.equal(field("glossary-404").value, "/local.json");
        click(field("glossaryEnabled-404"));
        assert.equal(field("glossary-404").value, "/new.json");
        await save();
        assert.equal(plugin.areaBinding("404").id, "303");
        assert.equal(plugin.areaBinding("404").glossaryPath, "/new.json");
        close();

        // A disabled parent must not turn a request to resume inheritance
        // into an independent binding to the thread's dormant local file.
        close = open();
        click(field("glossaryEnabled-404"));
        click(field("glossaryEnabled-303"));
        await save();
        close();
        close = open();
        click(field("glossaryEnabled-404"));
        assert.equal(field("glossaryEnabled-404").checked, false);
        assert.match(query('[data-lt-area-id="404"]').textContent, /上级版面启用后/);
        assert.equal(field("glossaryEnabled-404").disabled, true);
        assert.equal(field("glossary-404").value, "/local.json");
        await save();
        close();
        assert.equal(stored.areas["404"].glossaryEnabled, null);
        assert.equal(stored.areas["404"].glossaryPath, "/local.json");
        assert.equal(plugin.areaBinding("404"), null);
        flushSync(() => plugin.setCustomArea(channels["404"]));
        assert.equal(plugin.areaBinding("404"), null);
        flushSync(() => plugin.setCustomArea(channels["303"]));
        assert.equal(plugin.areaBinding("404").glossaryPath, "/new.json");

        close = open();
        let finish;
        plugin.glossaryStore.load = () => new Promise(resolve => {finish = resolve;});
        click(query('[data-lt-area-id="404"] .lt-actions button'));
        flushSync(() => plugin.setCustomArea(channels["303"]));
        assert.equal(field("glossary-404").value, "/local.json");
        finish({name: "STALE_FILE", entries: []});
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.ok(!query('[data-lt-area-id="404"] .lt-glossary-status').textContent.includes("STALE_FILE"));
        close();
        close = null;
        console.log("PASS: inherited paths, reversible switches, parent edits and late glossary results in " + entry);
    } finally {
        close?.();
        plugin.stop();
    }
}

(async () => {
    try {
        await verify("../src/index.cjs");
        await verify("../YetAnotherTranslator.plugin.js");
    } finally {window.close();}
})().catch(error => {console.error(error); process.exitCode = 1;});
