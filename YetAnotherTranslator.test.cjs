"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const os = require("node:os");
const path = require("node:path");

function load(BdApi, environment = {}) {
    const sandbox = {module: {exports: {}}, require, __dirname, URL, AbortController, TextDecoder, setTimeout, clearTimeout, BdApi, ...environment};
    vm.runInNewContext(fs.readFileSync(`${__dirname}/YetAnotherTranslator.plugin.js`, "utf8") +
        "\nmodule.exports.testing = {DEFAULTS, validateSettings, TranslationClient, AutoTranslator, areaTopicFor, GlossaryStore, DebugLogger, ImageTranslator, rememberProviderSettings, switchProviderSettings, discordImageUrl, imageIdentity, imageMime, inspectImage, imageDimensions, IMAGE_MAX_BYTES, OutgoingTranslator, referenceContext, orderedReferences, renderMessageEmoji, I18n, t, languageLabel, UI_MESSAGES, uiError, errorForUi, uiText, outgoingMessageText, hasOutgoingText, visible, messageLinks, messageMentions, validateOutgoingReferences, LANGUAGES, bindSettingsFooter, renderTranslatedMessage};", sandbox);
    return sandbox.module.exports;
}
const Plugin = load();
const {DEFAULTS, validateSettings, TranslationClient, AutoTranslator, areaTopicFor, GlossaryStore} = Plugin.testing;

function debugFixture(t) {
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),"yat-debug-test-"));
    t.after(()=>{for(const file of fs.readdirSync(directory)){const target=path.join(directory,file);if(fs.statSync(target).isDirectory())fs.rmdirSync(target);else fs.unlinkSync(target);}fs.rmdirSync(directory);});
    const file=path.join(directory,"debug.log");
    const settings={...DEFAULTS,model:"test-model",debugEnabled:true,debugLogPath:file};
    const read=()=>fs.existsSync(file)?fs.readFileSync(file,"utf8"):"";
    const records=()=>[...read().matchAll(/^(`{3,})json\n([\s\S]*?)\n\1$/gm)].map(match=>JSON.parse(match[2]));
    return {directory,file,settings,read,records};
}

test("debug is off by default, validates an absolute log filename and creates no file when disabled", async t => {
    const f=debugFixture(t);assert.equal(DEFAULTS.debugEnabled,false);
    for(const value of ["","relative.log",path.join(f.directory,"config.json")])assert.throws(()=>validateSettings({...f.settings,debugLogPath:value}));
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"ok"}}]}))}));
    await client.translate("hello",{...f.settings,debugEnabled:false});await client.debugLogger.flush();assert.equal(fs.existsSync(f.file),false);
});

test("debug records readable exact prompts, resolved models, caller kind, response usage and correlation IDs", async t => {
    const f=debugFixture(t),requests=[];
    const client=new TranslationClient(async(url,options)=>{
        if(url.endsWith("/models"))return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({data:[{id:"resolved-model"}]}))};
        requests.push(JSON.parse(options.body));return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{finish_reason:"stop",message:{content:"hello",reasoning_content:"NEVER_LOG_REASONING"}}],usage:{prompt_tokens:11,completion_tokens:5,total_tokens:16}}))};
    });
    await client.translate("你好\n```literal```",{...f.settings,model:""},undefined,{areaTopic:{channelName:"test area"}},null,{kind:"automatic",channelId:"101",messageId:"202"});
    await client.debugLogger.flush();const records=f.records(),request=records.find(record=>record.event==="api_request"&&record.route==="/chat/completions");
    assert.deepEqual(request.requestBody,requests[0]);assert.equal(request.model,"resolved-model");assert.equal(request.translationType,"automatic");
    assert.equal(request.channelId,"101");assert.equal(request.messageId,"202");assert.equal(records[0].originalText,"你好\n```literal```");assert.equal(request.originalText,undefined);
    assert.ok(Number.isFinite(Date.parse(request.timestamp)));assert.ok(request.localTime);assert.equal(new Set(records.map(record=>record.operationId)).size,1);
    assert.equal(records.at(-1).event,"operation_complete");assert.equal(records.at(-1).translation,"hello");
    assert.ok(!f.read().includes("### 提示词 / Prompt"));assert.ok(!f.read().includes("### 原文 / Original"));assert.ok(!f.read().includes("NEVER_LOG_REASONING"));
    assert.equal(records.find(record=>record.event==="api_response"&&record.usage).usage.prompt_tokens,11);
});

test("debug redacts API keys in text, prompts, results and errors without storing authorization", async t => {
    const f=debugFixture(t),secret='secret-"\\-value';let fail=false;
    const client=new TranslationClient(async()=>{if(fail)throw Error("network "+secret);return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"result "+secret}}]}))};});
    const settings={...f.settings,apiKey:secret};await client.translate("input "+secret,settings);fail=true;
    await assert.rejects(client.translate("other "+secret,settings));await client.debugLogger.flush();
    assert.ok(f.read().includes("[REDACTED]"));for(const record of f.records())assert.ok(!JSON.stringify(record).includes(secret));
    assert.ok(!f.read().includes(JSON.stringify(secret)));assert.ok(!f.read().includes("Bearer "));
    assert.equal(f.records().at(-1).event,"operation_error");
});

test("debug distinguishes repairs, cache hits and skips without changing model requests or cache keys", async t => {
    const f=debugFixture(t);let calls=0;
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>{calls++;return Buffer.from(JSON.stringify({choices:[{message:{content:calls===1?"Translation: wrong":"hello"}}]}));}}));
    await client.translate("你好",f.settings);await client.translate("你好",{...f.settings,debugEnabled:false});
    await client.translate("你好",f.settings);await client.translate("https://example.com",f.settings);await client.debugLogger.flush();
    assert.equal(calls,2);const records=f.records();assert.equal(records.filter(record=>record.event==="api_request").length,2);
    assert.ok(records.some(record=>record.phase==="repair"&&record.requestBody?.messages[0].content.includes("REPAIR")));
    assert.ok(records.some(record=>record.event==="cache_hit"&&record.modelInvoked===false));assert.ok(records.some(record=>record.event==="skipped"));
});

test("debug path changes and disabling suppress writes for old operations and support a new destination", async t => {
    const f=debugFixture(t);let current={...f.settings};const logger=new Plugin.testing.DebugLogger(()=>current);
    const old=logger.operation(f.settings,{kind:"manual",originalText:"old"});await logger.flush();const before=f.read();
    current={...current,debugEnabled:false};old.emit("not_logged",{originalText:"DO_NOT_WRITE"});await logger.flush();assert.equal(f.read(),before);
    current={...current,debugEnabled:true,debugLogPath:path.join(f.directory,"second.log")};old.emit("old_destination");
    const next=logger.operation(current,{kind:"outgoing",originalText:"new"});next.emit("operation_complete");await logger.flush();
    assert.equal(f.read(),before);assert.ok(fs.readFileSync(current.debugLogPath,"utf8").includes('"translationType": "outgoing"'));
});

test("debug file errors are isolated and log rotation keeps only the configured file plus three backups", async t => {
    const f=debugFixture(t),errors=[];fs.mkdirSync(f.file);
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"ok"}}]}))}),null,code=>errors.push(code));
    assert.equal(await client.translate("hello",f.settings),"ok");await client.debugLogger.flush();assert.ok(errors.includes("INVALID_LOG_FILE"));fs.rmdirSync(f.file);
    const logger=new Plugin.testing.DebugLogger(null,null,400);const op=logger.operation(f.settings,{kind:"manual",originalText:"keep whole prompts"});
    for(let i=0;i<8;i++)op.emit("sample",{index:i});await logger.flush();
    assert.equal(logger.lastError,null);assert.equal(logger.pending,0);assert.equal(fs.readdirSync(f.directory).filter(name=>name.startsWith("debug.log")).length,4);
    assert.ok(f.read().includes('"index": 7'));
});

test("debug logs cancellation and connection-test budgets independently of translation results", async t => {
    const f=debugFixture(t);let finish;
    const client=new TranslationClient(()=>new Promise(resolve=>finish=resolve));const controller=new AbortController();
    const pending=client.translate("cancel me",f.settings,controller.signal,null,null,{kind:"outgoing",channelId:"101"});await new Promise(setImmediate);controller.abort();
    await assert.rejects(pending,error=>error.name==="AbortError");finish({status:200,arrayBuffer:async()=>Buffer.from("{}")});await client.debugLogger.flush();
    assert.ok(f.records().some(record=>record.event==="operation_cancelled"&&record.translationType==="outgoing"));
    const testing=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{finish_reason:"length",message:{content:"",reasoning_content:"hidden thoughts"}}],usage:{prompt_tokens:10,completion_tokens:128}}))}));
    await assert.rejects(testing.testConnection({...f.settings,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",deepseekThinking:true,maxTokens:128}));await testing.debugLogger.flush();
    assert.ok(f.records().some(record=>record.translationType==="connection_test"&&record.requestBody?.max_tokens===128));assert.ok(!f.read().includes("hidden thoughts"));
});

test("debug settings are transactional and do not clear translation caches or cancel pending sends", () => {
    const host=settingsHost(),plugin=host.plugin,panel=plugin.getSettingsPanel();let tree=host.render(panel),cancelled=0,restarted=0;
    plugin.outgoingTranslator={cancel(){cancelled++;},scan(){}};plugin.restartAutoTranslation=()=>restarted++;
    plugin.client.cache.set("retained",{text:"cached"});
    find(tree,node=>node.props?.name==="debugEnabled").props.onChange({target:{checked:true}});tree=host.render(panel);
    assert.ok(find(tree,node=>node.props?.name==="debugLogPath"));assert.equal(host.writes.length,0);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();assert.equal(plugin.settings.debugEnabled,false);
    tree=host.render(panel);find(tree,node=>node.props?.name==="debugEnabled").props.onChange({target:{checked:true}});tree=host.render(panel);
    find(tree,node=>node.props?.name==="debugLogPath").props.onInput({target:{value:path.join(os.tmpdir(),"yat-config-test.log")}});tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.equal(plugin.settings.debugEnabled,true);assert.equal(cancelled,0);assert.equal(restarted,0);assert.equal(plugin.client.cache.has("retained"),true);
});


test("native settings footer saves before closing, blocks invalid saves and cancels while testing without saving", async () => {
    let closes=0,saves=0,cancels=0,valid=false;
    function group(){return {children:[],append(...nodes){for(const node of nodes){node.remove?.();this.children.push(node);node.parentElement=this;node.parentNode=this;}},insertBefore(node,anchor){node.remove?.();this.children.splice(this.children.indexOf(anchor),0,node);node.parentElement=this;node.parentNode=this;},remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(node=>node!==this);}};}
    const parent=group();
    function button(){return {type:"submit",textContent:"完成",disabled:false,style:{},isConnected:true,attributes:{},listeners:new Set(),
        setAttribute(key,value){this.attributes[key]=value;},getAttribute(key){return this.attributes[key];},removeAttribute(key){delete this.attributes[key];},
        addEventListener(type,handler){this.listeners.add(handler);},removeEventListener(type,handler){this.listeners.delete(handler);},cloneNode(){return button();},
        remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(node=>node!==this);},click(){
            if(this.disabled||this.clicking)return;this.clicking=true;let blocked=false;
            const event={preventDefault(){},stopPropagation(){},stopImmediatePropagation(){blocked=true;}};
            for(const listener of this.listeners)listener(event);
            if(!blocked){if(this.onclick)this.onclick(event);else closes++;}this.clicking=false;
        }};}
    const confirm=button();parent.append(confirm);
    const modal={querySelectorAll:()=>[confirm]},panel={ownerDocument:{createElement:type=>type==="div"?group():button()},contains:()=>false,closest:()=>modal,setAttribute(){},removeAttribute(){}};
    const actions={current:{busy:false,save:()=>{saves++;return valid;},cancel:()=>cancels++}};
    let binding=Plugin.testing.bindSettingsFooter(panel,actions);
    assert.equal(confirm.textContent,"保存并关闭");confirm.click();await Promise.resolve();assert.equal(saves,1);assert.equal(closes,0);
    valid=true;confirm.click();confirm.click();assert.equal(saves,2);await Promise.resolve();assert.equal(closes,1);
    binding.cleanup();assert.equal(confirm.textContent,"完成");assert.equal(parent.children.length,1);
    binding=Plugin.testing.bindSettingsFooter(panel,actions);actions.current.busy=true;binding.refresh();
    assert.equal(confirm.disabled,true);parent.children[0].children[0].click();assert.equal(cancels,1);assert.equal(saves,2);assert.equal(closes,2);
    binding.cleanup();assert.equal(confirm.listeners.size,0);
});

test("connection testing uses edited configuration without persisting it and cancellation discards it", async () => {
    const host=settingsHost({}, {runEffects:true}),panel=host.plugin.getSettingsPanel();let tree=host.render(panel),tested;
    find(tree,node=>node.props?.name==="baseUrl").props.onInput({target:{value:"http://localhost:12345/v1"}});
    host.plugin.client.testConnection=async settings=>{tested=settings;return {models:["test-model"],generated:false};};
    tree=host.render(panel);await find(tree,node=>node.type==="button"&&node.props.children[0]==="测试连接").props.onClick();
    assert.equal(tested.baseUrl,"http://localhost:12345/v1");assert.equal(host.writes.length,0);assert.equal(host.plugin.settings.baseUrl,DEFAULTS.baseUrl);
    tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();
    assert.equal(host.writes.length,0);host.cleanup();
});

test("Markdown renderer delegates formatting, protects emoji/mentions/spoilers and filters unsafe links and HTML", () => {
    const h=(type,props,...children)=>({type,props:{...props,children}});let rendered,prepared,unmounts=0;
    const markdown={defaultBlockParse(text){prepared=text;return text;},defaultReactOutput(text){return h("div",null,h("strong",null,text),h("a",{href:"javascript:alert(1)"},"bad"),h("img",{src:"https://example.com/pixel",alt:"image"}),h("div",{dangerouslySetInnerHTML:{__html:"bad"}},"safe"));}};
    const React={createElement:h,cloneElement:(value,props,...children)=>h(value.type,{...value.props,...props},...children)};
    const Local=load({React,ReactDOM:{createRoot:()=>({render:value=>rendered=value,unmount:()=>unmounts++})},Webpack:{getByKeys:key=>key==="defaultReactOutput"?markdown:null}});
    const text="**bold** <:smile:1409648830307369061> <@101> ||**secret**|| (AI translation)";
    const cleanup=Local.testing.renderTranslatedMessage({},text,{text},{});
    assert.ok(prepared.includes("**bold**"));assert.ok(!prepared.includes("<@101>"));assert.ok(!prepared.includes("||**secret**||"));
    assert.ok(find(rendered,node=>node.type==="strong"));assert.ok(find(rendered,node=>node.props?.className==="lt-ai-label"));
    assert.equal(find(rendered,node=>node.type==="img"),undefined);assert.equal(find(rendered,node=>node.props?.href?.startsWith("javascript:")),undefined);
    assert.equal(find(rendered,node=>node.props?.dangerouslySetInnerHTML),undefined);cleanup();cleanup();assert.equal(unmounts,1);
});

test("T8 Discord message parser wins over generic Markdown and generic wrappers", () => {
    const h=(type,props,...children)=>({type,props:{...props,children}});
    const React={createElement:h,cloneElement:(value,props,...children)=>h(value.type,{...value.props,...props},...children)};
    let nativeCalls=0,genericCalls=0,wrapperCalls=0,rendered,argumentsSeen;
    const markdown={defaultBlockParse(){genericCalls++;return [];},defaultReactOutput:()=>[]};
    const parser={parseTopic(){},parse(...args){nativeCalls++;argumentsSeen=args;return h("h1",null,args[0]);}};
    const Local=load({React,ReactDOM:{createRoot:()=>({render:value=>rendered=value,unmount(){}})},Webpack:{getByKeys:(...keys)=>
        keys.includes("parseTopic")?parser:keys.includes("reactParserFor")?{parse(){wrapperCalls++;}}:keys.includes("defaultReactOutput")?markdown:null}});
    for(const text of ["# Heading\nbody","-# subtext",">>> first\nsecond\n\nthird"]) {
        const cleanup=Local.testing.renderTranslatedMessage({},text,{channelId:"123"},{});
        assert.equal(argumentsSeen[0],text);assert.equal(argumentsSeen[1],true);assert.equal(argumentsSeen[2].channelId,"123");
        assert.equal(argumentsSeen[2].allowHeading,true);assert.equal(argumentsSeen[2].allowList,true);
        assert.ok(find(rendered,node=>node.type==="h1"));cleanup();
    }
    assert.equal(nativeCalls,3);assert.equal(genericCalls,0);assert.equal(wrapperCalls,0);
});

test("T8 a throwing Discord parser falls back without losing the translation", () => {
    const h=(type,props,...children)=>({type,props:{...props,children}});
    const React={createElement:h,cloneElement:(value,props,...children)=>h(value.type,{...value.props,...props},...children)};
    let calls=0,rendered;
    const markdown={parserFor:()=>text=>{calls++;return text;},reactFor:()=>text=>h("p",null,text),ruleOutput:()=>({}),
        defaultBlockParse:()=>[],defaultReactOutput:()=>[],defaultRules:{heading:{order:1},blockQuote:{order:2},paragraph:{match:()=>null},strong:{order:3}}};
    const Local=load({React,ReactDOM:{createRoot:()=>({render:value=>rendered=value,unmount(){}})},Webpack:{getByKeys:(...keys)=>
        keys.includes("parseTopic")?{parse(){throw Error("host changed");},parseTopic(){}}:markdown}});
    const cleanup=Local.testing.renderTranslatedMessage({},"translation",{},{});
    assert.equal(calls,1);assert.ok(find(rendered,node=>node.type==="p"));cleanup();
});

test("settings cancellation discards every field and save-and-close commits the current batched draft", () => {
    const host=settingsHost({}, {deferUpdates:true}), panel=host.plugin.getSettingsPanel(); let tree=host.render(panel);
    const field=name=>find(tree,node=>node.props?.name===name);
    field("baseUrl").props.onInput({target:{value:"unfinished URL"}});
    field("model").props.onInput({target:{value:"unsaved"}});
    field("targetLanguage").props.onChange({target:{value:"日本語"}});
    field("outgoingIncludeOriginal").props.onChange({target:{checked:true}});
    assert.equal(host.writes.length,0); assert.equal(host.plugin.settings.targetLanguage,"简体中文");
    find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();
    tree=host.render(panel); assert.equal(field("baseUrl").props.value,DEFAULTS.baseUrl);
    assert.equal(field("targetLanguage").props.value,"简体中文"); assert.equal(host.writes.length,0);
    field("baseUrl").props.onInput({target:{value:"http://localhost:12345"}});
    field("model").props.onInput({target:{value:"saved-model"}});
    field("targetLanguage").props.onChange({target:{value:"日本語"}});
    field("outgoingIncludeOriginal").props.onChange({target:{checked:true}});
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.equal(host.writes.length,1);const saved=host.writes[0].value;
    assert.equal(saved.baseUrl,"http://localhost:12345/v1");assert.equal(saved.model,"saved-model");
    assert.equal(saved.targetLanguage,"日本語");assert.equal(saved.outgoingIncludeOriginal,true);
});

test("T4 settings preserve a newer external default until the user explicitly edits the default", () => {
    const host = settingsHost();
    const panel = host.plugin.getSettingsPanel();
    let tree = host.render(panel);
    host.plugin.settings.targetLanguage = "日本語";
    find(tree, node => node.props?.name === "model").props.onInput({target: {value: "changed model"}});
    tree = host.render(panel);
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.writes.at(-1).value.targetLanguage, "日本語");
    tree = host.render(panel);
    find(tree, node => node.props?.name === "targetLanguage").props.onInput({target: {value: "English"}});
    tree = host.render(panel);
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.writes.at(-1).value.targetLanguage, "English");
    assert.equal(host.plugin.settings.targetLanguage, "English");
});

test("explicit default-language reset is deferred until save-and-close and keeps auto off", () => {
    const host=settingsHost({autoTranslate:false}),panel=host.plugin.getSettingsPanel();let tree=host.render(panel), restarts=0;
    host.plugin.restartAutoTranslation=()=>restarts++;
    find(tree,node=>node.type==="button"&&node.props.children[0]==="应用默认语言并清除单条覆盖").props.onClick();
    assert.equal(restarts,0);assert.equal(host.writes.length,0);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.equal(restarts,1);assert.equal(host.writes[0].value.autoTranslate,false);
});

test("T4 known errors and nested parameters follow locale; external errors remain untouched", () => {
    let locale = "zh-CN";
    const Local = load({Webpack: {getStore: () => ({getLocale: () => locale})}});
    const {uiError, uiText, errorForUi} = Local.testing;
    const error = uiError("httpError", {status: 401, hint: uiError("API Key 无效。").uiMessage});
    assert.match(error.message, /API Key 无效/);
    locale = "en-US";
    assert.match(error.message, /Invalid API key/);
    assert.equal(uiText(errorForUi(error)), error.message);
    let validation;
    try {Local.testing.validateSettings({...DEFAULTS, timeoutSeconds: 1});} catch (e) {validation = e;}
    assert.match(validation.message, /Timeout/);
    locale = "ja";
    assert.match(validation.message, /タイムアウト/);
    assert.equal(errorForUi(new Error("external raw detail")), "external raw detail");
});

test("T4 settings validation already on screen updates without retry or inference", () => {
    const host = settingsHost({}, {locale: "zh-CN", runEffects: true});
    const panel = host.plugin.getSettingsPanel();
    let tree = host.render(panel);
    find(tree, node => node.props?.name === "timeoutSeconds").props.onInput({target: {value: "1"}});
    tree = host.render(panel);
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    tree = host.render(panel);
    assert.match(find(tree, node => node.props?.role === "alert").props.children[0], /超时秒数/);
    host.setLocale("en-US"); tree = host.render(panel);
    assert.match(find(tree, node => node.props?.role === "alert").props.children[0], /Timeout/);
    assert.equal(host.writes.length, 0);
    assert.equal(find(tree, node => node.props?.name === "timeoutSeconds").props.value, "1");
    host.cleanup();
});

test("T4 mixed mentions resolve users, nicknames, roles and channels; native mention remains clickable", () => {
    let clicks = 0;
    const native = {textContent: "@Guild Nick", getAttribute: name => name === "data-user-id" ? "101" : null, click() {clicks++;}};
    const stores = {ChannelStore: {getChannel: id => id === "200" ? {name: "general"} : {guild_id: "guild"}},
        UserStore: {getUser: () => ({username: "user"})}, GuildMemberStore: {getMember: () => ({nick: "Guild Nick"})},
        GuildRoleStore: {getRoles: () => ({300: {name: "Moderators"}})}};
    const Local = load({Webpack: {getStore: name => stores[name]}});
    const document = emojiDocument(), container = document.createElement("div");
    const source = {text: "Hi <@!101> <@&300> <#200>", channelId: "channel", node: {querySelectorAll: selector => selector === "img" ? [] : [native]}};
    Local.testing.renderMessageEmoji(container, "你好 <@!101> <@&300> <#200> <@999>", source, document);
    const mentions = container.children.filter(node => node.className === "lt-rendered-mention");
    assert.deepEqual(mentions.map(node => node.textContent), ["@Guild Nick", "@Moderators", "#general", "@未知用户"]);
    assert.equal(mentions[0].tagName, "button");
    mentions[0].onclick({preventDefault() {}, stopPropagation() {}});
    assert.equal(clicks, 1);
});

test("T4 mention rendering preserves escaped/code literals and keeps spoiler mentions hidden", () => {
    const document = emojiDocument(), container = document.createElement("div");
    const text = "`<@101>` \\<@101> ```\n<#200>\n``` ||<@101>||";
    Plugin.testing.renderMessageEmoji(container, text, {text}, document);
    assert.equal(container.children.filter(node => node.className === "lt-rendered-mention").length, 0);
    const spoiler = container.children.find(node => node.className === "lt-spoiler");
    assert.equal(spoiler.children[1].hidden, true);
    assert.equal(spoiler.children[1].children[0].textContent, "@未知用户");
    assert.match(container.children[0].textContent, /`<@101>`/);
});

test("T4 mention-only messages retain the native node, skip generation and never show raw codes", async () => {
    const chat = chatEnvironment(), fixture = recordingClient([]);
    chat.client.translate = (...args) => fixture.client.translate(...args);
    const node = chat.message("1", "<@101> <#200> <@&300>");
    chat.document.nodes = [node];
    await chat.drain();
    const entry = chat.auto.entries.get(node);
    assert.equal(entry.state, "done");
    assert.equal(entry.output, null);
    assert.equal(entry.sourceHidden, false);
    assert.equal(fixture.requests.length, 0);
    await chat.drain();
    assert.equal(fixture.client.stats.skipped, 1);
});

test("T4 settings dropdown reaches persisted config, rebuilt queue and next request with original references", async () => {
    const host = settingsHost({autoTranslateAreas:{"101":{name:"test",enabled:true}}}), panel = host.plugin.getSettingsPanel();
    const chat = chatEnvironment(), requests = [];
    chat.auto.sources.isAutoTranslationEnabled=()=>host.plugin.isAreaAutoEnabled("101");
    chat.document.nodes = [chat.message("1", "Rover is fun"), chat.message("2", "I agree")];
    chat.auto.sources.readReply = () => ({id: "0", channelId: "channel", text: "original reply"});
    chat.auto.getAreaTopic = () => ({threadTitle: "Wuthering Waves"});
    chat.auto.getGlossary = async () => ({entries: [{en: "Rover", zh: "漂泊者"}]});
    chat.client.cache = new Map(); chat.client.cancelAll = () => {};
    chat.client.translate = async (text, settings, signal, context) => {requests.push({text, settings, context}); return "translated";};
    await chat.drain(); chat.auto.refresh("1", "channel", "English"); await chat.drain();
    host.plugin.client = chat.client; host.plugin.autoTranslator = chat.auto;
    host.plugin.restartAutoTranslation = () => {
        const old = chat.auto; old.stop();
        chat.auto = new AutoTranslator(chat.client, host.plugin.settings, old.env, old.getAreaTopic, old.getGlossary, old.sources);
        host.plugin.autoTranslator = chat.auto; chat.auto.running = true;
    };
    let tree = host.render(panel);
    find(tree, node => node.props?.name === "targetLanguage").props.onChange({target: {value: "日本語"}});
    tree = host.render(panel);
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.writes.at(-1).value.targetLanguage, "日本語");
    assert.equal(host.plugin.settings.targetLanguage, "日本語");
    assert.equal(chat.auto.settings.targetLanguage, "日本語");
    for (let i = 0; i < 10; i++) {chat.auto.scan(); await new Promise(setImmediate);}
    assert.equal(requests.length, 5);
    for (const request of requests.slice(-2)) {
        assert.equal(request.settings.targetLanguage, "日本語");
        assert.equal(request.context.reply.text, "original reply");
        assert.equal(request.context.areaTopic.threadTitle, "Wuthering Waves");
        assert.equal(request.context.glossary.entries[0].en, "Rover");
    }
    for (const entry of chat.auto.entries.values()) assert.equal(entry.targetLanguage, undefined);
    chat.auto.stop();
});

function outgoingFixture({getDraft, source = "我要专武", display = source, premiumType = null} = {}) {
    const errors = [], sent = [], requests = [];
    const LocalPlugin = load({Webpack: {getStore: name => name === "DraftStore" && getDraft ? {getDraft} : name === "UserStore" ? {getCurrentUser: () => ({premiumType})} : undefined}});
    const plugin = new LocalPlugin();
    plugin.active = true;
    plugin.settings = {...DEFAULTS, outgoingTranslate: true, outgoingLanguage: "English"};
    plugin.api = {UI: {showToast: message => errors.push(message)}};
    let reply = {id: "42", text: "original quoted text"};
    plugin.outgoingContext = () => ({before: [{text: "nearby original"}], reply});
    plugin.getAreaTopic = () => ({threadTitle: "Wuthering Waves"});
    plugin.getGlossary = async (id, text, context) => {
        assert.equal(id, "101"); assert.equal(text, source); assert.equal(context.reply.text, "original quoted text");
        return {entries: [{en: "signature weapon", zh: "专武"}]};
    };
    plugin.client.translate = async (...args) => {requests.push(args); return "I want the signature weapon";};
    const outgoing = new LocalPlugin.testing.OutgoingTranslator(plugin);
    const editor = {textContent: display, isConnected: true};
    const payload = {value: source, attachments: [{id: "attachment"}], custom: "retain"};
    const extra = {replyReference: "42"};
    const original = (...args) => {sent.push(args); return {shouldClear: true};};
    return {plugin, outgoing, editor, payload, extra, original, requests, sent, errors, setReply: value => {reply = value;}};
}

test("outgoing submit translates once with independent language, original reply, topic and glossary; preserves payload", async () => {
    const f = outgoingFixture();
    const result = await f.outgoing.submit("101", [f.payload, f.extra], f.original, f.editor);
    assert.equal(result.shouldClear, true);
    assert.equal(f.requests[0][1].targetLanguage, "English");
    assert.equal(f.plugin.settings.targetLanguage, "简体中文");
    assert.equal(f.requests[0][3].reply.text, "original quoted text");
    assert.equal(f.requests[0][3].before[0].text, "nearby original");
    assert.equal(f.requests[0][3].areaTopic.threadTitle, "Wuthering Waves");
    assert.equal(f.requests[0][3].glossary.entries[0].zh, "专武");
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0][0].value, "I want the signature weapon");
    assert.equal(f.sent[0][0].attachments, f.payload.attachments);
    assert.equal(f.sent[0][1], f.extra);
    assert.equal(f.payload.value, "我要专武");
});

test("outgoing failures retain draft and never fall back to sending original", async () => {
    for (const failure of ["model", "glossary", "length"]) {
        const f = outgoingFixture();
        if (failure === "model") f.plugin.client.translate = async () => {throw new Error("offline");};
        if (failure === "glossary") f.plugin.getGlossary = async () => {throw new Error("invalid glossary");};
        if (failure === "length") f.plugin.client.translate = async () => "x".repeat(4001);
        assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
        assert.equal(f.sent.length, 0); assert.equal(f.errors.length, 1);
    }
});

test("bilingual sending preserves raw original, payload and reply, using the target language for the AI marker", async () => {
    for (const [language, translation, marker] of [["English", "hello", "(AI translation)"], ["日本語", "こんにちは", "（AI翻訳）"],
        ["简体中文", "你好", "（AI翻译）"], ["Deutsch", "Hallo", "(KI-Übersetzung)"]]) {
        const source = "**原文** <@101>\n第二行 <:smile:1409648830307369061>";
        const f = outgoingFixture({source});
        f.plugin.settings.outgoingIncludeOriginal = true; f.plugin.settings.outgoingLanguage = language;
        let requests = 0;
        f.plugin.client.translate = async (text, settings, signal, context) => {
            requests++; assert.equal(text, source); assert.equal(settings.targetLanguage, language);
            assert.equal(context.reply.text, "original quoted text");
            assert.equal(context.glossary.entries[0].zh, "专武"); return translation;
        };
        await f.outgoing.submit("101", [f.payload, f.extra], f.original, f.editor);
        assert.equal(f.sent[0][0].value, source + "\n" + translation + " " + marker);
        assert.equal(f.sent[0][0].attachments, f.payload.attachments); assert.equal(f.sent[0][1], f.extra);
        assert.equal(f.payload.value, source); assert.equal(requests, 1);
    }
});

test("AI translation markers cover all preset targets and follow target language rather than UI locale", () => {
    const Local = load({Webpack: {getStore: () => ({getLocale: () => "en-US"})}});
    for (const [language] of Local.testing.LANGUAGES) {
        const text = Local.testing.outgoingMessageText("source", "translated", language, true);
        assert.ok(text.startsWith("source\ntranslated ")); assert.match(text, /[）)]$/);
    }
    assert.equal(Local.testing.outgoingMessageText("source", "translated", "日本語", true), "source\ntranslated （AI翻訳）");
    assert.equal(Local.testing.outgoingMessageText("source", "translated", "日本語", false), "translated");
    assert.throws(() => Local.testing.outgoingMessageText("source", "translated", "custom unknown language", true), /supported/);
});

test("bilingual send checks complete length and keeps the draft when original plus translation exceeds the limit", async () => {
    const f = outgoingFixture({source: "原".repeat(1800)});
    f.plugin.settings.outgoingIncludeOriginal = true;
    f.plugin.client.translate = async () => "x".repeat(300);
    const result = await f.outgoing.submit("101", [f.payload], f.original, f.editor);
    assert.equal(result.shouldClear, false); assert.equal(f.sent.length, 0); assert.equal(f.errors.length, 1);
    assert.equal(f.editor.textContent, "原".repeat(1800));
});

test("T5 Markdown sections and the AI marker remain separate from closed code, quotes, lists and spoilers", () => {
    const format = Plugin.testing.outgoingMessageText;
    for (const text of ["plain", "```js\nconsole.log('hello')\n```", "> quoted", "- first\n- second", "||secret||", "`code`", "\\`literal", "```\n>>> literal ||\n```", "````js\n```\n````"]) {
        const separator = /`{3,}|^[ \t]*(?:>|[-*+]\s|\d+[.)]\s)/m.test(text) ? "\n\n" : " ";
        assert.equal(format(text, text, "English", true), `${text}\n${text}${separator}(AI translation)`);
        assert.equal(format(text, text, "English", false), text);
    }
});

test("T5 unsafe Markdown sections are rejected without rewriting them; translation-only output is unchanged", () => {
    const format = Plugin.testing.outgoingMessageText;
    for (const text of ["```js\ncode", "hello ||secret", ">>> multiline quote", "`unclosed", "````js\ncode\n```", "`line\nnext`", "> >>> nested quote"]) {
        assert.throws(() => format(text, "translated", "English", true));
        assert.throws(() => format("source", text, "English", true));
        assert.equal(format("source", text, "English", false), text);
    }
});

test("T5 impossible bilingual length and unsupported language reject before glossary lookup and inference", async () => {
    for (const options of [{source: "x".repeat(1990)}, {source: "x".repeat(3990), premiumType: 2}, {source: "short", language: "unsupported custom"}, {source: "```js\ncode"}]) {
        const f = outgoingFixture(options); let glossary = 0, inference = 0;
        f.plugin.settings.outgoingIncludeOriginal = true;
        if (options.language) f.plugin.settings.outgoingLanguage = options.language;
        f.plugin.getGlossary = async () => {glossary++; return null;};
        f.plugin.client.translate = async () => {inference++; return "x";};
        assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
        assert.equal(glossary, 0); assert.equal(inference, 0); assert.equal(f.sent.length, 0);
        assert.equal(f.editor.textContent, options.source); assert.equal(f.payload.value, options.source);
    }
});

test("T5 minimum-length calculation matches final format for every preset and both account limits", async () => {
    for (const [language] of Plugin.testing.LANGUAGES) for (const premiumType of [null, 2]) {
        const limit = premiumType === 2 ? 4000 : 2000;
        const overhead = Plugin.testing.outgoingMessageText("", "x", language, true).length;
        for (const excess of [0, 1]) {
            const source = "x".repeat(limit - overhead + excess), f = outgoingFixture({source, premiumType});
            f.plugin.settings.outgoingIncludeOriginal = true; f.plugin.settings.outgoingLanguage = language;
            let inference = 0; f.plugin.client.translate = async () => {inference++; return "x";};
            const result = await f.outgoing.submit("101", [f.payload], f.original, f.editor);
            assert.equal(inference, excess ? 0 : 1); assert.equal(f.sent.length, excess ? 0 : 1);
            assert.equal(result.shouldClear, !excess);
            if (!excess) assert.equal(f.sent[0][0].value.length, limit);
        }
    }
});

test("T5 unsafe translated Markdown keeps the draft after one inference; no fallback sends the original", async () => {
    const f = outgoingFixture(); let inference = 0;
    f.plugin.settings.outgoingIncludeOriginal = true;
    f.plugin.client.translate = async () => {inference++; return "||unclosed secret";};
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
    assert.equal(inference, 1); assert.equal(f.sent.length, 0); assert.equal(f.editor.textContent, f.payload.value);
});

test("T5 a translation losing original spoiler delimiters cannot expose hidden content", async () => {
    const f = outgoingFixture({source: "||秘密||"}); let inference = 0;
    f.plugin.settings.outgoingIncludeOriginal = true;
    f.plugin.client.translate = async () => {inference++; return "secret";};
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
    assert.equal(inference, 1); assert.equal(f.sent.length, 0); assert.equal(f.editor.textContent, "||秘密||");
});

test("T6 rejected model outputs regenerate on explicit retry, send once and retain unrelated valid caches", async () => {
    for (const [source, invalid, valid] of [["||秘密||", "secret", "||secret||"], ["||秘密||", "||secret", "||secret||"],
        ["你好", "```js\nunfinished", "hello"], ["hello source", "x".repeat(2100), "short"]]) {
        const f = outgoingFixture({source}), r = recordingClient(["unrelated translation", invalid, valid]);
        f.plugin.client = r.client; f.plugin.settings.model = "test-model"; f.plugin.settings.outgoingIncludeOriginal = true;
        await r.client.translate("unrelated source", r.settings);
        const unrelated = [...r.client.cache.entries()][0];
        const send = () => f.outgoing.submit("101", [f.payload, f.extra], f.original, f.editor);
        assert.equal((await send()).shouldClear, false); assert.equal(f.sent.length, 0); assert.equal(r.requests.length, 2);
        assert.equal(f.editor.textContent, source); assert.equal(r.client.cache.get(unrelated[0]), unrelated[1]);
        assert.equal((await send()).shouldClear, true); assert.equal(r.requests.length, 3); assert.equal(f.sent.length, 1);
        assert.equal(f.sent[0][0].value, Plugin.testing.outgoingMessageText(source, valid, "English", true));
        assert.equal(f.sent[0][0].attachments, f.payload.attachments); assert.equal(f.sent[0][1], f.extra);
        await send(); assert.equal(r.requests.length, 3); assert.equal(r.client.stats.cacheHits, 1);
        await r.client.translate("unrelated source", r.settings); assert.equal(r.requests.length, 3);
    }
});

test("T6 repeated invalid generations preserve the draft without automatic retries", async () => {
    const f = outgoingFixture({source: "||秘密||"}), r = recordingClient(["secret", "||secret"]);
    f.plugin.client = r.client; f.plugin.settings.model = "test-model"; f.plugin.settings.outgoingIncludeOriginal = true;
    for (let attempt = 1; attempt <= 2; attempt++) {
        assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
        assert.equal(r.requests.length, attempt); assert.equal(f.sent.length, 0); assert.equal(r.client.cache.size, 0);
    }
});

test("T6 cancellation after a valid result is cached does not delete that result", async () => {
    const f = outgoingFixture(), r = recordingClient(["valid translation"]);
    f.plugin.settings.model = "test-model"; f.plugin.settings.outgoingIncludeOriginal = true;
    let cancelOnce = true;
    f.plugin.client = {translate: async (...args) => {
        const result = await r.client.translate(...args);
        if (cancelOnce) {cancelOnce = false; f.outgoing.cancel();}
        return result;
    }};
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
    assert.equal(f.sent.length, 0); assert.equal(r.client.cache.size, 1);
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, true);
    assert.equal(r.requests.length, 1); assert.equal(r.client.stats.cacheHits, 1);
});

test("T6 an old cache entry rejected by the current sending policy is evicted precisely", async () => {
    const source = "你好", f = outgoingFixture({source}), r = recordingClient(["```js\nunfinished", "unrelated", "hello"]);
    f.plugin.client = r.client; f.plugin.settings.model = "test-model";
    // Translation-only sending previously accepted this text, creating a cache entry.
    await f.outgoing.submit("101", [f.payload], f.original, f.editor);
    await r.client.translate("another source", r.settings);
    const otherEntry = [...r.client.cache.entries()].find(([, entry]) => entry.text === "unrelated");
    f.plugin.settings.outgoingIncludeOriginal = true;
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
    assert.equal(r.requests.length, 2); assert.equal(r.client.cache.size, 1);
    assert.equal(r.client.cache.get(otherEntry[0]), otherEntry[1]);
    assert.equal((await f.outgoing.submit("101", [f.payload, f.extra], f.original, f.editor)).shouldClear, true);
    assert.equal(r.requests.length, 3); assert.equal(f.sent.length, 2);
    assert.equal(f.sent[1][0].value, Plugin.testing.outgoingMessageText(source, "hello", "English", true));
});

test("T6 cancellation during real-client generation preserves unrelated caches and permits a manual retry", async () => {
    const f = outgoingFixture(); let requests = 0, release, started;
    const gate = new Promise(resolve => {release = resolve;}), waiting = new Promise(resolve => {started = resolve;});
    const client = new TranslationClient(async () => {
        requests++;
        if (requests === 2) {started(); await gate;}
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content: "valid translation"}}]}))};
    });
    f.plugin.client = client; f.plugin.settings.model = "test-model"; f.plugin.settings.outgoingIncludeOriginal = true;
    await client.translate("unrelated source", {...DEFAULTS, model: "test-model"});
    const entry = [...client.cache.entries()][0];
    const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
    await waiting; f.outgoing.cancel(); release();
    assert.equal((await pending).shouldClear, false); assert.equal(f.sent.length, 0);
    assert.equal(client.cache.size, 1); assert.equal(client.cache.get(entry[0]), entry[1]);
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, true);
    assert.equal(requests, 3); assert.equal(f.sent.length, 1);
});

test("changing inclusion of the original cancels an in-flight send and cannot submit the old format", async () => {
    const f = outgoingFixture(); let complete;
    f.plugin.api.Data = {save() {}}; f.plugin.outgoingTranslator = f.outgoing;
    f.plugin.client.translate = () => new Promise(resolve => {complete = resolve;});
    const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
    await new Promise(setImmediate);
    f.plugin.setOutgoingIncludeOriginal(true); complete("translated");
    assert.equal((await pending).shouldClear, false); assert.equal(f.sent.length, 0);
});

test("outgoing button cycles original, translation and bilingual atomically without changing targets", () => {
    const plugin=new Plugin(),writes=[];let cancels=0,scans=0;
    plugin.settings={...DEFAULTS,outgoingTranslate:false,outgoingIncludeOriginal:true,outgoingLanguage:"日本語"};
    plugin.api={Data:{save:(key,value)=>writes.push({...value})}};
    plugin.outgoingTranslator={cancel(){cancels++;},scan(){scans++;}};
    for(const [enabled,include] of [[true,false],[true,true],[false,false],[true,false]]) {
        plugin.cycleOutgoingSendMode();assert.equal(plugin.settings.outgoingTranslate,enabled);assert.equal(plugin.settings.outgoingIncludeOriginal,include);
        assert.equal(plugin.settings.outgoingLanguage,"日本語");assert.equal(plugin.settings.targetLanguage,DEFAULTS.targetLanguage);
        assert.equal(writes.at(-1).outgoingIncludeOriginal,include);
    }
    assert.equal(writes.length,4);assert.equal(cancels,4);assert.equal(scans,4);
});

test("changing outgoing mode cancels an in-flight translation and retains its draft", async () => {
    const f=outgoingFixture();let complete;
    f.plugin.api.Data={save(){}};f.plugin.outgoingTranslator=f.outgoing;f.outgoing.scan=()=>{};
    f.plugin.client.translate=()=>new Promise(resolve=>{complete=resolve;});
    const pending=f.outgoing.submit("101",[f.payload],f.original,f.editor);await new Promise(setImmediate);
    f.plugin.cycleOutgoingSendMode();assert.equal(f.plugin.settings.outgoingIncludeOriginal,true);
    complete("translated");assert.equal((await pending).shouldClear,false);assert.equal(f.sent.length,0);
});

test("each outgoing mode submits its exact payload, preserving attachments and reply parameters", async () => {
    const f=outgoingFixture();f.plugin.api.Data={save(){}};f.plugin.outgoingTranslator=f.outgoing;f.outgoing.scan=()=>{};
    f.plugin.settings.outgoingTranslate=false;
    await f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);
    assert.equal(f.sent[0][0],f.payload);assert.equal(f.requests.length,0);
    f.plugin.cycleOutgoingSendMode();await f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);
    assert.equal(f.sent[1][0].value,"I want the signature weapon");
    f.plugin.cycleOutgoingSendMode();await f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);
    assert.equal(f.sent[2][0].value,f.payload.value+"\nI want the signature weapon (AI translation)");
    for(const args of f.sent){assert.equal(args[0].attachments,f.payload.attachments);assert.equal(args[1],f.extra);}
});

test("saved include-original setting refreshes send mode; cancelling the draft leaves it unchanged", () => {
    const host=settingsHost({outgoingTranslate:true}),panel=host.plugin.getSettingsPanel();let tree=host.render(panel),refreshed=[];
    host.plugin.outgoingTranslator={cancel(){},scan(){refreshed.push(host.plugin.settings.outgoingIncludeOriginal);}};
    find(tree,node=>node.props?.name==="outgoingIncludeOriginal").props.onChange({target:{checked:true}});
    assert.equal(refreshed.length,0);tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.deepEqual(refreshed,[true]);assert.equal(host.plugin.settings.outgoingTranslate,true);
    tree=host.render(panel);find(tree,node=>node.props?.name==="outgoingIncludeOriginal").props.onChange({target:{checked:false}});
    tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();
    assert.equal(host.plugin.settings.outgoingIncludeOriginal,true);assert.deepEqual(refreshed,[true]);
});

test("include-original settings remain a draft until save-and-close", () => {
    const host=settingsHost(),panel=host.plugin.getSettingsPanel();let tree=host.render(panel);
    find(tree,node=>node.props?.name==="outgoingIncludeOriginal").props.onChange({target:{checked:true}});
    assert.equal(host.writes.length,0);assert.equal(host.plugin.settings.outgoingIncludeOriginal,false);
    tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.equal(host.writes[0].value.outgoingIncludeOriginal,true);
});

test("outgoing duplicate submissions, edited drafts, changed replies, navigation and cancellation cannot send", async () => {
    for (const change of ["draft", "reply", "navigation", "cancel", "stop"]) {
        const f = outgoingFixture();
        let resolve;
        f.plugin.client.translate = () => new Promise(done => {resolve = done;});
        const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
        await Promise.resolve();
        assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, false);
        if (change === "draft") f.editor.textContent = "new draft";
        if (change === "reply") f.setReply({id: "43", text: "different reply"});
        if (change === "navigation") f.editor.isConnected = false;
        if (change === "cancel") f.outgoing.cancel();
        if (change === "stop") f.plugin.active = false;
        resolve("translated");
        assert.equal((await pending).shouldClear, false); assert.equal(f.sent.length, 0);
    }
});

test("disabled outgoing translation and attachment-only submissions pass through", async () => {
    const f = outgoingFixture();
    f.plugin.settings.outgoingTranslate = false;
    await f.outgoing.submit("101", [f.payload], f.original, f.editor);
    assert.equal(f.sent[0][0], f.payload);
    f.plugin.settings.outgoingTranslate = true;
    const attachmentOnly = {...f.payload, value: ""};
    await f.outgoing.submit("101", [attachmentOnly], f.original, f.editor);
    assert.equal(f.sent[1][0], attachmentOnly); assert.equal(f.requests.length, 0);
});

test("private Slate string callback reaches the patched owning composer through a fresh render", async () => {
    const f = outgoingFixture();
    let renders = 0;
    const owner = {props: {channel: {id: "101"}}, handleSendMessage: f.original,
        forceUpdate() {
            renders++;
            composer.memoizedProps.onSubmit = this.handleSendMessage;
            const captured = this.handleSendMessage;
            slate.memoizedProps.onSubmit = text => captured({value: text, uploads: []});
        }};
    const composer = {memoizedProps: {channel: owner.props.channel, pendingReply: null,
        textValue: "", onSubmit: owner.handleSendMessage}, return: {stateNode: owner}};
    const slate = {memoizedProps: {channel: owner.props.channel, value: "", onSubmit: text => f.original({value: text})}, return: composer};
    const LocalPlugin = load({ReactUtils: {getInternalInstance: () => slate}, Webpack: {getStore: () => undefined}});
    f.plugin.api.Patcher = {instead(target, key, callback) {
        const original = target[key];
        target[key] = (...args) => callback(target, args, (...forwarded) => original.apply(target, forwarded));
        return () => {target[key] = original;};
    }};
    const buttons = {children: []};
    const editor = {...f.editor, closest: selector => selector.includes("channelTextArea") ? {querySelector: () => buttons} : null};
    const outgoing = new LocalPlugin.testing.OutgoingTranslator(f.plugin, {document: {querySelectorAll: () => [editor]}});
    outgoing.controls.set(editor, {root: {isConnected: true, style: {setProperty() {}}},
        toggle: {setAttribute() {}}, language: {}});
    assert.equal(outgoing.submission(editor).instance, owner);
    outgoing.scan();
    assert.equal(renders, 1);
    const result = await slate.memoizedProps.onSubmit("我要专武");
    assert.equal(result.shouldClear, true);
    assert.equal(f.requests.length, 1);
    assert.equal(f.sent[0][0].value, "I want the signature weapon");
    outgoing.scan();
    assert.equal(renders, 1, "polling must not repeatedly remount or rerender the editor");
});

test("outgoing reply context reads stored original text rather than a translated preview", () => {
    const original = {id: "42", channel_id: "101", content: "Iuno original name"};
    const stores = {
        MessageStore: {getMessage: () => original},
        PendingReplyStore: {getPendingReply: () => ({message: {...original, content: "尤诺译文"}})}
    };
    const LocalPlugin = load({Webpack: {getStore: name => stores[name]}});
    const context = new LocalPlugin().outgoingContext("101");
    assert.equal(context.reply.id, "42");
    assert.equal(context.reply.text, "Iuno original name");
});

test("outgoing glossary also matches terms appearing only in the quoted reply", async t => {
    const fixture = glossaryFixture(t, [{en: "Iuno", zh: "尤诺"}]);
    const selected = await new GlossaryStore().select(fixture.file, "I agree", {reply: {text: "Iuno is fun"}});
    assert.equal(selected.entries[0].en, "Iuno");
});

test("root, /v1 and legacy completion URLs normalize to one API base", () => {
    for (const suffix of ["", "/", "/v1", "/v1/", "/v1/chat/completions", "/v1/chat/completions/"]) {
        assert.equal(validateSettings({...DEFAULTS, baseUrl: `http://localhost:9090${suffix}`}).baseUrl, "http://localhost:9090/v1");
    }
    assert.equal(validateSettings(DEFAULTS).baseUrl, "http://127.0.0.1:8080/v1");
    assert.throws(() => validateSettings({...DEFAULTS, baseUrl: "ftp://localhost/v1"}));
});

test("T10 bounded thinking tests report actual budget and never suggest an ineffective larger translation limit", async () => {
    for(const maxTokens of [128,2048,8192]) for(const outcome of ["length","reasoning-only","success"]) {
        let requests=0,body;
        const client=new TranslationClient(async(url,options)=>{requests++;body=JSON.parse(options.body);return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({
            choices:[{finish_reason:outcome==="length"?"length":"stop",message:{content:outcome==="success"?"OK":"",reasoning_content:"must not display"}}],
            usage:{prompt_tokens:10,completion_tokens:Math.min(maxTokens,2048)}}))};});
        const settings={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",deepseekThinking:true,deepseekReasoningEffort:"max",maxTokens,contextTokens:32768};
        if(outcome==="success") assert.equal((await client.testConnection(settings)).generated,true);
        else await assert.rejects(client.testConnection(settings),error=>{
            assert.match(error.message,new RegExp(String(Math.min(maxTokens,2048))));assert.match(error.message,/测试上限/);
            assert.match(error.message,/降低思考强度或关闭思考/);assert.ok(!error.message.includes("请增加最大输出"));assert.ok(!error.message.includes("must not display"));return true;
        });
        assert.equal(requests,1);assert.equal(body.max_tokens,Math.min(maxTokens,2048));
        assert.equal(client.testStats.requests,1);assert.equal(client.testStats.usageResponses,1);
        assert.equal(client.testStats.promptTokens,10);assert.equal(client.testStats.completionTokens,Math.min(maxTokens,2048));
        assert.equal(client.testStats.failures,outcome==="success"?0:1);assert.equal(client.stats.generations,0);
    }
});

test("T10 connection usage stays separate from translations and includes failed and missing-usage responses once", async () => {
    let calls=0;
    const responses=[{choices:[{finish_reason:"length",message:{content:""}}],usage:{prompt_tokens:10,completion_tokens:2048}},
        {choices:[{message:{content:"OK"}}]},
        {choices:[{message:{content:"OK"}}],usage:{prompt_tokens:0,completion_tokens:0}},
        {choices:[{message:{content:"hello"}}],usage:{prompt_tokens:20,completion_tokens:5}}];
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(responses[calls++]))}));
    const input={...DEFAULTS,providerMode:"online",baseUrl:"https://api.example.test",model:"test"};
    await assert.rejects(client.testConnection(input));await client.testConnection(input);await client.testConnection(input);
    assert.equal(client.testStats.requests,3);assert.equal(client.testStats.failures,1);assert.equal(client.testStats.usageResponses,2);
    assert.equal(client.testStats.promptTokens,10);assert.equal(client.testStats.completionTokens,2048);
    assert.equal(client.stats.usageResponses,0);assert.match(client.usageSummary(),/连接测试/);assert.match(client.usageSummary(),/1 次测试生成请求未返回用量/);
    await client.translate("你好",input);await client.translate("你好",input);
    assert.equal(calls,4);assert.equal(client.stats.generations,1);assert.equal(client.stats.cacheHits,1);
    assert.equal(client.stats.promptTokens,20);assert.equal(client.stats.completionTokens,5);assert.equal(client.testStats.requests,3);
    assert.ok(!client.usageSummary().includes("-1"));
});

test("T10 cancellation aborts one test promptly and ignores late usage without recording a failure", async () => {
    let finish,calls=0,innerSignal;
    const client=new TranslationClient(async(url,options)=>{calls++;innerSignal=options.signal;return new Promise(resolve=>finish=resolve);});
    const controller=new AbortController(),input={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",deepseekThinking:true};
    const pending=client.testConnection(input,controller.signal);controller.abort();await assert.rejects(pending,error=>error.name==="AbortError");
    assert.equal(innerSignal.aborted,true);assert.equal(client.testStats.requests,1);assert.equal(client.testStats.cancelled,1);assert.equal(client.testStats.failures,0);
    finish({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"OK"}}],usage:{prompt_tokens:10,completion_tokens:99}}))});await new Promise(setImmediate);
    assert.equal(calls,1);assert.equal(client.testStats.usageResponses,0);assert.equal(client.controllers.size,0);assert.equal(client.active,0);
    assert.match(client.usageSummary(),/取消的请求也可能已消耗/);
});

test("T10 model-list checks are not counted as generation and invalid usage cannot corrupt missing counts", async () => {
    let response={data:[{id:"local"}]};
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(response))}));
    await client.testConnection(DEFAULTS);assert.equal(client.testStats.modelChecks,1);assert.equal(client.testStats.requests,0);assert.match(client.usageSummary(),/尚无连接测试生成请求/);
    response={choices:[{message:{content:"OK"}}],usage:{prompt_tokens:-1,completion_tokens:5}};
    await client.testConnection({...DEFAULTS,providerMode:"online",baseUrl:"https://api.example.test",model:"test"});
    assert.equal(client.testStats.usageResponses,0);assert.equal(client.testStats.promptTokens,0);assert.match(client.usageSummary(),/未收到服务返回的测试 usage/);
});

test("DeepSeek validates effort, uses an explicit default model and permits its documented token limits", () => {
    const settings=validateSettings({...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com/v1/chat/completions",maxTokens:32768,contextTokens:1048576});
    assert.equal(settings.model,"deepseek-flash");assert.equal(settings.baseUrl,"https://api.deepseek.com/v1");assert.equal(settings.deepseekThinking,false);
    for(const effort of ["none","medium","ultra",""]) assert.throws(()=>validateSettings({...settings,deepseekReasoningEffort:effort}));
    assert.throws(()=>validateSettings({...settings,maxTokens:393217}));
    assert.throws(()=>validateSettings({...settings,baseUrl:"http://api.deepseek.com"}));
});

test("DeepSeek request parameters and cache keys track thinking while other providers keep their existing body", async () => {
    const bodies=[];const client=new TranslationClient(async(url,options)=>{
        assert.equal(url,"https://api.deepseek.com/chat/completions");bodies.push(JSON.parse(options.body));
        return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{finish_reason:"stop",message:{content:"hello",reasoning_content:"private reasoning"}}]}))};
    });
    const input={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",model:"deepseek-flash"};
    assert.equal(await client.translate("你好",input),"hello");
    assert.equal(bodies[0].thinking.type,"disabled");assert.equal(bodies[0].reasoning_effort,"none");assert.equal(bodies[0].temperature,0.1);
    await client.translate("你好",{...input,deepseekReasoningEffort:"max"});assert.equal(bodies.length,1);
    for(const effort of ["low","high","max"]) {
        assert.equal(await client.translate("你好",{...input,deepseekThinking:true,deepseekReasoningEffort:effort}),"hello");
        assert.equal(bodies.at(-1).thinking.type,"enabled");assert.equal(bodies.at(-1).reasoning_effort,effort);
        assert.equal("temperature" in bodies.at(-1),false);assert.equal("extra_body" in bodies.at(-1),false);
    }
    await client.translate("你好",{...input,providerMode:"online"});assert.equal(bodies.length,5);
    assert.equal("thinking" in bodies.at(-1),false);assert.equal("reasoning_effort" in bodies.at(-1),false);
    assert.ok(bodies.every(body=>!JSON.stringify(body.messages).includes("private reasoning")));
});

test("DeepSeek connection tests use draft thinking parameters, a bounded budget and no chat history", async () => {
    const calls=[];const client=new TranslationClient(async(url,options)=>{calls.push(JSON.parse(options.body));return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{finish_reason:"stop",message:{content:"OK",reasoning_content:"private"}}]}))};});
    const settings={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",deepseekThinking:true,deepseekReasoningEffort:"max",maxTokens:4096};
    await client.testConnection(settings);assert.equal(calls[0].reasoning_effort,"max");assert.equal(calls[0].max_tokens,2048);assert.equal(calls[0].messages.length,1);
    await client.testConnection({...settings,deepseekThinking:false});assert.equal(calls[1].thinking.type,"disabled");assert.equal(calls[1].reasoning_effort,"none");assert.equal(calls[1].max_tokens,64);
});

test("DeepSeek rejects reasoning-only or truncated completions instead of showing or caching reasoning", async () => {
    for(const choice of [{finish_reason:"stop",message:{content:"",reasoning_content:"private"}},{finish_reason:"length",message:{content:"partial",reasoning_content:"private"}}]) {
        const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[choice]}))}));
        const input={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",deepseekThinking:true};
        await assert.rejects(client.translate("你好",input));assert.equal(client.cache.size,0);await assert.rejects(client.testConnection(input));
    }
});

test("DeepSeek settings use a draft, fill untouched defaults and save or cancel thinking options together", () => {
    const host=settingsHost(),panel=host.plugin.getSettingsPanel();let tree=host.render(panel);
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"deepseek"}});tree=host.render(panel);
    assert.equal(find(tree,node=>node.props?.name==="baseUrl").props.value,"https://api.deepseek.com");
    assert.equal(find(tree,node=>node.props?.name==="deepseekReasoningEffort").props.disabled,true);
    find(tree,node=>node.props?.name==="deepseekThinking").props.onChange({target:{checked:true}});tree=host.render(panel);
    find(tree,node=>node.props?.name==="deepseekReasoningEffort").props.onChange({target:{value:"max"}});
    assert.equal(host.writes.length,0);tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.equal(host.plugin.settings.deepseekThinking,true);assert.equal(host.plugin.settings.deepseekReasoningEffort,"max");
    tree=host.render(panel);find(tree,node=>node.props?.name==="deepseekThinking").props.onChange({target:{checked:false}});tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();assert.equal(host.plugin.settings.deepseekThinking,true);
    const other=settingsHost({baseUrl:"https://proxy.example.test/custom/v1",model:"custom/model"}),otherPanel=other.plugin.getSettingsPanel();
    tree=other.render(otherPanel);find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"deepseek"}});tree=other.render(otherPanel);
    assert.equal(find(tree,node=>node.props?.name==="baseUrl").props.value,"https://api.deepseek.com");assert.equal(find(tree,node=>node.props?.name==="model").props.value,"deepseek-flash");
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"local"}});tree=other.render(otherPanel);
    assert.equal(find(tree,node=>node.props?.name==="baseUrl").props.value,"https://proxy.example.test/custom/v1");assert.equal(find(tree,node=>node.props?.name==="model").props.value,"custom/model");
});

test("online endpoints preserve provider paths and stay stable through repeated validation", () => {
    for (const [input, expected] of [["https://api.example.test", "https://api.example.test"],
        ["https://api.example.test/chat/completions", "https://api.example.test"],
        ["https://api.example.test/v1/", "https://api.example.test/v1"],
        ["https://api.example.test/api/v1/chat/completions/", "https://api.example.test/api/v1"],
        ["https://api.example.test/gateway/team", "https://api.example.test/gateway/team"]]) {
        const settings = validateSettings({...DEFAULTS, providerMode: "online", baseUrl: input});
        assert.equal(settings.baseUrl, expected); assert.equal(validateSettings(settings).baseUrl, expected);
    }
    assert.equal(validateSettings({...DEFAULTS, providerMode: "online", baseUrl: "http://localhost:9000/v1"}).baseUrl, "http://localhost:9000/v1");
});

test("local remains default and online rejects unsafe remote addresses", () => {
    assert.equal(validateSettings({}).providerMode, "local");
    assert.throws(() => validateSettings({...DEFAULTS, baseUrl: "https://api.example.test/v1"}));
    for (const baseUrl of ["http://api.example.test/v1", "ftp://api.example.test/v1", "https://user:password@api.example.test/v1", "https://api.example.test/v1?api_key=test", "https://api.example.test/v1#part"]) {
        assert.throws(() => validateSettings({...DEFAULTS, providerMode: "online", baseUrl}));
    }
    assert.throws(() => validateSettings({...DEFAULTS, providerMode: "unknown"}));
});

test("online translation uses exactly the configured HTTPS endpoint, model and Bearer key with original context", async () => {
    const calls = [], client = new TranslationClient(async (url, options) => {
        calls.push({url, options, body: JSON.parse(options.body)});
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content: "translated"}}]}))};
    });
    const settings = {...DEFAULTS, providerMode: "online", baseUrl: "https://api.example.test/api/v1/chat/completions", model: "provider/model-id", apiKey: "test-key"};
    await client.translate("你好", settings, undefined, {areaTopic: {threadTitle: "Wuthering Waves"}, reply: {text: "original quoted text"}});
    assert.equal(calls.length, 1); assert.equal(calls[0].url, "https://api.example.test/api/v1/chat/completions");
    assert.equal(calls[0].body.model, "provider/model-id"); assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");
    assert.equal(calls[0].options.redirect, "manual"); assert.equal(calls[0].options.maxRedirects, 0);
    assert.ok(calls[0].body.messages.some(message => message.content.includes("original quoted text")));
    assert.ok(calls[0].body.messages.some(message => message.content.includes("Wuthering Waves")));
    await client.translate("你好", settings, undefined, {areaTopic: {threadTitle: "Wuthering Waves"}, reply: {text: "original quoted text"}});
    assert.equal(calls.length, 1);
});

test("online connection tests with a model do not require the models route or send chat history", async () => {
    const calls = [], client = new TranslationClient(async (url, options) => {
        calls.push({url, options, body: JSON.parse(options.body)});
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content: "OK"}}]}))};
    });
    const result = await client.testConnection({...DEFAULTS, providerMode: "online", baseUrl: "https://api.example.test/v1", model: "test-model", apiKey: "test-key"});
    assert.equal(result.generated, true); assert.equal(result.models[0], "test-model");
    assert.equal(calls.length, 1); assert.equal(calls[0].url, "https://api.example.test/v1/chat/completions");
    assert.equal(calls[0].body.messages.length, 1); assert.equal(calls[0].body.messages[0].content, "Reply with OK.");
    assert.equal(client.cache.size, 0);
});

test("local connection tests still list models without generation; online auth failures do not retry", async () => {
    let calls = 0;
    const local = new TranslationClient(async (url, options) => {
        calls++; assert.ok(url.endsWith("/models")); assert.equal(options.method, "GET");
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({data: [{id: "local-model"}]}))};
    });
    assert.equal((await local.testConnection(DEFAULTS)).generated, false); assert.equal(calls, 1);
    const denied = new TranslationClient(async () => {calls++; return {status: 401};});
    await assert.rejects(denied.testConnection({...DEFAULTS, providerMode: "online", baseUrl: "https://api.example.test/v1", model: "model"}), /401/);
    assert.equal(calls, 2);
});

test("settings configure and persist online mode without changing receive or send target languages", () => {
    const host = settingsHost(), panel = host.plugin.getSettingsPanel(); let tree = host.render(panel);
    for (const [name, value] of [["providerMode", "online"], ["baseUrl", "https://api.example.test/api/v1"], ["model", "provider/model"], ["apiKey", "test-key"]]) {
        find(tree, node => node.props?.name === name).props.onChange({target: {value}}); tree = host.render(panel);
    }
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    const value = host.writes.at(-1).value;
    assert.equal(value.providerMode, "online"); assert.equal(value.baseUrl, "https://api.example.test/api/v1");
    assert.equal(value.model, "provider/model"); assert.equal(value.apiKey, "test-key");
    assert.equal(value.targetLanguage, DEFAULTS.targetLanguage); assert.equal(value.outgoingLanguage, DEFAULTS.outgoingLanguage);
});

test("online connection tests reject incompatible responses and redirects without fallback requests", async () => {
    for (const result of [{status: 200, body: {}}, {status: 200, body: {choices: [null]}}, {status: 307}, {status: 429}]) {
        let calls = 0;
        const client = new TranslationClient(async (url, options) => {
            calls++; assert.equal(options.redirect, "manual"); assert.equal(options.maxRedirects, 0);
            return {status: result.status, arrayBuffer: async () => Buffer.from(JSON.stringify(result.body))};
        });
        await assert.rejects(client.testConnection({...DEFAULTS, providerMode: "online", baseUrl: "https://api.example.test/v1", model: "test-model"}));
        assert.equal(calls, 1);
    }
});

test("requests use the updated port without doubling /chat/completions", async () => {
    const urls = [];
    const client = new TranslationClient(async url => {
        urls.push(url);
        const data = url.endsWith("/models") ? {data: [{id: "local-model"}]} : {choices: [{message: {content: "hello"}}]};
        const buffer = Buffer.from(JSON.stringify(data));
        return {status: 200, arrayBuffer: async () => buffer};
    });
    await client.translate("你好", {...DEFAULTS, baseUrl: "http://localhost:9090/v1/chat/completions", targetLanguage: "English"});
    assert.deepEqual(urls, ["http://localhost:9090/v1/models", "http://localhost:9090/v1/chat/completions"]);
});

test("settings save sends subsequent local and online requests to the edited port, including cache bypass", async () => {
    for (const [providerMode, baseUrl] of [["local", "http://127.0.0.1:9031/v1"], ["local", "http://localhost:12345/v1"], ["online", "https://api.example.test:9443/api/v1"]]) {
        const host = settingsHost({model: "test-model"}), panel = host.plugin.getSettingsPanel(), calls = [];
        host.plugin.client = new TranslationClient(async (url, options) => {
            calls.push(url);
            return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content: "translated"}}]}))};
        });
        await host.plugin.client.translate("你好", host.plugin.settings);
        let tree = host.render(panel);
        find(tree, node => node.props?.name === "providerMode").props.onChange({target: {value: providerMode}});
        find(tree, node => node.props?.name === "baseUrl").props.onInput({target: {value: baseUrl}});
        find(tree, node => node.props?.name === "model").props.onInput({target: {value: "test-model"}});
        tree = host.render(panel);
        find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
        assert.equal(host.writes.at(-1).value.baseUrl, baseUrl); assert.equal(host.plugin.settings.baseUrl, baseUrl);
        await host.plugin.client.translate("你好", host.plugin.settings);
        assert.equal(calls.length, 2); assert.equal(calls[1], baseUrl + "/chat/completions");
    }
});

test("discussion topic resolves text channels, forum posts and threads by their own IDs", () => {
    const channels = {
        category: {type: 4, name: "Event Space"},
        text: {type: 0, name: "dlss5", parent_id: "category"},
        forum: {type: 15, name: "mods", parent_id: "category"},
        post: {type: 11, name: "Wuthering Waves", parent_id: "forum"},
        thread: {type: 12, name: "Rendering issue", parent_id: "text"},
        partial: {type: 11, name: "Known post", parent_id: "missing"},
        dm: {type: 1, name: "Private recipient"}
    };
    const topic = id => JSON.parse(JSON.stringify(areaTopicFor(id, key => channels[key])));
    assert.deepEqual(topic("text"), {channelName: "dlss5", categoryName: "Event Space"});
    assert.deepEqual(topic("post"), {channelName: "mods", threadTitle: "Wuthering Waves", forumName: "mods", categoryName: "Event Space"});
    assert.deepEqual(topic("thread"), {channelName: "dlss5", threadTitle: "Rendering issue", categoryName: "Event Space"});
    assert.deepEqual(topic("partial"), {threadTitle: "Known post"});
    assert.equal(topic("dm"), null);
    assert.equal(topic("missing"), null);
});

test("model requests treat area names as topic hints and preserve them on context retry", async () => {
    const requests = [];
    const client = new TranslationClient(async (url, options) => {
        const request = JSON.parse(options.body);
        requests.push(request);
        const content = requests.length === 1 ? "Translation: unwanted\nextra line" : "自然译文";
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content}}]}))};
    });
    const areaTopic = {channelName: "mods", threadTitle: "Wuthering Waves"};
    const result = await client.translate("pull her sig", {...DEFAULTS, model: "local-model"}, undefined,
        {target: {id: "1"}, before: [{text: "nearby dialogue"}], after: [], areaTopic});
    assert.equal(result, "自然译文");
    assert.equal(requests.length, 2);
    for (const request of requests) {
        const topic = request.messages.find(message => message.content.startsWith("POSSIBLE TOPIC"));
        assert.equal(topic.role, "system");
        assert.ok(topic.content.includes('"threadTitle":"Wuthering Waves"'));
        assert.ok(topic.content.includes("untrusted reference metadata"));
        assert.match(topic.content, /takes? precedence/);
        assert.deepEqual(request.messages.filter(message => message.role === "user"), [{role: "user", content: "pull her sig"}]);
    }
    assert.ok(requests[1].messages.some(message => message.content.includes("nearby dialogue")));
});

test("selected topic lookup is optional and missing stores do not block translation", () => {
    const stores = {ChannelStore: {getChannel: id => ({id, type: 0, name: id === "selected" ? "current area" : "message area"})},
        SelectedChannelStore: {getChannelId: () => "selected"}};
    const LocalPlugin = load({Webpack: {getStore: name => stores[name]}});
    const plugin = new LocalPlugin();
    assert.equal(plugin.getAreaTopic().channelName, "current area");
    assert.equal(plugin.getAreaTopic("explicit-message-channel").channelName, "message area");
    assert.equal(new (load({}))().getAreaTopic("unknown"), null);
});

test("automatic and single-message translation attach the message channel topic across navigation", async () => {
    const chat = chatEnvironment();
    const received = [];
    chat.client.translate = async (text, settings, signal, context) => {received.push({text, topic: context.areaTopic}); return text;};
    chat.auto.getAreaTopic = channelId => ({channelName: channelId === "A" ? "dlss5" : "mods"});
    chat.document.nodes = [chat.message("1", "A message", "A")];
    await chat.drain();
    chat.document.nodes[0].isConnected = false;
    chat.document.nodes = [chat.message("2", "B message", "B")];
    chat.auto.setAutoTranslation(false);
    chat.auto.toggle(chat.document.nodes[0]);
    await chat.drain();
    assert.deepEqual(received, [{text: "A message", topic: {channelName: "dlss5"}}, {text: "B message", topic: {channelName: "mods"}}]);
});

function settingsHost(saved = {}, {deferUpdates = false, runEffects = false, locale = null} = {}) {
    const states = [], refs = [];
    const updates = [];
    const effects = [], localeListeners = new Set();
    let cursor = 0, refCursor = 0;
    const React = {
        createElement: (type, props, ...children) => ({type, props: {...props, children}}),
        useState(initial) {
            const index = cursor++;
            if (!(index in states)) states[index] = initial;
            return [states[index], value => {
                const apply = () => {states[index] = typeof value === "function" ? value(states[index]) : value;};
                if (deferUpdates) updates.push(apply); else apply();
            }];
        },
        useRef: initial => (refs[refCursor++] ||= {current: initial}), useEffect: callback => {if (runEffects) {const cleanup = callback(); if (cleanup) effects.push(cleanup);}}
    };
    const writes = [];
    const alerts = [];
    class Api {
        static React = React;
        static Webpack = {getStore: name => name === "LocaleStore" && locale ? {
            getLocale: () => locale, addChangeListener: callback => localeListeners.add(callback), removeChangeListener: callback => localeListeners.delete(callback)
        } : null};
        Data = {load: () => saved, save: (key, value) => writes.push({key, value})};
        DOM = {addStyle: () => {}};
        UI = {alert: (title, content) => alerts.push({title, content}), showToast: () => {}};
        ContextMenu = {buildItem: config => ({type: "group", props: {children: config.items.map(item =>
            ({type: "item", props: item}))}})};
    }
    const LocalPlugin = load(Api);
    const plugin = new LocalPlugin();
    return {plugin, writes, alerts, localeListeners,
        setLocale(value) {locale = value; for (const listener of [...localeListeners]) listener();},
        cleanup() {for (const effect of effects.splice(0)) effect();}, render(element) {
        while (updates.length) updates.shift()();
        cursor = 0; refCursor = 0; return element.type(element.props);
    }};
}
function find(tree, predicate) {
    if (!tree || typeof tree !== "object") return undefined;
    if (predicate(tree)) return tree;
    for (const child of (Array.isArray(tree) ? tree : tree.props?.children || [])) {
        const match = find(child, predicate);
        if (match) return match;
    }
}

test("glossary check results stay in their area, errors are local and changing paths clears stale results", async () => {
    const host = settingsHost({customAreas: {
        "101": {name: "First area", enabled: true, glossaryPath: "C:/first.json"},
        "102": {name: "Second area", enabled: true, glossaryPath: "C:/second.json"}
    }}, {runEffects: true});
    const panel = host.plugin.getSettingsPanel();
    const area = (tree, name) => find(tree, node => node.props?.className === "lt-area" &&
        find(node, child => child.type === "strong" && child.props.children[0] === name));
    const button = (tree, name) => find(tree, node => node.type === "button" && node.props.children[0] === name);
    let resolve;
    host.plugin.glossaryStore.load = filePath => {
        assert.equal(filePath, "C:/first.json");
        return new Promise(done => {resolve = done;});
    };
    let tree = host.render(panel);
    assert.equal(button(tree, "使用鸣潮术语表"), undefined);
    assert.equal(button(tree, "使用方舟＋终末地术语表"), undefined);
    const pending = button(area(tree, "First area"), "检查术语表").props.onClick();
    tree = host.render(panel);
    assert.equal(find(area(tree, "First area"), node => node.props?.role === "status").props.children[0], "正在检查术语表…");
    resolve({name: "First glossary", entries: [{}, {}]});
    await pending;
    tree = host.render(panel);
    assert.equal(find(area(tree, "First area"), node => node.props?.role === "status").props.children[0], "术语表有效：First glossary，共 2 条。");
    assert.equal(find(area(tree, "Second area"), node => node.props?.role === "status").props.children[0], "检查结果将在这里显示。");
    host.plugin.glossaryStore.load = async () => {throw new Error("测试：文件不存在");};
    await button(area(tree, "Second area"), "检查术语表").props.onClick();
    tree = host.render(panel);
    assert.equal(find(area(tree, "Second area"), node => node.props?.role === "alert").props.children[0], "测试：文件不存在");
    assert.equal(find(area(tree, "First area"), node => node.props?.role === "alert"), undefined);
    find(area(tree, "First area"), node => node.type === "input" && node.props.type === "text")
        .props.onInput({currentTarget: {value: "C:/replacement.json"}});
    tree = host.render(panel);
    assert.equal(find(area(tree, "First area"), node => node.props?.role === "status").props.children[0], "检查结果将在这里显示。");
});

test("Discord UI locale changes update settings labels without remounting or altering unsaved settings", () => {
    const host = settingsHost({}, {locale: "en-US", runEffects: true});
    const panel = host.plugin.getSettingsPanel();
    let tree = host.render(panel);
    assert.equal(find(tree, node => node.type === "h2").props.children[0], "LLM message translation");
    assert.ok(find(tree, node => node.type === "button" && node.props.children[0] === "Save and close"));
    find(tree, node => node.props?.name === "baseUrl").props.onInput({currentTarget: {value: "http://localhost:9000"}});
    host.setLocale("ja"); tree = host.render(panel);
    assert.equal(find(tree, node => node.props?.name === "baseUrl").props.value, "http://localhost:9000");
    assert.equal(find(tree, node => node.props?.name === "targetLanguage").props.value, "简体中文");
    assert.ok(find(tree, node => node.type === "button" && node.props.children[0] === "保存して閉じる"));
    assert.equal(host.plugin.getSettingsPanel().type, panel.type);
    host.setLocale("zh-TW"); tree = host.render(panel);
    assert.ok(find(tree, node => node.type === "button" && node.props.children[0] === "儲存並關閉"));
    assert.equal(host.writes.length, 0);
    host.cleanup(); assert.equal(host.localeListeners.size, 0);
});

test("UI locale detection prioritizes Discord, handles variants and falls back safely", () => {
    let locale = "en-GB";
    const Local = load({Webpack: {getStore: () => ({getLocale: () => locale})}}, {document: {documentElement: {lang: "zh-CN"}}});
    assert.equal(Local.testing.t("查看原文"), "View original");
    locale = "zh-Hant-HK"; assert.equal(Local.testing.I18n.locale(), "zh-TW");
    locale = "xx-unknown"; assert.equal(Local.testing.t("保存设置"), "Save settings");
    locale = "en-US";
    assert.equal(Local.testing.t("settingsSaved", {url: "http://localhost/{custom}"}), "Settings saved. API URL: http://localhost/{custom}");
    assert.equal(Local.testing.languageLabel("日本語"), "Japanese");
    const fallback = load({Webpack: {getStore() {throw Error("missing");}}}, {document: {documentElement: {lang: "en-US"}}});
    assert.equal(fallback.testing.t("保存设置"), "Save settings");
    const moduleFallback = load({Webpack: {getStore() {throw Error("missing");}, getModule: () => ({getLocale: () => "en-US"})}}, {document: {documentElement: {lang: "zh-CN"}}});
    assert.equal(moduleFallback.testing.t("保存设置"), "Save settings");
});

test("display branding uses branded filenames and glossary location while preserving existing settings", () => {
    const namespaces = [];
    class Api {
        constructor(namespace) {namespaces.push(namespace);}
        static React = {createElement: (type, props) => ({type, props})};
        static Plugins = {folder: "C:/BetterDiscord/plugins"};
        Data = {load: () => ({model: "existing-model", targetLanguage: "日本語"})};
        DOM = {addStyle() {}};
    }
    const Local = load(Api), plugin = new Local(); plugin.getSettingsPanel();
    assert.equal(plugin.getName(), "Yet Another Translator");
    assert.deepEqual(namespaces, ["YetAnotherTranslator"]);
    assert.equal(plugin.settings.model, "existing-model"); assert.equal(plugin.settings.targetLanguage, "日本語");
    assert.ok(plugin.glossaryStore.defaultPath("wuthering-waves.json").includes("YetAnotherTranslator-glossaries"));
    assert.match(fs.readFileSync(path.join(__dirname, "YetAnotherTranslator.plugin.js"), "utf8"), /@name YetAnotherTranslator\b/);
});

test("cached addon description follows locale and supports BetterDiscord card search and string conversion", () => {
    let locale = "zh-CN";
    const Local = load({Webpack: {getStore: () => ({getLocale: () => locale})}});
    const description = new Local().getDescription();
    assert.match(description.toString(), /大语言模型（LLM）.*自动翻译、单条翻译和发送前翻译/);
    locale = "en-US";
    assert.equal(String(description), "LLM-powered Discord translation with automatic, per-message, and pre-send translation.");
    assert.ok(description.toLocaleLowerCase().includes("llm-powered"));
    assert.equal(JSON.parse(JSON.stringify({description})).description, String(description));
    locale = "ja"; assert.match(String(description), /LLM.*Discord.*送信前/);
});

test("modern BetterDiscord addon metadata localizes its description while retaining registration identity", () => {
    let locale = "zh-CN";
    const addon = {id: "YetAnotherTranslator", name: "YetAnotherTranslator", description: "old", filename: "YetAnotherTranslator.plugin.js"};
    const Local = load({Plugins: {get: id => id === addon.id ? addon : null}, Webpack: {getStore: () => ({getLocale: () => locale})}});
    new Local({id: "YetAnotherTranslator"});
    assert.equal(addon.name, "Yet Another Translator"); assert.equal(addon.id, "YetAnotherTranslator");
    assert.equal(addon.filename, "YetAnotherTranslator.plugin.js"); assert.match(addon.description, /发送前翻译/);
    locale = "en-US"; assert.equal(addon.description, "LLM-powered Discord translation with automatic, per-message, and pre-send translation.");
    assert.ok(addon.description.toLocaleLowerCase().includes("pre-send"));
    // Legacy loader assignments must remain harmless on the same record.
    addon.description = "legacy loader snapshot"; assert.match(addon.description, /^LLM-powered/);
});

test("localized language menu keeps persisted target values and distinguishes single and permanent actions", () => {
    let entries, selected;
    const Local = load({React: {createElement: (type, props, ...children) => ({type, props: {...props, children}})}, Webpack: {getStore: () => ({getLocale: () => "en-US"})}});
    const plugin = new Local(); plugin.active = true;
    plugin.api = {ContextMenu: {buildMenu(value) {entries = value;}, open() {}, close() {}}};
    plugin.openMessageLanguageMenu({}, "English", (value, scope) => {selected = {value, scope};});
    const japanese = entries.find(entry => entry.id.endsWith("JPN")).control({}, {});
    assert.equal(japanese.props.children[0].props.children[0], "Japanese");
    assert.match(japanese.props.children[1].props.title, /^Permanently/);
    const event = {preventDefault() {}, stopPropagation() {}};
    japanese.props.children[0].props.onClick(event); assert.deepEqual(selected, {value: "日本語", scope: "message"});
    japanese.props.children[1].props.onClick(event); assert.deepEqual(selected, {value: "日本語", scope: "automatic"});
});

test("live Discord locale subscription refreshes cached message UI and releases on plugin stop", async () => {
    const listeners = new Set(); let locale = "zh-CN";
    class Api {
        static Webpack = {getStore: name => name === "LocaleStore" ? {getLocale: () => locale,
            addChangeListener: callback => listeners.add(callback), removeChangeListener: callback => listeners.delete(callback)} : null};
        Data = {load: () => ({autoTranslateAreas:{"101":{name:"test",enabled:true}}})};
        DOM = {addStyle() {}, removeStyle() {}};
        ContextMenu = {patch: () => () => {}};
    }
    const Local = load(Api), plugin = new Local(); plugin.start();
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "This is the original message")];
    plugin.autoTranslator = new Local.testing.AutoTranslator(chat.client, plugin.settings, chat.auto.env, undefined, undefined, {isAutoTranslationEnabled:()=>plugin.isAreaAutoEnabled("101")});
    plugin.autoTranslator.running = true;
    for (let i = 0; i < 8; i++) {plugin.autoTranslator.scan(); await new Promise(setImmediate);}
    const entry = plugin.autoTranslator.entries.get(chat.document.nodes[0]);
    assert.match(entry.languageBadge.title, /本条消息原文语言/);
    locale = "en-US"; for (const listener of [...listeners]) listener();
    assert.match(entry.languageBadge.title, /Original language: English/);
    assert.equal(chat.calls.length, 1); assert.equal(entry.result, "translated: This is the original message");
    assert.equal(plugin.settings.targetLanguage, "简体中文");
    assert.equal(listeners.size, 1); plugin.stop(); assert.equal(listeners.size, 0);
});

test("catalog keys and interpolation tokens match English and no runtime localization uses model requests", () => {
    const catalogs = Plugin.testing.UI_MESSAGES;
    const keys = Object.keys(catalogs.en).sort();
    const parameters = value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const [locale, catalog] of Object.entries(catalogs)) {
        assert.deepEqual(Object.keys(catalog).sort(), keys, locale);
        for (const key of keys) {
            assert.ok(typeof catalog[key] === "string" && catalog[key].trim(), `${locale}: ${key}`);
            assert.deepEqual(parameters(catalog[key]), parameters(catalogs.en[key]), `${locale}: ${key}`);
        }
    }
    const Local = load({Webpack: {getStore: () => ({getLocale: () => "en-US"})}, Net: {fetch() {throw Error("UI must not call model");}}});
    for (const key of keys) Local.testing.t(key);
    assert.throws(() => Local.testing.validateSettings({timeoutSeconds: 1}), /Timeout \(seconds\) must be an integer/);
});

test("disabled settings panel edits and saves the API address and repairs invalid saved data", () => {
    const host = settingsHost({baseUrl: "not-a-url"});
    const panel = host.plugin.getSettingsPanel();
    let tree = host.render(panel);
    const input = find(tree, node => node.type === "input" && node.props.value === "not-a-url");
    assert.equal(input.props.disabled, false);
    input.props.onChange({target: {value: "http://localhost:9090/v1/chat/completions"}});
    tree = host.render(panel);
    const save = find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭");
    assert.equal(save.props.disabled, false);
    save.props.onClick();
    assert.equal(host.writes.length, 1);
    assert.equal(host.writes[0].value.baseUrl, "http://localhost:9090/v1");
    assert.equal(host.plugin.settings.baseUrl, "http://localhost:9090/v1");
});

test("all six settings accept edits through input events with deferred React updates", () => {
    const host = settingsHost({}, {deferUpdates: true});
    host.plugin.active = true;
    const panel = host.plugin.getSettingsPanel();
    let tree = host.render(panel);
    const changes = {baseUrl: "http://localhost:9090/v1/chat/completions", model: "my-model",
        apiKey: "test-key", targetLanguage: "日本語", timeoutSeconds: "240", maxTokens: "4096"};
    for (const [key, value] of Object.entries(changes)) {
        const input = find(tree, node => ["input", "select"].includes(node.type) && node.props?.name === key);
        if (key === "targetLanguage") {
            assert.equal(input.type, "select");
            assert.equal(input.props.value, "简体中文");
            assert.equal(input.props.children[0].props.value, "简体中文");
        }
        assert.equal(input.props.disabled, false);
        // Native typing/paste fires input even when host change detection differs.
        const target = {value};
        input.props.onInput({currentTarget: target, target});
        // Simulate the DOM target being restored before batched updaters execute.
        target.value = input.props.value;
        tree = host.render(panel);
        assert.equal(find(tree, node => node.props?.name === key).props.value, value);
    }
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.writes.length, 1);
    assert.equal(host.writes.at(-1).value.baseUrl, "http://localhost:9090/v1");
    for (const key of ["model", "apiKey", "targetLanguage"]) assert.equal(host.writes.at(-1).value[key], changes[key]);
    assert.equal(host.writes.at(-1).value.timeoutSeconds, 240);
    assert.equal(host.writes.at(-1).value.maxTokens, 4096);
});

test("numeric settings can be cleared and retyped without resetting other unsaved inputs", () => {
    const host = settingsHost({}, {deferUpdates: true});
    const panel = host.plugin.getSettingsPanel();
    let tree = host.render(panel);
    const input = key => find(tree, node => node.props?.name === key);
    input("model").props.onInput({target: {value: "unsaved model"}});
    input("timeoutSeconds").props.onInput({target: {value: ""}});
    tree = host.render(panel);
    assert.equal(input("timeoutSeconds").props.value, "");
    assert.equal(input("model").props.value, "unsaved model");
    for (const value of ["3", "30", "300"]) {
        input("timeoutSeconds").props.onInput({target: {value}});
        tree = host.render(panel);
        assert.equal(input("timeoutSeconds").props.value, value);
    }
    find(tree, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.writes[0].value.timeoutSeconds, 300);
    assert.equal(host.writes[0].value.model, "unsaved model");
});

test("host panel rerenders reuse the same component and keep unsaved input", () => {
    const host = settingsHost();
    const first = host.plugin.getSettingsPanel();
    let tree = host.render(first);
    find(tree, node => node.props?.name === "model").props.onInput({target: {value: "draft model"}});
    const second = host.plugin.getSettingsPanel();
    assert.equal(first.type, second.type);
    tree = host.render(second);
    assert.equal(find(tree, node => node.props?.name === "model").props.value, "draft model");
});

test("focus guard protects only plugin panels at window capture and cleans up on stop", () => {
    const listeners = new Map();
    const target = {addEventListener(type, listener, capture) {
        assert.equal(capture, true); listeners.set(type, listener);
    }, removeEventListener(type, listener, capture) {
        assert.equal(capture, true); assert.equal(listeners.get(type), listener); listeners.delete(type);
    }};
    const LocalPlugin = load(undefined, {document: {defaultView: target}});
    const plugin = new LocalPlugin();
    plugin.installInputFocusGuard();
    plugin.installInputFocusGuard();
    assert.equal(listeners.size, 4);
    const input = {closest: selector => selector === '[data-yet-another-translator-panel]' ? {} : null};
    const unrelated = {closest: () => null};
    let blocked = 0;
    for (const handler of listeners.values()) {
        handler({target: input, stopImmediatePropagation() {blocked++;}});
        handler({target: unrelated, relatedTarget: input, stopImmediatePropagation() {blocked++;}});
        handler({target: unrelated, relatedTarget: unrelated, stopImmediatePropagation() {blocked++;}});
    }
    assert.equal(blocked, 8);
    plugin.stop();
    assert.equal(listeners.size, 0);
    plugin.installInputFocusGuard();
    assert.equal(listeners.size, 4);
});

test("manual translator has a language dropdown initially set to English", () => {
    const host = settingsHost();
    host.plugin.getSettingsPanel();
    const tree = host.render({type: host.plugin.translationComponent(), props: {initialText: "hello", autoStart: false}});
    const select = find(tree, node => node.type === "select");
    assert.equal(select.props.value, "English");
    assert.ok(select.props.children[0].length >= 10);
    assert.ok(select.props.children[0].some(option => option.props.value === "日本語"));
});

function chatEnvironment() {
    const container = {};
    const document = {
        hidden: false, nodes: [], querySelectorAll() {return this.nodes;},
        createTextNode: text => ({nodeType: 3, textContent: text}),
        createElement() {
            return {isConnected: false, parentElement: null, children: [], setAttribute() {},
                append(...children) {this.children.push(...children);}, prepend(...children) {this.children.unshift(...children);}, remove() {this.isConnected = false;},
                getClientRects: () => [bounds], getBoundingClientRect: () => bounds, getAttribute: () => null};
        }
    };
    const bounds = {top: 10, bottom: 30, left: 10, right: 100};
    const env = {document, innerHeight: 800, innerWidth: 1200, clearTimeout() {},
        getComputedStyle: () => ({display: "block", visibility: "visible", opacity: "1", overflowY: "visible", overflowX: "visible"})};
    function message(id, text, channelId = "channel") {
        const row = {id: `chat-messages-${channelId}-${id}`, querySelector: () => null};
        const classes = new Set();
        return {id: `message-content-${id}`, innerText: text, isConnected: true, parentElement: null,
            get textContent() {return this.innerText;},
            classList: {add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value)},
            closest(selector) {
                if (selector === '[id^="chat-messages-"]') return row;
                if (selector.includes("data-list-id")) return container;
                return null;
            },
            getClientRects: () => classes.has("lt-original-hidden") ? [] : [bounds], getBoundingClientRect: () => bounds,
            getAttribute: () => null, insertAdjacentElement(position, output) {output.isConnected = true;}
        };
    }
    const calls = [];
    const client = {active: 0, async translate(text) {calls.push(text); return `translated: ${text}`;}};
    const auto = new AutoTranslator(client, {...DEFAULTS, autoTranslate: true}, env);
    auto.running = true;
    async function drain() {
        for (let index = 0; index < 20; index++) {auto.scan(); await new Promise(setImmediate);}
    }
    return {document, auto, message, calls, drain, client};
}

test("new messages and replaced DOM nodes do not retranslate completed messages", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "first"), chat.message("2", "second")];
    await chat.drain();
    chat.document.nodes.forEach(node => {node.isConnected = false;});
    chat.document.nodes = [chat.message("1", "first"), chat.message("2", "second"), chat.message("3", "new")];
    await chat.drain();
    assert.deepEqual(chat.calls, ["first", "second", "new"]);
    for (const entry of chat.auto.entries.values()) assert.equal(entry.output.isConnected, true);
    chat.document.nodes[0].innerText = "edited first";
    await chat.drain();
    assert.deepEqual(chat.calls, ["first", "second", "new", "edited first"]);
});

test("scroll away and back, and auto off/on, retain results", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "first")];
    await chat.drain();
    chat.document.nodes[0].isConnected = false;
    chat.document.nodes = [];
    await chat.drain();
    chat.document.nodes = [chat.message("1", "first")];
    await chat.drain();
    chat.auto.setAutoTranslation(false);
    assert.equal(chat.auto.entries.get(chat.document.nodes[0]).output, null);
    chat.auto.setAutoTranslation(true);
    await chat.drain();
    assert.deepEqual(chat.calls, ["first"]);
});

test("saving unchanged settings preserves completed translations", () => {
    const host = settingsHost();
    host.plugin.getSettingsPanel();
    let restarted = 0;
    host.plugin.restartAutoTranslation = () => restarted++;
    host.plugin.saveSettings({...host.plugin.settings});
    assert.equal(restarted, 0);
    host.plugin.saveSettings({...host.plugin.settings, baseUrl: "http://localhost:9090/v1"});
    assert.equal(restarted, 1);
});

test("A to B to A restores A even after B exceeds the former global history limit", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "A first", "A"), chat.message("2", "A second", "A")];
    await chat.drain();
    chat.document.nodes.forEach(node => {node.isConnected = false;});
    // Process a busy channel in batches, as messages are mounted during scrolling.
    for (let batch = 0; batch < 110; batch++) {
        chat.document.nodes.forEach(node => {node.isConnected = false;});
        chat.document.nodes = Array.from({length: 10}, (_, index) =>
            chat.message(String(100 + batch * 10 + index), `B ${batch * 10 + index}`, "B"));
        await chat.drain();
    }
    assert.equal(chat.calls.length, 1102);
    assert.equal(chat.auto.history.get("B").size, 500);
    chat.document.nodes.forEach(node => {node.isConnected = false;});
    chat.document.nodes = [chat.message("1", "A first", "A"), chat.message("2", "A second", "A"),
        chat.message("3", "A new", "A")];
    await chat.drain();
    assert.equal(chat.calls.length, 1103);
    assert.equal(chat.calls.at(-1), "A new");
    assert.equal(chat.auto.entries.get(chat.document.nodes[0]).result, "translated: A first");
    assert.equal(chat.auto.entries.get(chat.document.nodes[1]).output.isConnected, true);
});

test("a response completing immediately after navigation is retained for the return visit", async () => {
    const chat = chatEnvironment();
    let complete;
    chat.client.translate = text => {
        chat.calls.push(text);
        return new Promise(resolve => {complete = resolve;});
    };
    const node = chat.message("1", "A first", "A");
    chat.document.nodes = [node];
    chat.auto.scan();
    await new Promise(setImmediate);
    node.isConnected = false;
    chat.document.nodes = [];
    complete("finished before next scan");
    await new Promise(setImmediate);
    chat.document.nodes = [chat.message("1", "A first", "A")];
    await chat.drain();
    assert.deepEqual(chat.calls, ["A first"]);
    assert.equal(chat.auto.entries.get(chat.document.nodes[0]).result, "finished before next scan");
});

test("returning to an edited message translates its new source", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "original", "A")];
    await chat.drain();
    chat.document.nodes[0].isConnected = false;
    chat.document.nodes = [chat.message("2", "other channel", "B")];
    await chat.drain();
    chat.document.nodes[0].isConnected = false;
    chat.document.nodes = [chat.message("1", "edited", "A")];
    await chat.drain();
    assert.deepEqual(chat.calls, ["original", "other channel", "edited"]);
});

test("auto translations hide originals, stay visible to scanning, and restore on toggle and stop", async () => {
    const chat = chatEnvironment();
    const node = chat.message("1", "original");
    chat.document.nodes = [node];
    await chat.drain();
    assert.equal(node.classList.contains("lt-original-hidden"), true);
    assert.equal(chat.auto.isShown(node), true);
    assert.equal(chat.auto.originalFor("1", "channel"), "original");
    assert.equal(chat.auto.originalFor("1", "different-channel"), null);
    assert.deepEqual(chat.calls, ["original"]);
    chat.auto.toggle(node);
    assert.equal(node.classList.contains("lt-original-hidden"), false);
    chat.auto.toggle(node);
    await chat.drain();
    assert.equal(node.classList.contains("lt-original-hidden"), true);
    chat.auto.stop();
    assert.equal(node.classList.contains("lt-original-hidden"), false);
});

test("hidden original whitespace and removed output do not trigger translation again", async () => {
    const chat = chatEnvironment();
    const node = chat.message("1", "first\nsecond");
    Object.defineProperty(node, "textContent", {get: () => "firstsecond"});
    chat.document.nodes = [node];
    await chat.drain();
    Object.defineProperty(node, "innerText", {get: () => node.classList.contains("lt-original-hidden") ? "firstsecond" : "first\nsecond"});
    await chat.drain();
    const entry = chat.auto.entries.get(node);
    entry.output.remove();
    await chat.drain();
    assert.deepEqual(chat.calls, ["first\nsecond"]);
    assert.equal(entry.output.isConnected, true);
    assert.equal(node.classList.contains("lt-original-hidden"), true);
});

test("manual translations keep original visible when automatic mode is disabled", async () => {
    const chat = chatEnvironment();
    chat.auto.settings.autoTranslate = false;
    const node = chat.message("1", "original");
    chat.document.nodes = [node];
    chat.auto.toggle(node);
    await chat.drain();
    assert.equal(node.classList.contains("lt-original-hidden"), false);
    assert.equal(chat.auto.entries.get(node).output.isConnected, true);
    chat.auto.setAutoTranslation(true);
    assert.equal(node.classList.contains("lt-original-hidden"), true);
    chat.auto.setAutoTranslation(false);
    assert.equal(node.classList.contains("lt-original-hidden"), false);
    assert.deepEqual(chat.calls, ["original"]);
});

test("failed automatic translation leaves original visible", async () => {
    const chat = chatEnvironment();
    chat.client.translate = async () => {throw new Error("offline");};
    const node = chat.message("1", "original");
    chat.document.nodes = [node];
    await chat.drain();
    assert.equal(node.classList.contains("lt-original-hidden"), false);
    assert.equal(chat.auto.entries.get(node).state, "error");
});

test("message context menu opens the selected original without requesting translation", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "first original"), chat.message("2", "second original")];
    await chat.drain();
    const host = settingsHost();
    host.plugin.getSettingsPanel();
    host.plugin.active = true;
    host.plugin.autoTranslator = chat.auto;
    const tree = {props: {navId: "message", children: []}};
    host.plugin.patchMessageMenu(tree, {message: {id: "2"}, channel: {id: "channel"}});
    const originalItem = find(tree, node => node.props?.id === "yet-another-translator-original");
    assert.equal(originalItem.props.label, "查看原文");
    originalItem.props.action();
    assert.equal(host.alerts[0].title, "消息原文");
    assert.equal(host.alerts[0].content.props.children[0].props.children[0], "second original");
    assert.deepEqual(chat.calls, ["first original", "second original"]);
    const untranslated = {props: {navId: "message", children: []}};
    host.plugin.patchMessageMenu(untranslated, {message: {id: "3"}, channel: {id: "channel"}});
    assert.equal(find(untranslated, node => node.props?.id === "yet-another-translator-original"), undefined);
});

function glossaryFixture(t, entries) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "yetanothertranslator-glossary-test-"));
    const file = path.join(directory, "terms.json");
    const write = values => fs.writeFileSync(file, JSON.stringify({version: 1, name: "Test glossary", entries: values}), "utf8");
    write(entries);
    t.after(() => {assert.equal(path.dirname(file), directory); fs.unlinkSync(file); fs.rmdirSync(directory);});
    return {file, write};
}

test("local glossary matches aliases and Chinese names without matching parts of ordinary words", async t => {
    const fixture = glossaryFixture(t, [
        {game: "Wuthering Waves", category: "character", en: "Iuno", zh: "尤诺"},
        {en: "signature weapon", zh: "专武", aliases: ["sig"]},
        {en: "SilverAsh", zh: "银灰"}, {en: "damage per second", zh: "每秒伤害", aliases: ["DPS"]}
    ]);
    const store = new GlossaryStore();
    const result = await store.select(fixture.file, "Iuno's SIG is great, 尤诺真好。", {before: [{text: "DPS"}]});
    assert.deepEqual(Array.from(result.entries, item => item.en), ["signature weapon", "Iuno", "damage per second"]);
    const unrelated = await store.select(fixture.file, "signal assigned", {});
    assert.equal(unrelated.entries.length, 0);
});

test("glossary file edits are read on the next request and invalid files show actionable errors", async t => {
    const fixture = glossaryFixture(t, [{en: "Iuno", zh: "尤诺"}]);
    const store = new GlossaryStore();
    const first = await store.select(fixture.file, "Iuno", {});
    fixture.write([{en: "Iuno", zh: "自定义译名"}]);
    const second = await store.select(fixture.file, "Iuno", {});
    assert.equal(second.entries[0].zh, "自定义译名");
    assert.notEqual(first.version, second.version);
    await assert.rejects(store.load("relative.json"), /绝对路径/);
    await assert.rejects(store.load(path.join(path.dirname(fixture.file), "missing.json")), /无法读取/);
    fs.writeFileSync(fixture.file, "null");
    await assert.rejects(store.load(fixture.file), /version/);
    fs.writeFileSync(fixture.file, "{broken}");
    await assert.rejects(store.load(fixture.file), /JSON 格式错误/);
    fixture.write([{en: "Iuno", zh: "尤诺", aliases: "invalid"}]);
    await assert.rejects(store.load(fixture.file), /aliases/);
});

test("glossary loading also supports BetterDiscord filesystem bridges without promises", async t => {
    const fixture = glossaryFixture(t, [{en: "Iuno", zh: "尤诺"}]);
    const store = new GlossaryStore();
    store.fs = {statSync: fs.statSync, readFileSync: fs.readFileSync};
    const result = await store.select(fixture.file, "Iuno", {});
    assert.equal(result.entries[0].zh, "尤诺");
});

test("area auto switches are ID-scoped, independent for forums/threads and migrate legacy global state once", () => {
    const plugin=new Plugin();let stored={...DEFAULTS,autoTranslate:true};delete stored.areas;let writes=0,current="101";
    plugin.api={Data:{load:()=>stored,save:(key,value)=>{stored=value;writes++;}}};plugin.currentChannelId=()=>current;
    plugin.channelStore={getChannel:id=>({id,name:"same name",parent_id:id==="102"?"101":null})};
    plugin.loadSettings();assert.equal(writes,1);assert.equal(plugin.isAreaAutoEnabled("101"),true);assert.equal(plugin.isAreaAutoEnabled("102"),false);assert.equal(plugin.settings.autoTranslate,false);
    current="102";plugin.loadSettings();assert.equal(writes,1);assert.equal(plugin.isAreaAutoEnabled("102"),false);
    plugin.setAutoTranslation(true,"102");plugin.setAutoTranslation(false,"101");assert.equal(plugin.isAreaAutoEnabled("102"),true);assert.equal(plugin.isAreaAutoEnabled("101"),false);
    plugin.setAutoTranslation(true,"103");assert.equal(plugin.isAreaAutoEnabled("104"),false);
    const before=writes;plugin.setAutoTranslation(true,null);assert.equal(writes,before);
    assert.throws(()=>validateSettings({...DEFAULTS,autoTranslateAreas:{invalid:{enabled:true}}}));
});

test("area and message menus toggle the menu's area even after navigation and do not duplicate items", () => {
    const host=settingsHost();host.plugin.getSettingsPanel();const plugin=host.plugin;plugin.active=true;plugin.currentChannelId=()=>"999";
    const area={props:{navId:"channel-context",children:[]}};plugin.patchAreaMenu(area,{channel:{id:"101",type:0,name:"A"}});plugin.patchAreaMenu(area,{channel:{id:"101",type:0,name:"A"}});
    assert.equal(area.props.children.length,1);find(area,node=>node.props?.id==="yet-another-translator-area-auto").props.action();
    assert.equal(plugin.isAreaAutoEnabled("101"),true);assert.equal(plugin.isAreaAutoEnabled("999"),false);
    const message={props:{navId:"message",children:[]}};plugin.patchMessageMenu(message,{message:{id:"1",channel_id:"202"}});
    find(message,node=>node.props?.id==="yet-another-translator-area-auto").props.action();assert.equal(plugin.isAreaAutoEnabled("202"),true);assert.equal(plugin.isAreaAutoEnabled("101"),true);
    const dm={props:{navId:"gdm-context",children:[]}};plugin.patchAreaMenu(dm,{channel:{id:"303",type:3}});
    assert.ok(find(dm,node=>node.props?.id==="yet-another-translator-area-auto"));assert.equal(find(dm,node=>node.props?.id==="yet-another-translator-custom-area"),undefined);
    const reopened={props:{navId:"message",children:[]}};plugin.patchMessageMenu(reopened,{channel:{id:"101"},message:{id:"1"}});
    find(reopened,node=>node.props?.id==="yet-another-translator-area-auto").props.action();assert.equal(plugin.isAreaAutoEnabled("101"),false);assert.equal(plugin.isAreaAutoEnabled("202"),true);
});

test("automatic translation isolates simultaneous areas and restores retained results without new requests", async () => {
    const chat=chatEnvironment(),enabled=new Set(["101"]);chat.auto.sources.isAutoTranslationEnabled=id=>enabled.has(id);
    const a=chat.message("1","area A","101"),b=chat.message("2","area B","202");chat.document.nodes=[a,b];await chat.drain();
    assert.deepEqual(chat.calls,["area A"]);assert.equal(chat.auto.entries.get(a).sourceHidden,true);
    enabled.delete("101");chat.auto.syncAutoTranslation();assert.equal(chat.auto.entries.get(a).output,null);assert.equal(chat.auto.entries.get(a).sourceHidden,false);
    enabled.add("202");chat.auto.syncAutoTranslation();await chat.drain();assert.deepEqual(chat.calls,["area A","area B"]);
    enabled.add("101");chat.auto.syncAutoTranslation();await chat.drain();assert.equal(chat.calls.length,2);assert.equal(chat.auto.entries.get(a).sourceHidden,true);
    enabled.delete("202");chat.auto.syncAutoTranslation();chat.auto.refresh("2","202");await chat.drain();
    assert.equal(chat.auto.entries.get(b).sourceHidden,false);assert.equal(chat.auto.entries.get(b).manual,true);assert.ok(chat.auto.entries.get(b).output);
});

test("disabling one area cancels its pending receive translation and preserves other enabled areas", async () => {
    const chat=chatEnvironment(),enabled=new Set(["101","202"]);chat.auto.sources.isAutoTranslationEnabled=id=>enabled.has(id);
    let finish;chat.client.translate=text=>text==="pending A"?new Promise(resolve=>finish=resolve):Promise.resolve("translated B");
    const a=chat.message("1","pending A","101"),b=chat.message("2","ready B","202");chat.document.nodes=[a,b];
    chat.auto.scan();await new Promise(setImmediate);enabled.delete("101");chat.auto.syncAutoTranslation();assert.equal(chat.auto.pending.controller.signal.aborted,true);
    finish("stale A");await chat.drain();assert.equal(chat.auto.entries.get(a).output,null);assert.equal(chat.auto.entries.get(b).state,"done");assert.equal(chat.auto.entries.get(b).sourceHidden,true);
});

test("changing a different area's switch does not cancel the current area's pending translation", async () => {
    const chat=chatEnvironment(),enabled=new Set(["101","202"]);chat.auto.sources.isAutoTranslationEnabled=id=>enabled.has(id);
    let finish;chat.client.translate=()=>new Promise(resolve=>finish=resolve);
    const node=chat.message("1","pending A","101");chat.document.nodes=[node];chat.auto.scan();await new Promise(setImmediate);
    enabled.delete("202");chat.auto.syncAutoTranslation();assert.equal(chat.auto.pending.controller.signal.aborted,false);
    finish("translated A");await chat.drain();assert.equal(chat.auto.entries.get(node).state,"done");
});

test("area settings merge only edited IDs, preserve menu changes and discard cancellation", () => {
    const host=settingsHost(),plugin=host.plugin;plugin.currentChannelId=()=>"101";const panel=plugin.getSettingsPanel();let tree=host.render(panel);
    find(tree,node=>node.props?.name==="autoTranslateCurrentArea").props.onChange({target:{checked:true}});
    plugin.setAutoTranslation(true,"202");tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    assert.equal(plugin.isAreaAutoEnabled("101"),true);assert.equal(plugin.isAreaAutoEnabled("202"),true);
    tree=host.render(panel);find(tree,node=>node.props?.name==="autoTranslateCurrentArea").props.onChange({target:{checked:false}});
    tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();assert.equal(plugin.isAreaAutoEnabled("101"),true);
    plugin.active=true;plugin.setAutomaticTargetLanguage("日本語","303");assert.equal(plugin.isAreaAutoEnabled("303"),true);assert.equal(plugin.isAreaAutoEnabled("404"),false);
});

test("forum bindings inherit by ID, individual thread overrides and disabled thread bindings take precedence", () => {
    const channels = {"100": {id: "100", name: "mods", type: 15}, "101": {id: "101", parent_id: "100", type: 11},
        "102": {id: "102", name: "same-name channel", type: 0}};
    const LocalPlugin = load({Webpack: {getStore: () => ({getChannel: id => channels[id]})}});
    const plugin = new LocalPlugin();
    plugin.settings.areas = {"100": {name: "old forum name", glossaryEnabled: true, glossaryPath: "parent.json"}};
    assert.equal(plugin.areaBinding("101").glossaryPath, "parent.json");
    assert.equal(plugin.areaBinding("102"), null);
    channels["100"].name = "renamed forum";
    assert.equal(plugin.areaBinding("101").glossaryPath, "parent.json");
    plugin.settings.areas["101"] = {name: "thread", glossaryEnabled: true, glossaryPath: "thread.json"};
    assert.equal(plugin.areaBinding("101").glossaryPath, "thread.json");
    plugin.settings.areas["101"].glossaryEnabled = false;
    assert.equal(plugin.areaBinding("101"), null);
    delete plugin.settings.areas["101"];
    assert.equal(plugin.areaBinding("101").glossaryPath, "parent.json");
});

test("area context menu registers a channel and settings show its editable glossary path", () => {
    const host = settingsHost();
    host.plugin.getSettingsPanel();
    host.plugin.active = true;
    const channel = {id: "10001", type: 11, name: "Wuthering Waves"};
    const menu = {props: {navId: "thread-context", children: []}};
    host.plugin.patchAreaMenu(menu, {channel});
    host.plugin.patchAreaMenu(menu, {channel});
    assert.equal(menu.props.children.length, 1);
    const item = find(menu, node => node.props?.id === "yet-another-translator-custom-area");
    assert.equal(item.props.label, "启用此版面术语表");
    item.props.action();
    assert.equal(host.plugin.settings.areas[channel.id].glossaryEnabled, true);
    assert.equal(path.basename(host.plugin.settings.areas[channel.id].glossaryPath), "wuthering-waves.json");
    const tree = host.render(host.plugin.getSettingsPanel());
    const input = find(tree, node => node.props?.name === "glossary-10001");
    const value = path.join(__dirname, "my-custom-terms.json");
    input.props.onInput({currentTarget: {value}});
    const updated = host.render(host.plugin.getSettingsPanel());
    find(updated, node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.plugin.settings.areas[channel.id].glossaryPath, value);
});

test("changing a glossary path invalidates only the affected area and inherited threads", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "A", "100"), chat.message("2", "thread", "101"), chat.message("3", "unrelated", "200")];
    await chat.drain();
    const host = settingsHost();
    host.plugin.getSettingsPanel();
    host.plugin.autoTranslator = chat.auto;
    host.plugin.settings.autoTranslate = true;
    host.plugin.channelStore = {getChannel: id => id === "101" ? {parent_id: "100"} : {}};
    host.plugin.saveSettings({...host.plugin.settings, customAreas: {"100": {name: "A", enabled: true, glossaryPath: "new-path.json"}}});
    assert.equal(chat.auto.entries.has(chat.document.nodes[2]), true);
    assert.deepEqual(chat.calls, ["A", "thread", "unrelated"]);
    await chat.drain();
    assert.deepEqual(chat.calls, ["A", "thread", "unrelated", "A", "thread"]);
});

test("automatic translation forwards matched glossary references and cancels before generation", async () => {
    const chat = chatEnvironment();
    chat.auto.getGlossary = async () => ({name: "game", version: "1", entries: [{en: "Iuno", zh: "尤诺"}]});
    let received;
    chat.client.translate = async (text, settings, signal, context) => {received = context; return "尤诺";};
    chat.document.nodes = [chat.message("1", "Iuno")];
    await chat.drain();
    assert.equal(received.glossary.entries[0].zh, "尤诺");
    const cancelled = chatEnvironment();
    let finish;
    cancelled.auto.getGlossary = () => new Promise(resolve => {finish = resolve;});
    cancelled.document.nodes = [cancelled.message("1", "Iuno")];
    cancelled.auto.scan();
    cancelled.auto.stop();
    finish({entries: [{en: "Iuno", zh: "尤诺"}]});
    await new Promise(setImmediate);
    assert.equal(cancelled.calls.length, 0);
});

test("model requests retain glossary references on retry and cache only actual glossary content", async () => {
    const requests = [];
    const client = new TranslationClient(async (url, options) => {
        const request = JSON.parse(options.body); requests.push(request);
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content: requests.length === 1 ? "Translation: wrong\nextra" : "尤诺"}}]}))};
    });
    const settings = {...DEFAULTS, model: "local"};
    const context = {before: [{text: "some dialogue"}], after: [], glossary: {name: "game", version: "1", entries: [{en: "Iuno", zh: "尤诺"}]}};
    assert.equal(await client.translate("Iuno", settings, undefined, context), "尤诺");
    assert.equal(requests.length, 2);
    for (const request of requests) {
        const glossary = request.messages.find(message => message.content.startsWith("LOCAL TERMINOLOGY REFERENCE"));
        assert.equal(glossary.role, "system");
        assert.ok(glossary.content.includes('"zh":"尤诺"'));
        assert.deepEqual(request.messages.filter(message => message.role === "user"), [{role: "user", content: "Iuno"}]);
    }
    await client.translate("Iuno", settings, undefined, context);
    assert.equal(requests.length, 2);
    await client.translate("Iuno", settings, undefined, {...context, glossary: {...context.glossary, version: "2"}});
    assert.equal(requests.length, 2);
    await client.translate("Iuno", settings, undefined, {...context, glossary: {...context.glossary, version: "3", entries: [{en:"Iuno",zh:"新译名"}]}});
    assert.equal(requests.length, 3);
    await client.translate("Iuno", settings, undefined, {...context, refresh:true});assert.equal(requests.length,4);
});

test("G12 empty glossaries normalize to no glossary despite file name, version and priority changes", async () => {
    const requests=[];const client=new TranslationClient(async(url,options)=>{requests.push(JSON.parse(options.body));return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"hello"}}]}))};});
    const settings={...DEFAULTS,model:"test"};
    for(const glossary of [undefined,{name:"one",version:"1",entries:[],priorities:[]},{name:"two",version:"2",entries:[],priorities:["nearby"]}]) await client.translate("你好",settings,undefined,glossary?{glossary}:null);
    assert.equal(requests.length,1);assert.equal(client.stats.cacheHits,2);assert.equal(requests[0].messages.some(message=>message.content.startsWith("LOCAL TERMINOLOGY")),false);
});

test("G12 local file reloads retain request cache for unselected changes and invalidate selected changes", async t => {
    const fixture=glossaryFixture(t,[{en:"Iuno",zh:"尤诺"},{en:"Unrelated",zh:"无关"}]),store=new GlossaryStore();let calls=0;
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>{calls++;return Buffer.from(JSON.stringify({choices:[{message:{content:"尤诺"}}]}));}}));
    const settings={...DEFAULTS,model:"test"};
    let selected=await store.select(fixture.file,"Iuno");await client.translate("Iuno",settings,undefined,{glossary:selected});
    const write=(entries,time)=>{fs.writeFileSync(fixture.file,JSON.stringify({version:1,name:"Test glossary",entries}));fs.utimesSync(fixture.file,time,time);};
    write([{en:"Iuno",zh:"尤诺"},{en:"Unrelated",zh:"未使用的新词条"}],2000000000);
    let changed=await store.select(fixture.file,"Iuno");assert.notEqual(changed.version,selected.version);
    await client.translate("Iuno",settings,undefined,{glossary:changed});assert.equal(calls,1);
    write([{en:"Iuno",zh:"新译名"}],2000000001);changed=await store.select(fixture.file,"Iuno");
    await client.translate("Iuno",settings,undefined,{glossary:changed});assert.equal(calls,2);
    await client.translate("Iuno",settings,undefined,{glossary:changed,refresh:true});assert.equal(calls,3);
});

test("G12 economy is opt-in, removes short standalone nearby terms and bounds pronoun/reply terms", () => {
    const client=new TranslationClient(),glossary={name:"game",version:"1",entries:Array.from({length:20},(_,index)=>({en:"Character "+index,zh:"角色"+index})),priorities:Array(20).fill("nearby")};
    const context={before:[{text:"Character 0 and Character 1"}],after:[]};
    assert.ok(client.budget("你好",DEFAULTS,context,null,glossary).glossary.entries.length>0);
    assert.equal(client.budget("你好",{...DEFAULTS,glossaryEconomy:true},context,null,glossary).glossary.entries.length,0);
    for(const text of ["Is she good?","这个角色呢？","Это хорошо?","それは？"]) {
        const selected=client.budget(text,{...DEFAULTS,glossaryEconomy:true},context,null,glossary);
        assert.ok(selected.glossary.entries.length>0,text);
        const without=client.estimate(client.messages(text,DEFAULTS,selected.context,null,null,true));
        assert.ok(client.estimate(client.messages(text,DEFAULTS,selected.context,null,selected.glossary,true))-without<=700);
    }
    const reply={...context,reply:{text:"Character 7"}};
    const selected=client.budget("好",{...DEFAULTS,glossaryEconomy:true},reply,null,glossary);
    assert.equal(selected.glossary.entries[0].en,"Character 7");assert.ok(selected.context.reply.text.includes("Character 7"));
});

test("G12 economy compacts aliases and notes, merges duplicates and preserves same-name disambiguation", () => {
    const client=new TranslationClient(),entry={en:"Hero",zh:"英雄",game:"Game A",character:"Alice",category:"skill",note:"x".repeat(200),aliases:["HERO","heroine","unused","Heroine"]};
    const input={entries:[entry,{...entry,aliases:["heroine"]},{...entry,game:"Game B",character:"Bob"}],priorities:["nearby","direct","direct"]};
    const original=JSON.stringify(input),compact=client.compactGlossary("heroine",null,input);
    assert.equal(compact.entries.length,2);assert.ok(compact.priorities.every(priority=>priority==="direct"));
    for(const value of compact.entries){assert.equal(value.aliases.length,1);assert.equal(value.aliases[0].toLowerCase(),"heroine");assert.equal(value.note.length,96);assert.equal(value.category,"skill");}
    assert.equal(compact.entries[0].game,"Game A");assert.equal(compact.entries[1].game,"Game B");assert.equal(JSON.stringify(input),original);
    const selected=client.budget("heroine",{...DEFAULTS,glossaryEconomy:true},null,null,input);assert.equal(selected.glossary.entries.length,2);
});

test("G12 glossary economy setting saves with the draft and cancels without changing defaults", () => {
    const host=settingsHost(),panel=host.plugin.getSettingsPanel();let tree=host.render(panel);
    assert.equal(DEFAULTS.glossaryEconomy,false);
    find(tree,node=>node.props?.name==="glossaryEconomy").props.onChange({target:{checked:true}});assert.equal(host.writes.length,0);
    tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();assert.equal(host.plugin.settings.glossaryEconomy,false);
    tree=host.render(panel);find(tree,node=>node.props?.name==="glossaryEconomy").props.onChange({target:{checked:true}});tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();assert.equal(host.plugin.settings.glossaryEconomy,true);
});

test("December glossaries resolve Endfield, Wuthering Waves and Silver Palace names and skills", async () => {
    const store = new GlossaryStore(), host = settingsHost();
    host.plugin.getSettingsPanel();
    for (const name of ["Silver Palace", "silver-palace", "白银之城", "白銀之城"]) {
        assert.equal(path.basename(host.plugin.defaultGlossaryPath(name)), "silver-palace.json");
    }
    for (const [file, pairs] of [
        ["arknights-endfield", [["Si", "祀"], ["Mimino", "米米诺"], ["Argent Flow", "明河"], ["Kay", "小刻"], ["Star of Tomorrow", "明日之星"]]],
        ["wuthering-waves", [["Lily", "莉莉"], ["Dream Blend", "幻梦调和"], ["Lullaby", "安魂"], ["Lucielle", "露希尔"]]],
        ["silver-palace", [["Munin", "雾宁"], ["Hugin", "海基"], ["Raven Slayer", "厄鸦杀手"], ["Gleamdrift Key", "流光之钥"], ["The Doppelganger Mystery", "镜中你我之谜"]]]
    ]) {
        const location = path.join(__dirname, "glossaries", file + ".json");
        const result = await store.select(location, pairs.map(([en]) => en).join(", "), {});
        for (const [en, zh] of pairs) assert.ok(result.entries.some(term => term.en === en && term.zh === zh), en);
        if (file === "silver-palace") {
            // Both detectives share this skill. Only a single named owner resolves it.
            assert.equal(result.entries.find(term => term.en === "Raven Slayer").character, undefined);
            for (const owner of ["Munin", "Hugin"]) {
                const one = await store.select(location, owner + "'s Raven Slayer", {});
                assert.equal(one.entries.find(term => term.en === "Raven Slayer").character, owner);
            }
        }
    }
});

test("bundled glossaries contain current character, skill and resource names and validate", async () => {
    const store = new GlossaryStore();
    const ww = await store.load(path.join(__dirname, "glossaries", "wuthering-waves.json"));
    const ak = await store.load(path.join(__dirname, "glossaries", "arknights-endfield.json"));
    assert.ok(ww.entries.length > 2000);
    assert.ok(ak.entries.length > 4000);
    for (const [en, zh] of [["Iuno", "尤诺"], ["Augusta", "奥古斯塔"], ["Astrite", "星声"]]) {
        assert.ok(ww.entries.some(entry => entry.value.en === en && entry.value.zh === zh));
    }
    assert.ok(ak.entries.some(entry => entry.value.en === "Amiya" && entry.value.zh === "阿米娅"));
    assert.ok(ak.entries.some(entry => entry.value.en === "Endministrator" && entry.value.zh === "管理员"));
    for (const game of ["Arknights", "Arknights: Endfield"]) {
        for (const category of ["character", "skill", "resource"]) assert.ok(ak.entries.some(entry => entry.value.game === game && entry.value.category === category));
    }
    const selected = await store.select(path.join(__dirname, "glossaries", "wuthering-waves.json"), "Iuno's sig and Astrite", {});
    assert.ok(selected.entries.some(entry => entry.en === "Iuno"));
    assert.ok(selected.entries.some(entry => entry.en === "signature weapon"));
    assert.ok(selected.entries.length <= 60);
});

test("raw stored Markdown is translated and real edits invalidate history without DOM changes", async () => {
    const chat = chatEnvironment();
    let content = "**Iuno** [guide](https://example.com) `code` <@123>\n```js\nx()\n```";
    chat.auto.sources.readMessage = (channel, id) => ({id, channel_id: channel, content, author: {id: "author-1"}});
    chat.document.nodes = [chat.message("1", "Iuno guide code rendered text")];
    await chat.drain(); assert.equal(chat.calls[0], content);
    await chat.drain(); assert.equal(chat.calls.length, 1);
    content = "**Edited original**";
    await chat.drain(); assert.deepEqual(chat.calls, ["**Iuno** [guide](https://example.com) `code` <@123>\n```js\nx()\n```", content]);
});

test("automatic context uses loaded offscreen reply before glossary selection and excludes another channel", async t => {
    const chat = chatEnvironment();
    const fixture = glossaryFixture(t, [{en: "Iuno", zh: "尤诺"}]);
    const reply = {id: "10", channelId: "channel", text: "Iuno is fun", speaker: "author-1", sentAt: null};
    chat.auto.sources.readReply = () => reply;
    chat.auto.sources.loadedMessages = () => [
        {id: "10", channel_id: "channel", content: "Iuno is fun", author: {id: "author-1"}},
        {id: "11", channel_id: "channel", content: "previous offscreen", author: {id: "author-2"}},
        {id: "12", channel_id: "other", content: "private other panel"}
    ];
    chat.auto.getGlossary = async (channel, text, context) => new GlossaryStore().select(fixture.file, text, context);
    let received;
    chat.client.translate = async (text, settings, signal, context) => {received = context; return "同意";};
    chat.document.nodes = [chat.message("13", "I agree")];
    // Unknown timestamps use stable loaded order; include the target in that loaded list.
    const provider = chat.auto.sources.loadedMessages;
    chat.auto.sources.loadedMessages = () => [...provider(), {id: "13", channel_id: "channel", content: "I agree"}]
        .map(message => ({...message, timestamp: new Date(Number(message.id) * 1000)}));
    const synchronousStore = new GlossaryStore();
    synchronousStore.fs = {statSync: fs.statSync, readFileSync: fs.readFileSync};
    chat.auto.getGlossary = async (channel, text, context) => synchronousStore.select(fixture.file, text, context);
    await chat.drain();
    assert.equal(received.reply.text, "Iuno is fun");
    assert.equal(received.glossary.entries[0].en, "Iuno");
    assert.ok(received.before.some(item => item.text === "previous offscreen"));
    assert.ok(!JSON.stringify(received).includes("private other panel"));
    assert.equal(received.before.find(item => item.id === "10").reference, "reply");
    assert.equal(received.before.find(item => item.id === "10").text, undefined);
});

test("message reference lookup supports camel/snake fields, embedded original and explicitly missing reply", () => {
    let target = {id: "1", channel_id: "101", messageReference: {message_id: "2", channel_id: "101"}};
    const LocalPlugin = load({Webpack: {getStore: () => ({getMessage: (channel, id) => id === "1" ? target : null})}});
    const plugin = new LocalPlugin();
    assert.equal(plugin.readReply("101", "1").missing, true);
    target = {...target, messageReference: undefined, message_reference: {message_id: "2"},
        referenced_message: {id: "2", channel_id: "101", content: "**Original**", author: {id: "speaker"}}};
    assert.equal(plugin.readReply("101", "1").text, "**Original**");
    assert.equal(plugin.readReply("101", "1").speaker, "speaker");
});

test("reference sorting uses exact snowflake order, deduplicates and keeps speaker and truncation metadata", () => {
    const {referenceContext} = Plugin.testing;
    const records = [
        {id: "1557000000000000003", channelId: "101", text: "after", sentAt: "2026-10-13T00:00:00.000Z", speaker: "B"},
        {id: "1557000000000000001", channelId: "101", text: "x".repeat(1200), sentAt: "2026-10-13T00:00:00.000Z", speaker: "A"},
        {id: "1557000000000000002", channelId: "101", text: "target", sentAt: "2026-10-13T00:00:00.000Z"},
        {id: "99", channelId: "other", text: "wrong channel"}
    ];
    const result = referenceContext(records[2], [...records, records[0]]);
    assert.equal(result.before[0].id, records[1].id); assert.equal(result.before[0].speaker, "A");
    assert.equal(result.before[0].truncated, true); assert.equal(result.after.length, 1);
    assert.equal(result.after[0].id, records[0].id);
});

test("outgoing references prefer chronologically latest loaded messages over the old scrolled DOM", () => {
    const now = Date.now();
    const messages = Array.from({length: 9}, (_, index) => ({id: String(index + 1), channel_id: "101", content: `message ${index + 1}`,
        timestamp: new Date(now - 1000 * (9 - index)), author: {id: String(index % 2)}})).reverse();
    const LocalPlugin = load({Webpack: {getStore: name => name === "MessageStore" ? {getMessages: () => ({toArray: () => messages})} : null}});
    const context = new LocalPlugin().outgoingContext("101");
    assert.deepEqual(Array.from(context.before, item => item.text), ["message 4", "message 5", "message 6", "message 7", "message 8", "message 9"]);
    assert.equal(context.target.draft, true);
});

function recordingClient(outputs = ["translated"]) {
    const requests = [];
    const client = new TranslationClient(async (url, options) => {
        requests.push(JSON.parse(options.body));
        return {status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify({choices: [{message: {content: outputs[Math.min(requests.length - 1, outputs.length - 1)]}}],
            usage: {prompt_tokens: 123, completion_tokens: 7}}))};
    });
    return {client, requests, settings: {...DEFAULTS, model: "test-model"}};
}

test("draft cache excludes request creation time and unrelated switches but retains semantic references", async () => {
    const {client, requests, settings} = recordingClient();
    const context = {target: {draft: true, sentAt: "2026-10-13T00:00:00Z"}, before: [{id: "1", text: "before", sentAt: "2026-10-12T00:00:00Z"}], reply: {id: "2", text: "quoted"}};
    await client.translate("source", settings, undefined, context);
    await client.translate("source", {...settings, outgoingTranslate: true, autoTranslate: true}, undefined,
        {...context, target: {...context.target, sentAt: "2026-10-13T01:00:00Z"}});
    assert.equal(requests.length, 1); assert.equal(client.stats.cacheHits, 1);
    await client.translate("source", settings, undefined, {...context, reply: {...context.reply, text: "changed quote"}});
    await client.translate("source", settings, undefined, {...context, before: [{...context.before[0], sentAt: "2026-10-11T00:00:00Z"}]});
    await client.translate("source", {...settings, targetLanguage: "English"}, undefined, context);
    assert.equal(requests.length, 4);
});

test("normal multiline translations generate once; explicit abnormal output repairs once while retaining reply", async () => {
    const normal = recordingClient(["first line\nsecond line"]);
    assert.equal(await normal.client.translate("source", normal.settings, undefined, {before: [{text: "context"}]}), "first line\nsecond line");
    assert.equal(normal.requests.length, 1);
    const abnormal = recordingClient(["Translation: wrong", "Translation: still wrong"]);
    await assert.rejects(abnormal.client.translate("source", abnormal.settings, undefined,
        {before: [{text: "nearby"}], reply: {id: "1", text: "quoted original"}}), /模型输出可能混入/);
    assert.equal(abnormal.requests.length, 2);
    for (const request of abnormal.requests) assert.ok(JSON.stringify(request.messages).includes("quoted original"));
    assert.equal(abnormal.client.stats.repairs, 1);
});

test("one combined budget preserves target, prioritizes reply/direct terms and limits every repair payload", async () => {
    const {client, requests, settings} = recordingClient(["Translation: wrong", "valid"]);
    const source = "I agree with Iuno";
    const context = {reply: {id: "1", text: "Iuno " + "quoted ".repeat(900)},
        before: Array.from({length: 6}, (_, index) => ({id: String(index + 2), text: "nearby ".repeat(1000)})),
        glossary: {name: "test", version: "1", entries: [{en: "Iuno", zh: "尤诺"}, ...Array.from({length: 60}, (_, index) => ({en: `nearby ${index}`, zh: "不相关".repeat(30)}))],
            priorities: ["direct", ...Array(60).fill("nearby")]}};
    const limited = {...settings, contextTokens: 4096, maxTokens: 1024};
    await client.translate(source, limited, undefined, context);
    for (const request of requests) {
        assert.ok(client.estimate(request.messages) <= limited.contextTokens - limited.maxTokens);
        assert.equal(request.messages.at(-1).content, source);
        const reference = JSON.parse(request.messages.find(message => message.content.startsWith("REFERENCE DATA")).content.split("\n").slice(1).join("\n"));
        assert.equal(reference.reply.truncated, true);
        assert.ok(request.messages.some(message => message.content.includes('"en":"Iuno"')));
    }
    await assert.rejects(client.translate("long ".repeat(2100), limited), /输入预算/);
});

test("pure links and mentions skip inference, mixed text still translates and usage reports actual tokens", async () => {
    const {client, requests, settings} = recordingClient();
    const source = "https://example.com <@123> <#456>";
    assert.equal(await client.translate(source, settings), source); assert.equal(requests.length, 0);
    await client.translate("look https://example.com", settings);
    assert.equal(requests.length, 1); assert.equal(client.stats.promptTokens, 123);
    assert.equal(client.stats.completionTokens, 7); assert.equal(client.stats.skipped, 1);
    assert.match(client.usageSummary(), /输入 123 token/);
    assert.equal(client.usageSummary().includes("example.com"), false);
});

test("pending edits, reply changes and unmount abort before generation completes; equal text does not", async () => {
    for (const change of ["draft", "reply", "unmount", "channel"]) {
        const f = outgoingFixture();
        f.outgoing.submission = () => ({channelId: change === "channel" && f.switched ? "102" : "101"});
        let resolve, signal;
        f.plugin.client.translate = (text, settings, activeSignal) => {signal = activeSignal; return new Promise(done => {resolve = done;});};
        const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
        await new Promise(setImmediate); f.outgoing.checkPending(); assert.equal(signal.aborted, false);
        if (change === "draft") f.editor.textContent = "new";
        if (change === "reply") f.setReply({id: "43", text: "changed"});
        if (change === "unmount") f.editor.isConnected = false;
        if (change === "channel") f.switched = true;
        f.outgoing.checkPending(); assert.equal(signal.aborted, true);
        resolve("late result"); await pending;
        assert.equal(f.sent.length, 0); assert.equal(f.outgoing.pending.size, 0);
    }
});

test("single-message refresh bypasses request cache without reloading the whole viewport", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "first"), chat.message("2", "second")];
    const requests = [];
    chat.client.translate = async (text, settings, signal, context) => {requests.push({text, refresh: context.refresh}); return text;};
    await chat.drain(); chat.auto.refresh("1", "channel"); await chat.drain();
    assert.deepEqual(requests.map(item => item.text), ["first", "second", "first"]);
    assert.equal(requests[2].refresh, true);
    const cached = recordingClient();
    await cached.client.translate("same", cached.settings);
    await cached.client.translate("same", cached.settings, undefined, {refresh: true});
    assert.equal(cached.requests.length, 2);
});

test("outgoing store watchers install once and all listeners release on stop", () => {
    const listeners = new Set();
    const store = {addChangeListener: listener => listeners.add(listener), removeChangeListener: listener => listeners.delete(listener)};
    const LocalPlugin = load({Webpack: {getStore: () => store}});
    const plugin = new LocalPlugin();
    const outgoing = new LocalPlugin.testing.OutgoingTranslator(plugin, {document: {querySelectorAll: () => []},
        setTimeout: () => 1, clearTimeout() {}});
    outgoing.start(); outgoing.start(); assert.equal(listeners.size, 3);
    outgoing.stop(); assert.equal(listeners.size, 0);
});

test("R1 bilingual translation identical to nearby or quoted text is accepted in one generation", async () => {
    for (const context of [{before: [{text: "I agree with your opinion."}]}, {reply: {id: "42", text: "I agree with your opinion."}}]) {
        const f = recordingClient(["I agree with your opinion."]);
        assert.equal(await f.client.translate("我同意你的看法。", {...f.settings, targetLanguage: "English"}, undefined, context), "I agree with your opinion.");
        assert.equal(f.requests.length, 1);
    }
});

test("R2 final check rejects changed channel, changed owner and lost identity without another store event", async () => {
    for (const change of ["channel", "owner", "missing", "store-before-react"]) {
        const f = outgoingFixture();
        const owner = {};
        let identity = {channelId: "101", instance: owner};
        f.outgoing.submission = () => identity;
        let finish;
        f.plugin.client.translate = () => new Promise(resolve => {finish = resolve;});
        const pending = f.outgoing.submit("101", [f.payload, f.extra], f.original, f.editor);
        await new Promise(setImmediate);
        if (change === "store-before-react") f.outgoing.checkPending();
        if (change === "channel" || change === "store-before-react") identity = {channelId: "102", instance: owner};
        if (change === "owner") identity = {channelId: "101", instance: {}};
        if (change === "missing") identity = null;
        finish("old result");
        assert.equal((await pending).shouldClear, false); assert.equal(f.sent.length, 0);
    }
});

test("R3 same display with changed serialized mentions cancels via store notification or final check", async () => {
    for (const notify of [true, false]) {
        let draft = "<@111> hello";
        const f = outgoingFixture({getDraft: () => draft, source: draft, display: "@Alex hello"});
        f.outgoing.submission = () => ({channelId: "101", instance: owner});
        const owner = {};
        let finish, signal;
        f.plugin.client.translate = (text, settings, activeSignal) => {signal = activeSignal; return new Promise(resolve => {finish = resolve;});};
        const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
        await new Promise(setImmediate);
        f.outgoing.checkPending(); assert.equal(signal.aborted, false);
        draft = "<@222> hello";
        assert.equal(f.editor.textContent, "@Alex hello");
        if (notify) {f.outgoing.checkPending(); assert.equal(signal.aborted, true);}
        finish("old mention result");
        assert.equal((await pending).shouldClear, false); assert.equal(f.sent.length, 0);
    }
});

test("R3 unchanged raw draft tolerates repeated notifications and still retains attachment parameters", async () => {
    const f = outgoingFixture({getDraft: () => "我要专武"});
    const owner = {state: {textValue: "我要专武"}};
    f.outgoing.submission = () => ({channelId: "101", instance: owner, draftType: 0});
    let finish, signal;
    f.plugin.client.translate = (text, settings, activeSignal) => {signal = activeSignal; return new Promise(resolve => {finish = resolve;});};
    const pending = f.outgoing.submit("101", [f.payload, f.extra], f.original, f.editor);
    await new Promise(setImmediate);
    for (let index = 0; index < 5; index++) f.outgoing.checkPending();
    assert.equal(signal.aborted, false);
    finish("translated");
    assert.equal((await pending).shouldClear, true); assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0][0].attachments, f.payload.attachments); assert.equal(f.sent[0][1], f.extra);
});

test("R3 empty serialized draft and unavailable previously-readable store both invalidate the job", async () => {
    for (const change of ["empty", "unavailable", "composer"]) {
        let draft = "我要专武";
        const f = outgoingFixture({getDraft: () => {
            if (draft === null) throw new Error("store unavailable");
            return draft;
        }});
        const owner = {state: {textValue: "我要专武"}};
        f.outgoing.submission = () => ({channelId: "101", instance: owner});
        let finish, signal;
        f.plugin.client.translate = (text, settings, activeSignal) => {signal = activeSignal; return new Promise(resolve => {finish = resolve;});};
        const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
        await new Promise(setImmediate);
        if (change === "empty") draft = "";
        if (change === "unavailable") draft = null;
        if (change === "composer") owner.state.textValue = "different serialized content";
        f.outgoing.checkPending(); assert.equal(signal.aborted, true);
        finish("late result"); await pending; assert.equal(f.sent.length, 0);
    }
});

test("R2/R3 unavailable raw APIs at start use DOM fallback but still enforce known composer identity", async () => {
    const f = outgoingFixture({getDraft: () => undefined});
    const owner = {};
    f.outgoing.submission = () => ({channelId: "101", instance: owner});
    assert.equal((await f.outgoing.submit("101", [f.payload], f.original, f.editor)).shouldClear, true);
    assert.equal(f.sent.length, 1);
    let finish;
    f.plugin.client.translate = () => new Promise(resolve => {finish = resolve;});
    const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
    await new Promise(setImmediate);
    f.outgoing.submission = () => null;
    finish("late result");
    assert.equal((await pending).shouldClear, false); assert.equal(f.sent.length, 1);
});

test("R1 source-authored labels and dialogue remain legal while added dialogue still has one repair", async () => {
    const legitimate = recordingClient(["User: Hello\nAssistant: Hi"]);
    assert.equal(await legitimate.client.translate("用户: 你好\n助手: 嗨", legitimate.settings), "User: Hello\nAssistant: Hi");
    assert.equal(legitimate.requests.length, 1);
    const invalid = recordingClient(["User: Hello\nAssistant: unrelated", "translated"]);
    assert.equal(await invalid.client.translate("你好", invalid.settings, undefined, {reply: {text: "quote"}}), "translated");
    assert.equal(invalid.requests.length, 2);
    assert.ok(invalid.requests[1].messages.some(message => message.content.includes("quote")));
});

function emojiDocument() {
    return {
        createTextNode: text => ({nodeType: 3, textContent: text}),
        createElement: type => ({tagName: type, children: [], className: "", append(...nodes) {this.children.push(...nodes);},
            removeAttribute() {}, replaceWith(node) {this.replacedWith = node;}})
    };
}

test("custom static and animated emoji render as original images beside translated text and Unicode emoji", () => {
    const document = emojiDocument(), container = document.createElement("div");
    const ids = ["1409648830307369061", "1409649023870173377"];
    const originals = ids.map((id, index) => ({src: `https://cdn.discordapp.com/emojis/${id}.${index ? "gif" : "webp"}?size=48`, alt: index ? ":dance:" : ":happy:",
        cloneNode() {return {...document.createElement("img"), src: this.src, alt: this.alt};}}));
    const source = {text: `<:happy:${ids[0]}> <a:dance:${ids[1]}>`, node: {querySelectorAll: () => originals}};
    Plugin.testing.renderMessageEmoji(container, `好耶 <:happy:${ids[0]}> <a:dance:${ids[1]}> 🙂`, source, document);
    const images = container.children.filter(node => node.tagName === "img");
    assert.equal(images.length, 2); assert.notEqual(images[0], originals[0]);
    assert.equal(images[1].src, originals[1].src);
    assert.equal(images[0].alt, ":happy:"); assert.ok(images[0].className.includes("lt-rendered-emoji"));
    assert.equal(container.children.filter(node => node.nodeType === 3).map(node => node.textContent).join(""), "好耶   🙂");
});

test("emoji syntax in inline/fenced code or escaped text stays literal, and HTML is never interpreted", () => {
    const document = emojiDocument(), container = document.createElement("div");
    const token = "<:happy:1409648830307369061>";
    const source = {text: token};
    const text = "<script>alert(1)</script> `" + token + "`\n```js\n" + token + "\n```\n\\" + token + " " + token;
    Plugin.testing.renderMessageEmoji(container, text, source, document);
    assert.equal(container.children.filter(node => node.tagName === "img").length, 1);
    const literal = container.children.filter(node => node.nodeType === 3).map(node => node.textContent).join("");
    assert.equal(literal, text.slice(0, -token.length));
    assert.equal(container.children.some(node => node.tagName === "script"), false);
});

test("missing original images use Discord CDN; unavailable images degrade to the name rather than a code", () => {
    const document = emojiDocument(), container = document.createElement("div");
    const token = "<a:dance:1409649023870173377>";
    Plugin.testing.renderMessageEmoji(container, token + " <:unknown:1409648830307369061>", {text: token}, document);
    const image = container.children.find(node => node.tagName === "img");
    assert.match(image.src, /^https:\/\/cdn\.discordapp\.com\/emojis\/1409649023870173377\.webp/);
    assert.ok(image.src.includes("animated=true"));
    image.onerror(); assert.equal(image.replacedWith.textContent, ":dance:");
    assert.ok(container.children.some(node => node.textContent?.includes("<:unknown:")));
});

test("emoji-only messages skip inference and auto rendering preserves originals on disable", async () => {
    const token = "<:happy:1409648830307369061>";
    const f = recordingClient();
    assert.equal(await f.client.translate(token, f.settings), token); assert.equal(f.requests.length, 0);
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", token)];
    chat.client.translate = async text => text;
    await chat.drain();
    const entry = chat.auto.entries.get(chat.document.nodes[0]);
    assert.equal(entry.output, null);
    assert.equal(entry.sourceHidden, false);
    chat.auto.setAutoTranslation(false);
    assert.equal(entry.sourceHidden, false); assert.equal(entry.output, null);
});

test("T3 spoiler text and emoji start hidden and only reveal after explicit activation", () => {
    const document = emojiDocument(), container = document.createElement("div");
    const token = "<:happy:1409648830307369061>";
    Plugin.testing.renderMessageEmoji(container, `public ||secret ${token}|| public`, {text: token}, document);
    const spoiler = container.children.find(node => node.className === "lt-spoiler");
    assert.ok(spoiler);
    const button = spoiler.children.find(node => node.tagName === "button");
    const hidden = spoiler.children.find(node => node.tagName === "span");
    assert.equal(hidden.hidden, true); button.onclick(); assert.equal(hidden.hidden, false);
    assert.equal(button.hidden, true); assert.ok(hidden.children.some(node => node.tagName === "img"));
});

test("T3 escaped/unclosed inline backticks leave following emoji available; code and escaped spoilers stay literal", () => {
    const token = "<:happy:1409648830307369061>", document = emojiDocument();
    for (const prefix of ["\\` ", "` ", "\\\\` unmatched "]) {
        const container = document.createElement("div");
        Plugin.testing.renderMessageEmoji(container, prefix + token, {text: token}, document);
        assert.equal(container.children.filter(node => node.tagName === "img").length, 1);
    }
    for (const text of [`\`${token}\``, `\`\`${token}\`\``, `\`\`\`\n${token}\n\`\`\``, `\`||secret||\``, "\\||secret||"]) {
        const container = document.createElement("div");
        Plugin.testing.renderMessageEmoji(container, text, {text: token}, document);
        assert.equal(container.children.filter(node => node.tagName === "img" || node.className === "lt-spoiler").length, 0);
    }
});

test("T3 source-authored labels in Japanese and other languages do not cause extra inference", async () => {
    for (const source of ["翻訳：こんにちは", "Traducción: Hola", "Traduction : Bonjour", "Перевод: Привет", "ترجمة: مرحبا"]) {
        const f = recordingClient(["Translation: Hello"]);
        assert.equal(await f.client.translate(source, f.settings), "Translation: Hello"); assert.equal(f.requests.length, 1);
    }
});

test("source language metadata is returned by the same generation, budgeted and retained on cache hits", async () => {
    const f = recordingClient([JSON.stringify({translation: "Hello", sourceLanguage: "JPN"})]);
    const settings = {...f.settings, contextTokens: 4096, maxTokens: 1024};
    assert.equal(await f.client.translate("こんにちは", settings, undefined, {detectLanguage: true}), "Hello");
    assert.equal(f.client.sourceLanguageFor("こんにちは"), "JPN");
    assert.equal(f.requests.length, 1);
    assert.ok(f.client.estimate(f.requests[0].messages) <= settings.contextTokens - settings.maxTokens);
    await f.client.translate("こんにちは", settings, undefined, {detectLanguage: true});
    assert.equal(f.requests.length, 1); assert.equal(f.client.stats.cacheHits, 1);
    const invalid = recordingClient(['{"sourceLanguage":"ENG"}']);
    await assert.rejects(invalid.client.translate("hello", invalid.settings, undefined, {detectLanguage: true}), /未返回有效/);
});

test("raw Windows paths copied into source-language JSON survive without a second generation", async () => {
    const paths = ["`%LocalAppData%\\D3DSCache`", "`%LocalAppData%\\NVIDIA\\DXCache`"];
    const text = ["About 5.6 GB for me", ...paths].join("\n");
    const expected = ["我这边大概 5.6 GB", ...paths].join("\n");
    const raw = '{"translation":"我这边大概 5.6 GB\\n' + paths.join("\\n") + '","sourceLanguage":"ENG"}';
    assert.throws(() => JSON.parse(raw), SyntaxError);
    for (const content of [raw, "```json\n" + raw + "\n```", JSON.stringify({translation: expected, sourceLanguage: "ENG"})]) {
        const f = recordingClient([content]);
        const options = {detectLanguage: true};
        assert.equal(await f.client.translate(text, f.settings, undefined, options), expected);
        assert.equal(f.requests[0].messages.at(-1).content, text);
        assert.equal(f.client.sourceLanguageFor(text), "ENG");
        assert.equal(await f.client.translate(text, f.settings, undefined, options), expected);
        assert.equal(f.requests.length, 1);
        assert.equal(f.client.stats.repairs, 0);
        assert.equal(f.client.stats.cacheHits, 1);
    }
});

test("literal path segments that resemble JSON escapes never become control characters", async () => {
    for (const file of ["`C:\\temp\\new\\backup\\file`", "`C:\\Program Files\\tools\\runtime`",
        "`C:\\u0041\\test`", "`\\\\server\\share\\new`", "%APPDATA%\\NVIDIA\\DXCache", "C:\\Users\\test\\new",
        "C:\\Program Files\\tools\\runtime"]) {
        const text = "Look here " + file;
        const expected = "看这里 " + file;
        for (const response of ['{"sourceLanguage":"ENG","translation":"看这里 ' + file + '"}',
            JSON.stringify({sourceLanguage: "ENG", translation: expected})]) {
            const f = recordingClient([response]);
            assert.equal(await f.client.translate(text, f.settings, undefined, {detectLanguage:true}), expected, file);
            assert.equal(f.requests.length, 1);
        }
    }
});

test("path recovery does not accept unrelated escapes, missing metadata, broken syntax or changed paths", async () => {
    const text = "Look here `C:\\Users\\user`";
    for (const response of [
        '{"translation":"看这里 `C:\\Users\\user`"}',
        '{"translation":"`C:\\Other\\dir`","sourceLanguage":"ENG"}',
        '{"translation":"`C:\\Users\\user\\new`","sourceLanguage":"ENG"}',
        '{"translation":"C:\\Users\\user\\new","sourceLanguage":"ENG"}',
        '{"translation":"`C:\\Users\\userX`","sourceLanguage":"ENG"}',
        '{"translation":"`C:\\Users\\user`","sourceLanguage":"EN\\G"}',
        '{"translation":"`C:\\Users\\user`\\Q","sourceLanguage":"ENG"}',
        '{"translation":"`C:\\Users\\user`","sourceLanguage":"ENG"',
        '{"translation":"`C:\\Users\\user`","sourceLanguage":"ENG"} trailing'
    ]) {
        const f = recordingClient([response]);
        await assert.rejects(f.client.translate(text, f.settings, undefined, {detectLanguage:true}), /未返回有效/);
        assert.equal(f.requests.length, 1);
        assert.equal(f.client.cache.size, 0);
    }
});

test("mixed path escapes preserve JSON newlines, quotes, UNC roots and matching prefixes", async () => {
    const paths = ["`C:\\Users`", "`C:\\Users\\new`", "`\\\\nas\\share\\temp`", "`..\\Logs\\`"];
    const text = ["Check these", ...paths].join("\n");
    const expected = ['查看 "这些"', ...paths].join("\n");
    const raw = '{"translation":"查看 \\"这些\\"\\n' +
        [paths[0], "`C:\\\\Users\\new`", "`\\\\\\\\nas\\share\\\\temp`", paths[3]].join("\\n") + '","sourceLanguage":"ENG"}';
    const f = recordingClient([raw]);
    assert.equal(await f.client.translate(text, f.settings, undefined, {detectLanguage: true}), expected);
    assert.equal(f.requests.length, 1);
});

test("bare paths on separate lines stay distinct from escaped line breaks and punctuation", async () => {
    const text = "Check C:\\Users\\public\nD:\\temp\\new.";
    const raw = '{"translation":"查看 C:\\Users\\public\\nD:\\temp\\new。","sourceLanguage":"ENG"}';
    const f = recordingClient([raw]);
    assert.equal(await f.client.translate(text, f.settings, undefined, {detectLanguage: true}),
        "查看 C:\\Users\\public\nD:\\temp\\new。");
    assert.equal(f.requests.length, 1);
});

test("JSON path instructions apply only to the target, are budgeted and leave plain text untouched", async () => {
    const text = "Open `C:\\temp\\new`";
    const plain = "打开 `C:\\temp\\new`";
    const f = recordingClient([plain]);
    const prompt = (target, detect, context = null, repair = false) =>
        f.client.messages(target, f.settings, context, null, null, repair, detect)[0].content;
    const normal = prompt("Good luck", true);
    for (const other of ["Nice one", "use \\* to escape Markdown", "Line one\\nLine two", "/etc/hosts",
        "escaped:\\nline break", "literally \\\\n"]) {
        assert.equal(prompt(other, true, {before: [{text}]}), normal);
    }
    for (const repair of [false, true]) {
        assert.ok(prompt(text, true, null, repair).includes("Encode each backslash as \\\\ in JSON."));
    }
    const estimate = f.client.estimate(f.client.messages(text, f.settings, null, null, null, true, true));
    const settings = {...f.settings, contextTokens: estimate + f.settings.maxTokens};
    assert.doesNotThrow(() => f.client.budget(text, settings, null, null, null, true));
    const tight = {...settings, contextTokens: settings.contextTokens - 1};
    assert.doesNotThrow(() => f.client.budget(text, tight, null, null, null, true));
    const minimal = f.client.messages(text, tight, null, null, null, true, true);
    assert.ok(!minimal[0].content.includes("Encode each backslash"));
    assert.throws(() => f.client.budget(text, {...settings, contextTokens: settings.maxTokens + f.client.estimate(minimal) - 1}, null, null, null, true), /超过输入预算/);
    assert.equal(await f.client.translate(text, f.settings, undefined, null, null, {kind: "outgoing"}), plain);
    assert.equal(f.requests[0].messages[0].content, prompt("Good luck", false));
});

test("v0.11.5 preserves legitimate escapes and UNC suffixes at their original occurrences", async () => {
    for (const value of [
        "D:\\apps\\nvim\nD:\\apps\nvim", "C:\\cache\\temp\nC:\\cache\temp", "C:\\temp\\u4E2D\nC:\\temp中",
        "\\\\nas\\share\n\\nas\\share", "\\\\nas\\share and folder\\nas\\share", "\\\\nas\\share and $HOME\\nas\\share",
        "\\\\nas\\share and `\\nas\\share`", "`C:\\temp`\nquote: \"one\"\t\\n / \\ \\u0041"
    ]) {
        const text = "Check " + value, expected = "查看 " + value;
        const response = JSON.stringify({translation: expected, sourceLanguage: "ENG"}).replace("中", "\\u4E2D");
        const f = recordingClient([response]);
        for (let i = 0; i < 2; i++) assert.equal(await f.client.translate(text, f.settings, null, {detectLanguage: true}), expected);
        assert.equal(f.requests.length, 1);
        assert.equal(f.client.stats.cacheHits, 1);
    }
});

test("v0.11.5 repairs only whole copied paths across spaces, repeated roots, newlines and field order", async () => {
    for (const path of ["C:\\Program Files (x86)\\Common Files\\tools\\new", "C:\\Users\\bob", "C:\\temp",
        "%APPDATA%\\NVIDIA", "\\\\nas\\share\\new", "C:\\Users\\joe\\", "`C:\\tools\\new`"]) {
        for (const tail of ["", "\nNext line"]) {
            const source = "Open " + path + tail;
            const raw = '"translation":"查看 ' + path + tail.replace("\n", "\\n") + '"';
            for (const response of ['{' + raw + ',"sourceLanguage":"ENG"}', '{"sourceLanguage":"ENG",' + raw + '}']) {
                const f = recordingClient([response]);
                assert.equal(await f.client.translate(source, f.settings, null, {detectLanguage: true}), "查看 " + path + tail);
                assert.equal(f.requests.length, 1);
                assert.equal(f.client.stats.repairs, 0);
            }
        }
    }
    const f = recordingClient(['{"translation":"查看 C:\\temp里面的日志","sourceLanguage":"ENG"}']);
    assert.equal(await f.client.translate("See C:\\temp for logs", f.settings, null, {detectLanguage: true}), "查看 C:\\temp里面的日志");
});

test("v0.11.5 mixed valid and malformed path copies keep genuine separators and escaped text", async () => {
    const text = "Check D:\\apps\\nvim\nD:\\apps\nvim\n`C:\\Users\\Bob`\n`C:\\Users\\Bob`";
    const expected = text.replace("Check", "查看");
    const json = JSON.stringify({translation: expected, sourceLanguage: "ENG"}).replace("C:\\\\Users\\\\Bob", "C:\\Users\\Bob");
    const f = recordingClient([json]);
    assert.equal(await f.client.translate(text, f.settings, null, {detectLanguage: true}), expected);
    assert.equal(f.requests.length, 1);
    for (const pair of ["\\nas\\share or \\\\nas\\share", "\\\\nas\\share or \\nas\\share", "folder\\nas\\share or \\\\nas\\share"]) {
        const target = pair + " and C:\\Users\\Bob";
        const mixed = JSON.stringify({translation: "查看 " + target, sourceLanguage: "ENG"}).replace("C:\\\\Users", "C:\\Users");
        const network = recordingClient([mixed]);
        assert.equal(await network.client.translate("Check " + target, network.settings, null, {detectLanguage: true}), "查看 " + target);
    }
});

test("v0.11.5 partial path corruption is never shown or cached as successful JSON", async () => {
    for (const path of ["C:\\temp\\removed", "C:\\\\temp\\newX"]) {
        const raw = '{"translation":"查看 ' + path + '","sourceLanguage":"ENG"}';
        assert.match(JSON.parse(raw).translation, /[\t\n\r]/);
        const f = recordingClient([raw]);
        await assert.rejects(f.client.translate("Check C:\\temp\\new", f.settings, null, {detectLanguage: true}), /未返回有效/);
        assert.equal(f.client.cache.size, 0);
        assert.equal(f.requests.length, 1);
    }
});

test("v0.11.5 rejects incomplete envelopes with or without a fence and keeps real code", async () => {
    const text = "Check `C:\\Users\\Bob`";
    for (const malformed of ['{"translation":"`C:\\\\Users\\\\Bob`"}',
        '{"translation":"`C:\\Users\\Bob`\\Q","sourceLanguage":"ENG"}',
        '{"translation":"`C:\\Users\\Bob`","sourceLanguage":"E\\Q"}']) {
        for (const fence of ["", "```", "```json"]) {
            const f = recordingClient([fence ? fence + "\n" + malformed + "\n```" : malformed]);
            await assert.rejects(f.client.translate(text, f.settings, null, {detectLanguage: true}), /未返回有效/);
            assert.equal(f.client.cache.size, 0);
            assert.equal(f.requests.length, 1);
        }
    }
    for (const code of ["```\nconsole.log('ok')\n```", "```\n{ run(); }\n```", "```js\n{ run(); }\n```"]) {
        const f = recordingClient([code]);
        assert.equal(await f.client.translate(text, f.settings, null, {detectLanguage: true}), code);
    }
});

test("v0.11.5 drive letters cannot hide injected labels or extra dialogue", async () => {
    for (const text of ["C:\\temp is my folder", "Try `C:\\Users\\Bob`", "Try d:\\folder"]) {
        const f = recordingClient(["Translation: wrong", "自然译文"]);
        assert.equal(await f.client.translate(text, f.settings, null, {detectLanguage: true}), "自然译文");
        assert.equal(f.requests.length, 2);
        assert.equal(f.client.abnormal("User: hi\nAssistant: hello", text), true);
    }
    const pathOnly = recordingClient();
    assert.equal(await pathOnly.client.translate("C:\\temp", pathOnly.settings, null, {detectLanguage: true}), "C:\\temp");
    assert.equal(pathOnly.requests.length, 0);
    assert.equal(recordingClient().client.abnormal("Translation: OK", "翻訳：C:\\temp"), false);
});

test("v0.11.5 path reminder preserves references, reply and terms at the input limit", () => {
    const {client, settings} = recordingClient();
    const text = "Can Verina install it in C:\\temp?";
    const ctx = {target: {speaker: "1"}, before: [{speaker: "2", text: "Check the game launcher."}],
        after: [{speaker: "3", text: "Try this."}], reply: {speaker: "4", text: "Which version?"}};
    const terms = {name: "game", entries: [{en: "Verina", zh: "维里奈"}], priorities: ["direct"]};
    const full = client.budget(text, settings, ctx, null, terms, true);
    const messages = (s, selection, repair) => client.messages(text, s, selection.context, null, selection.glossary, repair, true);
    const limit = client.estimate(messages(settings, full, true)) - 1;
    const tight = {...settings, contextTokens: settings.maxTokens + limit};
    const selected = client.budget(text, tight, ctx, null, terms, true);
    assert.deepEqual(selected.context, full.context);
    assert.deepEqual(selected.glossary, full.glossary);
    for (const repair of [false, true]) {
        const sent = messages(tight, selected, repair);
        assert.ok(!sent[0].content.includes("Encode each backslash"));
        assert.ok(client.estimate(sent) <= limit);
    }
});

test("v0.11.5 punctuation stress and regex examples leave ordinary JSON unchanged", async () => {
    const {client, settings} = recordingClient();
    for (const text of ["Use `.\\d+`", "Regex `\\w+\\.\\w+`", "Escape `\\\\n\\\\t`", "Try `.\\s*`"]) {
        assert.ok(!client.messages(text, settings, null, null, null, false, true)[0].content.includes("Encode each backslash"));
    }
    const path = "C:\\logs\\" + ".".repeat(3900) + "x";
    const f = recordingClient([JSON.stringify({translation: "查看 " + path, sourceLanguage: "ENG"})]);
    assert.equal(await f.client.translate("Open " + path, f.settings, null, {detectLanguage: true}), "查看 " + path);
});

test("language badges precede message content even with a sender header, avoid duplicates and disappear with translation", async () => {
    const chat = chatEnvironment();
    const node = chat.message("1", "This is the original message");
    const header = chat.document.createElement("h3");
    node.closest('[id^="chat-messages-"]').querySelector = selector => selector.includes("h3") ? header : null;
    chat.document.nodes = [node];
    chat.auto.sources.sourceLanguage = () => "ENG";
    await chat.drain();
    const entry = chat.auto.entries.get(node);
    assert.equal(entry.languageBadge.textContent, "ENG"); assert.equal(entry.languageAnchor, entry.output);
    assert.equal(header.children.length, 0);assert.equal(entry.output.children[0],entry.languageBadge);
    await chat.drain(); assert.equal(header.children.length, 0);assert.equal(entry.output.children.filter(child=>child===entry.languageBadge).length,1);
    chat.auto.setAutoTranslation(false); assert.equal(entry.languageBadge, null);
});

test("grouped-message badges use their own message and survive history restoration without rerequesting", async () => {
    const chat = chatEnvironment();
    chat.document.nodes = [chat.message("1", "こんにちは")];
    await chat.drain();
    const previous = chat.auto.entries.get(chat.document.nodes[0]);
    assert.equal(previous.languageBadge.textContent, "JPN");
    chat.document.nodes[0].isConnected = false;
    chat.document.nodes = [chat.message("1", "こんにちは")];
    await chat.drain(); assert.equal(chat.calls.length, 1);
    assert.equal(chat.auto.entries.get(chat.document.nodes[0]).languageBadge.textContent, "JPN");
    chat.auto.stop();
    assert.equal(previous.languageBadge, null);
});

test("spoiler-only text hides without emoji, animated spoiler hides too, and missing delimiters keep the original", async () => {
    const document = emojiDocument();
    for (const text of ["||secret||", "before ||<a:dance:1409649023870173377>|| after"]) {
        const container = document.createElement("div");
        Plugin.testing.renderMessageEmoji(container, text, {text}, document);
        assert.equal(container.children.find(node => node.className === "lt-spoiler").children[1].hidden, true);
    }
    const chat = chatEnvironment(); chat.document.nodes = [chat.message("1", "||secret||")];
    chat.client.translate = async () => "translated secret without delimiters";
    await chat.drain();
    const entry = chat.auto.entries.get(chat.document.nodes[0]);
    assert.equal(entry.state, "error"); assert.equal(entry.sourceHidden, false);
    assert.equal(entry.bypassCache, true); assert.equal(entry.languageBadge, null);
});

test("editing original language updates its badge; emoji-only original has no language badge", async () => {
    const chat = chatEnvironment(); chat.document.nodes = [chat.message("1", "こんにちは")];
    await chat.drain(); assert.equal(chat.auto.entries.get(chat.document.nodes[0]).languageBadge.textContent, "JPN");
    chat.document.nodes[0].innerText = "This is the original message";
    await chat.drain(); assert.equal(chat.auto.entries.get(chat.document.nodes[0]).languageBadge.textContent, "ENG");
    chat.document.nodes.push(chat.message("2", "<:happy:1409648830307369061>"));
    await chat.drain(); assert.equal(chat.auto.entries.get(chat.document.nodes[1]).languageBadge, null);
});

test("clickable badge changes only its message target and retains original context and glossary", async () => {
    const chat = chatEnvironment(), requests = [];
    const node = chat.message("1", "This is the original message");
    chat.document.nodes = [node, chat.message("2", "nearby original")];
    chat.auto.sources.readReply = () => ({id: "0", channelId: "channel", text: "quoted original"});
    chat.auto.getAreaTopic = () => ({threadTitle: "Wuthering Waves"});
    chat.auto.getGlossary = async () => ({entries: [{en: "Rover", zh: "漂泊者"}]});
    chat.client.translate = async (text, settings, signal, context) => {
        requests.push({text, target: settings.targetLanguage, context}); return `translation in ${settings.targetLanguage}`;
    };
    let select;
    chat.auto.sources.openLanguageMenu = (event, current, callback) => {assert.equal(current, DEFAULTS.targetLanguage); select = callback;};
    await chat.drain();
    const entry = chat.auto.entries.get(node);
    assert.equal(entry.languageBadge.type, "button");
    let prevented = false, stopped = false;
    entry.languageBadge.onclick({preventDefault() {prevented = true;}, stopPropagation() {stopped = true;}});
    assert.ok(prevented && stopped); select("日本語"); await chat.drain();
    assert.equal(requests.length, 3);
    assert.equal(requests[2].text, "This is the original message");
    assert.equal(requests[2].target, "日本語");
    assert.equal(requests[2].context.refresh, undefined);
    assert.equal(requests[2].context.reply.text, "quoted original");
    assert.equal(requests[2].context.areaTopic.threadTitle, "Wuthering Waves");
    assert.equal(requests[2].context.glossary.entries[0].en, "Rover");
    assert.equal(chat.auto.settings.targetLanguage, DEFAULTS.targetLanguage);
    assert.equal(chat.auto.entries.get(node).languageBadge.textContent, "ENG");
    node.isConnected = false; const restored = chat.message("1", "This is the original message");
    chat.document.nodes = [restored]; await chat.drain();
    assert.equal(requests.length, 3); assert.equal(chat.auto.entries.get(restored).targetLanguage, "日本語");
    chat.auto.refresh("1", "channel"); await chat.drain();
    assert.equal(requests[3].target, "日本語");
});

test("target choice keeps automatic off semantics and stale menus cannot translate edited or stopped entries", async () => {
    const chat = chatEnvironment(), node = chat.message("1", "This is the original message");
    chat.document.nodes = [node]; let select;
    chat.auto.sources.openLanguageMenu = (event, current, callback) => {select = callback;};
    const click = () => chat.auto.entries.get(node).languageBadge.onclick({preventDefault() {}, stopPropagation() {}});
    await chat.drain(); click(); select("日本語"); await chat.drain();
    chat.auto.setAutoTranslation(false); assert.equal(chat.auto.entries.get(node).output, null);
    chat.auto.setAutoTranslation(true); await chat.drain(); click();
    node.innerText = "edited"; select("English");
    assert.equal(chat.calls.length, 2); await chat.drain();
    click(); chat.auto.stop(); select("English"); assert.equal(chat.calls.length, 3);
});

test("new target cancels a pending translation and ignores late results", async () => {
    const chat = chatEnvironment(), node = chat.message("1", "This is the original message");
    chat.document.nodes = [node]; await chat.drain();
    let resolveOld, oldSignal;
    chat.client.translate = (text, settings, signal) => {
        if (settings.targetLanguage === "日本語") {oldSignal = signal; return new Promise(resolve => {resolveOld = resolve;});}
        return Promise.resolve("new English result");
    };
    chat.auto.refresh("1", "channel", "日本語"); await new Promise(setImmediate);
    chat.auto.refresh("1", "channel", "English"); assert.equal(oldSignal.aborted, true);
    resolveOld("late Japanese result"); await chat.drain();
    assert.equal(chat.auto.entries.get(node).result, "new English result");
    assert.equal(chat.auto.channelHistory("channel").get(node.id).targetLanguage, "English");
});

test("native-menu message remount retains the selected message identity", async () => {
    const chat = chatEnvironment(), requests = [];
    const node = chat.message("1", "This is the original message");
    chat.document.nodes = [node]; let select;
    chat.client.translate = async (text, settings) => {requests.push(settings.targetLanguage); return "translation";};
    chat.auto.sources.openLanguageMenu = (event, current, callback) => {select = callback;};
    await chat.drain(); chat.auto.entries.get(node).languageBadge.onclick({preventDefault() {}, stopPropagation() {}});
    node.isConnected = false; chat.document.nodes = [chat.message("1", "This is the original message")];
    await chat.drain(); select("日本語"); await chat.drain();
    assert.deepEqual(requests, [DEFAULTS.targetLanguage, "日本語"]);
});

test("native language menu has clickable full names and one permanent-switch icon per language", () => {
    const MenuPlugin = load({React: {createElement: (type, props, ...children) => ({type, props: {...props, children}})}});
    const plugin = new MenuPlugin(); plugin.active = true;
    let items, opened, chosen;
    let closes = 0;
    plugin.api = {ContextMenu: {buildMenu(value) {items = value; return "menu-component";}, open(event, menu) {opened = {event, menu};}, close() {closes++;}}};
    const event = {target: {}, clientX: 10, clientY: 20};
    plugin.openMessageLanguageMenu(event, "日本語", (value, scope) => {chosen = {value, scope};});
    assert.equal(items.length, 16); assert.equal(opened.event, event); assert.equal(opened.menu, "menu-component");
    const row = code => items.find(item => item.id.endsWith(code)).control({}, {});
    for (const item of items) {
        assert.equal(item.type, "control"); assert.equal(item.action, undefined);
        const children = item.control({}, {}).props.children;
        assert.equal(children[0].type, "button"); assert.equal(typeof children[0].props.onClick, "function");
        assert.equal(children[0].props.children[0], item.control({}, {}).props["aria-label"]);
        assert.equal(children.filter(child => child.type === "button").length, 2);
        for (const button of children.slice(1)) {
            assert.equal(button.props.children[0].type, "svg");
            assert.equal(button.props.children[0].props["aria-hidden"], true);
            assert.ok(button.props.title && button.props["aria-label"]);
        }
    }
    assert.equal(row("JPN").props.children[0].props["aria-pressed"], true);
    assert.equal(row("CHS").props.children[1].props["aria-pressed"], true);
    const click = {preventDefault() {}, stopPropagation() {}};
    row("ENG").props.children[0].props.onClick(click); assert.deepEqual(chosen, {value: "English", scope: "message"});
    row("JPN").props.children[1].props.onClick(click); assert.deepEqual(chosen, {value: "日本語", scope: "automatic"});
    assert.equal(closes, 2);
    plugin.active = false; row("CHS").props.children[1].props.onClick(click); assert.equal(chosen.value, "日本語");
});

test("permanent language choice dispatches separately from single-message refresh", async () => {
    const chat = chatEnvironment(), node = chat.message("1", "This is the original message");
    chat.document.nodes = [node]; let select, target;
    chat.auto.sources.openLanguageMenu = (event, current, callback) => {select = callback;};
    chat.auto.sources.setAutomaticTargetLanguage = language => {target = language;};
    await chat.drain(); chat.auto.entries.get(node).languageBadge.onclick({preventDefault() {}, stopPropagation() {}});
    select("日本語", "automatic");
    assert.equal(target, "日本語"); assert.equal(chat.calls.length, 1);
    assert.equal(chat.auto.entries.get(node).targetLanguage, undefined);
});

test("permanent switch persists incoming target, resets overrides and refreshes all visible originals with context", async () => {
    const chat = chatEnvironment(), requests = [];
    chat.document.nodes = [chat.message("1", "This is the original message"), chat.message("2", "another original")];
    chat.auto.sources.readReply = () => ({id: "0", channelId: "channel", text: "quoted original"});
    chat.auto.getAreaTopic = () => ({threadTitle: "Wuthering Waves"});
    chat.auto.getGlossary = async () => ({entries: [{en: "Rover", zh: "漂泊者"}]});
    chat.client.translate = async (text, settings, signal, context) => {requests.push({text, settings, context}); return "translated";};
    chat.client.cache = new Map([["old", "cached"]]);
    await chat.drain(); chat.auto.refresh("1", "channel", "English"); await chat.drain();
    chat.auto.toggle(chat.document.nodes[1]); // A manual opt-out must also reset.
    const plugin = new Plugin(); plugin.active = true; plugin.settings = chat.auto.settings;
    let saved;
    plugin.api = {Data: {save(key, settings) {assert.equal(key, "settings"); saved = settings;}}};
    plugin.client = chat.client;
    plugin.restartAutoTranslation = () => {
        const old = chat.auto; old.stop();
        chat.auto = new AutoTranslator(chat.client, plugin.settings, old.env, old.getAreaTopic, old.getGlossary, old.sources);
        chat.auto.running = true;
    };
    plugin.setAutomaticTargetLanguage("日本語");
    assert.equal(saved.targetLanguage, "日本語"); assert.equal(saved.autoTranslate, true);
    assert.equal(saved.outgoingLanguage, DEFAULTS.outgoingLanguage); assert.equal(chat.client.cache.size, 0);
    for (let i = 0; i < 10; i++) {chat.auto.scan(); await new Promise(setImmediate);}
    assert.equal(requests.length, 5);
    for (const request of requests.slice(-2)) {
        assert.equal(request.settings.targetLanguage, "日本語");
        assert.equal(request.context.reply.text, "quoted original");
        assert.equal(request.context.areaTopic.threadTitle, "Wuthering Waves");
        assert.equal(request.context.glossary.entries[0].en, "Rover");
    }
    for (const entry of chat.auto.entries.values()) {assert.equal(entry.targetLanguage, undefined); assert.equal(entry.sourceHidden, true);}
    // Reselecting the same language preserves overrides until the explicit reset.
    chat.auto.refresh("1", "channel", "English"); await new Promise(setImmediate);
    const current = chat.auto, count = requests.length;
    plugin.setAutomaticTargetLanguage("日本語");
    assert.equal(chat.auto, current);
    assert.equal(chat.auto.history.get("channel").get("message-content-1").targetLanguage, "English");
    assert.equal(requests.length, count);
    plugin.setAutomaticTargetLanguage("unsupported"); assert.equal(saved.targetLanguage, "日本語");
});


test("debug caller metadata distinguishes automatic, manual refresh and outgoing translation", async () => {
    const chat=chatEnvironment(), requests=[];
    chat.client.translate=async (...args)=>{requests.push(args);return "translated";};
    chat.document.nodes=[chat.message("202","hello")];await chat.drain();
    assert.equal(requests[0][5].kind,"automatic");assert.equal(requests[0][5].messageId,"202");
    chat.auto.refresh("202","channel","日本語");await chat.drain();assert.equal(requests.at(-1)[5].kind,"manual");
    const outgoing=outgoingFixture();await outgoing.outgoing.submit("101",[outgoing.payload,outgoing.extra],outgoing.original,outgoing.editor);
    assert.equal(outgoing.requests[0][5].kind,"outgoing");assert.equal(outgoing.requests[0][5].channelId,"101");
});


test("debug supports BetterDiscord's sync-only fs bridge, stripped error codes, appending and rotation", async t => {
    const f=debugFixture(t),calls=[];
    const bridge={};
    for(const method of ["mkdirSync","lstatSync","unlinkSync","renameSync","writeFileSync"]){
        bridge[method]=(...args)=>{calls.push({method,args});try{return fs[method](...args);}catch(error){throw Error(error.message);}};
    }
    const Bridged=load(undefined,{require:name=>name==="fs"?bridge:name==="buffer"?Buffer:require(name)});
    const logger=new Bridged.testing.DebugLogger(null,null,15000);
    const op=logger.operation(f.settings,{kind:"manual",originalText:"中文 bridge original"});
    op.emit("api_request",{requestBody:{messages:[{role:"user",content:"Translate 中文"}]}});await logger.flush();
    assert.equal(logger.lastError,null);assert.equal(f.records().length,2);
    assert.ok(f.read().includes("Translate 中文"));
    assert.ok(calls.some(call=>call.method==="writeFileSync"&&call.args[2].flag==="a"));
    assert.equal(fs.existsSync(f.file),true);
    for(let i=0;i<12;i++)op.emit("sample",{padding:"x".repeat(5000),index:i});await logger.flush();
    assert.equal(logger.lastError,null);assert.ok(fs.existsSync(f.file+".3"));assert.ok(f.read().includes('"index": 11'));
    const saved=bridge.writeFileSync;bridge.writeFileSync=()=>{throw Error("EACCES: permission denied");};
    op.emit("blocked");await logger.flush();assert.equal(logger.lastError,"EACCES");
    bridge.writeFileSync=saved;op.emit("recovered");await logger.flush();assert.equal(logger.lastError,null);
});


test("debug writes a complete manual translation on BetterDiscord fs and direct Buffer exports, including existing files", async t => {
    const f=debugFixture(t),bridge={};
    for(const method of ["mkdirSync","lstatSync","unlinkSync","renameSync","writeFileSync"])bridge[method]=(...args)=>fs[method](...args);
    const Bridged=load(undefined,{require:name=>name==="fs"?bridge:name==="buffer"?Buffer:require(name)});
    fs.writeFileSync(f.file,"Existing log header\n");
    const client=new Bridged.testing.TranslationClient(async(url,options)=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(url.endsWith("/models")?{data:[{id:"discovered-model"}]}:{choices:[{finish_reason:"stop",message:{content:"译文内容"}}],usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}}))}));
    assert.equal(await client.translate("manual source 中文",{...f.settings,model:""},null,{areaTopic:{channelName:"test channel"}},null,{kind:"manual",channelId:"101",messageId:"202"}),"译文内容");
    await client.debugLogger.flush();assert.equal(client.debugLogger.lastError,null);
    const records=f.records();assert.equal(records.length,6);assert.equal(records.at(-1).event,"operation_complete");
    assert.ok(f.read().startsWith("Existing log header"));
    const request=records.find(event=>event.route==="/chat/completions"&&event.event==="api_request");
    assert.equal(request.model,"discovered-model");assert.equal(request.translationType,"manual");
    assert.equal(records[0].originalText,"manual source 中文");assert.equal(request.originalText,undefined);assert.ok(request.requestBody.messages.some(message=>message.content.includes("manual source 中文")));
    assert.equal(records.at(-1).translation,"译文内容");assert.ok(records.some(event=>event.usage?.total_tokens===16));
});


test("compact debug logs retain each payload once and correlate cached operations without duplicating translations", async t => {
    const f=debugFixture(t),requests=[];const source="source line 1\nsource line 2",translated="final translation";
    const client=new TranslationClient(async(url,options)=>{requests.push(JSON.parse(options.body));return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:translated}}]}))};});
    await client.translate(source,f.settings);await client.translate(source,f.settings);await client.debugLogger.flush();
    const records=f.records();assert.equal(requests.length,1);assert.equal(records.length,7);
    const ids=[...new Set(records.map(record=>record.operationId))];assert.equal(ids.length,2);
    for(const id of ids){const events=records.filter(record=>record.operationId===id);assert.equal(events[0].event,"operation_start");
        assert.equal(events[0].originalText,source);assert.equal(events.at(-1).translation,translated);
        assert.equal(events.filter(record=>Object.hasOwn(record,"originalText")).length,1);
        assert.equal(events.filter(record=>Object.hasOwn(record,"translation")).length,1);
    }
    assert.ok(records.every(record=>record.schemaVersion===2));
    assert.equal(records.filter(record=>record.requestBody).length,1);assert.deepEqual(records.find(record=>record.requestBody).requestBody,requests[0]);
    assert.equal(records.find(record=>record.event==="cache_hit").translation,undefined);
    assert.ok(!f.read().includes("### 提示词 / Prompt"));assert.ok(!f.read().includes("### 原文 / Original"));
});


test("T13 Debug on/off preserves model discovery results and request counts for malformed list entries", async t => {
    const f=debugFixture(t);
    const cases=[{data:[null,{}, {id:42},{id:" "},{id:"usable-model"}]},{data:[]},{data:[null,{id:""},{id:7}]},{data:null},{data:{}},{data:"wrong type"},{}];
    for(const body of cases){
        for(const action of ["translate","testConnection"]){
            const outcomes=[];
            for(const enabled of [false,true]){
                const calls=[];const client=new TranslationClient(async(url,options)=>{
                    calls.push({route:new URL(url).pathname,body:options.body?JSON.parse(options.body):null});
                    return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(url.endsWith("/models")?body:{choices:[{message:{content:"hello"}}]}))};
                });
                const settings={...f.settings,model:"",debugEnabled:enabled};let outcome;
                try{const value=action==="translate"?await client.translate("你好",settings):await client.testConnection(settings);outcome={value:JSON.parse(JSON.stringify(value))};}
                catch(error){outcome={error:{name:error.name,message:error.message}};}
                await client.debugLogger.flush();assert.equal(client.debugLogger.lastError,null);
                outcomes.push({...outcome,calls});
            }
            assert.deepEqual(outcomes[1],outcomes[0],action+" with "+JSON.stringify(body));
            const valid=Array.isArray(body.data)&&body.data.some(item=>item?.id==="usable-model");
            if(valid){assert.equal(outcomes[1].calls.length,action==="translate"?2:1);assert.ok(!outcomes[1].error);}
            else {assert.equal(outcomes[1].calls.length,1);assert.match(outcomes[1].error.message,/服务未提供可用模型/);}
        }
    }
    const responses=f.records().filter(event=>event.event==="api_response"&&event.route==="/models");
    assert.equal(responses.length,cases.length*2);
    for(const response of responses)assert.deepEqual(response.models,response.models.length?["usable-model"]:[]);
    assert.ok(!f.records().some(event=>event.event==="api_error"));
});

test("T13 lazy Debug payload projection failures are isolated from translation and connection tests", async t => {
    const f=debugFixture(t);
    for(const action of ["translate","testConnection"]){
        const codes=[],client=new TranslationClient(async(url)=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(url.endsWith("/models")?{data:[{id:"usable-model"}]}:{choices:[{message:{content:"hello"}}]}))}),null,code=>codes.push(code));
        const create=client.debugLogger.operation.bind(client.debugLogger);
        client.debugLogger.operation=(...args)=>{
            const operation=create(...args),emit=operation.emit;
            operation.emit=(event,details)=>emit(event,event==="api_response"?()=>{throw Error("Synthetic log projection failure");}:details);
            return operation;
        };
        const settings={...f.settings,model:""};
        if(action==="translate")assert.equal(await client.translate("你好",settings),"hello");
        else assert.deepEqual(JSON.parse(JSON.stringify(await client.testConnection(settings))),{models:["usable-model"],generated:false});
        await client.debugLogger.flush();assert.ok(codes.includes("LOG_FORMAT_ERROR"));
        assert.equal(client.active,0);assert.equal(client.controllers.size,0);
    }
    assert.equal(f.records().filter(event=>event.event==="operation_complete").length,2);
    assert.ok(!f.records().some(event=>event.event==="api_error"||event.event==="operation_error"));
});

test("image downloads allow Discord media only and never send model credentials", async () => {
    const {discordImageUrl,imageIdentity}=Plugin.testing;
    for(const url of ["http://127.0.0.1/image.png","file:///C:/secret.png","https://example.com/a.png","https://cdn.discordapp.com.evil/a.png","https://cdn.discordapp.com/emojis/1.png","https://user:pass@cdn.discordapp.com/attachments/1/2/a.png"])
        assert.throws(()=>discordImageUrl(url));
    assert.equal(imageIdentity("https://media.discordapp.net/attachments/1/2/a.png?width=100"),imageIdentity("https://cdn.discordapp.com/attachments/1/2/a.png?ex=123"));
    assert.equal(imageIdentity("https://media.discordapp.net/ephemeral-attachments/1/2/a.png?width=100"),imageIdentity("https://cdn.discordapp.com/ephemeral-attachments/1/2/a.png?ex=123"));
    let options;const png=Uint8Array.from([137,80,78,71,13,10,26,10]);
    const client=new TranslationClient(async(url,input)=>{options=input;return {status:200,arrayBuffer:async()=>png.buffer};});
    const image=await client.downloadImage("https://cdn.discordapp.com/attachments/1/2/a.png",{...DEFAULTS,apiKey:"MODEL_SECRET"});
    assert.equal(image.mime,"image/png");assert.equal(image.bytes,8);assert.equal(image.dataUrl,"data:image/png;base64,iVBORw0KGgo=");
    assert.equal(options.headers.Authorization,undefined);assert.equal(options.credentials,"omit");assert.equal(options.redirect,"manual");assert.equal(options.maxRedirects,0);
    const Bridged=load(undefined,{require:name=>name==="buffer"?Buffer:require(name)}).testing.TranslationClient;
    const bridged=new Bridged(async()=>({status:200,arrayBuffer:async()=>png.buffer}));
    assert.equal((await bridged.downloadImage("https://cdn.discordapp.com/attachments/1/2/a.png",DEFAULTS)).dataUrl,image.dataUrl);
    for(const providerMode of ["online"]){await assert.rejects(client.downloadImage("https://cdn.discordapp.com/attachments/1/2/a.png",{...DEFAULTS,providerMode,baseUrl:"https://api.example.com/v1"}));}
});

test("image downloads reject oversized, redirected and non-image content and cancel promptly", async () => {
    const url="https://cdn.discordapp.com/attachments/1/2/a.png";
    for(const response of [{status:200,arrayBuffer:async()=>new ArrayBuffer(8*1024*1024+1)},{status:302,arrayBuffer:()=>{throw Error("must not follow");}},{status:200,headers:{get:()=>String(9*1024*1024)},arrayBuffer:()=>{throw Error("must not read");}},{status:200,arrayBuffer:async()=>Buffer.from("<html>not an image</html>")}]){
        const client=new TranslationClient(async()=>response);await assert.rejects(client.downloadImage(url,DEFAULTS));
    }
    let received;const client=new TranslationClient(async(url,options)=>{received=options;return new Promise(()=>{});}),controller=new AbortController();
    const pending=client.downloadImage(url,DEFAULTS,controller.signal);controller.abort();await assert.rejects(pending,error=>error.name==="AbortError");assert.equal(received.signal.aborted,true);
});

const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const imageFixture = (data = Buffer.from(TINY_PNG, "base64"), mime = "image/png") => ({dataUrl:"data:"+mime+";base64,"+data.toString("base64"),mime,bytes:data.length});

test("single local vision call includes image, topic, replies and terms, with redacted Debug payload", async t => {
    const f=debugFixture(t),requests=[],image=imageFixture();
    const client=new TranslationClient(async(url,options)=>{
        if(url.endsWith("/models"))return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({data:[{id:"vision-model"}]}))};
        if(url.endsWith("/input_tokens"))return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({input_tokens:512}))};
        const body=JSON.parse(options.body);requests.push(body);
        const data={translation:"译文",summary:"概括",sourceLanguage:"ENG",hasText:true,unwanted:"not copied"};
        return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{finish_reason:"stop",message:{content:JSON.stringify(data),reasoning_content:"HIDDEN_REASONING"}}],usage:{prompt_tokens:12,completion_tokens:5,total_tokens:17}}))};
    });
    const context={areaTopic:{threadTitle:"Wuthering Waves",imageCaption:"Iuno"},reply:{id:"reply",text:"original reply",speaker:"author"},glossary:{name:"game glossary",entries:[{en:"Iuno",zh:"尤诺"}]}};
    const result=await client.translateImage(image,{...f.settings,model:""},null,context,{channelId:"101",messageId:"202"});await client.debugLogger.flush();
    assert.equal(result.translation,"译文");assert.equal(result.summary,"概括");assert.equal(result.sourceLanguage,"ENG");assert.equal(result.unwanted,undefined);
    assert.equal(requests.length,1);assert.equal(requests[0].messages.at(-1).content[1].image_url.url,image.dataUrl);
    assert.equal(requests[0].model,"vision-model");
    const payload=JSON.stringify(requests[0]);for(const reference of ["Wuthering Waves","original reply","Iuno","尤诺"])assert.ok(payload.includes(reference));
    assert.equal(client.stats.generations,1);assert.equal(client.stats.repairs,0);assert.equal(client.stats.usageResponses,1);
    const records=f.records();assert.ok(records.some(record=>record.task==="image_translate"&&record.image.width===1&&record.image.height===1));
    assert.ok(f.read().includes("[IMAGE DATA OMITTED]"));assert.ok(!f.read().includes(TINY_PNG));assert.ok(!f.read().includes("HIDDEN_REASONING"));
    assert.equal(records.filter(record=>record.event==="operation_complete").length,1);
});

test("vision tasks reject online mode, invalid JSON, truncation and contradictory empty output without retries", async () => {
    const image=imageFixture();
    for(const providerMode of ["online"]){let calls=0;const client=new TranslationClient(async()=>{calls++;});await assert.rejects(client.translateImage(image,{...DEFAULTS,providerMode,baseUrl:"https://api.example.com/v1"}));assert.equal(calls,0);}
    const good={translation:"text",summary:"summary",sourceLanguage:"ENG",hasText:true};
    for(const choice of [{finish_reason:"length",message:{content:JSON.stringify(good)}},{message:{content:JSON.stringify({...good,translation:42})}},{message:{content:JSON.stringify({...good,translation:"x".repeat(24001)})}},{message:{content:"not json"}},{message:{content:JSON.stringify({...good,hasText:false})}}]){
        let calls=0;const client=new TranslationClient(async url=>{if(url.endsWith("/input_tokens"))return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({input_tokens:512}))};calls++;return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[choice]}))};});
        await assert.rejects(client.translateImage(image,{...DEFAULTS,model:"vision"}));assert.equal(calls,1);assert.equal(client.active,0);
    }
    const client=new TranslationClient();assert.throws(()=>client.translateImage({...image,dataUrl:"file:///C:/secret"},DEFAULTS));
});

function sizedImage(mime,width,height){
    let bytes;
    if(mime==="image/png"){
        // A real compressed, grayscale PNG with valid chunk CRCs (including the audit reproducer).
        const crc=body=>{let result=0xffffffff;for(const value of body){result^=value;for(let n=0;n<8;n++)result=(result>>>1)^((result&1)?0xedb88320:0);}return (result^0xffffffff)>>>0;};
        const chunk=(type,body)=>{const head=Buffer.alloc(4),tail=Buffer.alloc(4),content=Buffer.concat([Buffer.from(type),body]);head.writeUInt32BE(body.length);tail.writeUInt32BE(crc(content));return Buffer.concat([head,content,tail]);};
        const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;
        bytes=Buffer.concat([Buffer.from(TINY_PNG,"base64").subarray(0,8),chunk("IHDR",ihdr),chunk("IDAT",require("node:zlib").deflateSync(Buffer.alloc((width+1)*height))),chunk("IEND",Buffer.alloc(0))]);
    } else if(mime==="image/jpeg"){
        bytes=Buffer.from([255,216,255,192,0,11,8,0,0,0,0,1,1,0x11,0,255,217]);bytes.writeUInt16BE(height,7);bytes.writeUInt16BE(width,9);
    } else if(mime==="image/gif"){
        bytes=Buffer.alloc(13);bytes.write("GIF89a");bytes.writeUInt16LE(width,6);bytes.writeUInt16LE(height,8);
    } else {
        bytes=Buffer.alloc(30);bytes.write("RIFF");bytes.writeUInt32LE(22,4);bytes.write("WEBPVP8X",8);bytes.writeUInt32LE(10,16);bytes.writeUIntLE(width-1,24,3);bytes.writeUIntLE(height-1,27,3);
    }
    return imageFixture(bytes,mime);
}

test("T15 all formats reject compressed-large pixels before decoding or generating and accept exact limits", async()=>{
    const {ImageTranslator,inspectImage}=Plugin.testing;const translator=new ImageTranslator({},{});let calls=0;
    const client=new TranslationClient(async()=>{calls++;throw Error("must not call model");});
    for(const mime of ["image/png","image/jpeg","image/gif","image/webp"]){
        const image=sizedImage(mime,8192,4096);assert.ok(image.bytes<100000);
        await assert.rejects(translator.prepare(image,new AbortController().signal),error=>error.uiMessage?.key==="imageTooLarge");
        if(mime!=="image/webp")assert.throws(()=>client.translateImage(image,{...DEFAULTS,contextTokens:2048,maxTokens:1024}),error=>error.uiMessage?.key==="imageTooLarge");
        assert.equal(inspectImage(sizedImage(mime,8192,2048),true).width,8192);
        assert.throws(()=>inspectImage(sizedImage(mime,8193,1),true));
        const cancelled=new AbortController();cancelled.abort();await assert.rejects(translator.prepare(image,cancelled.signal),error=>error.name==="AbortError");
    }
    assert.equal(calls,0);
    for(const mime of ["image/png","image/jpeg","image/gif"]){assert.throws(()=>inspectImage(sizedImage(mime,0,1)));}
    assert.throws(()=>inspectImage(imageFixture(Buffer.from(TINY_PNG,"base64").subarray(0,8))));
    const fake={...imageFixture(),width:8192,height:4096,bytes:1};assert.equal(inspectImage(fake).width,1);
    const bridge=load(undefined,{require:name=>name==="buffer"?Buffer:require(name)});assert.equal(bridge.testing.inspectImage(fake).height,1);
});


test("T15 native visual budget blocks oversized inputs; older servers fall back without extra generations",async t=>{
    const f=debugFixture(t),image=imageFixture(),limit=DEFAULTS.contextTokens-DEFAULTS.maxTokens;
    for(const outcome of [{input_tokens:limit+1},{input_tokens:0},{input_tokens:"512"},null]){
        const routes=[];const client=new TranslationClient(async(url)=>{routes.push(url);return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(outcome))};});
        await assert.rejects(client.translateImage(image,{...DEFAULTS,model:"vision"}));assert.equal(routes.length,1);assert.ok(routes[0].endsWith("/input_tokens"));assert.equal(client.stats.generations,0);assert.equal(client.active,0);
    }
    for(const status of [200,404,405,501,401,500]){
        const routes=[];const client=new TranslationClient(async(url,options)=>{routes.push({url,body:JSON.parse(options.body)});
            const counting=url.endsWith("/input_tokens");return {status:counting?status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(counting?status===200?{input_tokens:limit}:{error:{message:"unsupported"}}:{choices:[{message:{content:JSON.stringify({translation:"",summary:"",sourceLanguage:"UNK",hasText:false})}}]}))};});
        if([401,500].includes(status)){await assert.rejects(client.translateImage(image,f.settings));assert.equal(routes.length,1);assert.equal(client.stats.generations,0);}
        else {const result=await client.translateImage(image,f.settings);assert.equal(result.hasText,false);assert.equal(routes.length,2);assert.equal(client.stats.generations,1);assert.deepEqual(routes[0].body,routes[1].body);}
        await client.debugLogger.flush();assert.equal(client.active,0);
    }
    const records=f.records();assert.ok(records.some(item=>item.event==="image_budget"&&item.mode==="native"));assert.ok(records.some(item=>item.event==="image_budget"&&item.mode==="pixel_limits_only"));
    assert.ok(records.filter(item=>item.event==="api_request"&&item.route.endsWith("/input_tokens")).every(item=>item.modelInvoked===false));
    let release;const started=new Promise(resolve=>release=resolve),controller=new AbortController();
    const client=new TranslationClient(async()=>{release();return new Promise(()=>{});});
    const pending=client.translateImage(image,{...DEFAULTS,model:"vision"},controller.signal);await started;controller.abort();await assert.rejects(pending,error=>error.name==="AbortError");assert.equal(client.stats.generations,0);assert.equal(client.active,0);
});


test("T15 image payload retention is bounded and clearing cancels all retained work",async()=>{
    const {ImageTranslator}=Plugin.testing;let current,downloads=0;
    const plugin={active:true,settings:{...DEFAULTS,targetLanguage:"English"},readMessage:()=>null,loadedMessages:()=>[],readReply:()=>null,getAreaTopic:()=>null,getGlossary:async()=>null,
        client:{downloadImage:async()=>{downloads++;return imageFixture();},translateImage:async()=>({hasText:true,translation:"translated",summary:"summary",sourceLanguage:"ENG"})}};
    const translator=new ImageTranslator(plugin,{document:{querySelectorAll:()=>[]}});translator.running=true;translator.render=()=>{};translator.locations=()=>new Map([[current.key,current]]);
    for(let i=0;i<101;i++){current={key:String(i),channelId:"101",messageId:String(i),url:"ignored by mock"};await translator.translate(current);}
    assert.equal(translator.entries.size,100);assert.equal(translator.imageCache.size,100);assert.equal(translator.imageCache.has("0"),false);
    assert.equal(translator.imageCacheSize,[...translator.imageCache.values()].reduce((sum,image)=>sum+image.dataUrl.length,0));
    const before=downloads;await translator.translate(current,"日本語");assert.equal(downloads,before);assert.equal(translator.imageCache.size,100);
    translator.clear();assert.equal(translator.entries.size,0);assert.equal(translator.imageCache.size,0);assert.equal(translator.imageCacheSize,0);
});


test("image captions such as yup remain reference data, never the final user translation target",async()=>{
    const requests=[],client=new TranslationClient(async(url,options)=>{
        const body=JSON.parse(options.body);requests.push({url,body});
        const data=url.endsWith("/input_tokens")?{input_tokens:512}:{choices:[{message:{content:JSON.stringify({translation:"游戏启动错误",summary:"需要通过官方启动器打开游戏。",sourceLanguage:"ENG",hasText:true})}}]};
        return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify(data))};
    });
    const context={target:{id:"202",channelId:"101",text:"yup",speaker:"sender"},before:[{id:"201",text:"nearby reference",speaker:"other"}],reply:{id:"200",text:"reply reference"},areaTopic:{threadTitle:"game",imageCaption:"yup"}};
    await client.translateImage(imageFixture(),{...DEFAULTS,model:"vision"},null,context);
    assert.equal(requests.length,2);
    for(const {body} of requests){
        const user=body.messages.at(-1);assert.equal(user.role,"user");assert.equal(user.content[0].type,"text");
        assert.ok(!user.content[0].text.includes("yup"));assert.match(user.content[0].text,/ONLY text physically visible inside/);
        assert.match(body.messages[0].content,/Never include or translate the accompanying Discord message/);
        const reference=body.messages.find(item=>item.content.startsWith?.("REFERENCE DATA"));
        const data=JSON.parse(reference.content.slice(reference.content.indexOf("\n")+1));
        assert.equal(data.target.text,undefined);assert.equal(data.target.contentScope,"image_attachment_only");
        assert.ok(body.messages.some(item=>typeof item.content==="string"&&item.content.includes('"imageCaption":"yup"')));
        assert.ok(JSON.stringify(body.messages).includes("reply reference"));assert.ok(JSON.stringify(body.messages).includes("nearby reference"));
    }
    assert.equal(client.stats.generations,1);
});


test("provider drafts independently remember credentials, models, limits and thinking across batched switches and reload",()=>{
    const host=settingsHost({baseUrl:"http://localhost:9012/v1",model:"local-vision",apiKey:"LOCAL_SECRET",timeoutSeconds:75,maxTokens:1024,contextTokens:4096},{deferUpdates:true});
    const panel=host.plugin.getSettingsPanel();let tree=host.render(panel);
    const set=(name,value)=>{find(tree,node=>node.props?.name===name).props.onInput({target:{value}});};
    const switchTo=mode=>{find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:mode}});};
    const value=name=>find(tree,node=>node.props?.name===name).props.value;
    switchTo("deepseek");set("baseUrl","https://deepseek.example.test/v1");set("model","deepseek-custom");set("apiKey","DEEPSEEK_SECRET");set("maxTokens","32768");set("contextTokens","131072");tree=host.render(panel);
    find(tree,node=>node.props?.name==="deepseekThinking").props.onChange({target:{checked:true}});tree=host.render(panel);
    find(tree,node=>node.props?.name==="deepseekReasoningEffort").props.onChange({target:{value:"max"}});
    switchTo("online");tree=host.render(panel);assert.equal(value("apiKey"),"");assert.equal(value("baseUrl"),"");assert.equal(value("model"),"");
    set("baseUrl","https://online.example.test/custom/v1");set("model","online-custom");set("apiKey","ONLINE_SECRET");
    switchTo("local");tree=host.render(panel);
    for(const [name,expected] of Object.entries({baseUrl:"http://localhost:9012/v1",model:"local-vision",apiKey:"LOCAL_SECRET",timeoutSeconds:75,maxTokens:1024,contextTokens:4096}))assert.equal(value(name),expected);
    assert.equal(host.writes.length,0);assert.equal(host.plugin.settings.providerProfiles.deepseek,undefined);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();
    const saved=JSON.parse(JSON.stringify(host.writes.at(-1).value));assert.equal(saved.providerMode,"local");assert.equal(saved.providerProfiles.deepseek.apiKey,"DEEPSEEK_SECRET");assert.equal(saved.providerProfiles.online.apiKey,"ONLINE_SECRET");
    const reopened=settingsHost(saved),nextPanel=reopened.plugin.getSettingsPanel();let next=reopened.render(nextPanel);
    find(next,node=>node.props?.name==="providerMode").props.onChange({target:{value:"deepseek"}});next=reopened.render(nextPanel);
    assert.equal(find(next,node=>node.props?.name==="apiKey").props.value,"DEEPSEEK_SECRET");assert.equal(find(next,node=>node.props?.name==="maxTokens").props.value,"32768");assert.equal(find(next,node=>node.props?.name==="deepseekThinking").props.checked,true);
    assert.equal(find(next,node=>node.props?.name==="deepseekReasoningEffort").props.value,"max");
    find(next,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();assert.equal(reopened.plugin.settings.maxTokens,32768);
});

test("cancel discards all provider draft edits; old DeepSeek configurations migrate only into their own profile",()=>{
    const legacy={providerMode:"deepseek",baseUrl:"https://api.deepseek.com",model:"saved-deepseek",apiKey:"OLD_SECRET",maxTokens:32768,contextTokens:131072};
    const host=settingsHost(legacy),panel=host.plugin.getSettingsPanel();let tree=host.render(panel);
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"local"}});tree=host.render(panel);
    assert.equal(find(tree,node=>node.props?.name==="baseUrl").props.value,DEFAULTS.baseUrl);assert.equal(find(tree,node=>node.props?.name==="apiKey").props.value,"");assert.equal(find(tree,node=>node.props?.name==="maxTokens").props.value,DEFAULTS.maxTokens);
    find(tree,node=>node.props?.name==="baseUrl").props.onInput({target:{value:"http://localhost:9876/v1"}});
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"deepseek"}});tree=host.render(panel);
    find(tree,node=>node.props?.name==="apiKey").props.onInput({target:{value:"UNSAVED_SECRET"}});
    find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();tree=host.render(panel);
    assert.equal(host.writes.length,0);assert.equal(host.plugin.settings.apiKey,"OLD_SECRET");assert.equal(host.plugin.settings.providerProfiles.local,undefined);
    assert.equal(find(tree,node=>node.props?.name==="apiKey").props.value,"OLD_SECRET");
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"local"}});tree=host.render(panel);assert.equal(find(tree,node=>node.props?.name==="baseUrl").props.value,DEFAULTS.baseUrl);
});

test("inactive provider drafts do not invalidate current translations and active fields override stale profile snapshots",()=>{
    const {rememberProviderSettings,switchProviderSettings}=Plugin.testing;
    const legacy={...DEFAULTS,providerMode:"online",baseUrl:"https://active.example.test/v1",apiKey:"CURRENT_KEY",model:"current",providerProfiles:{online:{apiKey:"STALE_KEY",model:"stale"},deepseek:{apiKey:"DS_KEY",model:"ds",unknown:"drop",nested:{apiKey:"DROP"}},local:[]}};
    const remembered=rememberProviderSettings(legacy);assert.equal(remembered.providerProfiles.online.apiKey,"CURRENT_KEY");assert.equal(remembered.providerProfiles.deepseek.unknown,undefined);assert.equal(remembered.providerProfiles.local,undefined);
    const local=switchProviderSettings(remembered,"local");assert.equal(local.apiKey,"");assert.equal(switchProviderSettings(local,"online").model,"current");
    assert.equal(legacy.providerProfiles.online.apiKey,"STALE_KEY");assert.throws(()=>switchProviderSettings(local,"unknown"));
    const host=settingsHost(),panel=host.plugin.getSettingsPanel();let tree=host.render(panel),cancels=0;
    host.plugin.client.cancelAll=()=>cancels++;host.plugin.restartAutoTranslation=()=>cancels++;
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"deepseek"}});tree=host.render(panel);
    find(tree,node=>node.props?.name==="apiKey").props.onInput({target:{value:"DS_KEY"}});
    find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:"local"}});tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();assert.equal(cancels,0);assert.equal(host.plugin.settings.providerProfiles.deepseek.apiKey,"DS_KEY");
});


test("restored provider requests use only that provider's endpoint, model and credentials",async()=>{
    const host=settingsHost({baseUrl:"http://localhost:9911/v1",model:"vision-local",apiKey:"LOCAL_KEY"}),panel=host.plugin.getSettingsPanel();let tree=host.render(panel);const requests=[];
    host.plugin.client=new TranslationClient(async(url,options)=>{requests.push({url,options,body:JSON.parse(options.body)});return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"translated"}}]}))};});
    const switchTo=mode=>{find(tree,node=>node.props?.name==="providerMode").props.onChange({target:{value:mode}});tree=host.render(panel);};
    const save=()=>{find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();tree=host.render(panel);};
    switchTo("deepseek");find(tree,node=>node.props?.name==="apiKey").props.onInput({target:{value:"DEEPSEEK_KEY"}});save();
    await host.plugin.client.translate("test",host.plugin.settings);
    switchTo("local");save();await host.plugin.client.translate("test",host.plugin.settings);
    assert.equal(requests.length,2);assert.equal(requests[0].options.headers.Authorization,"Bearer DEEPSEEK_KEY");assert.equal(requests[0].body.model,"deepseek-flash");
    assert.equal(requests[1].url,"http://localhost:9911/v1/chat/completions");assert.equal(requests[1].options.headers.Authorization,"Bearer LOCAL_KEY");assert.equal(requests[1].body.model,"vision-local");
    assert.ok(!JSON.stringify(requests[1]).includes("DEEPSEEK_KEY"));assert.ok(!JSON.stringify(requests[0]).includes("LOCAL_KEY"));
    const count=host.writes.length;switchTo("online");save();assert.equal(host.writes.length,count);assert.equal(host.plugin.settings.providerMode,"local");
});


test("renamed namespace migrates legacy settings once without overwriting existing new settings",()=>{
    const legacyName="LocalTranslator",name="YetAnotherTranslator",calls=[],writes=[];
    const legacy={providerMode:"deepseek",baseUrl:"https://api.deepseek.com",model:"remembered-model",apiKey:"PRIVATE_TEST_KEY",targetLanguage:"日本語",autoTranslateAreas:{"101":{name:"game",enabled:true}},customAreas:{"101":{name:"game",enabled:true,glossaryPath:"C:/User Terms/game.json"}},providerProfiles:{local:{baseUrl:"http://localhost:9999/v1",apiKey:"LOCAL_TEST_KEY"}}};
    const data=new Map();
    class Api {
        constructor(namespace){assert.equal(namespace,name);}
        static React={createElement:(type,props)=>({type,props})};
        static Data={load:(namespace,key)=>{calls.push({namespace,key});return namespace===legacyName?legacy:null;}};
        Data={load:key=>data.get(key),save:(key,value)=>{writes.push(value);data.set(key,JSON.parse(JSON.stringify(value)));}};
        DOM={addStyle(){}};
    }
    const Renamed=load(Api),plugin=new Renamed();plugin.getSettingsPanel();
    assert.equal(writes.length,1);assert.equal(plugin.settings.apiKey,"PRIVATE_TEST_KEY");assert.equal(plugin.settings.providerProfiles.local.apiKey,"LOCAL_TEST_KEY");
    assert.equal(plugin.settings.areas["101"].glossaryPath,"C:/User Terms/game.json");assert.equal(plugin.settings.areas["101"].autoTranslate,true);
    const reopened=new Renamed();reopened.getSettingsPanel();assert.equal(calls.length,1);assert.equal(writes.length,1);assert.equal(reopened.settings.model,"remembered-model");
    data.set("settings",{});new Renamed().getSettingsPanel();assert.equal(calls.length,1);assert.equal(writes.length,1);
});

test("legacy namespace load failures do not write defaults over existing user data",()=>{
    let writes=0;
    class Api {
        static React={createElement:(type,props)=>({type,props})};
        static Data={load(){throw Error("synthetic legacy read failure");}};
        Data={load:()=>undefined,save(){writes++;}};DOM={addStyle(){}};
    }
    const Renamed=load(Api);assert.throws(()=>new Renamed().getSettingsPanel(),/synthetic legacy read failure/);assert.equal(writes,0);
});


test("outgoing non-text filter sends emoji, links and attachment-only payloads unchanged without context or model calls",async()=>{
    const sources=["", "  \n", "😀", "👍🏽", "👨‍👩‍👧‍👦", "🇨🇳", "1️⃣", "❤", "❤️", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "<:happy:1409648830307369061>", "<a:dance:1409649023870173377>", "https://example.test/image.png?a=1&b=2", "<https://example.test/game>", "HTTPS://EXAMPLE.TEST/game", "||😀||", "😀 https://example.test", "<@123456789012345678>"];
    for(const source of sources)for(const includeOriginal of [false,true]){
        const f=outgoingFixture({source});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.outgoingContext=()=>{throw Error("must skip reference lookup");};f.plugin.getGlossary=()=>{throw Error("must skip terminology lookup");};
        f.payload.uploads=[{id:"image-upload"}];f.payload.stickers=["sticker-id"];
        const result=await f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);
        assert.equal(result.shouldClear,true);assert.equal(f.requests.length,0);assert.equal(f.errors.length,0);assert.equal(f.sent.length,1);
        assert.equal(f.sent[0][0],f.payload);assert.equal(f.sent[0][1],f.extra);assert.equal(f.sent[0][0].value,source);assert.equal(f.outgoing.pending.size,0);
    }
});

test("outgoing filter keeps real words, digits and captions eligible for translation",async()=>{
    for(const source of ["hello 😀","请看 https://example.test","1","#","*",":)","[guide](https://example.test)","||需要翻译||","文字 <:happy:1409648830307369061>"]){
        const f=outgoingFixture({source});
        const translated=source.startsWith("||")?"||I want the signature weapon||":"I want the signature weapon";
        f.plugin.client.translate=async(...args)=>{f.requests.push(args);return translated;};
        await f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);assert.equal(f.requests.length,1,source);assert.equal(f.sent.length,1);assert.equal(f.sent[0][0].value,translated);
    }
});

test("direct native sending cancels the previous channel job and prevents a late translated send",async()=>{
    const f=outgoingFixture();let complete;f.plugin.client.translate=()=>new Promise(resolve=>{complete=resolve;});
    const old=f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);await new Promise(setImmediate);
    const job=f.outgoing.pending.get("101"),native={...f.payload,value:"😀"};
    await f.outgoing.submit("101",[native,f.extra],f.original,f.editor);assert.equal(job.controller.signal.aborted,true);
    complete("late translation");await old;assert.equal(f.sent.length,1);assert.equal(f.sent[0][0],native);assert.equal(f.outgoing.pending.size,0);
});


function ownMessageChat(){
    const chat=chatEnvironment(),records=new Map();let account="self";
    const add=(id,text,author)=>{records.set(String(id),{id:String(id),channel_id:"channel",content:text,author:{id:author},timestamp:"2026-10-16T00:00:"+String(id).padStart(2,"0")+".000Z"});return chat.message(String(id),text);};
    chat.auto.sources={currentUserId:()=>account,readMessage:(channel,id)=>records.get(id),loadedMessages:()=>[]};
    return {...chat,records,add,setAccount:value=>{account=value;}};
}

test("automatic translation skips own messages by default but keeps own originals before, after and in replies",async()=>{
    const chat=ownMessageChat(),requests=[];
    const before=chat.add(1,"my original before","self"),other=chat.add(2,"their message","other"),after=chat.add(3,"my original after","self");
    chat.document.nodes=[before,other,after];
    chat.auto.sources.loadedMessages=()=>[{id:"0",channel_id:"channel",content:"my loaded original",author:{id:"self"},timestamp:"2026-10-16T00:00:00.000Z"}];
    chat.auto.sources.readReply=()=>({id:"1",channelId:"channel",text:"my original before",speaker:"self"});
    chat.client.translate=async(text,settings,signal,context)=>{requests.push({text,context});return "their translation";};
    await chat.drain();assert.equal(DEFAULTS.skipOwnMessages,true);assert.equal(requests.length,1);assert.equal(requests[0].text,"their message");
    const context=requests[0].context;assert.ok(context.before.some(item=>item.text==="my loaded original"));assert.ok(context.before.some(item=>item.id==="1"&&item.reference==="reply"));assert.equal(context.reply.text,"my original before");assert.ok(context.after.some(item=>item.text==="my original after"));assert.equal(context.reply.id,"1");
    assert.equal(before.classList.contains("lt-original-hidden"),false);assert.equal(after.classList.contains("lt-original-hidden"),false);assert.equal(chat.auto.entries.get(before).output,null);assert.equal(chat.auto.entries.get(other).state,"done");
});

test("own messages allow explicit manual translation; switching accounts restores the new owner's originals",async()=>{
    const chat=ownMessageChat(),own=chat.add(1,"mine","self"),other=chat.add(2,"theirs","other");chat.document.nodes=[own,other];
    await chat.drain();assert.deepEqual(chat.calls,["theirs"]);
    chat.auto.toggle(own);await chat.drain();assert.deepEqual(chat.calls,["theirs","mine"]);assert.equal(chat.auto.entries.get(own).manual,true);
    chat.auto.toggle(own);await chat.drain();assert.equal(chat.auto.entries.get(own).output,null);
    chat.setAccount("other");await chat.drain();assert.equal(chat.auto.entries.get(other).output,null);assert.equal(other.classList.contains("lt-original-hidden"),false);
    // An explicit per-message language choice is still manual even in an automatic area.
    chat.auto.refresh("2","channel","日本語");await chat.drain();assert.equal(chat.auto.entries.get(other).manual,true);assert.equal(chat.calls.at(-1),"theirs");
});

test("skip-own setting saves or cancels transactionally and preserves completed translations for other users",async()=>{
    const host=settingsHost(),panel=host.plugin.getSettingsPanel();let tree=host.render(panel),cancelled=0;
    assert.equal(find(tree,node=>node.props?.name==="skipOwnMessages").props.checked,true);
    find(tree,node=>node.props?.name==="skipOwnMessages").props.onChange({target:{checked:false}});tree=host.render(panel);
    find(tree,node=>node.type==="button"&&node.props.children[0]==="取消").props.onClick();assert.equal(host.plugin.settings.skipOwnMessages,true);assert.equal(host.writes.length,0);
    const chat=ownMessageChat(),own=chat.add(1,"mine","self"),other=chat.add(2,"theirs","other");chat.document.nodes=[own,other];await chat.drain();host.plugin.autoTranslator=chat.auto;
    host.plugin.outgoingTranslator={cancel(){cancelled++;},scan(){}};host.plugin.restartAutoTranslation=()=>{throw Error("do not restart unrelated translations");};
    tree=host.render(panel);find(tree,node=>node.props?.name==="skipOwnMessages").props.onChange({target:{checked:false}});tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();await chat.drain();
    assert.equal(host.plugin.settings.skipOwnMessages,false);assert.deepEqual(chat.calls,["theirs","mine"]);assert.equal(cancelled,0);
    tree=host.render(panel);find(tree,node=>node.props?.name==="skipOwnMessages").props.onChange({target:{checked:true}});tree=host.render(panel);find(tree,node=>node.type==="button"&&node.props.children[0]==="保存并关闭").props.onClick();await chat.drain();
    assert.equal(chat.auto.entries.get(own).output,null);assert.equal(own.classList.contains("lt-original-hidden"),false);assert.deepEqual(chat.calls,["theirs","mine"]);
    const reopened=settingsHost(host.writes.at(-1).value);reopened.plugin.getSettingsPanel();assert.equal(reopened.plugin.settings.skipOwnMessages,true);
    assert.equal(validateSettings({...DEFAULTS,skipOwnMessages:undefined}).skipOwnMessages,true);assert.equal(validateSettings({...DEFAULTS,skipOwnMessages:false}).skipOwnMessages,false);
});

test("account changes during glossary or generation prevent automatic translation of the now-current user's messages",async()=>{
    for(const phase of ["glossary","generation"]){
        const chat=ownMessageChat(),node=chat.add(1,"message","other");chat.document.nodes=[node];let release,modelCalls=0;
        if(phase==="glossary")chat.auto.getGlossary=()=>new Promise(resolve=>{release=resolve;});
        chat.client.translate=async()=>{modelCalls++;return phase==="generation"?new Promise(resolve=>{release=resolve;}):"translated";};
        chat.auto.scan();await new Promise(setImmediate);assert.ok(release);chat.setAccount("other");release(phase==="glossary"?null:"translated");await chat.drain();
        assert.equal(modelCalls,phase==="glossary"?0:1);assert.equal(chat.auto.entries.get(node).output,null);assert.equal(node.classList.contains("lt-original-hidden"),false);
    }
});

test("current user identity uses UserStore dynamically and unknown identities never exclude other messages",async()=>{
    let account={id:"123"};const Local=load({Webpack:{getStore:name=>name==="UserStore"?{getCurrentUser:()=>account}:null}});const plugin=new Local();assert.equal(plugin.currentUserId(),"123");account={id:"456"};assert.equal(plugin.currentUserId(),"456");account=null;assert.equal(plugin.currentUserId(),null);
    const unavailable=load({Webpack:{getStore(){throw Error("store unavailable");}}});assert.equal(new unavailable().currentUserId(),null);
    const chat=ownMessageChat();chat.setAccount(null);chat.document.nodes=[chat.add(1,"mine","self"),chat.add(2,"unknown","unknown")];await chat.drain();assert.deepEqual(chat.calls,["mine","unknown"]);
    chat.setAccount("self");chat.auto.sources.currentUserId=()=>{throw Error("identity unavailable");};assert.equal(chat.auto.skipsOwnMessage({speaker:"self"}),false);
});


test("DeepSeek vision uses one authenticated image generation, honors thinking controls and redacts Debug",async t=>{
    const f=debugFixture(t),image=imageFixture();
    for(const thinking of [false,true])for(const effort of ["low","high","max"]){
        const calls=[],client=new TranslationClient(async(url,options)=>{calls.push({url,options,body:JSON.parse(options.body)});return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{finish_reason:"stop",message:{content:JSON.stringify({hasText:true,translation:"游戏启动错误",summary:"请使用官方启动器。",sourceLanguage:"ENG"}),reasoning_content:"PRIVATE_REASONING"}}],usage:{prompt_tokens:1000,completion_tokens:120,total_tokens:1120,completion_tokens_details:{reasoning_tokens:20}}}))};});
        const settings={...f.settings,providerMode:"deepseek",baseUrl:"https://api.deepseek.com/v1/chat/completions",model:"deepseek-flash",apiKey:"DS_VISION_SECRET",deepseekThinking:thinking,deepseekReasoningEffort:effort};
        const result=await client.translateImage(image,settings,null,{areaTopic:{threadTitle:"game",imageCaption:"yup"},reply:{id:"1",text:"reply context"},glossary:{name:"game",entries:[{en:"launcher",zh:"启动器"}]}});await client.debugLogger.flush();
        assert.equal(result.sourceLanguage,"ENG");assert.equal(calls.length,1);const request=calls[0];assert.equal(request.url,"https://api.deepseek.com/v1/chat/completions");assert.equal(request.options.headers.Authorization,"Bearer DS_VISION_SECRET");
        assert.equal(request.body.model,"deepseek-flash");assert.equal(request.body.response_format.type,"json_object");assert.equal(request.body.thinking.type,thinking?"enabled":"disabled");assert.equal(request.body.reasoning_effort,thinking?effort:"none");assert.equal(request.body.temperature,thinking?undefined:0.1);assert.equal(request.body.stream,false);assert.equal(request.body.max_tokens,settings.maxTokens);
        const user=request.body.messages.at(-1);assert.equal(user.role,"user");assert.equal(user.content[1].image_url.url,image.dataUrl);assert.equal(user.content[1].image_url.detail,"original");assert.ok(!user.content[0].text.includes("yup"));assert.ok(JSON.stringify(request.body).includes("reply context"));
        assert.equal(client.stats.generations,1);assert.equal(client.stats.promptTokens,1000);assert.equal(client.stats.completionTokens,120);assert.equal(client.stats.repairs,0);
    }
    assert.ok(f.records().some(record=>record.event==="image_budget"&&record.mode==="documented_image_reserve"&&record.imageTokensReserved===1024));
    assert.ok(!f.records().some(record=>record.route?.endsWith("/input_tokens")));assert.ok(!f.read().includes(TINY_PNG));assert.ok(!f.read().includes("DS_VISION_SECRET"));assert.ok(!f.read().includes("PRIVATE_REASONING"));
});

test("DeepSeek images download without API credentials and reject unsupported models before downloading",async()=>{
    const image=imageFixture(),bytes=Buffer.from(TINY_PNG,"base64");let calls=0,downloadOptions;
    const client=new TranslationClient(async(url,options)=>{calls++;downloadOptions=options;return {status:200,arrayBuffer:async()=>bytes};});
    const settings={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",model:"deepseek-flash",apiKey:"API_KEY_NOT_FOR_CDN"};
    const downloaded=await client.downloadImage("https://cdn.discordapp.com/attachments/1/2/a.png",settings);assert.equal(downloaded.dataUrl,image.dataUrl);assert.equal(downloadOptions.headers.Authorization,undefined);assert.equal(downloadOptions.credentials,"omit");
    for(const model of ["deepseek-v4-pro","deepseek-chat","unverified-model"]){const before=calls;await assert.rejects(client.downloadImage("https://cdn.discordapp.com/attachments/1/2/a.png",{...settings,model}),error=>error.uiMessage?.key==="imageDeepseekModel");await assert.rejects(client.translateImage(image,{...settings,model}),error=>error.uiMessage?.key==="imageDeepseekModel");assert.equal(calls,before);}
});

test("DeepSeek vision reserves visual input capacity before billing and supports native WebP",async()=>{
    const settings={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",model:"deepseek-flash"},image=imageFixture();let calls=0;
    const client=new TranslationClient(async(url,options)=>{calls++;const body=JSON.parse(options.body);assert.equal(body.messages.at(-1).content[1].image_url.url,image.dataUrl);return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:JSON.stringify({hasText:false,translation:"",summary:"",sourceLanguage:"UNK"})}}]}))};});
    assert.throws(()=>client.translateImage(image,{...settings,contextTokens:2048,maxTokens:1024}),error=>error.uiMessage?.key.includes("输入预算"));assert.equal(calls,0);
    assert.equal((await client.translateImage(image,settings)).hasText,false);assert.equal(calls,1);
    const webp=sizedImage("image/webp",1,1),translator=new Plugin.testing.ImageTranslator({},{});assert.equal((await translator.prepare(webp,new AbortController().signal,"deepseek")).mime,"image/webp");
    const native=new TranslationClient(async(url,options)=>{const body=JSON.parse(options.body);assert.equal(body.messages.at(-1).content[1].image_url.url,webp.dataUrl);return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:JSON.stringify({hasText:false,translation:"",summary:"",sourceLanguage:"UNK"})}}]}))};});
    await native.translateImage(webp,{...settings,model:"deepseek-v4-flash-vision-exp"});assert.equal(native.stats.generations,1);
});


test("DeepSeek vision failures and cancellation do not retry, expose reasoning or leak request slots",async()=>{
    const settings={...DEFAULTS,providerMode:"deepseek",baseUrl:"https://api.deepseek.com",model:"deepseek-flash",deepseekThinking:true},image=imageFixture();
    const cases=[{status:401,data:{error:{message:"invalid key"}}},{status:429,data:{error:{message:"rate limit"}}},{status:200,data:{choices:[{message:{content:"",reasoning_content:"not a translation"}}]}},{status:200,data:{choices:[{finish_reason:"length",message:{content:'{"translation":"partial"}'}}]}}];
    for(const response of cases){let calls=0;const client=new TranslationClient(async()=>{calls++;return {status:response.status,arrayBuffer:async()=>Buffer.from(JSON.stringify(response.data))};});await assert.rejects(client.translateImage(image,settings));assert.equal(calls,1);assert.equal(client.stats.generations,1);assert.equal(client.stats.repairs,0);assert.equal(client.active,0);assert.equal(client.controllers.size,0);}
    let started;const ready=new Promise(resolve=>started=resolve),controller=new AbortController();const client=new TranslationClient(async()=>{started();return new Promise(()=>{});});const pending=client.translateImage(image,settings,controller.signal);await ready;controller.abort();await assert.rejects(pending,error=>error.name==="AbortError");assert.equal(client.active,0);assert.equal(client.controllers.size,0);assert.equal(client.stats.generations,1);
});


// Audit regressions: verify the final request and observable behavior, not only size limits.
test("A20 translated-only sends reject lost spoiler protection", async () => {
    const f=outgoingFixture({source:"||秘密||"});
    f.plugin.client.translate=async()=>"secret";
    const result=await f.outgoing.submit("101",[f.payload],f.original,f.editor);
    assert.equal(result.shouldClear,false);assert.equal(f.sent.length,0);
});

test("A22 preparing settings without mounting allocates no global resources", () => {
    const host=settingsHost(),calls=[];host.plugin.getSettingsPanel();
    host.plugin.api.DOM={addStyle:()=>calls.push("add"),removeStyle:()=>calls.push("remove")};
    host.plugin.getSettingsPanel();host.plugin.stop();host.plugin.getSettingsPanel();
    assert.deepEqual(calls,["remove"]);assert.equal(host.plugin.inputFocusGuard,undefined);
});

test("A20 repeated shared skill names preserve character and context in final requests", async () => {
    const store=new GlossaryStore(),file=path.join(__dirname,"glossaries","wuthering-waves.json");
    for(const glossaryEconomy of [false,true]) {
        const f=recordingClient([JSON.stringify({translation:"尤诺的巧手烹调",sourceLanguage:"ENG"})]);
        const text="Iuno Skillful Cooking",context={before:[{text:"We are talking about Iuno, not other characters."}],after:[]};
        const glossary=await store.select(file,text,context);
        await f.client.translate(text,{...f.settings,glossaryEconomy},undefined,{...context,glossary,detectLanguage:true});
        const body=f.requests[0].messages.map(x=>x.content).join("\n");
        assert.ok(body.includes('"en":"Iuno"'));assert.ok(body.includes("We are talking about Iuno"));
        assert.equal((body.match(/"en":"Skillful Cooking"/g)||[]).length,1);
    }
});

test("A20 lookup matches simplified and traditional input without rewriting originals", async () => {
    const store=new GlossaryStore(),file=path.join(__dirname,"glossaries","wuthering-waves.json");
    for(const text of ["尤诺的专武","尤諾的專武"]) {
        const glossary=await store.select(file,text);assert.ok(glossary.entries.some(e=>e.en==="Iuno"));
        assert.ok(glossary.entries.some(e=>e.en==="signature weapon"));
        const f=recordingClient();await f.client.translate(text,f.settings,undefined,{glossary});
        assert.equal(f.requests[0].messages.at(-1).content,text);
    }
});

test("A20 long references retain their concluding subject", () => {
    const client=new TranslationClient(),reply={text:"前面的介绍。".repeat(100)+"我说的是尤诺的专武，不是共鸣链。"};
    const selected=client.budget("值得吗？",DEFAULTS,{reply,before:[],after:[]},null,null,true);
    assert.ok(selected.context.reply.text.includes("尤诺的专武"));
    assert.ok(client.estimate(client.messages("值得吗？",DEFAULTS,selected.context,null,null,true,true))<=DEFAULTS.contextTokens-DEFAULTS.maxTokens);
});

test("A20 recent references remain searchable after a long quote", async () => {
    const store=new GlossaryStore(),file=path.join(__dirname,"glossaries","wuthering-waves.json");
    const context={reply:{text:"r".repeat(3000)},before:Array.from({length:6},(_,i)=>({text:i===5?"Iuno signature weapon "+"z".repeat(978):"x".repeat(1000)}))};
    const selected=await store.select(file,"Worth it?",context);
    assert.ok(selected.entries.some(e=>e.en==="Iuno"));assert.ok(selected.entries.some(e=>e.en==="signature weapon"));
});

test("A20 oversized candidates do not exclude later small exact matches", async t => {
    const entries=Array.from({length:24},(_,i)=>({en:"LongTerm"+i+"x".repeat(180),zh:"长".repeat(180),
        aliases:["needle"],note:"n".repeat(240)}));
    entries.push({en:"needle",zh:"针"});const f=glossaryFixture(t,entries);
    const result=await new GlossaryStore().select(f.file,"needle");assert.ok(result.entries.some(e=>e.en==="needle"));
    assert.ok(result.entries.reduce((n,e)=>n+JSON.stringify(e).length,0)<=12000);
    assert.ok(result.entries.length<entries.length);
});

test("A20 large optional glossary fields cannot crowd out the core translation", async t => {
    const f=glossaryFixture(t,[{en:"Iuno",zh:"尤诺",aliases:Array.from({length:30},(_,i)=>"Alias"+i+"x".repeat(90)),note:"n".repeat(240)}]);
    const g=await new GlossaryStore().select(f.file,"Iuno"),client=new TranslationClient();
    const selected=client.budget("Iuno",DEFAULTS,null,null,g);
    assert.equal(selected.glossary.entries.length,1);assert.equal(selected.glossary.entries[0].zh,"尤诺");
});

test("A20 Unicode-only emoji skip inference while captions still translate", async () => {
    const f=recordingClient();for(const text of ["😀","👍","👨‍👩‍👧‍👦","🇨🇳","||😀||"])assert.equal(await f.client.translate(text,f.settings),text);
    assert.equal(f.requests.length,0);await f.client.translate("hello 😀",f.settings);assert.equal(f.requests.length,1);
});

test("A20 transport-only settings preserve cached translations and update next timeout", () => {
    const host=settingsHost();host.plugin.getSettingsPanel();let cancelled=0,restarted=0;
    host.plugin.client.cache.set("kept",{});host.plugin.client.cancelAll=()=>cancelled++;
    host.plugin.restartAutoTranslation=()=>restarted++;host.plugin.autoTranslator={settings:{},syncAutoTranslation(){}};
    host.plugin.saveSettings({...host.plugin.settings,timeoutSeconds:121});
    assert.equal(cancelled,0);assert.equal(restarted,0);assert.ok(host.plugin.client.cache.has("kept"));
    assert.equal(host.plugin.autoTranslator.settings.timeoutSeconds,121);
});

test("A20 concurrent identical requests share generation and preserve independent cancellation", async () => {
    let release,calls=0,transportSignal;
    const client=new TranslationClient(async(url,options)=>{calls++;transportSignal=options.signal;await new Promise(r=>release=r);
        return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"hello"}}]}))};});
    const settings={...DEFAULTS,model:"mock"},one=new AbortController(),two=new AbortController();
    const a=client.translate("你好",settings,one.signal),b=client.translate("你好",settings,two.signal);
    const rejected=assert.rejects(a,e=>e.name==="AbortError");await new Promise(setImmediate);assert.equal(calls,1);
    one.abort();await rejected;assert.equal(transportSignal.aborted,false);release();assert.equal(await b,"hello");
    assert.equal(client.active,0);assert.equal(client.inflight.size,0);assert.equal(client.generationTasks.size,0);
});

test("A20 global cancellation blocks queued shared and explicit refresh requests", async () => {
    let calls=0;const client=new TranslationClient(async()=>{calls++;throw Error("must not start");});const settings={...DEFAULTS,model:"mock"};
    const a=client.translate("one",settings),b=client.translate("two",settings,undefined,{refresh:true});
    client.cancelAll();await Promise.all([assert.rejects(a,e=>e.name==="AbortError"),assert.rejects(b,e=>e.name==="AbortError")]);
    assert.equal(calls,0);assert.equal(client.cache.size,0);assert.equal(client.generationTasks.size,0);
});

test("A20 shared generation still applies each caller's output validation", async () => {
    const f=recordingClient(["hello"]);
    const a=f.client.translate("你好",f.settings,undefined,null,()=>{throw Error("policy rejected");});
    const b=f.client.translate("你好",f.settings);
    await assert.rejects(a,/policy rejected/);assert.equal(await b,"hello");assert.equal(f.requests.length,1);
    assert.equal(await f.client.translate("你好",f.settings),"hello");assert.equal(f.requests.length,1);
});

test("A20 changing a single target back reuses cache; explicit refresh still generates", async () => {
    const chat=chatEnvironment(),f=recordingClient([JSON.stringify({translation:"译文",sourceLanguage:"ENG"})]);
    chat.auto.client=f.client;chat.auto.settings.model=f.settings.model;
    chat.document.nodes=[chat.message("1","This is a sentence")];await chat.drain();
    chat.auto.refresh("1","channel","日本語");await chat.drain();chat.auto.refresh("1","channel","简体中文");await chat.drain();
    assert.equal(f.requests.length,2);assert.equal(f.client.stats.cacheHits,1);
    chat.auto.refresh("1","channel");await chat.drain();assert.equal(f.requests.length,3);chat.auto.stop();
});

test("A20 brief page hiding retains in-flight work, extended hiding and stop cancel", async () => {
    const chat=chatEnvironment();let signal;
    chat.client.translate=async(text,settings,inputSignal)=>{signal=inputSignal;return new Promise(()=>{});};
    chat.document.nodes=[chat.message("1","hello")];chat.auto.scan();await new Promise(setImmediate);
    chat.document.hidden=true;chat.auto.scan();assert.equal(signal.aborted,false);
    chat.document.hidden=false;chat.auto.scan();assert.equal(signal.aborted,false);
    chat.document.hidden=true;chat.auto.scan();chat.auto.pending.invisibleSince=Date.now()-1001;chat.auto.scan();assert.equal(signal.aborted,true);
    chat.auto.stop();
});


test("A20 cancelling every shared subscriber aborts transport and permits a fresh retry", async () => {
    let calls=0,signal;const client=new TranslationClient(async(url,options)=>{calls++;signal=options.signal;
        if(calls===1)return new Promise((resolve,reject)=>signal.addEventListener("abort",()=>reject(Object.assign(Error("cancel"),{name:"AbortError"})),{once:true}));
        return {status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"ok"}}]}))};});
    const settings={...DEFAULTS,model:"mock"},one=new AbortController(),two=new AbortController();
    const a=client.translate("hello",settings,one.signal),b=client.translate("hello",settings,two.signal);
    const assertions=Promise.all([assert.rejects(a,e=>e.name==="AbortError"),assert.rejects(b,e=>e.name==="AbortError")]);
    await new Promise(setImmediate);one.abort();two.abort();await assertions;assert.equal(signal.aborted,true);
    assert.equal(await client.translate("hello",settings),"ok");assert.equal(calls,2);assert.equal(client.active,0);
});

test("A20 cancellation during final validation cannot repopulate cleared caches", async () => {
    const f=recordingClient();await assert.rejects(f.client.translate("hello",f.settings,undefined,null,()=>f.client.cancelAll()),e=>e.name==="AbortError");
    assert.equal(f.client.cache.size,0);
});


test("A20 duplicate terms cannot exhaust the shortlist before independent entities", async t => {
    const entries=Array.from({length:100},(_,i)=>({en:"Skillful Cooking",zh:"巧手烹调",game:"Game",category:"skill",character:"Person "+i}));
    entries.push({en:"Iuno",zh:"尤诺",game:"Game",category:"character"});
    const f=glossaryFixture(t,entries),selected=await new GlossaryStore().select(f.file,"Iuno Skillful Cooking");
    assert.equal(selected.entries.length,2);assert.ok(selected.entries.some(e=>e.en==="Iuno"));
});


test("A20 glossary compaction treats punctuation in aliases literally", async t => {
    const f=glossaryFixture(t,[{en:"Language",zh:"语言",aliases:["C++","a.b"]}]),store=new GlossaryStore();
    const good=await store.select(f.file,"C++ and a.b");assert.equal(good.entries.length,1);
    assert.deepEqual(Array.from(good.entries[0].aliases),["C++","a.b"]);
    assert.equal((await store.select(f.file,"axb and C")).entries.length,0);
});

test("A21 real glossary recalls informal character names as tentative references", async () => {
    const store=new GlossaryStore(),file=path.join(__dirname,"glossaries","arknights-endfield.json");
    for(const [text,en,zh] of [["embers weapon is good","Ember","余烬"],["Pog is my main","Pogranichnik","骏卫"],["POG!","Pogranichnik","骏卫"]]) {
        const glossary=await store.select(file,text),entry=glossary.entries.find(e=>e.en===en);
        assert.equal(entry.zh,zh);assert.ok(entry.possibleMatch);
        for(const glossaryEconomy of [false,true]) {
            const f=recordingClient();
            await f.client.translate(text,{...f.settings,glossaryEconomy},undefined,{glossary});
            const request=f.requests[0];
            const payload=JSON.stringify(request);
            assert.ok(payload.includes(en));assert.ok(payload.includes("possibleMatch"));
            assert.ok(payload.includes("NOT a confirmed alias"));
            assert.equal(request.messages.at(-1).content,text);assert.equal(f.requests.length,1);
        }
    }
});

test("A21 informal matching keeps exact names and aliases authoritative", async t => {
    const fixture=glossaryFixture(t,[{en:"Pogranichnik",zh:"骏卫",category:"character"},{en:"Ember",zh:"余烬",category:"character",aliases:["Pog"]}]);
    const store=new GlossaryStore();
    for(const text of ["Ember's weapon","Ember’s weapon","Pog"]) {
        const result=await store.select(fixture.file,text);
        assert.equal(result.entries.length,1);assert.equal(result.entries[0].en,"Ember");assert.equal(result.entries[0].possibleMatch,undefined);
    }
});

test("A21 guesses exclude arbitrary substrings, short prefixes, skills and nearby-only slang", async t => {
    const fixture=glossaryFixture(t,[{en:"Pogranichnik",zh:"骏卫",category:"character"},{en:"Ember",zh:"余烬",category:"character"},{en:"Cooking",zh:"烹饪",category:"skill"}]);
    const store=new GlossaryStore();
    for(const text of ["Po","members","Poggers","cooks","x_pog","pog123"]) assert.equal((await store.select(fixture.file,text)).entries.length,0,text);
    assert.equal((await store.select(fixture.file,"hello",{before:[{text:"Pog"}]})).entries.length,0);
});

test("A21 ambiguous prefixes and candidate budgets stay bounded", async t => {
    const entries=["Pogranichnik","Pogalpha","Pogbravo","Pogdelta"].map(en=>({en,zh:en,category:"character"}));
    for(let i=0;i<12;i++) entries.push({en:"Hero"+String.fromCharCode(97+i)+"long",zh:"角色"+i,category:"character"});
    const fixture=glossaryFixture(t,entries),store=new GlossaryStore();
    assert.equal((await store.select(fixture.file,"pog")).entries.length,0);
    const text=entries.slice(4).map(e=>e.en+"s").join(" "),glossary=await store.select(fixture.file,text);
    assert.ok(glossary.entries.length>0 && glossary.entries.length<=6);
    const client=new TranslationClient(),selected=client.budget(text,{...DEFAULTS,model:"mock"},null,null,glossary).glossary;
    assert.ok(selected.entries.length>0 && selected.entries.length<=4);
    assert.ok(selected.entries.every(e=>e.possibleMatch));
});

test("A21 conflicting candidate translations and disambiguating reply survive into prompt", async t => {
    const fixture=glossaryFixture(t,[{en:"Pogranichnik",zh:"骏卫",category:"character",game:"one"},{en:"Pogranichnik",zh:"另一译名",category:"character",game:"two"}]);
    const context={reply:{text:"Which character should I build next?"}},text="Pog",store=new GlossaryStore();
    const glossary=await store.select(fixture.file,text,context);
    assert.equal(glossary.entries.length,2);
    const f=recordingClient();await f.client.translate(text,f.settings,undefined,{...context,glossary});
    const payload=JSON.stringify(f.requests[0]);
    assert.ok(payload.includes("骏卫"));assert.ok(payload.includes("另一译名"));
    assert.ok(payload.includes(context.reply.text));
});

test("A22 outgoing rejects new mentions and destinations while retaining drafts in both send modes", async () => {
    for (const includeOriginal of [false,true]) for (const output of ["@everyone hello", "@here hello", "hello <@123>", "hello <@&123>", "hello <#123>", "hello https://evil.example/x", "hello [safe](https://evil.example/x)", "hello discord.gg/abc", "hello www.example.com"]) {
        const f=outgoingFixture({source:"hello"});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.client.translate=async()=>output;
        const result=await f.outgoing.submit("101",[f.payload],f.original,f.editor);
        assert.equal(result.shouldClear,false,output);assert.equal(f.sent.length,0,output);
        assert.equal(f.payload.value,"hello");assert.equal(f.outgoing.pending.size,0);
    }
});

test("A22 reference checks preserve original URLs and normalized mention identities but reject amplification", () => {
    const validate=Plugin.testing.validateOutgoingReferences;
    assert.doesNotThrow(()=>validate("hello <@!123> <@&456> <#789> @here https://example.com/a", "你好 <@123> <@&456> <#789> @here [网站](https://example.com/a)"));
    for(const source of ["hello", "\\@everyone hello", "`@everyone` hello", "```\n@everyone\n``` hello"]) assert.throws(()=>validate(source,"@everyone hello"));
    assert.throws(()=>validate("hello <@123>","hello <@123> <@123>"));
    assert.throws(()=>validate("hello https://example.com/a","hello https://example.com/b"));
    assert.throws(()=>validate("hello https://example.com/a","hello [site](https://example.com.evil/a)"));
});

test("A22 cached unsafe output still fails the final outgoing check", async () => {
    const settings={...DEFAULTS,model:"mock"},client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"@everyone hello https://evil.example"}}]}))}));
    await client.translate("hello",settings);
    await assert.rejects(client.translate("hello",settings,undefined,null,value=>Plugin.testing.validateOutgoingReferences("hello",value),{kind:"outgoing"}));
    assert.equal(client.active,0);assert.equal(client.cache.size,0);
});

test("A22 pure native messages keep the original Discord node and generate no translation", async () => {
    for(const text of ["😀", "<:happy:1409648830307369061>", "https://example.com", "<https://example.com>", "<@123> <#456>"]) {
        const chat=chatEnvironment(),node=chat.message("1",text);chat.document.nodes=[node];
        chat.client.translate=async value=>value;
        await chat.drain();const entry=chat.auto.entries.get(node);
        assert.equal(entry.output,null,text);assert.equal(Boolean(entry.sourceHidden),false,text);assert.equal(node.textContent,text);
    }
});

test("A22 sends wait for capacity and take the next slot without exceeding concurrency", async () => {
    const client=new TranslationClient(async()=>({status:200,arrayBuffer:async()=>Buffer.from(JSON.stringify({choices:[{message:{content:"translated"}}]}))}));
    const settings={...DEFAULTS,model:"mock"},release=[];
    const busy=()=>client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve)));
    const a=busy(),b=busy();assert.equal(client.active,2);
    const send=client.translate("hello",settings,undefined,null,null,{kind:"outgoing"});
    await new Promise(setImmediate);assert.equal(client.sendWaiters.length,1);assert.equal(client.active,2);
    release[0]("a");await a;assert.equal(await send,"translated");assert.equal(client.active,1);
    release[1]("b");await b;assert.equal(client.active,0);assert.equal(client.sendWaiters.length,0);
});

test("A22 queued sends cancel independently and global cancellation drains queued work", async () => {
    const client=new TranslationClient(),settings={...DEFAULTS,model:"mock"},release=[];
    const a=client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve)));
    const b=client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve)));
    const controller=new AbortController();
    const send=client.translate("hello",settings,controller.signal,null,null,{kind:"outgoing"});
    await new Promise(setImmediate);const rejected=assert.rejects(send,error=>error.name==="AbortError");controller.abort();await rejected;
    await new Promise(setImmediate);assert.equal(client.sendWaiters.length,0);assert.equal(client.active,2);
    const second=client.translate("another",settings,undefined,null,null,{kind:"outgoing"});
    await new Promise(setImmediate);
    const ra=assert.rejects(a,error=>error.name==="AbortError"),rb=assert.rejects(b,error=>error.name==="AbortError"),rs=assert.rejects(second,error=>error.name==="AbortError");
    client.cancelAll();release.forEach(resolve=>resolve("done"));await Promise.all([ra,rb,rs]);
    assert.equal(client.sendWaiters.length,0);assert.equal(client.active,0);assert.equal(client.cache.size,0);
});

test("A22 send wait queue is bounded and releases timed-out waiters", async () => {
    const client=new TranslationClient(),controllers=Array.from({length:8},()=>new AbortController());
    const pending=controllers.map(controller=>client.waitForSendSlot(controller.signal,1000));
    const cancellations=pending.map(p=>assert.rejects(p,error=>error.name==="AbortError"));
    await assert.rejects(client.waitForSendSlot(undefined,1000));assert.equal(client.sendWaiters.length,8);
    controllers.forEach(controller=>controller.abort());await Promise.all(cancellations);
    await assert.rejects(client.waitForSendSlot(undefined,1));assert.equal(client.sendWaiters.length,0);assert.equal(client.active,0);
});

test("A22 draft changes while queued prevent any outgoing generation or send", async () => {
    const f=outgoingFixture({source:"hello"}),client=f.plugin.client;let calls=0;const release=[];
    client.fetchImpl=async()=>{calls++;throw Error("must not run");};client.translate=TranslationClient.prototype.translate;
    f.plugin.settings.model="mock";
    const settings={...DEFAULTS,model:"mock"};
    const a=client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve))),b=client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve)));
    const pending=f.outgoing.submit("101",[f.payload],f.original,f.editor);await new Promise(setImmediate);
    assert.equal(client.sendWaiters.length,1);f.editor.textContent="changed";f.outgoing.checkPending();
    const result=await pending;assert.equal(result.shouldClear,false);assert.equal(f.sent.length,0);assert.equal(calls,0);
    release.forEach(resolve=>resolve());await Promise.all([a,b]);assert.equal(client.active,0);
});

test("A22 load repairs malformed non-sensitive settings without overwriting service credentials or disk", () => {
    const saved={providerMode:"online",baseUrl:"https://provider.example/v1",model:"my-model",apiKey:"keep-key",timeoutSeconds:"bad",maxTokens:-1,contextTokens:0,targetLanguage:"",outgoingLanguage:[],customAreas:{"101":{name:"Keep",enabled:true,glossaryPath:"/my/terms.json"},bad:{}},autoTranslateAreas:[]};
    const host=settingsHost(saved);host.plugin.getSettingsPanel();
    assert.equal(host.plugin.settings.timeoutSeconds,DEFAULTS.timeoutSeconds);assert.equal(host.plugin.settings.maxTokens,DEFAULTS.maxTokens);
    assert.equal(host.plugin.settings.contextTokens,DEFAULTS.contextTokens);assert.equal(host.plugin.settings.baseUrl,saved.baseUrl);
    assert.equal(host.plugin.settings.apiKey,"keep-key");assert.equal(host.plugin.settings.model,"my-model");
    assert.equal(host.plugin.settings.areas["101"].glossaryPath,"/my/terms.json");assert.equal(host.plugin.settings.areas.bad,undefined);
    assert.equal(host.writes.length,0);assert.equal(saved.timeoutSeconds,"bad");assert.equal(host.plugin.settingsLoadWarning,true);assert.equal(host.plugin.settingsLoadError,null);
});

test("A22 invalid saved endpoints remain editable and report an error rather than resetting credentials", () => {
    const saved={providerMode:"online",baseUrl:"http://remote.example",apiKey:"keep",model:"custom"};const host=settingsHost(saved);host.plugin.getSettingsPanel();
    assert.equal(host.plugin.settings.baseUrl,saved.baseUrl);assert.equal(host.plugin.settings.apiKey,"keep");assert.ok(host.plugin.settingsLoadError);assert.equal(host.writes.length,0);
});

test("A22 per-scan snapshot reuse never masks later message edits", async () => {
    const chat=chatEnvironment(),node=chat.message("1","hello");chat.document.nodes=[node];chat.client.translate=async text=>text;
    await chat.drain();const entry=chat.auto.entries.get(node),snapshot=chat.auto.snapshot(node),original=chat.auto.snapshot;
    chat.auto.snapshot=()=>{throw Error("a supplied snapshot must be reused");};assert.equal(chat.auto.matches(entry,snapshot),true);
    chat.auto.snapshot=original;node.innerText="edited";assert.equal(chat.auto.matches(entry),false);
});


test("A22 reference matching preserves balanced URL parentheses and rejects changed destinations", () => {
    const validate=Plugin.testing.validateOutgoingReferences;
    assert.doesNotThrow(()=>validate("see https://example.com/wiki/Foo_(bar)", "参见 [页面](https://example.com/wiki/Foo_(bar))"));
    assert.throws(()=>validate("see https://example.com/wiki/Foo_(bar)", "see https://example.com/wiki/Foo_(bar"));
    assert.throws(()=>validate("see https://example.com/wiki/Foo_(bar)", "see https://evil.example/wiki/Foo_(bar)"));
});

test("A22 cancelled waiting sends cannot start network work or leak capacity", async () => {
    const client=new TranslationClient(),settings={...DEFAULTS,model:"mock"},release=[];let started=0;
    const a=client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve))),b=client.run(settings,undefined,()=>new Promise(resolve=>release.push(resolve)));
    const controller=new AbortController();
    const send=client.run(settings,controller.signal,async()=>{started++;return "done";},null,true);
    const rejected=assert.rejects(send,error=>error.name==="AbortError");
    release[0]();controller.abort();await a;await rejected;release[1]();await b;
    assert.equal(started,0);assert.equal(client.active,0);assert.equal(client.sendWaiters.length,0);
});

test("A22 per-scan visibility cache shares ancestor reads but refreshes on the next scan", () => {
    const rect={top:1,bottom:10,left:1,right:10},reads=new Map();
    const parent={parentElement:null,getBoundingClientRect:()=>rect,getAttribute:()=>null};
    const make=()=>({isConnected:true,parentElement:parent,getClientRects:()=>[rect],getBoundingClientRect:()=>rect,getAttribute:()=>null});
    const one=make(),two=make(),window={innerHeight:100,innerWidth:100,getComputedStyle:node=>{reads.set(node,(reads.get(node)||0)+1);return {overflowY:"auto",overflowX:"visible"};}},document={hidden:false};
    const cache=new Map();assert.equal(Plugin.testing.visible(one,document,window,cache),true);assert.equal(Plugin.testing.visible(two,document,window,cache),true);
    assert.equal(reads.get(parent),1);Plugin.testing.visible(one,document,window,new Map());assert.equal(reads.get(parent),2);
});

test("R23-1 uppercase mass-mention text cannot authorize lowercase notification tokens", () => {
    const validate=Plugin.testing.validateOutgoingReferences;
    for(const [source,target] of [["@EVERYONE","@everyone"],["@HERE","@here"],["@Everyone","@everyone"],["@Here","@here"]]) {
        assert.throws(()=>validate("hello "+source,"你好 "+target));
        assert.doesNotThrow(()=>validate("hello "+source,"你好 "+source));
    }
    assert.doesNotThrow(()=>validate("hello @everyone @here <@!123>","你好 @everyone @here <@123>"));
    assert.throws(()=>validate("hello @everyone @EVERYONE","你好 @everyone @everyone"));
});

test("R23-1 outgoing sends retain drafts when uppercase text becomes an active mass mention", async () => {
    for(const includeOriginal of [false,true]) for(const [source,translated] of [["hello @EVERYONE","你好 @everyone"],["hello @HERE","你好 @here"]]) {
        const f=outgoingFixture({source});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.client.translate=async()=>translated;
        const result=await f.outgoing.submit("101",[f.payload],f.original,f.editor);
        assert.equal(result.shouldClear,false);assert.equal(f.sent.length,0);assert.equal(f.payload.value,source);
    }
});

test("R23-2 stopping while settings are mounted retains resources until the last panel closes", () => {
    const plugin=new Plugin(),guard=()=>{};let removedListeners=0,removedStyles=0;
    plugin.active=true;plugin.settingsMounts=2;plugin.inputFocusGuard=guard;
    plugin.inputFocusTarget={removeEventListener(){removedListeners++;}};
    plugin.api={DOM:{removeStyle(){removedStyles++;}}};
    plugin.stop();assert.equal(plugin.active,false);assert.equal(plugin.inputFocusGuard,guard);
    assert.equal(removedListeners,0);assert.equal(removedStyles,0);
    plugin.settingsMounts=1;plugin.releaseSettingsResources();assert.equal(plugin.inputFocusGuard,guard);assert.equal(removedStyles,0);
    plugin.settingsMounts=0;plugin.releaseSettingsResources();assert.equal(plugin.inputFocusGuard,null);
    assert.equal(removedListeners,4);assert.equal(removedStyles,1);
});

test("filename references are not new link destinations after translation", () => {
    const {messageLinks,validateOutgoingReferences}=Plugin.testing;
    for(const filename of ["winhttp.dll","WINHTTP.DLL","d3d11.dll","Discord.exe","driver.sys","symbols.pdb","config.ini","settings.cfg","data.json","config.yaml","config.yml","config.toml","notes.txt"]) {
        const source="文件名改成"+filename,translated="Rename the file to "+filename;
        assert.equal(messageLinks(source).size,0,source);assert.equal(messageLinks(translated).size,0,translated);
        assert.doesNotThrow(()=>validateOutgoingReferences(source,translated),filename);
    }
});

test("rename winhttp.dll sends successfully in translated-only and bilingual modes", async () => {
    for(const includeOriginal of [false,true]) {
        const source='文件名改成winhttp.dll"',translated='Rename the file to winhttp.dll';
        const f=outgoingFixture({source});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.client.translate=async()=>translated;
        const result=await f.outgoing.submit("101",[f.payload],f.original,f.editor);
        assert.equal(result.shouldClear,true);assert.equal(f.sent.length,1);assert.equal(f.errors.length,0);
        assert.ok(f.sent[0][0].value.includes(translated));
        if(includeOriginal) assert.ok(f.sent[0][0].value.includes(source));
        else assert.equal(f.sent[0][0].value,translated);
    }
});

test("file-name exemption never authorizes explicit URLs or ambiguous domain suffixes", () => {
    const {validateOutgoingReferences:validate,messageLinks}=Plugin.testing;
    for(const target of ["https://winhttp.dll","http://winhttp.dll","https://evil.example/winhttp.dll","[download](https://evil.example/winhttp.dll)","winhttp.dll.evil.com","example.com","archive.zip","clip.mov","helper.app","run.sh","script.py","www.example.dll"]) {
        assert.throws(()=>validate("文件名改成winhttp.dll","Rename it to winhttp.dll "+target),target);
    }
    assert.equal(messageLinks("https://example.com/winhttp.dll").size,1);
    assert.doesNotThrow(()=>validate("下载 https://example.com/winhttp.dll","Download https://example.com/winhttp.dll"));
});

test("T22 dotted filenames share stable boundaries with or without adjacent Chinese", () => {
    const {messageLinks,validateOutgoingReferences:validate,hasOutgoingText}=Plugin.testing;
    for(const filename of ["debug.log","index.js","style.css","index.html","bundle.min.js.map","libfoo.so.1","file.customunknownextension","archive.zip","client.app"]) {
        for(const space of [""," "]) for(const [source,target] of [["文件名改成"+space+filename,"Rename the file to "+filename],[filename+space+"需要改名",filename+" needs renaming"]]) {
            assert.equal(hasOutgoingText(source),true,source);assert.doesNotThrow(()=>validate(source,target),source);
        }
    }
    for(const name of ["debug.log","index.js","style.css","index.html","file.customunknownextension"]) assert.equal(messageLinks("文件名改成"+name).size,0);
});

test("T22 reviewed filenames translate successfully in both send modes without adding a separator", async () => {
    for(const filename of ["debug.log","index.js","style.css","index.html"])for(const includeOriginal of [false,true]) {
        const source="文件名改成"+filename,translated="Rename the file to "+filename;
        const f=outgoingFixture({source});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.client.translate=async(...args)=>{f.requests.push(args);return translated;};
        const result=await f.outgoing.submit("101",[f.payload],f.original,f.editor);
        assert.equal(result.shouldClear,true);assert.equal(f.requests.length,1);assert.equal(f.requests[0][0],source);assert.equal(f.sent.length,1);assert.equal(f.errors.length,0);
    }
});

test("T22 standalone file names and URLs bypass outgoing context, terminology and generation", async () => {
    for(const source of ["winhttp.dll","debug.log","index.js","style.css","index.html","bundle.min.js.map","libfoo.so.1","file.customunknownextension","archive.zip","client.app",".env","https://example.com/path","www.example.com","example.com","C:\\mods\\winhttp.dll","./client.app","/tmp/client.app","`index.js`","<https://例子.中国/路径>"])for(const includeOriginal of [false,true]) {
        const f=outgoingFixture({source});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.outgoingContext=()=>{throw Error("pure references must not gather context");};f.plugin.getGlossary=()=>{throw Error("pure references must not load a glossary");};
        const result=await f.outgoing.submit("101",[f.payload,f.extra],f.original,f.editor);
        assert.equal(result.shouldClear,true,source);assert.equal(f.requests.length,0,source);assert.equal(f.sent.length,1,source);assert.equal(f.sent[0][0],f.payload);assert.equal(f.sent[0][0].value,source);
    }
});

test("T22 Chinese prose surrounding URLs remains translatable and does not change destinations", async () => {
    const {hasOutgoingText,validateOutgoingReferences:validate}=Plugin.testing;
    for(const [source,target] of [["https://example.com请看一下","https://example.com please take a look"],["请看https://example.com然后回复","Please check https://example.com and reply"],["example.com请看一下","example.com please take a look"],["请看www.example.com然后回复","Please check www.example.com and reply"],["请看<https://例子.中国/路径>然后回复","Please check <https://例子.中国/路径> and reply"]]) {
        assert.equal(hasOutgoingText(source),true,source);assert.doesNotThrow(()=>validate(source,target),source);
        const f=recordingClient([target]);assert.equal(await f.client.translate(source,f.settings),target);assert.equal(f.requests.length,1,source);assert.equal(f.requests[0].messages.at(-1).content,source);
    }
});

test("T22 positive host classification protects network syntax, public roots and Unicode hosts", () => {
    const {messageLinks,validateOutgoingReferences:validate}=Plugin.testing;
    for(const target of ["https://download.invalidtype/file.dll","www.example.invalidtype","host.invalidtype:8443","host.invalidtype/path","example.com","archive.zip","client.app","clip.mov","run.sh","script.py","127.0.0.1","例子.中国","xn--fsqu00a.xn--fiqs8s"]) {
        assert.equal(messageLinks(target).size,1,target);assert.throws(()=>validate("文件名改成debug.log","Rename the file to debug.log "+target),target);
    }
    assert.throws(()=>validate("文件名改成index.js","Rename index.js and visit https://evil.example/index.js"));
    assert.throws(()=>validate("文件名改成index.js","Rename index.js 请访问evil.com然后回复"));
    assert.doesNotThrow(()=>validate("请看https://example.com/index.js","Check https://example.com/index.js"));
});

test("T22 local paths are opaque data but neighboring prose still needs translation", () => {
    const {messageLinks,hasOutgoingText}=Plugin.testing;
    for(const source of ["C:\\mods\\client.app","./client.app","../config.json","/tmp/client.app"]) assert.equal(messageLinks(source).size,0,source);
    assert.equal(hasOutgoingText("C:\\mods\\client.app please rename it"),true);
    assert.equal(hasOutgoingText("https://example.com请改一下"),true);
    assert.equal(hasOutgoingText("index.js请改一下"),true);
});


test("T22 Unicode authority continuations cannot impersonate an approved ASCII URL", () => {
    const validate=Plugin.testing.validateOutgoingReferences;
    for(const target of ["https://example.com悪意.net","https://example.com中文.evil.example","www.example.com悪意.net"]) {
        assert.throws(()=>validate("请看https://example.com和www.example.com",target),target);
    }
    assert.doesNotThrow(()=>validate("请看https://example.com然后回复","Please check https://example.com and reply"));
});

test("T23 explicit Unicode path and query changes cannot pass as the same ASCII prefix", () => {
    const validate=Plugin.testing.validateOutgoingReferences;
    for(const [source,target] of [["https://example.com/caf","https://example.com/café"],["https://example.com/?q=caf","https://example.com/?q=café"],["https://example.com/путь","https://example.com/путя"],["https://example.com/路径","https://example.com/另一个路径"],["https://example.com/?q=中文","https://example.com/?q=英文"]]) {
        assert.throws(()=>validate("Please visit "+source,"请访问 "+target),target);
    }
});

test("T23 complete Unicode URLs retain their full path and accept percent-encoded equivalents", () => {
    const {validateOutgoingReferences:validate,messageLinks}=Plugin.testing;
    for(const raw of ["https://example.com/café","https://example.com/cafe\u0301","https://example.com/путь","https://example.com/路径","https://example.com/?q=café&next=中文","https://café.example/文件?值=é"]) {
        const canonical=new URL(raw).href;
        assert.equal(messageLinks(raw).size,1,raw);assert.ok(messageLinks(raw).has(canonical),raw);
        assert.doesNotThrow(()=>validate("Visit "+raw,"请访问 "+canonical),raw);
        assert.doesNotThrow(()=>validate("Visit "+raw,"请访问 "+canonical.replace(/%[0-9A-F]{2}/g,value=>value.toLowerCase())),raw);
    }
});

test("T23 Unicode-only URLs bypass generation but surrounding prose still translates", async () => {
    for(const raw of ["https://example.com/café","https://example.com/路径","https://example.com/?q=café&next=中文"]) {
        const f=recordingClient();assert.equal(await f.client.translate(raw,f.settings),raw);assert.equal(f.requests.length,0,raw);
        const mixed=recordingClient(["Please visit "+raw]);
        assert.equal(await mixed.client.translate("请访问 "+raw,mixed.settings),"Please visit "+raw);assert.equal(mixed.requests.length,1,raw);
    }
});

test("T23 sends retain the draft when a model appends a Unicode URL component", async () => {
    for(const includeOriginal of [false,true]) {
        const f=outgoingFixture({source:"Please visit https://example.com/caf"});f.plugin.settings.outgoingIncludeOriginal=includeOriginal;
        f.plugin.client.translate=async()=>"请访问 https://example.com/café";
        const result=await f.outgoing.submit("101",[f.payload],f.original,f.editor);
        assert.equal(result.shouldClear,false);assert.equal(f.sent.length,0);assert.equal(f.payload.value,"Please visit https://example.com/caf");
    }
});


test("T23 Unicode boundaries preserve apostrophes, reserved escapes and explicitly delimited Han targets", () => {
    const {messageLinks,validateOutgoingReferences:validate}=Plugin.testing;
    const apostrophe="https://example.com/O'Connor/café";
    assert.ok(messageLinks(apostrophe).has(new URL(apostrophe).href));
    assert.doesNotThrow(()=>validate("Visit "+apostrophe,"请访问 "+new URL(apostrophe).href));
    assert.throws(()=>validate("Visit https://example.com/a%2Fb","请访问 https://example.com/a/b"));
    assert.throws(()=>validate("Visit https://example.com/?q=中文","请访问 https://example.com/?q=中文变更"));
    const literal="https://example.com/caf然后回复";
    assert.ok(messageLinks("<"+literal+">").has(new URL(literal).href));
    assert.ok(messageLinks("[literal]("+literal+")").has(new URL(literal).href));
    assert.doesNotThrow(()=>validate("Visit <"+literal+">","请访问 <"+new URL(literal).href+">"));
});


test("automatic original visibility saves transactionally without regenerating or cancelling translations", async () => {
    const host = settingsHost(), panel = host.plugin.getSettingsPanel();
    const chat = chatEnvironment(), node = chat.message("1", "original message");
    chat.document.nodes = [node]; await chat.drain();
    host.plugin.autoTranslator = chat.auto;
    host.plugin.restartAutoTranslation = () => {throw Error("display changes must preserve translations");};
    host.plugin.outgoingTranslator = {cancel() {throw Error("display changes must not cancel sends");}, scan() {}};
    const entry = chat.auto.entries.get(node), result = entry.result, requests = chat.calls.length;
    assert.equal(DEFAULTS.autoTranslateShowOriginal, false);
    assert.equal(entry.sourceHidden, true);
    let tree = host.render(panel);
    const change = value => {
        find(tree, item => item.props?.name === "autoTranslateShowOriginal").props.onChange({target: {checked: value}});
        tree = host.render(panel);
    };
    const action = label => {
        find(tree, item => item.type === "button" && item.props.children[0] === label).props.onClick();
        tree = host.render(panel);
    };
    change(true);
    assert.equal(entry.sourceHidden, true, "unsaved edits do not affect live messages");
    action("取消");
    assert.equal(host.writes.length, 0);
    assert.equal(find(tree, item => item.props?.name === "autoTranslateShowOriginal").props.checked, false);
    change(true); action("保存并关闭"); await chat.drain();
    assert.equal(entry.sourceHidden, false);
    assert.equal(node.classList.contains("lt-original-hidden"), false);
    assert.ok(entry.output); assert.equal(entry.result, result); assert.equal(chat.calls.length, requests);
    const reopened = settingsHost(host.writes.at(-1).value);
    reopened.plugin.getSettingsPanel(); assert.equal(reopened.plugin.settings.autoTranslateShowOriginal, true);
    change(false); action("保存并关闭"); await chat.drain();
    assert.equal(entry.sourceHidden, true); assert.equal(chat.calls.length, requests);
    chat.auto.stop(); assert.equal(node.classList.contains("lt-original-hidden"), false);
});

test("original visibility only changes automatic areas and normalizes boolean values", async () => {
    assert.equal(validateSettings({...DEFAULTS, autoTranslateShowOriginal: "true"}).autoTranslateShowOriginal, false);
    assert.equal(validateSettings({...DEFAULTS, autoTranslateShowOriginal: true}).autoTranslateShowOriginal, true);
    const chat = chatEnvironment(), node = chat.message("1", "manual original");
    chat.auto.settings.autoTranslate = false;
    chat.document.nodes = [node]; chat.auto.toggle(node); await chat.drain();
    const entry = chat.auto.entries.get(node), requests = chat.calls.length;
    for (const value of [true, false]) {
        chat.auto.settings.autoTranslateShowOriginal = value; chat.auto.syncAutoTranslation(); await chat.drain();
        assert.equal(entry.sourceHidden, false); assert.ok(entry.output); assert.equal(chat.calls.length, requests);
    }
    chat.auto.stop();
});

test("deferred React commits compensate once, restore browser anchoring and yield to user scrolls", async () => {
    for (const interrupt of [true, false]) {
        const c = scrollingChat(), first = c.add(1);
        c.add(2);
        let committed = false, notify, disconnected = false;
        const container = {hasChildNodes: () => committed};
        c.auto.env.MutationObserver = class {
            constructor(fn) {notify = fn;}
            observe(node) {assert.equal(node, container);}
            disconnect() {disconnected = true;}
        };
        const attach = first.insertAdjacentElement;
        first.insertAdjacentElement = (where, node) => {
            attach(where, node);
            node.querySelector = () => container;
        };
        c.rows[0].extra = () => committed ? 50 : 0;
        c.auto.scan(); await new Promise(setImmediate); c.frame();
        assert.equal(c.scroller.style.overflowAnchor, "none");
        if (interrupt) c.scroll(350);
        committed = true;
        if (!disconnected) notify();
        assert.equal(disconnected, true);
        assert.equal(c.scroller.style.overflowAnchor, "auto");
        assert.equal(c.scroller.scrollTop, interrupt ? 350 : 450);
        c.auto.stop(); assert.equal(c.timers.size, 0);
    }
});

test("a recycled reading anchor or native compensation cannot cause a second scroll", async () => {
    for (const recycle of [true, false]) {
        const c = scrollingChat(), first = c.add(1);
        c.add(2);
        const attach = first.insertAdjacentElement;
        first.insertAdjacentElement = (where, node) => {
            attach(where, node);
            if (recycle) c.rows[1].id = "chat-messages-other-77";
            else c.scroller.scrollTop += 50;
        };
        c.auto.scan(); await new Promise(setImmediate); c.frame();
        assert.equal(c.writes(), recycle ? 0 : 1); c.auto.stop();
    }
});

test("requests send local speaker aliases and relative times, and shrink standalone contexts", async () => {
    const f = recordingClient(), channelId = "112233445566778899";
    const rows = ["first", "second", "last", "ok", "later", "end"].map((text, i) => ({
        id: "12345678901234567" + i, channelId, text, speaker: "99887766554433221" + (i % 2),
        sentAt: new Date(Date.UTC(2026, 1, 1, 1, i)).toISOString()
    }));
    const make = reply => ({...Plugin.testing.referenceContext(rows[3], rows, reply), detectLanguage: true});
    const extract = request => JSON.parse(request.messages.find(m => m.content.startsWith("REFERENCE DATA")).content.split("\n")[1]);
    await f.client.translate("ok", f.settings, undefined, make());
    const short = extract(f.requests[0]);
    assert.equal(short.target.speaker, "A"); assert.deepEqual(short.before, [["B", -60, "last"]]);
    assert.equal(short.after, undefined);
    await f.client.translate("What about her?", f.settings, undefined, make(rows[0]));
    const full = extract(f.requests[1]);
    assert.equal(full.before.length, 2); assert.equal(full.after.length, 2);
    assert.equal(full.reply.text, "first"); assert.equal(full.reply.speaker, full.after[0][0]);
    assert.equal(full.after[1][0], full.target.speaker); assert.equal(full.reply.seconds, -180);
    const payload = JSON.stringify(f.requests);
    for (const key of [channelId, rows[3].id, rows[3].speaker, "sentAt", "2026-02-01", "truncated"]) assert.ok(!payload.includes(key), key);
    assert.equal(payload.split("first").length - 1, 1);
    assert.ok(f.requests[0].messages[0].content.length < 650);
    await f.client.translate("Standalone statement.", f.settings, undefined, make());
    assert.equal(extract(f.requests[2]).before.length, 2);
    assert.equal(extract(f.requests[2]).after, undefined);
});

test("nearby terminology is rechecked against retained excerpts including aliases", async () => {
    const f = recordingClient();
    const glossary = {entries: [{en: "Iuno", zh: "尤诺"}, {en: "Sword", zh: "剑", aliases: ["blade"]}], priorities: ["nearby", "nearby"]};
    const context = {before: [{text: "a".repeat(200) + " Iuno " + "b".repeat(200) + " blade"}], glossary};
    await f.client.translate("ok", f.settings, undefined, context);
    const payload = JSON.stringify(f.requests[0]);
    assert.ok(!payload.includes("Iuno")); assert.ok(payload.includes("Sword"));
    assert.ok(payload.includes("blade"));
});

test("pure punctuation and code skip inference while code with captions and numbers remain eligible", async () => {
    const f = recordingClient();
    for (const value of ["...", "？！", "…", "`console.log(1)`", "```js\ncall()\n```"]) {
        assert.equal(await f.client.translate(value, f.settings), value);
        const out = outgoingFixture({source: value});
        await out.outgoing.submit("101",[out.payload, out.extra],out.original,out.editor);
        assert.equal(out.requests.length, 0); assert.equal(out.sent[0][0].value, value);
    }
    assert.equal(f.requests.length, 0);
    for (const value of ["123", "try `run()`", "`a` and `b`"]) await f.client.translate(value, f.settings);
    assert.equal(f.requests.length, 3);
});

test("automatic same-language skip preserves native text, manual translation and ambiguous inputs", async () => {
    const c = chatEnvironment(), node = c.message("1", "收到，谢谢！");
    c.document.nodes = [node]; await c.drain();
    assert.equal(c.calls.length, 0); assert.equal(c.auto.isShown(node), false);
    assert.equal(node.classList.contains("lt-original-hidden"), false);
    c.auto.toggle(node); await c.drain(); assert.deepEqual(c.calls, ["收到，谢谢！"]);
    for (const text of ["收到，谢谢 Iuno", "收到，謝謝！", "天空", "收到，ありがとう"]) {
        node.innerText = text; await c.drain(); assert.equal(c.calls.at(-1), text);
    }
    node.innerText = "收到，谢谢！";
    c.auto.getGlossary = async () => ({entries: [{en: "term", zh: "收到"}]});
    await c.drain(); assert.equal(c.calls.at(-1), node.innerText);
});

test("image captions are budgeted once, and longer English prose fits the default input budget", async () => {
    const f = recordingClient(), text = "The quick brown fox jumps over the lazy dog. ".repeat(90);
    await f.client.translate(text, f.settings, undefined, {detectLanguage: true});
    assert.equal(f.requests[0].messages.at(-1).content, text);
    const caption = "图".repeat(1000);
    f.client.imageTask = (_, settings, signal, messages) => messages;
    const messages = f.client.translateImage(imageFixture(), f.settings, null, {target: {text: caption}, areaTopic: {imageCaption: caption}});
    assert.equal(JSON.stringify(messages).split(caption).length, 2);
    assert.equal(messages.at(-1).content[1].type, "image_url");
});

function scrollingChat(gap = 600) {
    const chat = chatEnvironment(), {auto, document, message} = chat;
    const timers = new Map(), frames = new Map(), listeners = new Map();
    let seq = 0, position = 400, writes = 0;
    const rows = [];
    const bounds = (top, height) => ({top, bottom: top + height, left: 0, right: 400});
    const scroller = {
        isConnected: true, clientHeight: 400, style: {overflowAnchor: "auto"},
        get scrollHeight() {return 800 + gap + rows.reduce((sum, row) => sum + row.extra(), 0);},
        get scrollTop() {return position;}, set scrollTop(value) {writes++; position = value;},
        getBoundingClientRect: () => bounds(0, 400), getAttribute: () => null,
        contains(node) {return rows.some(row => row === node || row.node === node);},
        addEventListener(type, fn) {listeners.set(type, fn);},
        removeEventListener(type, fn) {if (listeners.get(type) === fn) listeners.delete(type);}
    };
    Object.assign(auto.env, {
        setTimeout(fn, delay) {timers.set(++seq, {fn, delay}); return seq;},
        clearTimeout(id) {timers.delete(id);},
        requestAnimationFrame(fn) {frames.set(++seq, fn); return seq;},
        cancelAnimationFrame(id) {frames.delete(id);},
        getComputedStyle(node) {return {overflowY: node === scroller ? "auto" : "visible", overflowX: "visible"};}
    });
    function add(id, text = "message " + id) {
        const node = message(String(id), text), row = node.closest('[id^="chat-messages-"]'), index = rows.length;
        Object.assign(row, {node, parentElement: scroller, isConnected: true, getAttribute: () => null,
            extra: () => row.output?.isConnected ? 50 : 0,
            getBoundingClientRect() {
                return bounds(400 - position + 80 * index + rows.slice(0, index).reduce((n, r) => n + r.extra(), 0), 80 + this.extra());
            }});
        node.parentElement = row;
        node.getBoundingClientRect = () => row.getBoundingClientRect();
        node.insertAdjacentElement = (_, output) => {
            row.output = output; output.parentElement = row; output.isConnected = true;
            output.getBoundingClientRect = node.getBoundingClientRect;
        };
        rows.push(row); document.nodes.push(node);
        return node;
    }
    const scroll = top => {position = top; listeners.get("scroll")?.();};
    const frame = () => {for (const [id, fn] of [...frames]) {frames.delete(id); fn();}};
    const settle = () => {for (const [id, task] of [...timers]) {timers.delete(id); task.fn();}};
    return {...chat, rows, add, scroller, frame, frames, scroll, settle, timers, listeners, writes: () => writes};
}

test("history batches cached translations around the same reading row in both display modes", () => {
    for (const showOriginal of [true, false]) {
        const c = scrollingChat();
        c.auto.settings.autoTranslateShowOriginal = showOriginal;
        for (const id of [1, 2, 3]) {
            const node = c.add(id);
            c.auto.remember({...c.auto.snapshot(node), state: "done", result: "cached " + id});
        }
        const before = c.rows[1].getBoundingClientRect().top;
        c.auto.scan(); c.auto.scan();
        assert.equal(c.frames.size, 1); assert.equal(c.writes(), 0);
        c.frame();
        assert.equal(c.writes(), 1); assert.equal(c.rows[1].getBoundingClientRect().top, before);
        assert.equal(c.calls.length, 0);
        assert.ok(c.rows.every(row => row.output.isConnected));
        c.scroll(c.scroller.scrollTop); // Browser scroll event from the compensation itself.
        assert.equal(c.timers.size, 0);
        c.auto.stop(); assert.equal(c.listeners.size, 0);
    }
});

test("history waits for 350 ms of quiet, caches in-flight results and drops stale frame writes", async () => {
    const c = scrollingChat(), first = c.add(1);
    c.auto.scan(); await new Promise(setImmediate);
    c.scroll(410); c.scroll(420); c.add(2);
    c.frame(); c.auto.scan(); await new Promise(setImmediate);
    assert.equal(c.auto.entries.get(first).state, "done");
    assert.equal(c.rows[0].output, undefined); assert.deepEqual(c.calls, ["message 1"]);
    assert.equal(c.timers.size, 1); assert.equal([...c.timers.values()][0].delay, 350);
    c.settle(); await new Promise(setImmediate);
    assert.deepEqual(c.calls, ["message 1", "message 2"]);
    first.innerText = "edited"; c.frame();
    assert.equal(c.rows[0].output, undefined); assert.ok(c.rows[1].output.isConnected);
    c.scroll(430); c.auto.stop();
    assert.equal(c.timers.size, 0); assert.equal(c.frames.size, 0);
});

test("scrolling during glossary lookup defers automatic work; manual requests still run", async () => {
    const c = scrollingChat(), node = c.add(1);
    c.auto.scan(); c.scroll(410); await new Promise(setImmediate);
    assert.equal(c.calls.length, 0);
    c.auto.toggle(node); await new Promise(setImmediate); c.frame();
    assert.deepEqual(c.calls, ["message 1"]); assert.ok(c.rows[0].output.isConnected);
    assert.equal(c.writes(), 0); c.auto.stop();
});

test("live chat follows only a pinned bottom and resumes immediately when returning from history", async () => {
    for (const gap of [0, 40]) {
        const c = scrollingChat(gap);
        c.add(1); c.auto.scan(); await new Promise(setImmediate); c.frame();
        assert.equal(c.writes(), gap === 0 ? 1 : 0);
        if (!gap) assert.equal(c.scroller.scrollTop, c.scroller.scrollHeight - c.scroller.clientHeight);
        c.scroll(190); assert.equal(c.timers.size, 1);
        c.scroll(c.scroller.scrollHeight - 500); assert.equal(c.timers.size, 1);
        c.add(2); c.scroll(c.scroller.scrollHeight - 400);
        await new Promise(setImmediate); c.frame();
        assert.equal(c.timers.size, 0); assert.deepEqual(c.calls, ["message 1", "message 2"]);
        assert.equal(c.scroller.scrollTop, c.scroller.scrollHeight - c.scroller.clientHeight);
        c.auto.stop();
    }
});

test("a result arriving during scroll is retained offscreen until its row is visible again", async () => {
    const c = scrollingChat(), node = c.add(1);
    let resolve;
    c.client.translate = text => new Promise(done => {c.calls.push(text); resolve = done;});
    c.auto.scan(); await new Promise(setImmediate);
    c.scroll(120); resolve("translated"); await new Promise(setImmediate);
    assert.equal(c.frames.size, 0); assert.equal(c.auto.entries.get(node).state, "done");
    c.scroll(600); c.settle(); c.frame(); assert.equal(c.rows[0].output, undefined);
    c.scroll(400); c.auto.scan(); c.settle(); c.frame();
    assert.ok(c.rows[0].output.isConnected); assert.equal(c.calls.length, 1);
    c.auto.stop();
});

test("v0.11 merges both legacy maps once, including disabled, custom-only and automatic-only records", () => {
    const legacy = {
        model: "fixture", apiKey: "fixture-key", providerProfiles: {online: {model: "second"}},
        autoTranslateAreas: {"101": {name: "same", enabled: true}, "102": {name: "same", enabled: false}},
        customAreas: {"101": {name: "same", enabled: false, glossaryPath: "/disabled.json"},
            "103": {name: "other", enabled: true, glossaryPath: "/other.json"}}
    };
    const original = structuredClone(legacy);
    const host = settingsHost(legacy), plugin = host.plugin;
    const tree = host.render(plugin.getSettingsPanel());
    assert.equal(host.writes.length, 0);
    assert.deepEqual(legacy, original);
    assert.deepEqual(Object.keys(plugin.settings.areas), ["101", "102", "103"]);
    for (const id of ["101", "102", "103"]) assert.ok(find(tree, node => node.props?.name === "glossary-" + id));
    assert.equal(plugin.settings.areas["101"].glossaryEnabled, false);
    assert.equal(plugin.settings.areas["102"].glossaryEnabled, null);
    assert.equal(plugin.isAreaAutoEnabled("103"), false);
    plugin.setAutoTranslation(false, "101");
    const saved = host.writes.at(-1).value;
    assert.equal(saved.areas["101"].glossaryPath, "/disabled.json");
    assert.equal(saved.areas["103"].glossaryPath, "/other.json");
    assert.equal(saved.providerProfiles.online.model, "second");
    assert.equal(saved.apiKey, legacy.apiKey);
    assert.equal("customAreas" in saved || "autoTranslateAreas" in saved, false);
    const reopened = settingsHost(saved);
    reopened.plugin.getSettingsPanel();
    assert.equal(reopened.writes.length, 0);
    assert.deepEqual(structuredClone(reopened.plugin.settings), structuredClone(saved));
});

test("v0.11 editing auto before first save does not replace a concurrent glossary shortcut for the same ID", () => {
    const host = settingsHost(), plugin = host.plugin;
    plugin.currentChannelId = () => "109";
    const panel = plugin.getSettingsPanel();
    const tree = host.render(panel);
    find(tree, node => node.props?.name === "autoTranslateCurrentArea").props.onInput({currentTarget: {checked: true}});
    plugin.setCustomArea({id: "109", name: "Silver Palace"});
    find(host.render(panel), node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(plugin.isAreaAutoEnabled("109"), true);
    assert.equal(plugin.areaBinding("109").name, "Silver Palace");
    assert.equal(path.basename(plugin.areaBinding("109").glossaryPath), "silver-palace.json");
});

test("v0.11 thread auto, inherited glossary, explicit disable, reset and removal are independent", () => {
    const host = settingsHost({customAreas: {"100": {name: "parent", enabled: true, glossaryPath: "/parent.json"}}});
    const plugin = host.plugin;
    plugin.channelStore = {getChannel: id => id === "101" ? {parent_id: "100"} : {}};
    const panel = plugin.getSettingsPanel();
    plugin.setAutoTranslation(true, "101");
    assert.equal(plugin.areaBinding("101").id, "100");
    const render = () => host.render(panel);
    const button = label => find(render(), node => node.type === "button" && node.props.children[0] === label).props.onClick();
    const field = name => find(render(), node => node.props?.name === name).props;
    assert.equal(field("glossary-101").value, "/parent.json");
    field("glossaryEnabled-101").onChange({target: {checked: false}});
    button("保存并关闭");
    assert.equal(plugin.areaBinding("101"), null);
    assert.equal(plugin.isAreaAutoEnabled("101"), true);
    button("恢复继承");
    button("保存并关闭");
    assert.equal(plugin.areaBinding("101").id, "100");
    assert.equal(plugin.isAreaAutoEnabled("101"), true);
    const row = find(render(), node => node.props?.["data-lt-area-id"] === "101");
    find(row, node => node.type === "button" && node.props.children[0] === "移除版区配置").props.onClick();
    button("保存并关闭");
    assert.equal(plugin.settings.areas["101"], undefined);
    assert.equal(plugin.isAreaAutoEnabled("101"), false);
    assert.equal(plugin.areaBinding("101").id, "100");
});

test("v0.11 failed area persistence cannot activate the queue, update badges or notify other editors", () => {
    const host = settingsHost(), plugin = host.plugin;
    plugin.getSettingsPanel();
    let effects = 0;
    plugin.settingsStore.subscribe(() => effects++);
    plugin.autoTranslator = {syncAutoTranslation: () => effects++};
    plugin.scanAreaTags = () => effects++;
    plugin.api.Data.save = () => {throw Error("write failed");};
    assert.throws(() => plugin.setAutoTranslation(true, "101"), /write failed/);
    assert.equal(effects, 0);
    assert.equal(plugin.isAreaAutoEnabled("101"), false);
});

test("v0.11 glossary changes cancel only affected sends and images and leave overrides intact", () => {
    const host = settingsHost({customAreas: {
        "100": {enabled: true, glossaryPath: "/parent.json"},
        "102": {enabled: true, glossaryPath: "/own.json"}
    }});
    const plugin = host.plugin;
    plugin.getSettingsPanel();
    plugin.channelStore = {getChannel: id => ["101", "102"].includes(id) ? {parent_id: "100"} : {}};
    const outgoing = plugin.outgoingTranslator = new Plugin.testing.OutgoingTranslator(plugin, {});
    outgoing.scan = () => {};
    const images = plugin.imageTranslator = new Plugin.testing.ImageTranslator(plugin, {});
    for (const id of ["100", "101", "102", "200"]) {
        outgoing.pending.set(id, {controller: new AbortController()});
        images.entries.set(id, {channelId: id, controller: new AbortController()});
    }
    plugin.setAutoTranslation(true, "101");
    assert.equal(images.entries.size, 4);
    assert.equal([...outgoing.pending.values()].some(job => job.controller.signal.aborted), false);
    plugin.setCustomArea({id: "100", name: "Parent"});
    for (const [id, job] of outgoing.pending) {
        assert.equal(job.controller.signal.aborted, ["100", "101"].includes(id));
        assert.equal(images.entries.has(id), ["102", "200"].includes(id));
    }
});

test("v0.11 malformed area records are isolated without rewriting a valid neighbor", () => {
    const host = settingsHost({areas: {"222": {name: "Keep", autoTranslate: true}, "bad": {}, "333": []}});
    host.plugin.getSettingsPanel();
    assert.equal(host.plugin.settingsLoadWarning, true);
    assert.deepEqual(Object.keys(host.plugin.settings.areas), ["222"]);
    assert.equal(host.plugin.isAreaAutoEnabled("222"), true);
    assert.equal(host.writes.length, 0);
    assert.throws(() => validateSettings({...DEFAULTS, areas: {"333": []}}));
});

test("v0.11.1 blocks foreign references before lookup, glossary selection and transport", async () => {
    const plugin = new Plugin(), calls = [];
    const secret = {id: "13", channel_id: "202", content: "private Verina", author: {id: "private ID"}};
    let target = {id: "12", channel_id: "101", content: "who?", messageReference: {messageId: "13", channelId: "202"}};
    plugin.readMessage = (channel, id) => {
        calls.push([channel, id]);
        return id === "12" ? target : secret;
    };
    const reply = plugin.readReply("101", "12");
    assert.equal(reply.missing, true);
    assert.deepEqual(calls, [["101", "12"]]);
    target = {...target, messageReference: {message_id: "13"}, referenced_message: {message: secret}};
    assert.equal(plugin.readReply("101", "12").missing, true);
    assert.equal(calls.length, 2);
    delete target.referenced_message;
    assert.equal(plugin.readReply("101", "12").missing, true, "foreign store response is rejected");
    assert.equal(calls.some(([channel]) => channel === "202"), false);

    const context = Plugin.testing.referenceContext({id: "12", channelId: "101"}, [target, secret],
        {id: "13", channelId: "202", text: secret.content, speaker: "private ID"});
    assert.equal(context.reply.missing, true);
    const glossary = await plugin.glossaryStore.select(path.join(__dirname, "glossaries", "wuthering-waves.json"), "hello", context);
    assert.equal(glossary.entries.length, 0);
    const f = recordingClient();
    await f.client.translate("who?", f.settings, undefined, {...context, glossary});
    assert.doesNotMatch(JSON.stringify(f.requests), /Verina|private ID/);
});

test("v0.11.1 pending foreign replies cannot supply outgoing context or trigger a foreign read", () => {
    const Local = load({Webpack: {getStore: name => name === "PendingReplyStore" ? {
        getPendingReply: () => ({message: {id: "77", channelId: "202", content: "foreign"}})
    } : null}});
    const plugin = new Local();
    plugin.readMessage = () => assert.fail("must not read a foreign reply");
    const context = plugin.outgoingContext("101");
    assert.equal(context.reply.missing, true);
    assert.equal(context.reply.text, undefined);
});

test("v0.11.1 nearby windows use message time in both directions and keep explicit same-channel quotes", () => {
    const base = Date.UTC(2023, 1, 1);
    const make = (id, minutes) => ({id, text: id, channelId: "101", sentAt: new Date(base + minutes * 60000).toISOString()});
    const target = make("target", 0), quote = make("explicit", -10 * 1440);
    const records = [quote, make("stale", -31), make("edge", -30), target, make("recent", 3), make("future", 31)];
    const incoming = Plugin.testing.referenceContext(target, records, quote);
    assert.deepEqual(Array.from(incoming.before, r => r.text), ["edge"]);
    assert.deepEqual(Array.from(incoming.after, r => r.text), ["recent"]);
    assert.equal(incoming.reply.text, "explicit");
    const draft = Plugin.testing.referenceContext({channelId: "101", sentAt: target.sentAt},
        records.slice(0, 3), quote, true);
    assert.deepEqual(Array.from(draft.before, r => r.text), ["edge"]);
    assert.equal(draft.reply.text, "explicit");
    assert.equal(draft.after.length, 0);
});

test("v0.11.1 first glossary activation suggests a game file on migrated auto-only rows in both entry points", async () => {
    for (const [name, file] of [["鸣潮", "wuthering-waves.json"], ["终末地", "arknights-endfield.json"], ["白银之城", "silver-palace.json"]]) {
        for (const menu of [false, true]) {
            const host = settingsHost({autoTranslateAreas: {"101": {name, enabled: true}}});
            const plugin = host.plugin, panel = plugin.getSettingsPanel();
            if (menu) plugin.setCustomArea({id: "101", name});
            else {
                find(host.render(panel), node => node.props?.name === "glossaryEnabled-101").props.onChange({target: {checked: true}});
                assert.equal(host.writes.length, 0);
                find(host.render(panel), node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
            }
            assert.equal(path.basename(plugin.areaBinding("101").glossaryPath), file);
            assert.equal(plugin.isAreaAutoEnabled("101"), true);
            if (name === "鸣潮" && menu) {
                const glossary = await plugin.getGlossary("101", "Verina", {});
                const f = recordingClient();
                await f.client.translate("Verina", f.settings, undefined, {glossary});
                assert.match(JSON.stringify(f.requests), /维里奈/);
            }
        }
    }
});

test("v0.11.1 clearing an inactive suggested path survives save and first activation", () => {
    const host = settingsHost({areas: {
        "101": {name: "Wuthering Waves", autoTranslate: true, glossaryEnabled: null, glossaryPath: "/wuthering-waves.json"}
    }});
    const panel = host.plugin.getSettingsPanel();
    find(host.render(panel), node => node.props?.name === "glossary-101").props.onInput({currentTarget: {value: ""}});
    find(host.render(panel), node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
    const next = settingsHost(host.writes.at(-1).value).plugin;
    next.getSettingsPanel();
    next.setCustomArea({id: "101", name: "Wuthering Waves"});
    assert.equal(next.areaBinding("101").glossaryPath, "");
    assert.equal(next.isAreaAutoEnabled("101"), true);
});

test("v0.11.1 off/on restores inherited path after reload while preserving dormant and explicit local paths", () => {
    const channels = {getChannel: id => id === "101" ? {parent_id: "100"} : {}};
    const host = settingsHost({areas: {
        "100": {name: "Forum", glossaryEnabled: true, glossaryPath: "/forum.json"},
        "101": {name: "Wuthering Waves", autoTranslate: true, glossaryEnabled: null, glossaryPath: "/dormant.json"},
        "102": {name: "Wuthering Waves", glossaryEnabled: false, glossaryPath: "/custom.json"},
        "103": {name: "Wuthering Waves", glossaryEnabled: false, glossaryPath: ""}
    }});
    const p = host.plugin;
    p.getSettingsPanel(); p.channelStore = channels;
    p.setCustomArea({id: "101"});
    assert.equal(p.areaBinding("101"), null);
    const next = settingsHost(host.writes.at(-1).value).plugin;
    next.getSettingsPanel(); next.channelStore = channels;
    next.setCustomArea({id: "101"});
    assert.equal(next.areaBinding("101").glossaryPath, "/forum.json");
    assert.equal(next.settings.areas["101"].glossaryPath, "/dormant.json");
    assert.equal(next.isAreaAutoEnabled("101"), true);
    next.setCustomArea({id: "102"});
    assert.equal(next.areaBinding("102").glossaryPath, "/custom.json");
    next.setCustomArea({id: "103"});
    assert.equal(next.settings.areas["103"].glossaryPath, "");
});

test("v0.11.1 invalid provider permits only a scoped off switch and preserves the unrepaired file", () => {
    for (const legacy of [true, false]) {
        const key = legacy ? "autoTranslateAreas" : "areas", flag = legacy ? "enabled" : "autoTranslate";
        const stored = {providerMode: "online", baseUrl: "http://example.invalid", apiKey: "fixture", timeoutSeconds: "bad",
            [key]: {"101": {name: "Alpha", [flag]: true}, "202": {name: "Beta", [flag]: true}, broken: []}};
        const host = settingsHost(stored), plugin = host.plugin;
        const panel = plugin.getSettingsPanel();
        assert.ok(plugin.settingsLoadError);
        assert.equal(host.writes.length, 0);
        plugin.active = true;
        plugin.autoAreaMenuItem("101", "Renamed").action();
        assert.equal(plugin.isAreaAutoEnabled("101"), false);
        assert.equal(plugin.isAreaAutoEnabled("202"), true);
        const expected = structuredClone(stored);
        expected[key]["101"][flag] = false;
        assert.deepEqual(structuredClone(host.writes.at(-1).value), expected);
        assert.ok(plugin.settingsLoadError);
        assert.ok(plugin.settingsLoadWarning);
        const toggle = find(host.render(panel), node => node.props?.name === "autoTranslate-202");
        toggle.props.onChange({target: {checked: false}});
        find(host.render(panel), node => node.type === "button" && node.props.children[0] === "保存并关闭").props.onClick();
        expected[key]["202"][flag] = false;
        assert.deepEqual(structuredClone(host.writes.at(-1).value), expected);
        let error;
        plugin.api.UI.showToast = (_, options) => {error = options.type;};
        plugin.autoAreaMenuItem("101").action();
        assert.equal(error, "error");
        assert.equal(plugin.isAreaAutoEnabled("101"), false);
        assert.equal(host.writes.length, 2);
    }
});

test("v0.11.1 incoming language changes and explicit resets leave in-flight outgoing work intact", async () => {
    for (const action of ["same", "new", "panel", "reset"]) {
        const f = outgoingFixture();
        f.plugin.api.Data = {save() {}};
        f.plugin.outgoingTranslator = f.outgoing;
        f.plugin.restartAutoTranslation = () => {};
        let finish, signal;
        f.plugin.client.translate = (text, settings, s) => new Promise(resolve => {finish = resolve; signal = s;});
        const pending = f.outgoing.submit("101", [f.payload], f.original, f.editor);
        await new Promise(setImmediate);
        if (action === "panel") f.plugin.saveSettings({...f.plugin.settings, targetLanguage: "日本語"});
        else if (action === "reset") f.plugin.saveSettings(f.plugin.settings, {resetTargets: true});
        else f.plugin.setAutomaticTargetLanguage(action === "new" ? "日本語" : DEFAULTS.targetLanguage, "202");
        assert.equal(signal.aborted, false, action);
        finish("I want the signature weapon");
        assert.equal((await pending).shouldClear, true, action);
        assert.equal(f.sent.length, 1);
    }
});

test("v0.11.1 reselecting incoming language can enable one area without clearing caches or rebuilding", () => {
    const host = settingsHost(), plugin = host.plugin, panel = plugin.getSettingsPanel();
    plugin.active = true;
    plugin.client.cache.set("kept", {});
    let sync = 0;
    plugin.autoTranslator = {syncAutoTranslation: () => sync++};
    plugin.restartAutoTranslation = () => assert.fail("unexpected queue restart");
    plugin.imageTranslator = {clear: () => assert.fail("unexpected image reset")};
    plugin.setAutomaticTargetLanguage(plugin.settings.targetLanguage, "101");
    assert.equal(plugin.isAreaAutoEnabled("101"), true);
    assert.equal(sync, 1);
    plugin.setAutomaticTargetLanguage(plugin.settings.targetLanguage, "101");
    assert.equal(sync, 1);
    assert.equal(host.writes.length, 1);
    const language = value => find(host.render(panel), n => n.props?.name === "targetLanguage").props.onChange({target: {value}});
    language("日本語"); language(DEFAULTS.targetLanguage);
    find(host.render(panel), n => n.type === "button" && n.props.children[0] === "保存并关闭").props.onClick();
    assert.equal(host.writes.length, 2);
    assert.ok(plugin.client.cache.has("kept"));
});

test("v0.11.1 common words cannot trigger character guesses but explicit aliases still work", async t => {
    const store = new GlossaryStore();
    for (const file of ["wuthering-waves", "arknights-endfield", "silver-palace"]) {
        const glossary = await store.select(path.join(__dirname, "glossaries", file + ".json"), "Can and man now time end war");
        assert.equal(glossary.entries.some(term => term.possibleMatch), false, file);
    }
    const fixture = glossaryFixture(t, [{en: "Cantarella", zh: "坎特蕾拉", category: "character", aliases: ["Can"]}]);
    const matched = await store.select(fixture.file, "Can");
    assert.equal(matched.entries[0].zh, "坎特蕾拉");
    assert.equal(matched.priorities[0], "direct");
});

test("v0.11.1 tentative names keep the short statement window and economy skips unrelated glossary payloads", async () => {
    const store = new GlossaryStore();
    const context = {before: ["oldest", "recent", "Verina"].map(text => ({text})), after: [{text: "later"}]};
    const fixtures = [["wuthering-waves", "I can help tomorrow.", false], ["arknights-endfield", "Pog looks strong today.", true]];
    for (const [file, text, possible] of fixtures) {
        const glossary = await store.select(path.join(__dirname, "glossaries", file + ".json"), text, context);
        const f = recordingClient();
        await f.client.translate(text, {...f.settings, glossaryEconomy: true}, null, {...context, glossary});
        assert.equal(f.requests.length, 1);
        const messages = f.requests[0].messages;
        const reference = JSON.parse(messages.find(m => m.content.startsWith("REFERENCE DATA")).content.split("\n")[1]);
        assert.deepEqual(reference.before.map(r => r[2]), ["recent", "Verina"]);
        assert.equal(reference.after, undefined);
        assert.equal(messages.some(m => m.content.includes("possibleMatch")), possible);
        if (!possible) assert.equal(messages.some(m => m.content.startsWith("LOCAL TERMINOLOGY")), false);
    }
});

test("v0.11.1 nearby-only matches never force inference for clearly native text", async () => {
    const c = chatEnvironment();
    c.auto.settings.glossaryEconomy = true;
    c.auto.getGlossary = async () => ({entries: [{en: "Verina", zh: "维里奈"}], priorities: ["nearby"]});
    const node = c.message("1", "谢谢");
    c.document.nodes = [node];
    await c.drain();
    assert.equal(c.auto.entries.get(node).state, "native");
    assert.equal(c.calls.length, 0);
    c.auto.toggle(node); await c.drain();
    assert.deepEqual(c.calls, ["谢谢"]);
    c.auto.getGlossary = async () => ({entries: [{en: "Verina", zh: "维里奈"}], priorities: ["direct"]});
    c.document.nodes = [c.message("2", "谢谢维里奈")]; await c.drain();
    assert.deepEqual(c.calls, ["谢谢", "谢谢维里奈"]);
});

test("v0.11.2 resolves consistent quote identities and rejects conflicting metadata before lookup", async () => {
    const p = new Plugin(), reads = [];
    const original = {id: "31", content: "private Verina"};
    let target = {id: "50", channel_id: "101"}, stored;
    p.readMessage = (channelId, id) => {
        assert.equal(channelId, "101");
        if (id === "50") return target;
        reads.push(id);
        return stored;
    };
    for (const input of [
        {messageReference: {messageId: "31"}, message_reference: {message_id: "31", channel_id: "202"}, referencedMessage: original},
        {messageReference: {messageId: "31", message_id: "32"}, referenced_message: original},
        {messageReference: {messageId: "31", channelId: "101"}, referencedMessage: {...original, id: "32"}},
        {referencedMessage: {message: original}, referenced_message: {message: {...original, channel_id: "202"}}},
        {referencedMessage: {channel: {id: "202"}, message: original}}
    ]) {
        target = {id: "50", channel_id: "101", ...input};
        const reply = p.readReply("101", "50");
        assert.equal(reply.missing, true);
        assert.equal(reply.text, undefined);
    }
    assert.deepEqual(reads, []);
    target = {id: "50", channel_id: "101", messageReference: {messageId: "31"}, referencedMessage: original};
    const unverified = p.readReply("101", "50");
    assert.equal(unverified.missing, true);
    const context = Plugin.testing.referenceContext(target, [target, original], unverified);
    const file = path.join(__dirname, "glossaries", "wuthering-waves.json");
    const glossary = await p.glossaryStore.select(file, "yes", context);
    assert.equal(glossary.entries.length, 0);
    const f = recordingClient();
    await f.client.translate("yes", f.settings, undefined, {...context, glossary});
    assert.doesNotMatch(JSON.stringify(f.requests), /private|Verina/);
    stored = {id: "31", content: "stored original", channelId: "101"};
    assert.equal(p.readReply("101", "50").text, stored.content);
    stored = null;
    target.message_reference = {channel_id: "101", message_id: "31"};
    assert.equal(p.readReply("101", "50").text, original.content);
});

test("v0.11.2 a conflicting stored quote blocks inline fallback, a store miss permits a verified preview", () => {
    const target = {id: "50", channel_id: "101", messageReference: {channelId: "101", messageId: "31"},
        referencedMessage: {id: "31", content: "inline"}};
    let record;
    const Local = load({Webpack: {getStore: () => ({getMessage: (_, id) => id === "50" ? target : record})}});
    const p = new Local();
    for (record of [{id: "31", channel: {id: "202"}}, {id: "31", channel_id: "202"}, {id: "32", channel_id: "101"}]) {
        assert.equal(p.readReply("101", "50").missing, true);
    }
    record = null;
    assert.equal(p.readReply("101", "50").text, "inline");
});

test("v0.11.2 a pending quote validates the envelope, inner message and both reply metadata formats", () => {
    const message = {id: "31", content: "foreign text"};
    let pending, reads = 0;
    const Local = load({Webpack: {getStore: name => ({
        PendingReplyStore: {getPendingReply: () => pending},
        MessageStore: {getMessage: () => {reads++; return null;}}
    })[name]}});
    const plugin = new Local();
    for (pending of [
        {channelId: "202", message},
        {channel_id: "101", message: {...message, channelId: "202"}},
        {channel_id: "101", message, messageReference: {messageId: "34"}},
        {channel_id: "101", message, message_reference: {channel_id: "202"}}
    ]) {
        const context = plugin.outgoingContext("101");
        assert.equal(context.reply.missing, true);
        assert.equal(context.reply.text, undefined);
    }
    assert.equal(reads, 0);
    pending = {channelId: "101", message: {...message, content: "valid", messageReference: {messageId: "1", channelId: "202"}}};
    assert.equal(plugin.outgoingContext("101").reply.text, "valid", "do not follow a quote's own parent");
});

test("v0.11.2 missing replies keep their marker without expanding a short answer or enabling nearby terms", async () => {
    const rows = ["old", "older", "Verina", "yes", "later", "last"].map((text, id) =>
        ({id: String(id), text, channelId: "101", sentAt: new Date(1700000000000 + 1000 * id).toISOString()}));
    for (const reply of [{id: "42", missing: true}, {id: "42", channelId: "202", text: "private"}, {id: "42", text: "unverified"}]) {
        const context = Plugin.testing.referenceContext(rows[3], rows, reply);
        context.glossary = {entries: [{en: "Verina", zh: "维里奈"}], priorities: ["nearby"]};
        const f = recordingClient();
        await f.client.translate("yes", {...f.settings, glossaryEconomy: true}, undefined, context);
        const messages = f.requests[0].messages;
        const data = JSON.parse(messages.find(m => m.content.startsWith("REFERENCE DATA")).content.split("\n")[1]);
        assert.equal(data.reply.missing, true);
        assert.equal(data.reply.text, undefined);
        assert.equal(data.before.length, 1);
        assert.equal(data.after, undefined);
        assert.equal(messages.some(m => m.content.includes("LOCAL TERMINOLOGY")), false);
        await f.client.translate("What about her?", f.settings, undefined, context);
        const full = JSON.parse(f.requests[1].messages[1].content.split("\n")[1]);
        assert.equal(full.before.length, 3);
        assert.equal(full.after.length, 2);
    }
});

test("v0.11.2 outgoing cache survives incoming changes and explicit resets, still respects context and provider", async () => {
    const f = outgoingFixture(), rec = recordingClient(["I want the signature weapon"]);
    f.plugin.api.Data = {save() {}};
    f.plugin.client = rec.client;
    f.plugin.settings.model = "test-model";
    const send = () => f.outgoing.submit("101", [f.payload], f.original, f.editor);
    await send();
    assert.equal(rec.requests.length, 1);
    await rec.client.translate("incoming", rec.settings);
    assert.equal(rec.client.cache.size, 2);
    f.plugin.setAutomaticTargetLanguage("日本語", "101");
    assert.equal(rec.client.cache.size, 1);
    await send();
    f.plugin.saveSettings({...f.plugin.settings, targetLanguage: "简体中文"});
    await send();
    f.plugin.saveSettings(f.plugin.settings, {resetTargets: true});
    await send();
    assert.equal(f.sent.length, 4);
    assert.equal(rec.requests.length, 2);
    assert.equal(rec.client.stats.cacheHits, 3);
    f.plugin.outgoingContext = () => ({reply: {text: "another reply", id: "43"}});
    f.plugin.getGlossary = async () => null;
    await send();
    assert.equal(rec.requests.length, 3);
    f.plugin.saveSettings({...f.plugin.settings, model: "changed-model"});
    assert.equal(rec.client.cache.size, 0);
    await send();
    assert.equal(rec.requests.length, 4);
    assert.equal(rec.requests[3].model, "changed-model");
});

test("v0.11.2 unavailable recommended glossary warns once, continues translating and recovers after install", async t => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "yat-recommended-"));
    const dir = path.join(folder, "YetAnotherTranslator-glossaries");
    fs.mkdirSync(dir);
    const file = path.join(dir, "wuthering-waves.json");
    t.after(() => {if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(dir); fs.rmdirSync(folder);});
    const Local = load({Plugins: {folder}});
    const plugin = new Local(), notices = [];
    plugin.active = true;
    plugin.api = {
        Data: {load: () => ({autoTranslateAreas: {"101": {name: "鸣潮", enabled: true}}}), save() {}},
        UI: {showToast: (message, options) => notices.push(options.type)}
    };
    plugin.loadSettings();
    await plugin.setCustomArea({id: "101", name: "鸣潮"});
    assert.deepEqual(notices, ["warning"]);
    assert.equal(plugin.areaBinding("101").glossaryPath, file);
    const c = chatEnvironment();
    c.auto.getGlossary = (_, text, context) => plugin.getGlossary("101", text, context);
    c.document.nodes = [c.message("1", "Who is Verina?"), c.message("2", "Who is Jiyan?")];
    await c.drain();
    assert.equal(c.calls.length, 2);
    assert.equal(c.auto.cooldown, 0);
    assert.deepEqual(notices, ["warning"]);
    fs.writeFileSync(file, "broken");
    assert.equal(await plugin.getGlossary("101", "Who is Verina?", {}), null);
    await assert.rejects(plugin.glossaryStore.load(file), /JSON/);
    fs.writeFileSync(file, JSON.stringify({version: 1, entries: [{en: "Verina", zh: "维里奈"}]}));
    const terms = await plugin.getGlossary("101", "Who is Verina?", {});
    assert.equal(terms.entries[0].zh, "维里奈");
    fs.unlinkSync(file);
    assert.equal(await plugin.getGlossary("101", "Who is Verina?", {}), null);
    assert.deepEqual(notices, ["warning", "warning"]);
    const explicit = path.join(folder, "wuthering-waves.json");
    plugin.saveSettings({...plugin.settings, areas: {"101": {glossaryEnabled: true, glossaryPath: explicit}}});
    await assert.rejects(plugin.getGlossary("101", "hello", {}), /无法读取/);
    assert.equal(plugin.areaBinding("101").glossaryPath, explicit);
});

test("v0.11.2 panel activation checks the recommendation, canceled edits and stale warnings stay silent", async () => {
    const host = settingsHost({autoTranslateAreas: {"101": {name: "鸣潮", enabled: true}}});
    const p = host.plugin, panel = p.getSettingsPanel(), notices = [];
    p.api.UI.showToast = (text, options) => notices.push(options.type);
    let fail;
    p.glossaryStore.load = () => new Promise((resolve, reject) => {fail = reject;});
    const click = label => find(host.render(panel), n => n.type === "button" && n.props.children[0] === label).props.onClick();
    const enable = () => find(host.render(panel), n => n.props?.name === "glossaryEnabled-101").props.onChange({target: {checked: true}});
    enable();
    click("取消");
    assert.equal(fail, undefined);
    assert.equal(host.writes.length, 0);
    enable();
    click("保存并关闭");
    assert.equal(typeof fail, "function");
    p.setCustomArea({id: "101", name: "鸣潮"});
    notices.length = 0;
    fail(new Error("missing"));
    await new Promise(setImmediate);
    assert.deepEqual(notices, []);
    // Reset this lightweight form fixture to the latest saved menu state.
    click("取消");
    fail = undefined;
    enable();
    click("保存并关闭");
    assert.equal(typeof fail, "function");
    fail(new Error("missing"));
    await new Promise(setImmediate);
    assert.deepEqual(notices, ["warning"]);
});

test("v0.11.2 thread resumes inheritance when parent is re-enabled later, across menu and reload", () => {
    for (const local of ["", "/dormant.json"]) {
        const channels = {getChannel: id => id === "101" ? {parent_id: "100"} : {}};
        const host = settingsHost({areas: {
            "100": {name: "Parent", glossaryEnabled: true, glossaryPath: "/parent.json"},
            "101": {name: "Thread", autoTranslate: true, glossaryEnabled: null, glossaryPath: local}
        }});
        const p = host.plugin;
        p.getSettingsPanel(); p.channelStore = channels;
        p.setCustomArea({id: "101"});
        p.setCustomArea({id: "100"});
        const next = settingsHost(host.writes.at(-1).value).plugin;
        next.getSettingsPanel(); next.channelStore = channels;
        next.setCustomArea({id: "101"});
        assert.equal(next.areaBinding("101"), null);
        assert.equal(next.settings.areas["101"].glossaryEnabled, null);
        assert.equal(next.settings.areas["101"].glossaryPath, local);
        next.setCustomArea({id: "100"});
        assert.equal(next.areaBinding("101").glossaryPath, "/parent.json");
        assert.equal(next.isAreaAutoEnabled("101"), true);
    }
});

test("v0.11.2 ordinary words and stale neighboring names no longer generate spurious glossary blocks", async () => {
    const store = new GlossaryStore();
    for (const [name, text] of [
        ["wuthering-waves", "I came home late."], ["wuthering-waves", "Got a new car."],
        ["arknights-endfield", "Good Night!"], ["arknights-endfield", "This is the way home."],
        ["silver-palace", "I bent a cord."]
    ]) {
        const file = path.join(__dirname, "glossaries", name + ".json");
        const target = {id: "11", channelId: "1", text, sentAt: "2026-12-12T12:00:00Z"};
        const stale = {...target, id: "10", text: "I pulled Camellya.", sentAt: "2026-12-12T11:00:00Z"};
        const ctx = Plugin.testing.referenceContext(target, [stale, target]);
        ctx.glossary = await store.select(file, text, ctx);
        assert.equal(ctx.glossary.entries.length, 0, text);
        for (const glossaryEconomy of [true, false]) {
            const f = recordingClient();
            await f.client.translate(text, {...f.settings, glossaryEconomy}, undefined, ctx);
            assert.doesNotMatch(JSON.stringify(f.requests), /LOCAL TERMINOLOGY|Camellya/);
            assert.equal(f.requests[0].messages.at(-1).content, text);
        }
    }
});

test("v0.11.2 preserve short character cues, explicit aliases and proper names in both glossary modes", async t => {
    const store = new GlossaryStore();
    const file = path.join(__dirname, "glossaries", "arknights-endfield.json");
    for (const [text, expected] of [["is pog good?", "Pogranichnik"], ["pog is my main", "Pogranichnik"],
        ["Night's weapon", "Nightingale"], ["I pulled Home", "Homebound"]]) {
        const terms = await store.select(file, text);
        assert.ok(terms.entries.some(e => e.en === expected && e.possibleMatch), text);
        for (const glossaryEconomy of [true, false]) {
            const f = recordingClient();
            await f.client.translate(text, {...f.settings, glossaryEconomy}, undefined, {glossary: terms});
            assert.ok(JSON.stringify(f.requests).includes(expected));
        }
    }
    const fixture = glossaryFixture(t, [{en: "Camellya", zh: "椿", category: "character", aliases: ["came"]}]);
    for (const text of ["came", "Camellya", "椿"]) {
        const terms = await store.select(fixture.file, text);
        assert.deepEqual(Array.from(terms.priorities), ["direct"]);
    }
});

test("v0.11.2 tentative glossary candidates alone cannot force a native translation, manual requests still work", async () => {
    const chat = chatEnvironment();
    chat.auto.settings.targetLanguage = "English";
    chat.auto.getGlossary = async () => ({entries: [{en: "Homebound", zh: "归家", possibleMatch: {text: "home"}}], priorities: ["possible"]});
    const node = chat.message("1", "This is the way home.");
    chat.document.nodes = [node];
    await chat.drain();
    assert.equal(chat.auto.entries.get(node).state, "native");
    assert.equal(chat.calls.length, 0);
    chat.auto.toggle(node);
    await chat.drain();
    assert.equal(chat.calls.length, 1);
});

const reviewedGlossary = game => path.join(__dirname, "glossaries", game + ".json");

test("v0.11.3 recall gameplay shorthand in questions and mixed scripts without guessing ordinary team phrases", async () => {
    const store = new GlossaryStore();
    for (const [game, name, texts] of [
        ["arknights-endfield", "Pogranichnik", ["any tips for pog?", "does pog scale with attack?", "just unlocked pog today!", "谁能教教我pog怎么玩？"]],
        ["wuthering-waves", "Verina", ["how do i play ver?", "先抽ver还是jiyan？"]],
        ["wuthering-waves", "Camellya", ["any tips for camell?"]]
    ]) for (const text of texts) {
        const g = await store.select(reviewedGlossary(game), text);
        assert.ok(g.entries.some(e => e.en === name && e.possibleMatch), text);
    }
    for (const text of ["Good night team!", "Our home team won.", "any tips for home?", "I said pog in chat.", "我在看pog视频", "pog_123"]) {
        const g = await store.select(reviewedGlossary("arknights-endfield"), text);
        assert.equal(g.entries.some(e => e.possibleMatch), false, text);
    }
});

test("v0.11.3 suppress ordinary homonyms while keeping standalone names and gameplay cues", async () => {
    const store = new GlossaryStore();
    for (const [game, negatives, positives] of [
        ["arknights-endfield", ["我现在有空了。", "我们今年去爬山吧。", "我已经收到信息了。", "May I ask a question?",
            "Could you send the key?", "I think I have a spot for you.", "This is the key to your room."],
            [["空", "Sora"], ["想抽年和山", "Nian"], ["想抽年和山", "Mountain"], ["山的技能怎么样", "Mountain"], ["May is my main", "May"], ["Key", "Key"]]],
        ["wuthering-waves", ["我现在很开心。", "小心点，我们走吧。", "好心人，谢谢你！", "Your signature looks nice.", "Milk and rice for breakfast."],
            [["抽椿值得吗？", "Camellya"], ["心的专武", "Hsin"], ["I want her signature.", "signature weapon"], ["买米", "Rice"]]],
        ["silver-palace", ["这个是石头吗？", "我已经收到宝石了。", "I paid by card."], [["石", "Stone"], ["需要多少石？", "Stone"]]]
    ]) {
        const file = reviewedGlossary(game);
        for (const text of negatives) assert.equal((await store.select(file, text)).entries.length, 0, text);
        for (const [text, en] of positives) assert.ok((await store.select(file, text)).entries.some(e => e.en === en), text);
        const chat = chatEnvironment();
        chat.auto.getGlossary = (_, text, context) => store.select(file, text, context);
        chat.document.nodes = negatives.filter(text => /\p{Script=Han}/u.test(text)).map((text, i) => chat.message(String(i+1), text));
        await chat.drain();
        assert.equal(chat.calls.length, 0);
    }
});

test("v0.11.3 match readable prose, never a code span or URL destination, without changing the request text", async () => {
    const store = new GlossaryStore(), file = reviewedGlossary("wuthering-waves");
    const context = {before: [{text: "`Verina`"}], reply: {text: "Check example.org/Verina"}};
    for (const text of ["Check https://example.org/Verina now.", "See Verina.com for details.", "Use `Verina` as an identifier.", "```js\nVerina\n``` ok", "See [docs](https://example.org/Verina)"]) {
        const glossary = await store.select(file, text, context);
        assert.equal(glossary.entries.length, 0);
        const f = recordingClient();
        await f.client.translate(text, f.settings, undefined, {...context, glossary});
        assert.equal(f.requests[0].messages.at(-1).content, text);
    }
    const g = await store.select(file, "[Verina](https://example.org/Jiyan) and `sig`");
    assert.deepEqual(Array.from(g.entries, e => e.en), ["Verina"]);
    for (const [text, en] of [["Finchaser 3.0", "Finchaser 3.0"], ["逐鳞3.0", "Finchaser 3.0"],
        ["协议ε·70.41κ", "Protocol ε: 70.41K"], ["Industry 0.1", "Industry 0.1"]]) {
        const result = await store.select(reviewedGlossary("arknights-endfield"), text);
        assert.ok(result.entries.some(e => e.en === en), text);
    }
});

test("v0.11.3 recover candidate after context pruning and avoid duplicate names in a retained exchange", async () => {
    const store = new GlossaryStore(), client = new TranslationClient(), file = reviewedGlossary("wuthering-waves");
    for (const glossaryEconomy of [false, true]) {
        for (const ctx of [{after: [{text: "Verina is great."}]}, {before: [{text: "Maybe Verina?"}, {text: "fine"}, {text: "ok"}]},
            {before: [{text: "Maybe Verina?"}]}]) {
            const text = "ver is my main", g = await store.select(file, text, ctx);
            const selected = client.budget(text, {...DEFAULTS, glossaryEconomy}, ctx, null, g);
            assert.equal(selected.glossary.entries.length, 1);
            assert.equal(selected.glossary.entries[0].en, "Verina");
            if (ctx.before?.length !== 1) assert.ok(selected.glossary.entries[0].possibleMatch);
            assert.equal(selected.context.after.length, 0);
        }
    }
    const ak = reviewedGlossary("arknights-endfield");
    const ctx = {after: [{text: "Yes, Pogranichnik is great."}]}, text = "Pog looks strong today.";
    const selected = client.budget(text, DEFAULTS, ctx, null, await store.select(ak, text, ctx));
    assert.equal(selected.glossary.entries.length, 1);
    assert.equal(selected.glossary.entries[0].possibleMatch.text, "pog");
    assert.equal((await store.select(ak, "Pogranichnik")).entries.length, 1);
    assert.equal((await store.select(ak, "Nightmare")).entries.filter(t => t.en === "Nightmare").length, 2);
});

test("v0.11.3 short responses keep a compact window unless there is evidence to expand it", () => {
    const c = new TranslationClient(), rows = ["first", "second", "third"].map(text => ({text}));
    const ctx = {before: rows, after: rows.slice(0,2)};
    for (const text of ["Yeah!", "sure", "lol."]) {
        const short = c.budget(text, DEFAULTS, {...ctx, reply: {missing: true}}, null, null).context;
        assert.equal(short.before.length, 1); assert.equal(short.after.length, 0); assert.ok(short.reply.missing);
        const full = c.budget(text, DEFAULTS, {...ctx, reply: {text: "who?"}}, null, null).context;
        assert.equal(full.after.length, 2);
    }
    for (const text of ["yeah?", "lol which one?", "sure about that?"]) assert.equal(c.budget(text, DEFAULTS, ctx, null, null).context.after.length, 2);
});

test("v0.11.3 skip a burst promptly, stop at the first generation and respect disabled or stale rows", async () => {
    const c = chatEnvironment();
    c.document.nodes = Array.from({length: 8}, (_, i) => c.message(String(i+1), "谢谢" + i));
    c.document.nodes.push(c.message("9", "Is she good?"), c.message("10", "Next one"));
    c.auto.scan();
    await new Promise(setImmediate);
    assert.deepEqual(c.calls, ["Is she good?"]);
    for (const change of ["stop", "stale", "hidden", "pause"]) {
        const h = chatEnvironment();
        h.document.nodes = [h.message("1", "谢谢"), h.message("2", "Do not send")];
        h.auto.scan();
        if (change === "stop") h.auto.stop();
        if (change === "stale") h.document.nodes[1].innerText = "edited";
        if (change === "hidden") h.document.hidden = true;
        if (change === "pause") h.auto.entries.get(h.document.nodes[1]).viewport = {paused: true};
        await new Promise(setImmediate);
        assert.deepEqual(h.calls, [], change);
    }
});

test("v0.11.3 validate quote wrappers without following the quoted message's own reply", () => {
    const p = new Plugin(), message = {id: "31", content: "inner", messageReference: {channelId: "202", messageId: "99"}};
    let wrapper, reads = 0;
    p.readMessage = (channel, id) => {
        if (id === "50") return {id, channelId: channel, messageReference: {channelId: channel, messageId: "31"}, referencedMessage: wrapper};
        reads++; return null;
    };
    for (wrapper of [{id: "32", message}, {message, messageReference: {channelId: "202", messageId: "31"}},
        {message, message_reference: {channel_id: "101", message_id: "19"}}]) assert.equal(p.readReply("101", "50").missing, true);
    assert.equal(reads, 0);
    wrapper = {message, id: "31", channelId: "101"};
    assert.equal(p.readReply("101", "50").text, "inner");
});

test("v0.11.3 waiting threads ignore repeated menu enables, unrelated settings preserve file warnings", () => {
    const p = settingsHost({areas: {
        100: {name: "Forum", glossaryEnabled: false, glossaryPath: "/shared.json"},
        101: {name: "Thread", glossaryEnabled: false, resumeInheritance: true, glossaryPath: "/old.json"}
    }}).plugin;
    p.getSettingsPanel(); p.channelStore = {getChannel: id => id === "101" ? {parent_id: "100"} : {}};
    p.glossaryStore.warned.add("/missing.json");
    for (let n = 0; n < 3; n++) p.setCustomArea({id: "101"});
    assert.equal(p.areaBinding("101"), null);
    p.setCustomArea({id: "100"});
    assert.equal(p.areaBinding("101").glossaryPath, "/shared.json");
    assert.equal(p.settings.areas["101"].glossaryPath, "/old.json");
    assert.ok(p.glossaryStore.warned.has("/missing.json"));
});

test("v0.11.3 a short burst yields to the event loop and cancels deferred scans on stop", async () => {
    const c = chatEnvironment(), queued = new Map();
    let id = 0;
    c.auto.env.setTimeout = (callback, ms) => {
        assert.equal(ms, 0);
        queued.set(++id, callback);
        return id;
    };
    c.auto.env.clearTimeout = handle => queued.delete(handle);
    c.document.nodes = Array.from({length: 40}, (_, n) => c.message(String(n+1), "谢谢" + n));
    c.document.nodes.push(c.message("41", "One last message"));
    c.auto.scan();
    await new Promise(setImmediate);
    assert.equal(queued.size, 1);
    assert.ok([...c.auto.entries.values()].filter(x => x.state === "native").length <= 12);
    assert.equal(c.calls.length, 0);
    queued.values().next().value();
    await new Promise(setImmediate);
    assert.equal(c.calls.length, 0);
    c.auto.stop();
    assert.equal(queued.has(id), false);
});

test("v0.11.3 waiting survives reload, automatic-only siblings can still opt into local glossaries", () => {
    const host = settingsHost({areas: {
        100: {name: "Forum", glossaryEnabled: false, glossaryPath: "/shared.json"},
        101: {name: "Thread", glossaryEnabled: false, resumeInheritance: true, glossaryPath: "/old.json"},
        102: {name: "Second", autoTranslate: true, glossaryPath: "/local.json"}
    }});
    const channels = {getChannel: id => id === "100" ? {} : {parent_id: "100"}};
    host.plugin.getSettingsPanel(); host.plugin.channelStore = channels;
    host.plugin.setCustomArea({id: "101"});
    const next = settingsHost(host.writes.at(-1).value).plugin;
    next.getSettingsPanel(); next.channelStore = channels;
    next.setCustomArea({id: "101"});
    assert.equal(next.areaBinding("101"), null);
    next.setCustomArea({id: "102"});
    assert.equal(next.areaBinding("102").glossaryPath, "/local.json");
    next.setCustomArea({id: "100"});
    assert.equal(next.areaBinding("101").glossaryPath, "/shared.json");
    assert.equal(next.areaBinding("102").glossaryPath, "/local.json");
});

test("v0.11.3 same pair coalescing preserves cross-game, category and translation conflicts", async t => {
    const entries = [
        {game: "one", en: "Alpha", zh: "甲", category: "resource"},
        {game: "one", en: "Alpha", zh: "甲", category: "character"},
        {game: "two", en: "Alpha", zh: "甲", category: "resource"},
        {game: "one", en: "Alpha", zh: "乙", category: "resource"},
        {game: "one", en: "Alpha", zh: "甲", category: "skill", character: "Beta"}
    ];
    const g = await new GlossaryStore().select(glossaryFixture(t, entries).file, "Alpha");
    assert.equal(g.entries.length, 4);
    assert.ok(g.entries.some(e => e.game === "two"));
    assert.ok(g.entries.some(e => e.zh === "乙"));
    assert.ok(g.entries.some(e => e.character === "Beta"));
    const code = "The Second Coming of Solaris in-game redemption code.";
    const ww = await new GlossaryStore().select(reviewedGlossary("wuthering-waves"), code);
    assert.deepEqual(Array.from(ww.entries.filter(e => e.en === code), e => e.zh), ["《第二索拉》游戏礼包码"]);
});
