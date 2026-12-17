# v0.11.5 源码与构建

BetterDiscord 加载根目录的 `YetAnotherTranslator.plugin.js`。开发时修改 `src/` 和资源文件，再用 Node.js 24 构建。安装时只需复制生成的插件文件。词表仍为独立的本地 JSON 文件。

## 模块边界

| 目录 | 职责 |
| --- | --- |
| `index.cjs` | 插件生命周期、BetterDiscord 注册和各功能入口 |
| `core/` | 配置校验、服务配置、读写与订阅、版面合并及继承 |
| `discord/` | 当前频道、消息与回复、右键菜单、Discord 文本格式 |
| `features/` | 自动翻译队列、图片翻译、消息按钮、发送前翻译和保存后的运行时更新 |
| `translation/` | 请求调度、HTTP、上下文与提示词预算、输出处理、缓存和诊断 |
| `glossary/` | 本地词表加载、汉字变体匹配、术语筛选 |
| `ui/` | 设置、侧栏标识、译文、Markdown、滚动锚定、样式和语言 |
| `data.cjs` | 构建时读取界面语言与离线域名资源 |

构建脚本从入口递归解析相对路径的具名导入，例如 `const {normalizeAreas} = require("./areas.cjs");`。每个模块末尾使用单行具名导出。导出名在插件内唯一，循环依赖、缺失导出和重复导出都会使构建失败。插件运行时由 BetterDiscord 提供 Node 内置模块。

## 路径与翻译响应

`translation/paths.cjs` 先按 JSON 规则解析响应，再按原文中的顺序核对完整路径。只有可以核对的路径才会在译文字段内尝试局部恢复。残缺的译文和语言信息不能进入缓存。`translation/prompt.cjs` 先选择正文、引用、术语和相邻消息，输入预算有余量时再给含 Windows 路径的消息附加转义提醒。

## 配置兼容

加载时按 ID 合并旧的 `autoTranslateAreas` 和 `customAreas`。每条 `areas[id]` 保存 `name`、`autoTranslate`、`glossaryEnabled` 和 `glossaryPath`。自动翻译只读取本版面，术语表开关为 `null` 时查找上级，为 `false` 时明确停用。关闭开关保留路径。停用继承中的词表时，内部字段 `resumeInheritance` 记录下次启用时应继续继承。等待上级恢复期间仍保留这个标记，避免再次点击启用旧文件。手动指定本地路径会清除这个标记。

普通双表配置在下次保存时写入新结构。旧插件名及更早的全局开关仍走一次性迁移。发现损坏记录时保留可用配置，提示用户检查并手动保存。设置面板把修改过的字段合并到当前已保存值，取消只丢弃本次草稿。右键操作立即保存并通知已打开的面板。

## 构建与测试

```powershell
node scripts/build_plugin.cjs
node scripts/build_plugin.cjs --check
node --check YetAnotherTranslator.plugin.js
node --test YetAnotherTranslator.test.cjs
node scripts/bundle_locales.cjs --check
node scripts/bundle_domain_roots.cjs --check
```

React 测试使用独立目录安装测试依赖。以下测试使用模拟的 Discord 数据和翻译服务。

```powershell
npm install --prefix .local/markdown-verify --ignore-scripts --no-audit --no-fund react@18.3.1 react-dom@18.3.1 jsdom@26.1.0 simple-markdown@0.7.3
node scripts/verify_area_sync.cjs
node scripts/verify_send_modes.cjs
node scripts/verify_image_translation.cjs
node scripts/verify_markdown.cjs
./scripts/package_release.ps1
```

`verify_area_sync.cjs` 会对源码入口和构建产物各运行一次。使用 PowerShell 7 运行 `./scripts/package_release.ps1`。脚本检查构建一致性，用插件的 `GlossaryStore` 校验三份维护中的 JSON，在 `dist/` 生成独立的插件 ZIP 和三个可选词表 ZIP。它逐包核对唯一条目的路径与 SHA-256，将四个 ZIP 和独立的 `GLOSSARY_GENERATION_PROMPT.md` 复制至 `dist/v0.11.5/`（目录随版本更新），并把这五份附件的校验值写入 `dist/SHA256SUMS.txt`。词表附件保留安装子目录，详见[词表说明](../glossaries/README.md)。打包只写入本地目录。
