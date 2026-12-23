import { readFile } from "node:fs/promises";

import { withoutRecognitionCaveat } from "./optical-text.js";
import type { Example } from "./training.js";

export interface CorrectedPage {

  recognised: string;

  truth: string;
  at: string;

  item: string;

  source?: string;
}

export async function readCorrectedPages(path: string): Promise<CorrectedPage[]> {
  const raw = await readFile(path, "utf8").catch(() => "");
  const rows: CorrectedPage[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<CorrectedPage>;
      if (typeof row.recognised !== "string" || typeof row.truth !== "string") continue;
      if (typeof row.item !== "string" || row.truth.trim() === "") continue;

      const truth = withoutRecognitionCaveat(row.truth);
      if (truth.trim() === "") continue;
      rows.push({
        recognised: withoutRecognitionCaveat(row.recognised),
        truth,
        item: row.item,
        at: String(row.at ?? ""),
        ...(typeof row.source === "string" && row.source !== "" ? { source: row.source } : {}),
      });
    } catch {

    }
  }

  const newest = new Map<string, CorrectedPage>();
  for (const row of rows) {
    const held = newest.get(row.item);
    if (!held || row.at >= held.at) newest.set(row.item, row);
  }
  return [...newest.values()];
}

export function pageCorrections(pages: readonly CorrectedPage[]): Example[] {
  return pages
    .filter((page) => page.recognised.trim() !== page.truth.trim())
    .map((page) => ({
      input:
        "A recogniser read this from a scanned page. Correct it to what the page says, " +
        `changing nothing that is already right.\n\n${page.recognised}`,
      output: page.truth,

      label: "verified" as const,
      evidence: [{ path: page.item, state: "corrected by hand" }],
      persona: "reader",
      modelClass: "small" as const,

      scope: "private" as const,
    }));
}

export function trainableReader(engine: string | null): boolean {
  if (engine === null) return false;

  return !/tesseract|apple-vision|Vision\.framework/i.test(engine);
}
