#!/usr/bin/env node
/**
 * Add, change or remove messages across locales in one step.
 *
 *   node tools/merge.mjs entries.json [more.json …]
 *   node tools/merge.mjs --remove settings.coverage settings.languageOriginal
 *   node tools/merge.mjs --rename old.key=new.key
 *
 * An entries file is `{ "namespace.key": { "en": "…", "de": "…", … } }`; each message is written into
 * `messages/<locale>/<namespace>.json`, files are kept sorted, and a message English cannot parse is
 * refused before anything is written. A locale left out of an entry is left as it was, so English can
 * land first and translations after — the resource tests say what is still missing.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { locales } = JSON.parse(readFileSync(join(root, "locales.json"), "utf8"));
const codes = new Set(locales.map((l) => l.code));

const files = new Map();
function fileFor(code, namespace) {
  const path = join(root, "messages", code, `${namespace}.json`);
  if (!files.has(path)) files.set(path, existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});
  return files.get(path);
}
const namespaceOf = (key) => {
  if (!/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(key)) throw new Error(`"${key}" is not namespace.camelCase`);
  return key.split(".")[0];
};

let parseMessage = null;
try {
  ({ parseMessage } = await import(pathToFileURL(join(root, "dist", "message-format.js")).href));
} catch {
  // Not built yet: syntax is still checked by the build and the tests.
}

const args = process.argv.slice(2);
let changed = 0;
if (args[0] === "--remove") {
  for (const key of args.slice(1)) {
    for (const code of codes) {
      const messages = fileFor(code, namespaceOf(key));
      if (Object.prototype.hasOwnProperty.call(messages, key)) {
        delete messages[key];
        changed += 1;
      }
    }
  }
} else if (args[0] === "--rename") {
  for (const pair of args.slice(1)) {
    const [from, to] = pair.split("=");
    for (const code of codes) {
      const source = fileFor(code, namespaceOf(from));
      if (!Object.prototype.hasOwnProperty.call(source, from)) continue;
      const value = source[from];
      delete source[from];
      fileFor(code, namespaceOf(to))[to] = value;
      changed += 1;
    }
  }
} else {
  for (const input of args) {
    const entries = JSON.parse(readFileSync(input, "utf8"));
    for (const [key, byLocale] of Object.entries(entries)) {
      const namespace = namespaceOf(key);
      for (const [code, message] of Object.entries(byLocale)) {
        if (!codes.has(code)) throw new Error(`${input}: "${key}" names unknown locale ${code}`);
        if (typeof message !== "string") throw new Error(`${input}: "${key}" ${code} is not a string`);
        if (parseMessage !== null) {
          try {
            parseMessage(message);
          } catch (error) {
            throw new Error(`${input}: "${key}" ${code} does not parse: ${error.message}`);
          }
        }
        fileFor(code, namespace)[key] = message;
        changed += 1;
      }
    }
  }
}

for (const [path, messages] of files) {
  const sorted = Object.fromEntries(Object.entries(messages).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  if (Object.keys(sorted).length === 0) continue;
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, `${JSON.stringify(sorted, null, 2)}\n`);
  renameSync(`${path}.${process.pid}.tmp`, path);
}
console.log(`${changed} message(s) written`);
