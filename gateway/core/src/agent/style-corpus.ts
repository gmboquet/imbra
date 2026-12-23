import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { EventEnvelope } from "../contracts/index.js";
import { chosenBy, outcomeOfRun, readRouting, type ChosenBy, type RoutingLabel } from "./routing-outcomes.js";
import { credentialRules, redactText } from "./sharing.js";

export const MIN_APPROVED = 20;

export const MIN_REJECTED = 5;

export const MIN_HELD_OUT_FOR_PROMOTION = 20;

export const MAX_ANSWER_CHARS = 6_000;

export interface StyleExample {
  runId: string;
  at: string;
  objective: string;
  answer: string;

  model: string | null;

  provider: string | null;
  delivered: boolean;

  judgedBy: "person" | "next_message";

  note?: string;

  origin?: string;
  chosenBy: ChosenBy;
}

export interface StyleCorpus {
  examples: StyleExample[];
  approved: number;
  rejected: number;

  byPerson: number;

  byApi: number;

  unlabelled: number;

  skipped: Array<{ runId: string; because: string }>;
  fittable: boolean;

  because: string;
}

export async function buildStyleCorpus(
  routingPath: string,
  eventsFor: (runId: string) => Promise<readonly EventEnvelope[]>,
): Promise<StyleCorpus> {
  const records = await readRouting(routingPath);
  const said = await personLabels(routingPath);
  const rules = credentialRules();
  const skipped: StyleCorpus["skipped"] = [];
  const judged: StyleExample[] = [];
  let unlabelled = 0;
  for (const record of records) {
    const delivered = record.delivered;

    if (delivered === null && record.unlabelled === "set_aside") {
      skipped.push({ runId: record.runId, because: "set aside: the person said it should teach nothing" });
      continue;
    }
    if (delivered === null) {
      unlabelled += 1;
      continue;
    }
    const person = said.get(record.runId);

    if (!person && !outcomeOfRun(record.did).awaitsVerdict) {
      skipped.push({
        runId: record.runId,
        because: "the verdict is the run's own status, which judges the run and not the reply",
      });
      continue;
    }

    if (record.asked.comparison && !person) {
      skipped.push({
        runId: record.runId,
        because: "a comparison: one message answered by several models, so the verdict lands on all of them at once",
      });
      continue;
    }
    if (record.asked.operation === "image_generation") {

      skipped.push({
        runId: record.runId,
        because: "the reply is a picture, and its text was written by the runtime rather than the model",
      });
      continue;
    }
    const events = [...(await eventsFor(record.runId))].sort((a, b) => a.sequence - b.sequence);
    const submitted = events.find((e) => e.event_type === "problem.submitted")?.payload["objective"];
    const replied = events.findLast((e) => e.event_type === "assistant.completed")?.payload["text"];
    const selection = events.findLast((e) => e.event_type === "model_selected")?.payload;
    const selected = selection?.["model"];
    const selectedProvider = selection?.["provider"];

    const objective = typeof submitted === "string" && submitted.trim() !== "" ? submitted : record.objective;
    if (objective.trim() === "") {
      skipped.push({ runId: record.runId, because: "no message is recorded for the run" });
      continue;
    }
    if (typeof replied !== "string") {
      skipped.push({ runId: record.runId, because: "no reply is recorded for the run" });
      continue;
    }
    if (replied.trim() === "") {
      skipped.push({ runId: record.runId, because: "the reply is empty" });
      continue;
    }

    const note = person?.note?.trim() ? redactText(person.note.trim(), rules).text : undefined;
    judged.push({
      runId: record.runId,
      at: record.at,
      objective: redactText(objective, rules).text,
      answer: clip(redactText(replied, rules).text),
      model: typeof selected === "string" && selected !== "" ? selected : record.chose?.model ?? null,
      provider: typeof selectedProvider === "string" && selectedProvider !== "" ? selectedProvider : record.chose?.provider ?? null,
      delivered,
      judgedBy: person ? "person" : "next_message",
      ...(note ? { note } : {}),
      ...(person?.origin ? { origin: person.origin } : {}),
      chosenBy: chosenBy(record),
    });
  }
  const latest = new Map<string, StyleExample>();
  for (const example of judged) {
    const key = JSON.stringify([example.objective, example.answer]);
    const held = latest.get(key);
    if (held && held.at > example.at) {
      skipped.push({ runId: example.runId, because: `the same exchange was judged again later, in ${held.runId}` });
      continue;
    }
    if (held) skipped.push({ runId: held.runId, because: `the same exchange was judged again later, in ${example.runId}` });
    latest.set(key, example);
  }
  const examples = [...latest.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const approved = examples.filter((e) => e.delivered).length;
  const rejected = examples.length - approved;
  const byPerson = examples.filter((e) => e.judgedBy === "person" && e.origin !== undefined).length;
  const byApi = examples.filter((e) => e.judgedBy === "person" && e.origin === undefined).length;
  return {
    examples,
    approved,
    rejected,
    byPerson,
    byApi,
    unlabelled,
    skipped,
    fittable: approved >= MIN_APPROVED && rejected >= MIN_REJECTED,
    because: whyOf(approved, rejected),
  };
}

export async function writeStyleCorpus(path: string, corpus: StyleCorpus): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  const lines = corpus.examples.map((example) => JSON.stringify(example));
  await writeFile(temporary, lines.length === 0 ? "" : `${lines.join("\n")}\n`, "utf8");
  await rename(temporary, path);
}

export function styleCorpusExtension(corpus: StyleCorpus): {
  approved: number;
  rejected: number;
  by_person: number;
  by_api: number;
  unlabelled: number;
  need_approved: number;
  need_rejected: number;
  fittable: boolean;
  because: string;
} {
  return {
    approved: corpus.approved,
    rejected: corpus.rejected,
    by_person: corpus.byPerson,
    by_api: corpus.byApi,
    unlabelled: corpus.unlabelled,

    need_approved: MIN_APPROVED,
    need_rejected: MIN_REJECTED,
    fittable: corpus.fittable,
    because: corpus.because,
  };
}

async function personLabels(path: string): Promise<Map<string, RoutingLabel>> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const labels = new Map<string, RoutingLabel>();
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object") continue;
    const held = parsed as Partial<RoutingLabel>;
    if (held.kind !== "label" || held.source !== "person") continue;
    if (typeof held.runId !== "string" || typeof held.delivered !== "boolean") continue;
    labels.set(held.runId, held as RoutingLabel);
  }
  return labels;
}

function clip(text: string): string {
  return text.length > MAX_ANSWER_CHARS
    ? `${text.slice(0, MAX_ANSWER_CHARS)}\n[Reply truncated at ${MAX_ANSWER_CHARS} characters.]`
    : text;
}

function whyOf(approved: number, rejected: number): string {
  const bar = `${MIN_APPROVED} approved with at least ${MIN_REJECTED} rejected`;
  if (approved + rejected === 0) return `no judged exchanges yet; a style specialist needs ${bar}.`;
  const have = `${approved} approved and ${rejected} rejected exchanges`;
  if (approved >= MIN_APPROVED && rejected >= MIN_REJECTED) {

    return `${have}, which clears the bar of ${bar}. A fit can run and report its number; the gate promotes only on ` +
      `${MIN_HELD_OUT_FOR_PROMOTION} held-out exchanges, a fifth of the corpus, so a build can serve once about ` +
      `${MIN_HELD_OUT_FOR_PROMOTION * 5} are approved.`;
  }
  return `${have}; a style specialist needs ${bar}.`;
}
