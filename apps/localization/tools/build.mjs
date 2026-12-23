#!/usr/bin/env node
/**
 * Build the localization package: the runtime, one module per locale, and the key types.
 *
 * Sources are `src/*.ts` (the runtime), `locales.json` (which languages exist) and
 * `messages/<locale>/<namespace>.json` (what the interface says). Output goes to `dist/`, which is
 * build output and never edited:
 *
 * - `dist/*.js` — the runtime, with types stripped.
 * - `dist/locales.js` — the locale list, as a module a browser can import without JSON modules.
 * - `dist/messages/<locale>.js` — every namespace for that locale merged into one frozen object.
 *   Missing keys are simply absent; the runtime falls back to English and the resource tests fail.
 * - `dist/messages/qps-ploc.js` — the pseudo-locale, generated from English.
 * - `dist/keys.d.ts` — every English key with the values it takes, so a typo in a key or a missing
 *   value is a compile error in the code that asks for it.
 *
 * The build refuses what cannot be a resource at all — a file that is not JSON, a value that is not a
 * string, a key filed under the wrong namespace, a message English itself cannot parse. Whether the
 * translations are complete and faithful is the tests' job (`tests/resources.test.mjs`), so that a
 * developer can build with an untranslated string and still be told, loudly, that it is untranslated.
 */
import { mkdir, readFile, readdir, rename, rm, writeFile as writeInPlace } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");

/**
 * Write by renaming a finished file into place, so a compiler or test reading `dist/` while another
 * process rebuilds it sees the old file or the new one, never a missing or half-written one.
 */
const written = new Set();
async function writeFile(path, contents) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeInPlace(temporary, contents);
  await rename(temporary, path);
  written.add(path);
}

/** Remove what this build did not write (a deleted locale, a renamed module), after everything new is in place. */
async function removeStale(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await removeStale(path);
    else if (!written.has(path) && !entry.name.endsWith(".tmp")) await rm(path, { force: true });
  }
}

export async function readLocales() {
  return JSON.parse(await readFile(join(root, "locales.json"), "utf8"));
}

/** Every namespace file for a locale, as `{ namespace: { key: message } }`. Throws on anything malformed. */
export async function readNamespaces(code) {
  const directory = join(root, "messages", code);
  let names = [];
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return {};
  }
  const namespaces = {};
  for (const name of names) {
    const namespace = name.slice(0, -".json".length);
    const path = join("messages", code, name);
    let parsed;
    try {
      parsed = JSON.parse(await readFile(join(directory, name), "utf8"));
    } catch (error) {
      throw new Error(`${path} is not valid JSON: ${error.message}`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${path} must hold one object of key → message`);
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string") throw new Error(`${path}: "${key}" is not a string`);
      if (!key.startsWith(`${namespace}.`)) throw new Error(`${path}: "${key}" belongs in ${key.split(".")[0]}.json`);
    }
    namespaces[namespace] = parsed;
  }
  return namespaces;
}

export function merge(namespaces) {
  const merged = {};
  for (const namespace of Object.keys(namespaces).sort()) Object.assign(merged, namespaces[namespace]);
  return merged;
}

function typeFor(kinds) {
  if (kinds.has("plural") || kinds.has("selectordinal") || kinds.has("number")) return "number";
  if (kinds.has("date") || kinds.has("time")) return "Date | number | string";
  if (kinds.has("select")) return "string";
  return "string | number";
}

async function build() {
  await mkdir(join(dist, "messages"), { recursive: true });

  for (const name of (await readdir(join(root, "src"))).filter((n) => n.endsWith(".ts") && !n.endsWith(".d.ts")).sort()) {
    const source = await readFile(join(root, "src", name), "utf8");
    const output = stripTypeScriptTypes(source, { mode: "strip", sourceUrl: `src/${name}` });
    await writeFile(join(dist, name.replace(/\.ts$/, ".js")), `// Generated from src/${name}; do not edit.\n${output}`);
  }

  const { locales, source } = await readLocales();
  await writeFile(
    join(dist, "locales.js"),
    `// Generated from locales.json; do not edit.\nexport const SOURCE_LOCALE = ${JSON.stringify(source)};\n` +
      `export const LOCALES = Object.freeze(${JSON.stringify(locales.map((l) => Object.freeze(l)), null, 2)}.map(Object.freeze));\n`,
  );

  const { parseMessage, argumentsOf } = await import(pathToFileURL(join(dist, "message-format.js")).href);
  const { pseudoLocalize, PSEUDO_LOCALE } = await import(pathToFileURL(join(dist, "pseudo.js")).href);

  const english = merge(await readNamespaces(source));
  for (const [key, message] of Object.entries(english)) {
    try {
      parseMessage(message);
    } catch (error) {
      throw new Error(`English message "${key}" does not parse: ${error.message}`);
    }
  }

  const write = async (code, messages) => {
    const sorted = Object.fromEntries(Object.entries(messages).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    await writeFile(
      join(dist, "messages", `${code}.js`),
      `// Generated from messages/${code}/*.json; do not edit.\nexport default Object.freeze(${JSON.stringify(sorted)});\n`,
    );
    await writeFile(
      join(dist, "messages", `${code}.d.ts`),
      `// Generated; do not edit.\ndeclare const messages: Readonly<Record<string, string>>;\nexport default messages;\n`,
    );
  };

  for (const { code } of locales) await write(code, code === source ? english : merge(await readNamespaces(code)));
  await write(PSEUDO_LOCALE, Object.fromEntries(Object.entries(english).map(([key, message]) => [key, pseudoLocalize(message)])));

  const lines = Object.entries(english)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, message]) => {
      const args = [...argumentsOf(parseMessage(message))].sort(([a], [b]) => (a < b ? -1 : 1));
      const shape = args.length === 0 ? "{}" : `{ ${args.map(([name, kinds]) => `${name}: ${typeFor(kinds)}`).join("; ")} }`;
      return `  ${JSON.stringify(key)}: ${shape};`;
    });
  await writeFile(
    join(dist, "keys.d.ts"),
    `// Generated from messages/${source}/*.json; do not edit.\n` +
      `/** Every message key, with the values its English message reads. */\n` +
      `export interface MessageArguments {\n${lines.join("\n")}\n}\n` +
      `export type MessageKey = keyof MessageArguments;\n`,
  );

  await removeStale(dist);
  return { keys: Object.keys(english).length, locales: locales.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { keys, locales } = await build();
    console.log(`localization: ${keys} messages, ${locales} locales and the pseudo-locale built into dist/`);
  } catch (error) {
    console.error(`localization build failed: ${error.message}`);
    process.exit(1);
  }
}
