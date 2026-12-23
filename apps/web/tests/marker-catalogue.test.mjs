import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { LOCALES, MESSAGES, labelled, locale, marker, setLocale } = await import("./i18n-fixture.mjs");

/*
 * Every marker and label a panel writes as a literal, against the catalogue.
 *
 * `chip()` and `label()` translate by looking up the English, and text with no entry comes back as
 * itself — silently, which is right for a count and wrong for a word. 118 marker literals and 84 label
 * literals had no entry, so in Deutsch and 简体中文 the panels still read CLEAN, NOT RUN and "hang
 * on"; and headings, notes and a button in the well, imagery and 3D seismic panels were written in
 * Chinese for every reader. A reviewer found them by reading panels. Nothing compared the literals
 * with the catalogue, and this does, from the source, so a marker added later cannot skip it.
 */

const SOURCE = new URL("../src/", import.meta.url);
const files = readdirSync(SOURCE).filter((name) => name.endsWith(".ts")).sort();
const parsed = new Map(files.map((name) => {
  const text = readFileSync(new URL(name, SOURCE), "utf8");
  return [name, ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)];
}));

/** A module-level table of strings, `const NAME = { key: "text", … }`, here or where it is imported from. */
function tableValues(file, name) {
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
        let value = declaration.initializer;
        while (value !== undefined && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value))) {
          value = value.expression;
        }
        if (value === undefined || !ts.isObjectLiteralExpression(value)) return [];
        return value.properties.flatMap((property) =>
          ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer) ? [property.initializer.text] : []);
      }
    }
    if (ts.isImportDeclaration(statement) && statement.moduleSpecifier.text.startsWith("./")) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      const binding = bindings.elements.find((element) => element.name.text === name);
      const from = parsed.get(statement.moduleSpecifier.text.slice(2).replace(/\.js$/, ".ts"));
      if (binding !== undefined && from !== undefined) return tableValues(from, (binding.propertyName ?? binding.name).text);
    }
  }
  return [];
}

/**
 * What a call's argument can show, when the words are written in the source: a literal, an arm of a
 * choice between literals, or a table of them looked up by key, upper-cased or not.
 *
 * What it cannot see is a word that arrives in data — a job's state, an image's kind — or one carrying a
 * count, which the catalogue has no way to hold.
 */
function shown(node, file) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return shown(node.expression, file);
  if (ts.isConditionalExpression(node)) return [...shown(node.whenTrue, file), ...shown(node.whenFalse, file)];
  if (ts.isBinaryExpression(node)) {
    const kind = node.operatorToken.kind;
    if (kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken) {
      return [...shown(node.left, file), ...shown(node.right, file)];
    }
  }
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) return tableValues(file, node.expression.text);
  if (ts.isCallExpression(node) && node.arguments.length === 0 && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === "toUpperCase") {
    return shown(node.expression.expression, file).map((text) => text.toUpperCase());
  }
  return [];
}

/** Every word passed to panel-frame's `imported` that the source spells out, under whatever name each file imports it as. */
function literalsPassedTo(imported) {
  const found = new Map();
  for (const [name, file] of parsed) {
    const local = new Set();
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "./panel-frame.js") continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      for (const binding of bindings.elements) {
        if ((binding.propertyName ?? binding.name).text === imported) local.add(binding.name.text);
      }
    }
    if (local.size === 0) continue;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && local.has(node.expression.text)) {
        for (const text of node.arguments.length > 0 ? shown(node.arguments[0], file) : []) {
          // A glyph or a number is not a word, and has nothing to translate.
          if (!/\p{L}/u.test(text)) continue;
          if (!found.has(text)) found.set(text, new Set());
          found.get(text).add(name);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/**
 * The key a lookup answers `text` from, or null when it answers from nothing.
 *
 * Found by asking the lookup itself: each entry whose English is `text` is marked, and whichever mark
 * comes back is the one it used. Reading the families out of a list kept here would pass for a family
 * the lookup does not search.
 */
function keyUsed(lookup, text) {
  const candidates = Object.entries(MESSAGES).filter(([, entry]) => entry.en === text);
  const held = locale();
  /*
   * Asked in both Chinese scripts, and the candidate must match in both. This used German, which is no
   * longer offered; one language alone can give two candidates the same translation (Chinese has one
   * word, 显示, for both senses of "show"), and matching two keeps "whichever mark comes back" meaning
   * the entry the lookup actually used.
   */
  const answers = {};
  try {
    for (const code of ["zh-Hans", "zh-Hant"]) { setLocale(code); answers[code] = lookup(text); }
  } finally {
    setLocale(held);
  }
  return candidates.find(([, entry]) => entry["zh-Hans"] === answers["zh-Hans"] && entry["zh-Hant"] === answers["zh-Hant"])?.[0] ?? null;
}

function unfinished(lookup, literals) {
  const missing = [];
  const partial = [];
  for (const [text, where] of literals) {
    const key = keyUsed(lookup, text);
    if (key === null) {
      missing.push(`${JSON.stringify(text)} in ${[...where].join(", ")}`);
      continue;
    }
    const gaps = LOCALES.map((info) => info.code).filter((code) => !MESSAGES[key][code]);
    if (gaps.length > 0) partial.push(`${key}: ${gaps.join(", ")}`);
  }
  return { missing, partial };
}

test("every marker a panel writes as a literal is in the catalogue, in every language offered", () => {
  const literals = literalsPassedTo("chip");
  assert.ok(literals.size > 150, `only ${literals.size} marker literals were found; the scan has lost what it reads`);
  const { missing, partial } = unfinished(marker, literals);
  assert.deepEqual(missing, [], "these markers read in English whatever language is chosen");
  assert.deepEqual(partial, [], "these markers are missing from some of the languages offered");
});

test("every label a panel writes as a literal is in the catalogue, in every language offered", () => {
  const literals = literalsPassedTo("label");
  assert.ok(literals.size > 80, `only ${literals.size} label literals were found; the scan has lost what it reads`);
  const { missing, partial } = unfinished(labelled, literals);
  assert.deepEqual(missing, [], "these labels read in English whatever language is chosen");
  assert.deepEqual(partial, [], "these labels are missing from some of the languages offered");
});

test("the scan reads what the panels actually pass, including both arms of a choice", () => {
  // So the two tests above cannot pass by finding nothing: markers the reviewer named, both arms of a
  // choice between literals, a table looked up by key, one upper-cased from a table another file exports,
  // and labels.
  const markers = literalsPassedTo("chip");
  for (const text of ["CLEAN", "NOT RUN", "NO SCALE RECORDED", "SCALE PENDING", "SET TO NOTHING", "NEEDS DATA"]) {
    assert.ok(markers.has(text), `${text} was not found among the markers`);
  }
  const labels = literalsPassedTo("label");
  for (const text of ["hang on", "well", "as recorded"]) assert.ok(labels.has(text), `${text} was not found among the labels`);
});

test("text in Chinese, Japanese or Korean is written only in the catalogue", () => {
  // The catalogue, and the journey's copy that adds its entries to it, are where translations live.
  const catalogues = new Set(["i18n.ts", "research-journey-copy.ts"]);
  const written = [];
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  for (const [name, file] of parsed) {
    if (catalogues.has(name)) continue;
    const visit = (node) => {
      // Comments are not nodes, so what is read here is what the page can show.
      const text = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
        || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text : null;
      if (text !== null && cjk.test(text)) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        written.push(`${name}:${line + 1} ${JSON.stringify(text.slice(0, 40))}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  assert.deepEqual(written, []);
});

test("a Chinese reader gets the markers and labels the reviewer found in English", () => {
  try {
    setLocale("zh-Hant");
    assert.equal(marker("NOT RUN"), MESSAGES["chip.notRun"]["zh-Hant"]);
    assert.notEqual(marker("CLEAN"), "CLEAN");
    assert.notEqual(labelled("hang on"), "hang on");
    setLocale("zh-Hans");
    assert.equal(marker("CLEAN"), MESSAGES["chip.clean"]["zh-Hans"]);
    assert.equal(labelled("well"), "井");
  } finally {
    setLocale("en");
  }
});
