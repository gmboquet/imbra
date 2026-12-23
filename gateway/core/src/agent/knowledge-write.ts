import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  sealKnowledgeBundle,
  validateKnowledgeBundle,
  validateKnowledgeDeltaProposal,
  type KnowledgeBundle,
  type KnowledgeDelta,
  type KnowledgeGap,
  type KnowledgeItem,
} from "../knowledge.js";
import type { Tool, ToolResult } from "../tools/types.js";
import { knowledgeStoreAt, type KnowledgeSnapshot } from "./knowledge-cache.js";
import { fileSourceRoot, type KnowledgeSource } from "./knowledge-context.js";
import { credentialRules, redactDeep, redactText } from "./sharing.js";
import type { ModelClass } from "./tiers.js";

export interface Contribution {
  id: string;
  kind: KnowledgeItem["kind"];
  modality: KnowledgeItem["modality"];

  text: string;
  payload?: unknown;

  derivedFrom?: string[];

  supersedes?: string[];

  uncertainty?: Record<string, unknown>;

  metadata?: Record<string, unknown>;
}

export interface GapReport {
  id: string;
  question: string;
  acceptanceCriteria?: string[];
  priority?: number;
}

export interface SkillDraft {
  name: string;
  description: string;
  body: string;
}

export interface PendingWrites {
  contributions: Contribution[];
  gaps: GapReport[];
  skills: SkillDraft[];
}

export interface KnowledgeSink {

  applyDelta(delta: KnowledgeDelta): Promise<void>;

  currentBundle(): Promise<KnowledgeBundle>;
}

const CAPTION_EXEMPT = new Set<KnowledgeItem["modality"]>(["text", "code", "structured"]);

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export const READER_VERSION = "1.0.0";

export function runUri(runId: string): string {
  return `mixle-agent://run/${runId}`;
}

export function itemFromContribution(c: Contribution, producedBy: string, runId?: string): KnowledgeItem {
  const payload = c.payload !== undefined ? c.payload : { text: c.text };
  const at = new Date().toISOString();
  const item: KnowledgeItem = {
    id: c.id,
    kind: c.kind,
    modality: c.modality,
    schema_uri: "https://mixle.dev/schema/agent-contribution",
    content_hash: sha256(JSON.stringify(payload)),
    payload,
    text_surface: c.text,

    provenance: [
      { uri: `agent://${producedBy}` },
      ...(runId ? [{ uri: runUri(runId), captured_at: at }] : []),
    ],

    metadata: {
      ...(c.metadata ?? {}), operator: producedBy, operator_version: READER_VERSION,
      ...(runId ? { run_id: runId } : {}),
    },
    ...(c.derivedFrom?.length
      ? { relations: c.derivedFrom.map((target_id) => ({ predicate: "derived_from", target_id })) }
      : {}),
    ...(c.supersedes?.length ? { supersedes: c.supersedes } : {}),

    ...(c.uncertainty ? { uncertainty: c.uncertainty } : {}),
    created_at: at,
  };
  return item;
}

export function gapFromReport(g: GapReport, owner: string): KnowledgeGap {
  const now = new Date().toISOString();
  return {
    id: g.id,
    question: g.question,
    ...(g.acceptanceCriteria?.length ? { acceptance_criteria: g.acceptanceCriteria } : {}),
    ...(g.priority != null ? { priority: g.priority } : {}),
    status: "open",
    owner,
    created_at: now,
    updated_at: now,
  };
}

export async function buildDelta(
  sink: KnowledgeSink,
  writes: PendingWrites,

  producer: { persona: string; modelClass: ModelClass; model?: string; runId?: string },
): Promise<KnowledgeDelta> {
  const base = await sink.currentBundle();
  const producedBy = `persona:${producer.persona}:${producer.modelClass}`;

  const rules = credentialRules();
  const contributions = writes.contributions.map((c) => ({
    ...c,
    text: redactText(c.text, rules).text,
    ...(c.payload === undefined ? {} : { payload: redactDeep(c.payload, rules).value }),
  }));
  const proposal = {
    base_bundle_id: base.id,
    base_revision: base.revision ?? 1,
    produced_by: producedBy,
    ...(producer.model ? { model_version: producer.model } : {}),
    add_items: contributions.map((c) => itemFromContribution(c, producedBy, producer.runId)),

    add_gaps: writes.gaps.map((g) =>
      gapFromReport({ ...g, question: redactText(g.question, rules).text }, producedBy),
    ),
    supersede_item_ids: [...new Set(contributions.flatMap((c) => c.supersedes ?? []))],
    schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  };

  return validateKnowledgeDeltaProposal(base, proposal);
}

export function gapsOf(deltas: readonly KnowledgeDelta[]): KnowledgeGap[] {
  let gaps: KnowledgeGap[] = [];
  for (const d of deltas) {
    gaps = [...gaps, ...(d.add_gaps ?? [])];
    for (const upd of d.gap_updates ?? []) {
      gaps = gaps.map((g) =>
        g.id === upd.gap_id
          ? {
              ...g,
              status: upd.status,
              ...(upd.attempt ? { attempts: [...(g.attempts ?? []), upd.attempt] } : {}),
              ...(upd.resolved_by_item_ids ? { resolved_by_item_ids: upd.resolved_by_item_ids } : {}),
            }
          : g,
      );
    }
  }
  return gaps;
}

const storeBundles = new WeakMap<KnowledgeSnapshot, KnowledgeBundle>();

function storeBundle(now: KnowledgeSnapshot): KnowledgeBundle {
  const held = storeBundles.get(now);
  if (held) return held;

  if (now.substrateError) throw now.substrateError;
  if (now.deltas === null) throw now.historyError ?? new Error("the knowledge store's history could not be read");
  const bundle = sealKnowledgeBundle({
    id: "store",
    project_id: "imbra-gateway",
    task: "knowledge store",
    target_kind: "store",

    revision: now.deltas.length + 1,
    items: now.items,
    gaps: gapsOf(now.deltas),
    schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  });
  storeBundles.set(now, bundle);
  return bundle;
}

const DELTA_NUMBERS_TRIED = 1_000;

const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

function nextDeltaNumber(names: readonly string[]): number {
  let last = names.length;
  for (const name of names) {
    const numbered = /^(\d+)\.json$/.exec(name);
    if (numbered) last = Math.max(last, Number(numbered[1]));
  }
  return last + 1;
}

async function takeName(written: string, target: string, text: string): Promise<boolean> {
  try {
    await link(written, target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "EEXIST") return false;
    if (!NO_HARD_LINKS.has(code)) throw error;
  }
  try {
    await writeFile(target, text, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

function asideOf(target: string): string {
  return join(dirname(target), `.${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
}

export function createFileKnowledgeSink(root: string, source: KnowledgeSource): KnowledgeSink {

  const store = knowledgeStoreAt(root);
  const shared = fileSourceRoot(source) === store.root;

  let held: { bundle: KnowledgeBundle; deltas: number } | null = null;
  const deltaNames = async (): Promise<string[]> =>
    (await readdir(join(root, "deltas")).catch(() => [] as string[])).filter((name) => name.endsWith(".json"));
  const sink: KnowledgeSink = {
    async currentBundle(): Promise<KnowledgeBundle> {
      if (shared) return storeBundle(await store.snapshot());
      const onDisk = (await deltaNames()).length;
      if (held !== null && held.deltas === onDisk) return held.bundle;
      const items = source.listItems ? await source.listItems() : [];
      const deltas = source.listDeltas ? await source.listDeltas(items) : [];

      const gaps = gapsOf(deltas);
      const bundle = validateKnowledgeBundle({
        id: "store",
        project_id: "imbra-gateway",
        task: "knowledge store",
        target_kind: "store",
        revision: deltas.length + 1,
        items,
        gaps,
        schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
      });
      held = { bundle, deltas: deltas.length === onDisk ? onDisk : -1 };
      return bundle;
    },

    async applyDelta(delta: KnowledgeDelta): Promise<void> {

      for (const item of delta.add_items ?? []) {
        if (!CAPTION_EXEMPT.has(item.modality) && !(item.text_surface ?? "").trim()) {
          throw new Error(
            `knowledge item "${item.id}" (${item.modality}) needs a text_surface caption — one sentence ` +
              `saying what it shows — or search can never find it and no delegate can read it as prose`,
          );
        }
        if (item.id.includes("/") || item.id.includes("\\") || item.id.includes("..")) {
          throw new Error(`invalid knowledge item id "${item.id}"`);
        }
      }
      await mkdir(join(root, "items"), { recursive: true });
      await mkdir(join(root, "deltas"), { recursive: true });
      const listed = await deltaNames();

      let writing = delta;
      if ((delta.base_revision ?? 1) !== listed.length + 1) {
        const now = await sink.currentBundle();
        writing = validateKnowledgeDeltaProposal(now, { ...delta, base_bundle_id: now.id, base_revision: now.revision ?? 1 });
      }

      const first = nextDeltaNumber(listed);
      let at = first;

      await store.follow(async () => {
        const written: string[] = [];
        const aside: string[] = [];
        try {
          for (const item of writing.add_items ?? []) {
            const path = join(root, "items", `${item.id}.json`);
            const text = JSON.stringify(item, null, 1);
            const tmp = asideOf(path);
            aside.push(tmp);
            await writeFile(tmp, text, "utf8");
            if (!(await takeName(tmp, path, text))) {
              throw new Error(`Knowledge item id collision: ${item.id} is already on disk, written since this delta was proposed or not readable`);
            }
            written.push(path);
          }
          const text = JSON.stringify(writing, null, 1);
          const tmp = asideOf(join(root, "deltas", "delta.json"));
          aside.push(tmp);
          await writeFile(tmp, text, "utf8");

          while (!(await takeName(tmp, join(root, "deltas", `${String(at).padStart(4, "0")}.json`), text))) {
            at += 1;
            if (at - first >= DELTA_NUMBERS_TRIED) throw new Error(`no free delta number from ${first} to ${at} in ${join(root, "deltas")}`);
          }
          return { items: written.map((path) => basename(path)), delta: `${String(at).padStart(4, "0")}.json` };
        } catch (error) {

          for (const path of written) await unlink(path).catch(() => undefined);
          throw error;
        } finally {
          for (const tmp of aside) await unlink(tmp).catch(() => undefined);
        }
      });

      const touchesGaps = (writing.add_gaps?.length ?? 0) > 0 || (writing.gap_updates?.length ?? 0) > 0;
      held = held !== null && held.deltas === listed.length && at === first && !touchesGaps
        ? { bundle: { ...held.bundle, revision: (held.bundle.revision ?? 1) + 1, items: [...(held.bundle.items ?? []), ...(writing.add_items ?? [])] }, deltas: listed.length + 1 }
        : null;
    },
  };
  return sink;
}

export function createKnowledgeWriteTools(pending: PendingWrites): Tool[] {
  const contribute: Tool = {
    name: "contribute_knowledge",
    mutating: true,
    description:
      "Record something you produced or established — a finding, a summary, a table — so the fleet can " +
      "reuse it. It enters the shared knowledge store only if the runtime verifies your work.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Stable id, e.g. `loader-call-sites-2026-08`." },
        kind: { type: "string", description: "One of: document, dataset, table, model, evaluation, trace, artifact." },
        modality: { type: "string", description: "One of: text, table, code, structured, model." },
        text: { type: "string", description: "The finding, in prose. This is what other agents will read." },
        payload: { type: "object", description: "Optional structured form of the same finding." },
        derivedFrom: { type: "array", items: { type: "string" }, description: "Store item ids this was derived from." },
        supersedes: { type: "array", items: { type: "string" }, description: "Store item ids this replaces." },
      },
      required: ["id", "kind", "modality", "text"],
    },
    async run(input): Promise<ToolResult> {
      const id = String(input["id"] ?? "").trim();
      const text = String(input["text"] ?? "").trim();
      if (!id || !text) return { output: "contribute_knowledge: `id` and `text` are required.", isError: true };
      const list = (k: string): string[] =>
        Array.isArray(input[k]) ? (input[k] as unknown[]).map(String).filter(Boolean) : [];
      pending.contributions.push({
        id,
        kind: String(input["kind"] ?? "document") as KnowledgeItem["kind"],
        modality: String(input["modality"] ?? "text") as KnowledgeItem["modality"],
        text,
        ...(input["payload"] && typeof input["payload"] === "object" ? { payload: input["payload"] } : {}),
        ...(list("derivedFrom").length ? { derivedFrom: list("derivedFrom") } : {}),
        ...(list("supersedes").length ? { supersedes: list("supersedes") } : {}),
      });
      return { output: `Recorded contribution "${id}". It will be added to the store if this piece verifies.` };
    },
  };

  const gap: Tool = {
    name: "record_gap",
    mutating: true,
    description:
      "Record something you needed and could not get — data that does not exist, a capability the fleet " +
      "lacks, a question nobody has answered. Gaps are always kept, because they are what drives the " +
      "fleet to acquire what it is missing.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Stable id, e.g. `gap-held-out-set-missing`." },
        question: { type: "string", description: "What is missing, as a question someone could go answer." },
        acceptanceCriteria: { type: "array", items: { type: "string" }, description: "How we would know it is filled." },
        priority: { type: "number", description: "Higher is more urgent." },
      },
      required: ["id", "question"],
    },
    async run(input): Promise<ToolResult> {
      const id = String(input["id"] ?? "").trim();
      const question = String(input["question"] ?? "").trim();
      if (!id || !question) return { output: "record_gap: `id` and `question` are required.", isError: true };
      const criteria = Array.isArray(input["acceptanceCriteria"])
        ? (input["acceptanceCriteria"] as unknown[]).map(String).filter(Boolean)
        : [];
      pending.gaps.push({
        id,
        question,
        ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
        ...(typeof input["priority"] === "number" ? { priority: input["priority"] } : {}),
      });
      return { output: `Recorded gap "${id}".` };
    },
  };

  return [contribute, gap];
}
