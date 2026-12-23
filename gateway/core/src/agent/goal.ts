import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface Goal {

  text: string;

  setAt: string;

  acceptance?: { confidenceTarget?: number; requiresEvidence?: boolean };
}

const CURRENT = "goal.json";
const HISTORY = "goals.jsonl";

export function readGoal(value: unknown): Goal | null {
  if (typeof value !== "object" || value === null) return null;
  const held = value as Record<string, unknown>;
  const text = typeof held["text"] === "string" ? held["text"].trim() : "";
  if (text === "") return null;
  const setAt = typeof held["setAt"] === "string" ? held["setAt"] : new Date(0).toISOString();
  const raw = held["acceptance"];
  const acceptance = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : undefined;
  const target = acceptance && typeof acceptance["confidenceTarget"] === "number" ? acceptance["confidenceTarget"] : undefined;
  const evidence = acceptance && typeof acceptance["requiresEvidence"] === "boolean" ? acceptance["requiresEvidence"] : undefined;
  const kept = target !== undefined && target > 0 && target <= 1 ? { confidenceTarget: target } : {};
  const both = { ...kept, ...(evidence === undefined ? {} : { requiresEvidence: evidence }) };
  return { text, setAt, ...(Object.keys(both).length > 0 ? { acceptance: both } : {}) };
}

export async function currentGoal(root: string): Promise<Goal | null> {
  try {
    return readGoal(JSON.parse(await readFile(join(root, CURRENT), "utf8")));
  } catch {
    return null;
  }
}

export async function setGoal(root: string, goal: Goal | null, by = "you"): Promise<Goal | null> {
  await mkdir(dirname(join(root, CURRENT)), { recursive: true });
  const at = new Date().toISOString();
  if (goal === null) {
    await writeFile(join(root, `${CURRENT}.tmp`), JSON.stringify({}, null, 1), "utf8");
    await rename(join(root, `${CURRENT}.tmp`), join(root, CURRENT));
    await appendFile(join(root, HISTORY), `${JSON.stringify({ at, by, cleared: true })}\n`, "utf8");
    return null;
  }
  const kept: Goal = { ...goal, setAt: goal.setAt || at };
  await writeFile(join(root, `${CURRENT}.tmp`), JSON.stringify(kept, null, 1), "utf8");
  await rename(join(root, `${CURRENT}.tmp`), join(root, CURRENT));
  await appendFile(join(root, HISTORY), `${JSON.stringify({ at, by, ...kept })}\n`, "utf8");
  return kept;
}

export function goalForModel(goal: Goal | null): string {
  if (goal === null) return "";
  const standard = goal.acceptance?.requiresEvidence === true
    ? " Work under it is expected to cite its evidence."
    : "";
  const target = goal.acceptance?.confidenceTarget !== undefined
    ? ` Its standard of confidence is ${goal.acceptance.confidenceTarget}.`
    : "";
  return (
    `This workspace has a standing goal, set ${goal.setAt.slice(0, 10)}: ${goal.text}\n` +
    `It is the standard this work is measured against, not the request in front of you.${standard}${target}`
  );
}
