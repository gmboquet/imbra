import { appendFile, mkdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

import type { Example } from "./training.js";

export interface ImportedExample extends Example {

  from: string;
  at: string;
}

export function exampleDigest(example: Pick<Example, "input" | "output">): string {
  return createHash("sha256").update(`${example.input}${example.output}`).digest("hex").slice(0, 24);
}

export async function keepImported(
  file: string,
  examples: readonly Example[],
  from: string,
  at = new Date().toISOString(),
): Promise<{ added: number; alreadyHeld: number }> {
  const held = new Set((await readImported(file)).map((e) => exampleDigest(e)));
  const lines: string[] = [];
  let alreadyHeld = 0;
  for (const example of examples) {
    const digest = exampleDigest(example);
    if (held.has(digest)) {
      alreadyHeld++;
      continue;
    }
    held.add(digest);
    lines.push(JSON.stringify({ ...example, from, at } satisfies ImportedExample));
  }
  if (lines.length > 0) {
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, lines.join("\n") + "\n", "utf8");
  }
  return { added: lines.length, alreadyHeld };
}

export async function readImported(file: string): Promise<ImportedExample[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  const rows: ImportedExample[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<ImportedExample>;
      if (typeof row.input !== "string" || typeof row.output !== "string") continue;

      if (!Array.isArray(row.evidence) || row.evidence.length === 0) continue;
      rows.push(row as ImportedExample);
    } catch {

    }
  }
  return rows;
}
