import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Prediction } from "./calibration.js";
import type { ModelClass } from "./tiers.js";

export interface Judgement {
  at: string;

  item: string;

  predicted: number;

  correct: boolean;

  basis: string | null;
}

export async function appendJudgement(path: string, judgement: Judgement): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(judgement)}\n`, "utf8");
}

export async function readJudgements(path: string): Promise<Judgement[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {

    return [];
  }
  const out: Judgement[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const held = JSON.parse(line) as Partial<Judgement>;
      if (typeof held.at !== "string" || typeof held.item !== "string") continue;
      if (typeof held.predicted !== "number" || !Number.isFinite(held.predicted)) continue;
      out.push({
        at: held.at,
        item: held.item,
        predicted: Math.min(1, Math.max(0, held.predicted)),
        correct: held.correct === true,
        basis: typeof held.basis === "string" ? held.basis : null,
      });
    } catch {

    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

function classOf(basis: string | null): ModelClass {

  return basis === "decoded" ? "frontier" : basis === "described" ? "mid" : "small";
}

export function judgementPredictions(judgements: readonly Judgement[]): Prediction[] {
  const seen = new Map<ModelClass, number>();
  const out: Prediction[] = [];
  for (const judgement of judgements) {
    const modelClass = classOf(judgement.basis);
    out.push({
      modelClass,
      predicted: judgement.predicted,
      priorChecks: seen.get(modelClass) ?? 0,
      passed: judgement.correct,
      at: judgement.at,
    });
    seen.set(modelClass, (seen.get(modelClass) ?? 0) + 1);
  }
  return out;
}
