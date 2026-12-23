#!/usr/bin/env node
/**
 * Rewrite every resource file in canonical form: keys sorted, two-space indent, trailing newline.
 *
 * The resource tests refuse anything else, because a file whose keys are in insertion order produces a
 * diff that moves lines around, and a reviewer reading a translation change should see only the
 * translation that changed.
 */
import { readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const messages = fileURLToPath(new URL("../messages", import.meta.url));
let rewritten = 0;
for (const code of readdirSync(messages)) {
  const directory = join(messages, code);
  if (!statSync(directory).isDirectory()) continue;
  for (const name of readdirSync(directory).filter((n) => n.endsWith(".json"))) {
    const path = join(directory, name);
    const text = readFileSync(path, "utf8");
    const sorted = Object.fromEntries(Object.entries(JSON.parse(text)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const canonical = `${JSON.stringify(sorted, null, 2)}\n`;
    if (canonical !== text) {
      writeFileSync(`${path}.${process.pid}.tmp`, canonical);
      renameSync(`${path}.${process.pid}.tmp`, path);
      rewritten += 1;
    }
  }
}
console.log(`formatted ${rewritten} resource file(s)`);
