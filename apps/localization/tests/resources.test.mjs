import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { argumentsOf, parseMessage, selectorsOf, textOf } from "../dist/index.js";

/*
 * What a translation can get wrong, checked for every message in every language.
 *
 * Each rule is here because a resource file can break it without anybody noticing on screen until a
 * reader in that language does: a missing key silently shows English, a dropped `{count}` silently
 * shows a sentence without its number, a missing plural form shows "2 файлов", a leading space lost in
 * translation glues two words together, and a Traditional Chinese file pasted from the Simplified one
 * is a whole locale that is not the language it claims to be.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const { source, locales } = JSON.parse(readFileSync(join(root, "locales.json"), "utf8"));
const codes = locales.map((locale) => locale.code);

function namespacesOf(code) {
  const directory = join(root, "messages", code);
  const out = {};
  for (const name of readdirSync(directory).filter((n) => n.endsWith(".json")).sort()) {
    out[name.slice(0, -5)] = JSON.parse(readFileSync(join(directory, name), "utf8"));
  }
  return out;
}
const flatten = (namespaces) => Object.assign({}, ...Object.values(namespaces));
const english = flatten(namespacesOf(source));
const englishKeys = Object.keys(english);

/** Report at most this many offenders, so a broken locale is readable rather than a wall. */
const show = (list) => (list.length > 25 ? `${list.slice(0, 25).join("\n")}\n… and ${list.length - 25} more` : list.join("\n"));

test("locales.json names each language once, with the source among them", () => {
  assert.equal(new Set(codes).size, codes.length, "a locale code is listed twice");
  assert.ok(codes.includes(source), `the source locale ${source} is not in the list`);
  const claimed = new Map();
  for (const locale of locales) {
    assert.ok(locale.endonym && locale.english, `${locale.code} needs an endonym and an English name`);
    assert.ok(locale.dir === "ltr" || locale.dir === "rtl", `${locale.code} has no text direction`);
    assert.ok(Array.isArray(locale.matches) && locale.matches.length > 0, `${locale.code} answers to no language tag`);
    for (const tag of locale.matches) {
      const key = tag.toLowerCase();
      assert.ok(!claimed.has(key), `${tag} is claimed by both ${claimed.get(key)} and ${locale.code}`);
      claimed.set(key, locale.code);
    }
  }
});

test("every locale has a messages directory, and every directory is a locale", () => {
  const directories = readdirSync(join(root, "messages")).filter((name) => statSync(join(root, "messages", name)).isDirectory());
  assert.deepEqual([...directories].sort(), [...codes].sort());
});

test("every key is filed under its namespace and named consistently", () => {
  const problems = [];
  for (const code of codes) {
    for (const [namespace, messages] of Object.entries(namespacesOf(code))) {
      for (const key of Object.keys(messages)) {
        if (!key.startsWith(`${namespace}.`)) problems.push(`${code}/${namespace}.json: ${key} belongs in ${key.split(".")[0]}.json`);
        if (!/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(key)) problems.push(`${code}: "${key}" is not namespace.camelCase`);
      }
    }
  }
  assert.deepEqual(problems, [], show(problems));
});

test("resource files are sorted and formatted, so a diff shows only what changed", () => {
  const problems = [];
  for (const code of codes) {
    const directory = join(root, "messages", code);
    for (const name of readdirSync(directory).filter((n) => n.endsWith(".json"))) {
      const text = readFileSync(join(directory, name), "utf8");
      const parsed = JSON.parse(text);
      const canonical = `${JSON.stringify(Object.fromEntries(Object.entries(parsed).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 2)}\n`;
      if (text !== canonical) problems.push(`${code}/${name}`);
    }
  }
  assert.deepEqual(problems, [], `not in canonical form (run \`node tools/format.mjs\`):\n${show(problems)}`);
});

test("every English message parses", () => {
  const problems = [];
  for (const [key, message] of Object.entries(english)) {
    try {
      parseMessage(message);
    } catch (error) {
      problems.push(`${key}: ${error.message}`);
    }
  }
  assert.deepEqual(problems, [], show(problems));
});

for (const code of codes.filter((c) => c !== source)) {
  const messages = flatten(namespacesOf(code));

  test(`${code}: has every English message and nothing English does not`, () => {
    const missing = englishKeys.filter((key) => !Object.prototype.hasOwnProperty.call(messages, key));
    const extra = Object.keys(messages).filter((key) => !Object.prototype.hasOwnProperty.call(english, key));
    assert.deepEqual(missing, [], `${missing.length} messages missing in ${code}:\n${show(missing)}`);
    assert.deepEqual(extra, [], `${extra.length} messages in ${code} that English no longer has:\n${show(extra)}`);
  });

  test(`${code}: every message parses and reads the same values as English`, () => {
    const problems = [];
    for (const key of englishKeys.filter((k) => Object.prototype.hasOwnProperty.call(messages, k))) {
      let parts;
      try {
        parts = parseMessage(messages[key]);
      } catch (error) {
        problems.push(`${key}: ${error.message}`);
        continue;
      }
      const want = argumentsOf(parseMessage(english[key]));
      const got = argumentsOf(parts);
      const describe = (args) => [...args].map(([name, kinds]) => `${name}:${[...kinds].sort().join("|")}`).sort().join(", ");
      if (describe(want) !== describe(got)) problems.push(`${key}: English reads {${describe(want)}}, ${code} reads {${describe(got)}}`);
    }
    assert.deepEqual(problems, [], show(problems));
  });

  test(`${code}: plurals have every form the language needs, and keep English's exact cases`, () => {
    const problems = [];
    const cardinal = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
    const ordinal = new Intl.PluralRules(code, { type: "ordinal" }).resolvedOptions().pluralCategories;
    for (const key of englishKeys.filter((k) => Object.prototype.hasOwnProperty.call(messages, k))) {
      let parts;
      try {
        parts = parseMessage(messages[key]);
      } catch {
        continue; // reported by the parse test
      }
      const want = selectorsOf(parseMessage(english[key]));
      for (const [name, { kind, selectors }] of selectorsOf(parts)) {
        const english = want.get(name);
        if (kind === "select") {
          const a = [...selectors].sort().join(",");
          const b = [...(english?.selectors ?? [])].sort().join(",");
          if (a !== b) problems.push(`${key}: {${name}, select} offers [${a}] but English offers [${b}]`);
          continue;
        }
        const needed = kind === "plural" ? cardinal : ordinal;
        const absent = needed.filter((category) => !selectors.has(category));
        if (absent.length > 0) problems.push(`${key}: {${name}, ${kind}} lacks ${absent.join(", ")} for ${code}`);
        for (const exact of [...(english?.selectors ?? [])].filter((s) => s.startsWith("="))) {
          if (!selectors.has(exact)) problems.push(`${key}: {${name}, ${kind}} dropped English's ${exact} case`);
        }
      }
    }
    assert.deepEqual(problems, [], show(problems));
  });

  test(`${code}: leading and trailing spaces match English, and nothing is left empty`, () => {
    const problems = [];
    for (const key of englishKeys.filter((k) => Object.prototype.hasOwnProperty.call(messages, k))) {
      const lead = (s) => /^\s*/.exec(s)[0];
      const trail = (s) => /\s*$/.exec(s)[0];
      const value = messages[key];
      if (english[key].trim() !== "" && value.trim() === "") problems.push(`${key}: empty`);
      if ((lead(english[key]) === "") !== (lead(value) === "")) problems.push(`${key}: leading space differs from English`);
      if ((trail(english[key]) === "") !== (trail(value) === "")) problems.push(`${key}: trailing space differs from English`);
    }
    assert.deepEqual(problems, [], show(problems));
  });
}

/*
 * Whether a translation is in the language it claims.
 *
 * Only messages with real words are checked: "SHA-256", "3D", "{count} × {size}" and a bare product
 * name look the same in every language. For languages with their own script, a translated sentence has
 * to contain that script. For languages written in Latin letters, a message of four or more words that
 * is character-for-character the English one was not translated.
 */
const SCRIPTS = {
  "zh-Hans": /\p{Script=Han}/u,
  "zh-Hant": /\p{Script=Han}/u,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  ko: /\p{Script=Hangul}/u,
  ru: /\p{Script=Cyrillic}/u,
  ar: /\p{Script=Arabic}/u,
  hi: /\p{Script=Devanagari}/u,
};
const words = (text) => (text.match(/[A-Za-z]{3,}/g) ?? []).filter((word) => !/^[A-Z0-9]+$/.test(word));

for (const code of codes.filter((c) => c !== source)) {
  test(`${code}: translated messages are written in ${code}`, () => {
    const messages = flatten(namespacesOf(code));
    const problems = [];
    for (const key of englishKeys.filter((k) => Object.prototype.hasOwnProperty.call(messages, k))) {
      let englishText;
      let translated;
      try {
        englishText = textOf(parseMessage(english[key]));
        translated = textOf(parseMessage(messages[key]));
      } catch {
        continue;
      }
      const script = SCRIPTS[code];
      if (script !== undefined) {
        // A one-word English label may legitimately stay Latin ("SHA", a product name); a sentence may not,
        // and neither may a "translation" that is itself several English words.
        const sentence = words(englishText).length >= 2 || words(translated).length >= 2;
        if (sentence && !script.test(translated)) problems.push(`${key}: "${messages[key]}"`);
      } else if (words(englishText).length >= 4 && messages[key] === english[key]) {
        problems.push(`${key}: identical to English`);
      }
    }
    assert.deepEqual(problems, [], `${problems.length} messages that are not in ${code}:\n${show(problems)}`);
  });
}

test("Traditional Chinese is not the Simplified file under another name", () => {
  const simplified = flatten(namespacesOf("zh-Hans"));
  const traditional = flatten(namespacesOf("zh-Hant"));
  // Characters that exist only in the simplified set, common in interface text.
  const simplifiedOnly = /[这个们为设数据库务录览开关显选择输认证连来时间对话项资视图标签页载删编辑检复制运执变报错误态码权导]/u;
  const problems = Object.keys(simplified).filter(
    (key) => simplifiedOnly.test(simplified[key]) && traditional[key] === simplified[key],
  );
  assert.deepEqual(problems, [], `zh-Hant messages copied from zh-Hans:\n${show(problems)}`);
});

test("messages carry no markup, so they can only ever be set as text", () => {
  const problems = [];
  for (const code of codes) {
    for (const [key, message] of Object.entries(flatten(namespacesOf(code)))) {
      if (/<\/?[A-Za-z][^>]*>/.test(message)) problems.push(`${code} ${key}: ${message}`);
    }
  }
  assert.deepEqual(problems, [], show(problems));
});
