import type { Correction } from "./corrections.js";
import { evaluationSet, HELD_BACK, trainingSet } from "./corrections.js";
import type { Example } from "./training.js";

export const MIN_HELD_OUT = 20;

export const MIN_CORRECTIONS = Math.ceil(MIN_HELD_OUT / HELD_BACK);

export function fittedAskPrompt(task: string, subjectId: string, context: string): string {
  return [
    `Task: ${task}.`,
    `Subject: ${subjectId}`,
    `What is known: ${context}`,
    "Answer with the correct value alone, or `none` if there is no correct value.",
  ].join("\n");
}

export const ABSTAIN = "none";

function exampleFrom(pair: { subjectId: string; task: string; context: string; target: string }): Example | null {
  const task = pair.task.trim();
  if (task === "") return null;
  const output = pair.target.trim() === "" ? ABSTAIN : pair.target.trim();
  return {
    input: fittedAskPrompt(task, pair.subjectId, pair.context ?? ""),
    output,

    label: "verified",
    evidence: [{ path: `correction:${pair.subjectId}`, state: "verified-by-user" }],
    modelClass: "small",
    persona: `${task}-specialist`,
    scope: "private",
  } as Example;
}

export function correctionExamples(corrections: readonly Correction[], fraction = HELD_BACK): Example[] {
  return trainingSet(corrections, fraction).flatMap((pair) => {
    const one = exampleFrom(pair);
    return one === null ? [] : Array.from({ length: Math.max(1, pair.weight) }, () => one);
  });
}

export function correctionEvaluation(corrections: readonly Correction[], fraction = HELD_BACK): Example[] {
  return evaluationSet(corrections, fraction).flatMap((pair) => {
    const one = exampleFrom(pair);
    return one === null ? [] : [one];
  });
}

export function whyNotFittable(corrections: readonly Correction[]): string | null {
  if (corrections.length < MIN_CORRECTIONS) {
    return (
      `${corrections.length} correction${corrections.length === 1 ? "" : "s"} recorded, and ${MIN_CORRECTIONS} are needed ` +
      `before a fit can be scored on a held-out slice of at least ${MIN_HELD_OUT}. Confirming or correcting ` +
      `what the system proposes is what builds this.`
    );
  }
  const corrected = corrections.filter((c) => c.verdict !== "confirmed");
  if (corrected.length === 0) {
    return (
      `All ${corrections.length} of your corrections are confirmations: the model was right every time you looked. ` +
      `There is nothing for a fit to learn from that, which is a good state rather than a broken one.`
    );
  }
  const held = correctionEvaluation(corrections);
  if (held.length < MIN_HELD_OUT) {
    return (
      `Only ${held.length} of these fall in the held-out slice and ${MIN_HELD_OUT} are needed. ` +
      `A percentage over ${held.length} examples moves too far on one item to act on.`
    );
  }
  return null;
}
