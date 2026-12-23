import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

export class CorrectionError extends Error {}

export type Verdict = "confirmed" | "corrected" | "dismissed";

export interface Correction {

  subjectId: string;

  task: string;
  verdict: Verdict;

  proposed: string;

  actual: string | null;

  context: string;
  model: string | null;
  at: string;
}

export interface TrainingPair {
  subjectId: string;
  task: string;
  context: string;
  target: string;

  weight: number;
}

export const HELD_BACK = 0.2;

export const WEIGHT: Record<Verdict, number> = { corrected: 3, dismissed: 2, confirmed: 1 };

export function heldBack(subjectId: string, fraction = HELD_BACK): boolean {
  const digest = createHash("sha256").update(subjectId).digest();
  return (digest.readUInt32BE(0) / 0xffff_ffff) < fraction;
}

export class CorrectionLog {
  private readonly path: string;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "traces", "corrections.jsonl");
  }

  async record(correction: Omit<Correction, "at"> & { at?: string }): Promise<void> {
    const row: Correction = { ...correction, at: correction.at ?? new Date().toISOString() };
    if (row.subjectId.trim() === "" || row.task.trim() === "") {
      throw new CorrectionError("a correction needs a subject and a task");
    }
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(row)}\n`, "utf8");
  }

  async all(): Promise<Correction[]> {
    try {
      const text = await readFile(this.path, "utf8");
      return text.split("\n").flatMap((line) => {
        if (line.trim() === "") return [];
        try {
          const row = JSON.parse(line) as Correction;
          return typeof row.subjectId === "string" && typeof row.task === "string" ? [row] : [];
        } catch {

          return [];
        }
      });
    } catch {
      return [];
    }
  }

  async latest(): Promise<Correction[]> {
    const rows = await this.all();
    const byId = new Map<string, Correction>();
    for (const row of rows) {
      const key = `${row.task} ${row.subjectId}`;
      const held = byId.get(key);
      if (!held || row.at >= held.at) byId.set(key, row);
    }
    return [...byId.values()];
  }
}

export function trainingSet(corrections: readonly Correction[], fraction = HELD_BACK): TrainingPair[] {
  return corrections
    .filter((c) => !heldBack(c.subjectId, fraction))
    .flatMap((c) => {

      const target = c.verdict === "dismissed" ? "" : c.actual ?? c.proposed;
      if (c.verdict !== "dismissed" && target.trim() === "") return [];
      return [{ subjectId: c.subjectId, task: c.task, context: c.context, target, weight: WEIGHT[c.verdict] }];
    });
}

export function evaluationSet(corrections: readonly Correction[], fraction = HELD_BACK): TrainingPair[] {
  return corrections
    .filter((c) => heldBack(c.subjectId, fraction))
    .map((c) => ({
      subjectId: c.subjectId, task: c.task, context: c.context,
      target: c.verdict === "dismissed" ? "" : c.actual ?? c.proposed,
      weight: WEIGHT[c.verdict],
    }));
}

export interface GateResult {
  passed: boolean;
  candidate: number;
  incumbent: number;
  examples: number;
  because: string;
}

export function gate(
  candidateCorrect: number,
  incumbentCorrect: number,
  examples: number,
  options: { minimumExamples?: number; margin?: number } = {},
): GateResult {
  const minimum = options.minimumExamples ?? 30;
  const candidate = examples === 0 ? 0 : candidateCorrect / examples;
  const incumbent = examples === 0 ? 0 : incumbentCorrect / examples;

  const margin = options.margin ?? Math.max(0.01, examples === 0 ? 0 : 1 / examples);

  if (examples < minimum) {
    return {
      passed: false, candidate, incumbent, examples,
      because: `Only ${examples} held-back example${examples === 1 ? "" : "s"}; ${minimum} are needed before a score means anything. Keep correcting and this passes on its own.`,
    };
  }
  if (candidate <= incumbent + margin) {
    return {
      passed: false, candidate, incumbent, examples,
      because: `The new adapter scored ${(candidate * 100).toFixed(1)}% against the current ${(incumbent * 100).toFixed(1)}% on ${examples} examples it never trained on — inside the ${(margin * 100).toFixed(1)}% that one example is worth, so the current one stays.`,
    };
  }
  return {
    passed: true, candidate, incumbent, examples,
    because: `${(candidate * 100).toFixed(1)}% against ${(incumbent * 100).toFixed(1)}% on ${examples} held-back examples. Worth shipping.`,
  };
}

export function readiness(corrections: readonly Correction[], fraction = HELD_BACK): string {
  const total = corrections.length;
  if (total === 0) return "Nothing has been corrected yet, so there is nothing to learn from.";
  const train = trainingSet(corrections, fraction).length;
  const evaluate = evaluationSet(corrections, fraction).length;
  const byVerdict = corrections.reduce<Record<string, number>>(
    (counts, c) => ({ ...counts, [c.verdict]: (counts[c.verdict] ?? 0) + 1 }), {});
  const parts = [
    `${total} correction${total === 1 ? "" : "s"}: ${Object.entries(byVerdict).map(([v, n]) => `${n} ${v}`).join(", ")}.`,
    `${train} to fit on, ${evaluate} held back and never trained on.`,
  ];
  if (evaluate < 30) parts.push(`The held-back slice needs ${30 - evaluate} more before a fitted adapter can be judged.`);
  return parts.join(" ");
}
