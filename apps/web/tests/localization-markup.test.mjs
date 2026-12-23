import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { formatParts, parseMessage } from "@imbra/localization";
import english from "@imbra/localization/messages/en.js";

/*
 * The words live in apps/localization, not in the client.
 *
 * index.html carries keys (`data-i18n`, `data-i18n-<attribute>`) and keeps its English only as what a
 * page shows before its script runs; boot.ts replaces it from the resources. So every key must exist,
 * and the English left in the markup must be the resource's, or the two drift apart unnoticed.
 */
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace(/<!--[\s\S]*?-->/g, "");
const say = (key) => formatParts(parseMessage(english[key]), {}, "en");
const normal = (text) => text.replace(/\s+/g, " ").trim().replace(/&amp;/g, "&").replace(/&quot;/g, '"');

test("every key in the static document exists, and the English it falls back to is the resource's", () => {
  const problems = [];
  for (const [, tag, key, text] of html.matchAll(/<([a-z][\w-]*)[^<>]*\sdata-i18n="([^"]+)"[^<>]*>([^<]*)</g)) {
    if (!(key in english)) problems.push(`<${tag}> names ${key}, which the resources do not have`);
    else if (normal(text) !== say(key)) problems.push(`<${tag}> ${key}: markup says "${normal(text)}", resources say "${say(key)}"`);
  }
  for (const [element] of html.matchAll(/<[a-z][^<>]*\sdata-i18n-[a-z-]+="[^"]+"[^<>]*>/g)) {
    for (const [, attribute, key] of element.matchAll(/\sdata-i18n-([a-z-]+)="([^"]+)"/g)) {
      const value = new RegExp(`\\s${attribute}="([^"]*)"`).exec(element)?.[1];
      if (!(key in english)) problems.push(`${attribute} names ${key}, which the resources do not have`);
      else if (value !== undefined && normal(value) !== say(key)) problems.push(`${attribute} ${key}: "${value}" vs "${say(key)}"`);
    }
  }
  assert.deepEqual(problems, []);
});

test("no interface text is written into the web client's code", async () => {
  const { scan, webSources } = await import("../../../tools/hardcoded-text.mjs");
  const found = scan(webSources()).map((f) => `${f.file}:${f.line} ${f.how} ${JSON.stringify(f.text)}`);
  assert.deepEqual(found, [], "move these into apps/localization/messages and read them with t()");
});
