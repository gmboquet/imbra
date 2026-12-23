import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  LOCALES,
  MessageSyntaxError,
  candidateForms,
  createTranslator,
  formatParts,
  negotiateLocale,
  parseMessage,
  printMessage,
  pseudoLocalize,
  PSEUDO_CLOSE,
  PSEUDO_OPEN,
} from "../dist/index.js";

const format = (message, values = {}, locale = "en") => formatParts(parseMessage(message), values, locale);

test("the shared negotiation cases resolve as written", () => {
  const { cases } = JSON.parse(readFileSync(new URL("../negotiation-cases.json", import.meta.url), "utf8"));
  for (const { requested, expected } of cases) {
    assert.equal(negotiateLocale(requested, LOCALES), expected, `${JSON.stringify(requested)} should be ${expected}`);
  }
});

test("an explicit script outranks what the region suggests", () => {
  assert.deepEqual(candidateForms("zh-Hans-HK"), ["zh-hans-hk", "zh-hans", "zh-hk", "zh"]);
  assert.equal(negotiateLocale(["zh-Hans-HK"], LOCALES), "zh-Hans");
  assert.equal(negotiateLocale(["zh-HK"], LOCALES), "zh-Hant");
});

test("plain values are filled in, and a missing one stays visible", () => {
  assert.equal(format("Open {name}", { name: "notes.md" }), "Open notes.md");
  assert.equal(format("Open {name}"), "Open {name}");
  // A number in a plain hole is written exactly; rounding is a choice the message has to make.
  assert.equal(format("{value}", { value: 0.12345678 }), "0.12345678");
  assert.equal(format("{value, number}", { value: 1234.5 }, "de"), "1.234,5");
});

test("plurals take the language's own forms, with exact cases first", () => {
  const files = "{count, plural, =0 {No files} one {# file} other {# files}}";
  assert.equal(format(files, { count: 0 }), "No files");
  assert.equal(format(files, { count: 1 }), "1 file");
  assert.equal(format(files, { count: 12000 }), "12,000 files");
  const russian = "{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}";
  assert.equal(format(russian, { count: 2 }, "ru"), "2 файла");
  assert.equal(format(russian, { count: 5 }, "ru"), "5 файлов");
  assert.equal(format(russian, { count: 21 }, "ru"), "21 файл");
  assert.equal(format("{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}", { n: 22 }), "22nd");
});

test("select falls back to other, and # inside a select inside a plural is still the count", () => {
  const message = "{count, plural, one {{kind, select, image {# picture} other {# file}}} other {{kind, select, image {# pictures} other {# files}}}}";
  assert.equal(format(message, { count: 3, kind: "image" }), "3 pictures");
  assert.equal(format(message, { count: 1, kind: "table" }), "1 file");
});

test("dates and times are written for the reader", () => {
  const when = "2026-09-15T03:33:40.930Z";
  assert.match(format("{when, date, medium}", { when }, "en"), /2026/);
  assert.match(format("{when, date, long}", { when }, "zh-Hans"), /2026年9月15日/);
  assert.equal(format("{when, date}", { when: "not a date" }), "{when}");
});

test("apostrophes are text except where they quote syntax", () => {
  assert.equal(format("l'unité n'est pas {name}", { name: "x" }), "l'unité n'est pas x");
  assert.equal(format("Use '{braces}' literally"), "Use {braces} literally");
  assert.equal(format("It''s"), "It's");
  const tricky = "It's '{'{name}'}' — {count, plural, other {'#' is # here}}";
  assert.equal(format(printMessage(parseMessage(tricky)), { name: "n", count: 2 }), format(tricky, { name: "n", count: 2 }));
});

test("broken messages are refused with where they broke", () => {
  for (const broken of ["{name", "text }", "{count, plural, one {#}}", "{a, number, wide}", "{a, colour}", "{count, plural, one {x} one {y} other {z}}"]) {
    assert.throws(() => parseMessage(broken), MessageSyntaxError, broken);
  }
});

test("the translator falls back per key and shows an unknown key as itself", () => {
  const missing = [];
  const translator = createTranslator("de", { "a.b": "Hallo {name}" }, { "a.b": "Hello {name}", "a.c": "Only English" }, "en", (key) => missing.push(key));
  assert.equal(translator.translate("a.b", { name: "Welt" }), "Hallo Welt");
  assert.equal(translator.translate("a.c"), "Only English");
  assert.equal(translator.translate("a.d"), "a.d");
  assert.deepEqual(missing, ["a.d"]);
  // A translation that no longer parses falls back to English rather than showing broken syntax.
  const broken = createTranslator("de", { "a.b": "Hallo {name" }, { "a.b": "Hello {name}" });
  assert.equal(broken.translate("a.b", { name: "x" }), "Hello x");
});

test("the pseudo-locale keeps every argument and marks every message", () => {
  const message = "{count, plural, one {# file} other {# files}} in {folder}";
  const pseudo = pseudoLocalize(message);
  assert.ok(pseudo.startsWith(PSEUDO_OPEN) && pseudo.endsWith(PSEUDO_CLOSE));
  const out = formatParts(parseMessage(pseudo), { count: 2, folder: "Data" }, "en");
  assert.match(out, /^⟦2 ƒîļéš îñ Data ~+⟧$/);
});
