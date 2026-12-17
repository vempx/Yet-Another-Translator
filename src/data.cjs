"use strict";


// Used by the source tree and the builder. The installed plugin embeds these values.
const fs = require("node:fs");
const path = require("node:path");
const UI_MESSAGES = {};
const directory = path.resolve(__dirname, "../locales");
for (const file of fs.readdirSync(directory).filter(name => name.endsWith(".json")).sort()) {
    UI_MESSAGES[file.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
}
const roots = fs.readFileSync(path.resolve(__dirname, "../data/iana-tlds.txt"), "utf8");
const DOMAIN_ROOTS = new Set(roots.trim().split(/\r?\n/).filter(line => line && !line.startsWith("#")).map(line => line.toLowerCase()));

function glossaryDirectory() {return path.resolve(__dirname, "../glossaries");}

module.exports = {UI_MESSAGES, DOMAIN_ROOTS, glossaryDirectory};
