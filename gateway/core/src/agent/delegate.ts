import { delegateBinding } from "./delegation-models.js";
import type { PauseGate } from "./run-control.js";
import { count } from "../plural.js";
import { exec } from "node:child_process";
import { resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import type { KnowledgeViewReceipt } from "../actions/knowledge-render.js";
import { closeMcp } from "../mcp/index.js";
import { readableText, resolvePath, resolveReadablePath } from "../tools/fs.js";
import { commandShell } from "../tools/bash.js";
import type { KnowledgeItem } from "../knowledge.js";
import { passageLabel, type Passage } from "./recall.js";
import {
  KnowledgePackError,
  packKnowledgeForClass,
  type KnowledgeSource,
  type ModelClassCapabilities,
  type PackedKnowledge,
} from "./knowledge-context.js";
import { buildDelta, type KnowledgeSink, type PendingWrites } from "./knowledge-write.js";
import type { Tool, ToolContext, ToolResult } from "../tools/types.js";
import type { Usage } from "../types.js";
import type { CostLedger } from "./pricing.js";
import type { AgentEvent, AgentEventHandler } from "./events.js";
import { tracesFromEvents, type ClassReliability, type TraceSink } from "./distillation.js";
import { loadConfig } from "../config.js";
import { precheckEscalation, type Embedder } from "./router-train.js";
import { gapsInWords, isCapability, planGaps, type Available } from "./plan-capabilities.js";
import { reliabilityFrom, type Reliability } from "./extraction-reliability.js";
import { assembleContext } from "./knowledge-search.js";
import { writeSkill } from "../skills/authoring.js";
import type { BuildSessionOptions, BuiltSession } from "./factory.js";
import {
  delegationTargets,
  getPersona,
  READER,
  type DelegationSource,
  type Persona,
} from "./personas.js";
import { groundingLine, groundingOf, type Grounding } from "./grounding.js";
import { DEFAULT_CONTEXT_BUDGET } from "./knowledge-search.js";
import { canDelegate, namesItsModel, type AgentTier, type ModelClass } from "./tiers.js";

const READ_KEPT = 1_000_000;

export interface DelegationRequest {

  model?: string;
  persona: string;
  task: string;

  id?: string;

  needs?: string[];

  contextFiles?: string[];

  produces?: string[];

  requires?: "deterministic" | { confidence: number };

  capabilities?: string[];

  tools?: string[];

  tokenBudget?: number;

  contextKnowledge?: string[];

  check?: string;

  escalatedTo?: ModelClass;

  contextQuery?: string;
}

export type ArtifactState = "created" | "modified" | "unchanged" | "missing";

export interface Verification {
  states: Array<{ path: string; state: ArtifactState }>;

  check?: { command: string; passed: boolean; output: string; vacuous?: boolean };

  ok: boolean;
}

export interface DelegationOutcome {
  persona: string;
  tier: AgentTier;
  modelClass: ModelClass;

  model: string;

  steps: number;
  maxSteps: number;
  usage: Usage;
  text: string;

  error?: string;

  writes?: PendingWrites;

  read?: string[];
}

export type PersonaRunner = (
  req: DelegationRequest,
  emit: AgentEventHandler,
  signal?: AbortSignal,
  ledger?: CostLedger,
  pauseGate?: PauseGate,
) => Promise<DelegationOutcome>;

export interface DelegateToolOptions {

  from: DelegationSource;

  depth: number;

  maxDepth: number;
  run: PersonaRunner;

  maxParallel?: number;

  knowledge?: KnowledgeSource;

  knowledgeCapabilities?: Partial<Record<ModelClass, ModelClassCapabilities>>;

  available?: () => Promise<Available> | Available;

  where?: (persona: string, model?: string) => { model?: string; local?: boolean };
  models?: readonly { id: string; model: string; local: boolean; modelClass: ModelClass; tools?: boolean }[];

  maxItemLossFraction?: number;

  traces?: TraceSink;

  knowledgeSink?: KnowledgeSink;

  userSkillDir?: string;

  embedder?: Embedder;

  reliability?: ClassReliability[];
}

const DEFAULT_MAX_PARALLEL = 4;

function nextClassUp(cls: ModelClass): ModelClass | undefined {
  return cls === "small" ? "mid" : cls === "mid" ? "frontier" : undefined;
}

function bindingFor(cls: ModelClass, cwd: string): { provider?: string; model?: string } {
  const config = loadConfig(cwd);
  return config.modelClasses[cls] ?? {};
}

async function withConcurrency<T>(thunks: Array<() => Promise<T>>, width: number): Promise<T[]> {
  const out: T[] = new Array(thunks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= thunks.length) return;
      out[i] = await thunks[i]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, thunks.length) }, worker));
  return out;
}

export const MIN_PIECE_BUDGET = 12_000;

const PER_TASK_FIELDS = ["model", "produces", "check", "contextFiles", "contextKnowledge", "contextQuery", "needs", "requires", "tokenBudget", "capabilities", "tools"] as const;

function parseRequests(given: Record<string, unknown>): DelegationRequest[] | string {

  let input = given;
  if (typeof given["tasks"] === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(given["tasks"]);
    } catch {
      return "`tasks` was passed as text that is not valid JSON. Pass it as an array of task objects.";
    }
    if (!Array.isArray(parsed)) return "`tasks` was passed as text, and it is not a JSON array. Pass it as an array of task objects.";
    input = { ...given, tasks: parsed };
  }

  const raw = Array.isArray(input["tasks"]) ? (input["tasks"] as unknown[]) : [input];

  if (Array.isArray(input["tasks"])) {
    const stranded = PER_TASK_FIELDS.filter((f) => input[f] != null);
    if (stranded.length > 0) {
      return (
        `${stranded.map((f) => `\`${f}\``).join(", ")} ${stranded.length === 1 ? "was" : "were"} passed ` +
        `beside \`tasks\` instead of inside a task, where nothing reads ${stranded.length === 1 ? "it" : "them"}. ` +
        `Put ${stranded.length === 1 ? "it" : "each"} on the task ${stranded.length === 1 ? "it applies" : "they apply"} to.`
      );
    }
  }
  const out: DelegationRequest[] = [];
  const seenIds = new Set<string>();
  for (const [i, entry] of raw.entries()) {
    if (!entry || typeof entry !== "object") return "each task must be an object with `persona` and `task`.";
    const row = entry as Record<string, unknown>;
    const persona = String(row["persona"] ?? "").trim();
    const task = String(row["task"] ?? "").trim();
    if (!persona) return "every task needs a `persona`.";
    if (!task) return `the task for "${persona}" is empty — say what the specialist should do.`;

    const declared = String(row["id"] ?? "").trim();
    const id = declared || `t${i + 1}`;
    if (seenIds.has(id)) return `duplicate task id "${id}" — each id must be unique within a call.`;
    seenIds.add(id);

    if (row["model"] !== undefined && (typeof row["model"] !== "string" || !row["model"].trim())) return `\`model\` for "${id}" must name an available model.`;
    const model = typeof row["model"] === "string" ? row["model"].trim() : undefined;
    const rawNeeds = row["needs"];
    if (rawNeeds != null && !Array.isArray(rawNeeds)) return `\`needs\` for "${id}" must be an array of task ids.`;
    const needs = ((rawNeeds as unknown[]) ?? []).map((n) => String(n ?? "").trim()).filter(Boolean);
    if (needs.includes(id)) return `task "${id}" cannot depend on itself.`;

    const strings = (key: string): string[] | string => {
      const raw = row[key];
      if (raw == null) return [];
      if (!Array.isArray(raw)) return `\`${key}\` for "${id}" must be an array of workspace paths.`;
      return raw.map((v) => String(v ?? "").trim()).filter(Boolean);
    };
    const contextFiles = strings("contextFiles");
    if (typeof contextFiles === "string") return contextFiles;
    const produces = strings("produces");
    if (typeof produces === "string") return produces;
    const contextKnowledge = strings("contextKnowledge");
    if (typeof contextKnowledge === "string") return contextKnowledge;
    const rawQuery = row["contextQuery"];
    if (rawQuery != null && typeof rawQuery !== "string") return `\`contextQuery\` for "${id}" must be a string.`;
    const contextQuery = typeof rawQuery === "string" ? rawQuery.trim() : "";
    const rawBudget = row["tokenBudget"];
    if (rawBudget != null && !(typeof rawBudget === "number" && Number.isInteger(rawBudget) && rawBudget > 0)) {
      return `\`tokenBudget\` for "${id}" must be a positive whole number of tokens.`;
    }
    if (typeof rawBudget === "number" && rawBudget < MIN_PIECE_BUDGET) {
      return `\`tokenBudget\` for "${id}" is ${rawBudget} tokens, which stops a delegate after its first call: that call alone ` +
        `carries its instructions, its tools and the task, some thousands of tokens before it has done anything. ` +
        `Give it at least ${MIN_PIECE_BUDGET}, or leave the budget out.`;
    }
    const tokenBudget = typeof rawBudget === "number" ? rawBudget : undefined;
    const rawRequires = row["requires"];
    let requires: DelegationRequest["requires"];
    if (rawRequires != null) {
      if (rawRequires === "deterministic") requires = "deterministic";
      else if (
        typeof rawRequires === "object" &&
        typeof (rawRequires as { confidence?: unknown }).confidence === "number"
      ) {
        const n = (rawRequires as { confidence: number }).confidence;
        if (!(n > 0 && n <= 1)) return `\`requires.confidence\` for "${id}" must be between 0 and 1.`;
        requires = { confidence: n };
      } else {
        return `\`requires\` for "${id}" must be "deterministic" or { confidence: <0..1> }.`;
      }
    }
    const rawCheck = row["check"];
    if (rawCheck != null && typeof rawCheck !== "string") return `\`check\` for "${id}" must be a shell command string.`;
    const check = typeof rawCheck === "string" ? rawCheck.trim() : "";
    const capabilities = strings("capabilities");
    if (typeof capabilities === "string") return `\`capabilities\` for "${id}" must be an array of ability names.`;

    const unknown = capabilities.filter((name) => !isCapability(name));
    if (unknown.length > 0) {
      return `\`capabilities\` for "${id}" names ${unknown.map((n) => `"${n}"`).join(", ")}, which this runtime does not check. Use vision, audio, tools, long_context or image_generation.`;
    }
    const needsTools = strings("tools");
    if (typeof needsTools === "string") return `\`tools\` for "${id}" must be an array of tool names.`;

    out.push({
      persona,
      task,
      id,
      ...(model ? { model } : {}),
      ...(capabilities.length ? { capabilities } : {}),
      ...(needsTools.length ? { tools: needsTools } : {}),
      ...(needs.length ? { needs } : {}),
      ...(contextFiles.length ? { contextFiles } : {}),
      ...(produces.length ? { produces } : {}),
      ...(contextKnowledge.length ? { contextKnowledge } : {}),
      ...(check ? { check } : {}),
      ...(contextQuery ? { contextQuery } : {}),
      ...(requires ? { requires } : {}),
      ...(tokenBudget != null ? { tokenBudget } : {}),
    });
  }
  if (out.length === 0) return "no tasks given.";

  const ids = new Set(out.map((r) => r.id as string));
  for (const req of out) {
    for (const need of req.needs ?? []) {
      if (!ids.has(need)) {
        return `task "${req.id}" needs "${need}", which is not a task in this call. Ids here: ${[...ids].join(", ")}.`;
      }
    }
  }
  return out;
}

export function planWaves(requests: DelegationRequest[]): DelegationRequest[][] | string {
  const byId = new Map(requests.map((r) => [r.id as string, r]));
  const remaining = new Set(byId.keys());
  const done = new Set<string>();
  const waves: DelegationRequest[][] = [];

  while (remaining.size > 0) {
    const ready = [...remaining].filter((id) => (byId.get(id)!.needs ?? []).every((n) => done.has(n)));
    if (ready.length === 0) {
      return (
        `these tasks depend on each other in a cycle and cannot be ordered: ${[...remaining].join(", ")}. ` +
        `Break the cycle — a piece can only need results that another piece produces first.`
      );
    }

    waves.push(requests.filter((r) => ready.includes(r.id as string)));
    for (const id of ready) {
      remaining.delete(id);
      done.add(id);
    }
  }
  return waves;
}

const MAX_CONTEXT_FILE = 20_000;

type RecordedReadings = (path: string, sha256: string) => Promise<string | undefined>;

function recordedReadings(knowledge: KnowledgeSource | undefined): RecordedReadings {
  let items: Promise<KnowledgeItem[]> | undefined;
  return async (path, sha256) => {
    if (!knowledge?.listItems) return undefined;
    items ??= knowledge.listItems();
    const passages: Array<Passage & { ordinal: number }> = [];
    for (const item of await items) {
      const payload = (item.payload ?? {}) as Record<string, unknown>;
      const text = typeof item.text_surface === "string" ? item.text_surface.trim() : "";
      if (payload["content_hash"] !== sha256 || text === "") continue;
      passages.push({
        id: item.id,
        text,
        source: path,
        basis: typeof payload["basis"] === "string" ? payload["basis"] : null,
        describedBy: typeof payload["described_by"] === "string" ? payload["described_by"] : null,
        modality: typeof item.modality === "string" ? item.modality : null,
        ordinal: typeof payload["passage"] === "number" ? payload["passage"] : 0,
      });
    }

    const readings = new Map<string, string[]>();
    for (const passage of passages.sort((a, b) => a.ordinal - b.ordinal)) {
      const label = passageLabel(passage);
      const texts = readings.get(label) ?? [];
      if (!texts.includes(passage.text)) texts.push(passage.text);
      readings.set(label, texts);
    }
    return readings.size === 0
      ? undefined
      : [...readings].map(([label, texts]) => `[${label}]\n${texts.join("\n")}`).join("\n\n");
  };
}

async function binaryContext(path: string, bytes: Buffer, readingsOf: RecordedReadings | undefined): Promise<string> {
  const size = `a binary file of ${bytes.length} bytes, not included`;
  let recorded: string | undefined;
  try {
    recorded = await readingsOf?.(path, createHash("sha256").update(bytes).digest("hex"));
  } catch (e) {
    return `(${size}. This workspace's index could not be searched for a reading of it: ${(e as Error).message})`;
  }
  if (recorded) return `(${size}. What this workspace's index recorded of it:)\n${recorded}`;
  return (
    `(${size}: it is not text, and nothing in this workspace's index has described or transcribed it. ` +
    `Open it with a tool that knows its format if the task needs what is in it.)`
  );
}

async function readContext(
  cwd: string,
  paths: string[],
  readingsOf?: RecordedReadings,

  readable: Pick<ToolContext, "readableRoots" | "locateItem"> = {},
): Promise<string[]> {
  return Promise.all(
    paths.map(async (p) => {
      try {
        const resolved = await resolveReadablePath(cwd, p, readable);
        const bytes = await readFile(resolved);
        const read = readableText(bytes, p);
        const raw = read.binary
          ? await binaryContext(p, bytes, readingsOf)
          : `${read.text}${read.unread.length ? `\n[not read: ${read.unread.join("; ")}]` : ""}`;
        const body =
          raw.length > MAX_CONTEXT_FILE
            ? `${raw.slice(0, MAX_CONTEXT_FILE)}\n... [truncated, ${raw.length - MAX_CONTEXT_FILE} more chars]`
            : raw;
        return `--- ${p} ---\n${body}`;
      } catch (e) {
        return `--- ${p} ---\n(could not be read: ${(e as Error).message})`;
      }
    }),
  );
}

export function insideWorkspace(cwd: string, p: string): boolean {
  const root = resolve(cwd);
  const target = resolve(root, p);
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

async function hashFile(cwd: string, p: string): Promise<string | undefined> {
  try {
    const resolved = await resolvePath(cwd, p, true);
    return createHash("sha256").update(await readFile(resolved)).digest("hex");
  } catch {
    return undefined;
  }
}

async function snapshot(cwd: string, paths: string[]): Promise<Map<string, string | undefined>> {
  const entries = await Promise.all(paths.map(async (p) => [p, await hashFile(cwd, p)] as const));
  return new Map(entries);
}

const CHECK_TIMEOUT_MS = 120_000;
const CHECK_MAX_OUTPUT = 4_000;

function runCheck(cwd: string, command: string, signal?: AbortSignal): Promise<Verification["check"]> {

  const shell = commandShell();
  return new Promise((resolve) => {
    exec(
      command,
      { cwd, timeout: CHECK_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}), ...(shell ? { shell } : {}) },
      (error, stdout, stderr) => {
        const raw = `${stdout ?? ""}${stderr ? `${stdout ? "\n" : ""}${stderr}` : ""}`.trim();
        const output = raw.length > CHECK_MAX_OUTPUT ? `${raw.slice(0, CHECK_MAX_OUTPUT)}\n… [truncated]` : raw;
        resolve({ command, passed: !error, output: error && !raw ? error.message : output });
      },
    );
  });
}

async function verify(
  cwd: string,
  paths: string[],
  before: Map<string, string | undefined>,
  check?: string,
  signal?: AbortSignal,

  passedBefore?: boolean,
): Promise<Verification> {
  const states = await Promise.all(
    paths.map(async (path) => {
      const was = before.get(path);
      const now = await hashFile(cwd, path);
      const state: ArtifactState =
        now === undefined ? "missing" : was === undefined ? "created" : now === was ? "unchanged" : "modified";
      return { path, state };
    }),
  );
  const artifactsOk = states.every((s) => s.state === "created" || s.state === "modified");
  const ran = check ? await runCheck(cwd, check, signal) : undefined;

  const checked = ran && ran.passed && passedBefore === true ? { ...ran, vacuous: true } : ran;
  return {
    states,
    ...(checked ? { check: checked } : {}),
    ok: artifactsOk && (checked && !checked.vacuous ? checked.passed : true),
  };
}

export type ConfidenceBasis = "checked" | "observed" | "claimed";

export interface Confidence {
  value: number;
  basis: ConfidenceBasis;

  from: string[];
}

const LOCAL_CONFIDENCE: Record<ConfidenceBasis, number> = {
  checked: 0.95,
  observed: 0.85,
  claimed: 0.6,
};

export function confidenceOf(
  basis: ConfidenceBasis,
  inputs: Array<{ id: string; c: Confidence }>,
  measured?: Reliability,
): Confidence {

  const local =
    basis === "claimed" && measured && !measured.provisional
      ? measured.estimate
      : LOCAL_CONFIDENCE[basis];
  const value = inputs.reduce((acc, i) => acc * i.c.value, local);
  return { value: Number(value.toFixed(3)), basis, from: inputs.map((i) => i.id) };
}

function reliabilityOfModel(
  reliability: ClassReliability[] | undefined,
  modelClass: ModelClass | undefined,
): Reliability | undefined {
  if (!reliability || !modelClass) return undefined;
  const row = reliability.find((r) => r.modelClass === modelClass);
  if (!row || row.checked === 0) return undefined;
  return reliabilityFrom({ checked: row.checked, passed: row.verified });
}

function basisFor(v?: Verification): ConfidenceBasis {
  if (!v?.ok) return "claimed";
  if (v.check?.passed && !v.check.vacuous) return "checked";

  return v.states.length > 0 ? "observed" : "claimed";
}

function unmetRequirements(reqs: DelegationRequest[]): string | undefined {
  const byId = new Map(reqs.map((r) => [r.id as string, r]));
  const establishes = (r: DelegationRequest): boolean => (r.produces?.length ?? 0) > 0 || Boolean(r.check);

  const deterministic = (r: DelegationRequest, seen = new Set<string>()): boolean => {
    const id = r.id as string;
    if (seen.has(id)) return false;
    seen.add(id);
    if (!establishes(r)) return false;
    return (r.needs ?? []).every((n) => {
      const up = byId.get(n);
      return up ? deterministic(up, seen) : false;
    });
  };

  const best = (r: DelegationRequest, seen = new Set<string>()): number => {
    const id = r.id as string;
    if (seen.has(id)) return 0;
    seen.add(id);
    const local = establishes(r) ? LOCAL_CONFIDENCE.checked : LOCAL_CONFIDENCE.claimed;
    return (r.needs ?? []).reduce((acc, n) => {
      const up = byId.get(n);
      return up ? acc * best(up, new Set(seen)) : acc;
    }, local);
  };

  for (const r of reqs) {
    if (!r.requires) continue;
    if (r.requires === "deterministic") {
      if (!deterministic(r)) {
        return (
          `"${r.id}" requires a deterministic result, but nothing in it can establish one. Give it ` +
          `\`produces\` or a \`check\` — and every piece it needs must be deterministic too, since a ` +
          `result resting on unestablished inputs is not established.`
        );
      }
      continue;
    }
    const ceiling = best(r);
    if (ceiling < r.requires.confidence) {
      return (
        `"${r.id}" requires confidence ${r.requires.confidence}, but this plan tops out at ` +
        `${ceiling.toFixed(3)} even if every piece verifies. Add \`produces\` or a \`check\` to it or ` +
        `to what it depends on, or shorten the chain.`
      );
    }
  }
  return undefined;
}

function requiredConfidence(req: DelegationRequest): number | undefined {
  if (!req.requires) return undefined;
  return req.requires === "deterministic" ? LOCAL_CONFIDENCE.checked : req.requires.confidence;
}

const rateOf = (c: ModelClass, r: ClassReliability[]): number | null =>
  r.find((x) => x.modelClass === c)?.verifiedRate ?? null;

const checkedOf = (c: ModelClass, r: ClassReliability[]): number =>
  r.find((x) => x.modelClass === c)?.checked ?? 0;

function classMeeting(needed: number, from: ModelClass, reliability: ClassReliability[]): ModelClass | undefined {
  const ladder: ModelClass[] = ["small", "mid", "frontier"];
  const start = ladder.indexOf(from);
  if (start < 0) return undefined;
  for (let i = start; i < ladder.length; i++) {
    const cls = ladder[i]!;
    const rate = rateOf(cls, reliability);
    if (rate == null || rate >= needed) return cls;
  }
  return undefined;
}

const approxTokens = (text: string): number => Math.ceil(text.length / 4);

export function rationsFor(window: number): { knowledge: number; files: number; upstream: number } {
  const usable = Math.max(0, Math.floor(window));
  return {
    knowledge: Math.max(500, Math.floor(usable / 8)),
    files: Math.max(250, Math.floor(usable / 16)),
    upstream: Math.max(250, Math.floor(usable / 16)),
  };
}

export function windowFor(cls: ModelClass, cwd: string): number {
  const config = loadConfig(cwd);
  return config.contextLimits[cls] ?? DEFAULT_CONTEXT_BUDGET[cls] * 8;
}

export function fitFiles(files: readonly string[], budget: number): string[] {
  if (files.length === 0) return [];
  let remaining = Math.max(0, Math.floor(budget));
  const out: string[] = [];

  const order = files.map((text, index) => ({ text, index })).sort((a, b) => a.text.length - b.text.length);
  let left = order.length;

  for (const { text, index } of order) {
    const share = Math.max(1, Math.floor(remaining / left));
    left--;
    if (approxTokens(text) <= share) {
      out[index] = text;
      remaining -= approxTokens(text);
      continue;
    }
    const notice = (withheld: number): string =>
      `\n... [${withheld} of ${text.length} characters withheld to fit this delegate's context budget; ` +
      `the beginning is kept. Read the file directly if you need the rest.]`;

    const keep = Math.max(0, share * 4 - notice(text.length).length);
    const rendered = `${text.slice(0, keep)}${notice(text.length - keep)}`;
    out[index] = rendered;
    remaining -= approxTokens(rendered);
  }
  return out;
}

function fitUpstream(id: string, o: DelegationOutcome, budget: number): string {
  const head = `--- ${id} (${o.persona}) ---`;
  const body = o.text || "(the delegate returned no text)";
  if (approxTokens(body) <= budget) return `${head}\n${body}`;
  const keep = Math.max(0, budget * 4);
  const withheld = body.length - keep;
  return (
    `${head}\n[${withheld} of ${body.length} characters withheld to fit this delegate's budget; ` +
    `the ending is kept. Ask for "${id}" if you need the rest.]\n…${body.slice(-keep)}`
  );
}

export function filesNamedIn(check: string | undefined): string[] {
  if (!check) return [];
  const unquoted = check.replace(/'[^']*'|"[^"]*"/g, " ");
  const names = [...unquoted.matchAll(/(?:^|[\s(<>])((?:[\w.-]+\/)*[\w-]+\.[A-Za-z]\w{0,5})(?=$|[\s;&|)<>])/g)].map((match) => match[1]!);
  return [...new Set(names.filter((name) => !name.startsWith("-") && !/^\d+(\.\d+)*$/.test(name)))];
}

function composeTask(
  req: DelegationRequest,
  upstream: Map<string, DelegationOutcome>,
  files: string[],
  knowledge: string | undefined,
  forClass: ModelClass,
  cwd: string,
): string {
  const blocks: string[] = [];
  if (knowledge) blocks.push(knowledge);
  const rations = rationsFor(windowFor(forClass, cwd));
  const fitted = fitFiles(files, rations.files);
  if (fitted.length > 0) blocks.push(`Files you were given:\n\n${fitted.join("\n\n")}`);
  const needs = req.needs ?? [];
  if (needs.length > 0) {

    const share = Math.max(1, Math.floor(rations.upstream / needs.length));
    const sections = needs.map((id) => {
      const o = upstream.get(id);
      if (!o) return `--- ${id} ---\n(no result)`;
      return fitUpstream(id, o, share);
    });
    blocks.push(`Results from the earlier subtasks this one depends on:\n\n${sections.join("\n\n")}`);
  }

  const unsaid = [...new Set([...(req.produces ?? []), ...filesNamedIn(req.check)])].filter((path) => !req.task.includes(path));
  const task = unsaid.length > 0
    ? `${req.task}\n\nWrite your result to ${unsaid.join(", ")} in the workspace; the runtime checks that ${unsaid.length === 1 ? "it was" : "they were"} written.`
    : req.task;
  if (blocks.length === 0) return task;
  return `${blocks.join("\n\n")}\n\n=== your task ===\n${task}`;
}

function pieceLine(taskId: string | undefined, persona: string, what: string): string {
  const line = `${taskId ? `"${taskId}" (${persona})` : persona} ${what}`.replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

function renderUsage(usage: Usage): string {
  const parts: string[] = [];
  if (usage.inputTokens != null) parts.push(`${usage.inputTokens} in`);
  if (usage.outputTokens != null) parts.push(`${usage.outputTokens} out`);
  return parts.length ? parts.join(" / ") : "usage unreported";
}

export function renderOutcome(
  o: DelegationOutcome,
  id?: string,
  v?: Verification,
  r?: KnowledgeViewReceipt,
  c?: Confidence,

  g?: Grounding | null,
): string {
  const label = id ? `${id} · ` : "";
  const conf = c
    ? ` · confidence ${c.value} (${c.basis}${c.from.length ? ` after ${c.from.join(", ")}` : ""})`
    : "";
  const header =
    `[${label}${o.persona} · ${o.tier} · ${o.modelClass}:${o.model} · ` +
    `${o.steps}/${o.maxSteps} steps · ${renderUsage(o.usage)}${conf}]`;
  if (o.error) {
    const partial = v?.states.filter(state => state.state === "created" || state.state === "modified") ?? [];
    return `${header}\nFAILED: ${o.error}` +
      (partial.length ? `\nPARTIAL ARTIFACTS (not verified; inspect before reuse): ${partial.map(state => `${state.path}: ${state.state}`).join("; ")}` : "") +
      (o.text ? `\n${o.text}` : "");
  }

  const handoff = r
    ? `\nknowledge: ${count(r.includedItemIds.length, "item")} delivered` +
      (r.omittedItemIds.length > 0 ? `, ${r.omittedItemIds.length} omitted (${r.omittedItemIds.join(", ")})` : "")
    : "";

  const body = o.text || "(the delegate returned no text)";
  if (!v && g) return `${header}${handoff}\n${groundingLine(g)}\n${body}`;
  if (!v) {

    const unchecked =
      "\nNOT CHECKED: this piece declared no `produces`, so nothing was verified and its result is " +
      "taken on the delegate's word. Naming the paths it should create or change would have had the " +
      "runtime hash them and confirm.";
    return `${header}${handoff}${unchecked}\n${body}`;
  }

  if (v.check?.vacuous && v.states.length === 0) {
    const vacuous =
      `\nNOT CHECKED: its check \`${v.check.command}\` passed before the piece ran, so it says nothing about ` +
      "the piece's work and its result is taken on the delegate's word. Have the piece write its result to a " +
      "file named in `produces`, and check that file.";
    return `${header}${handoff}${vacuous}\n${body}`;
  }
  const parts = v.states.map((s) => `${s.path}: ${s.state}`);
  if (v.check) {
    parts.push(v.check.vacuous
      ? `check \`${v.check.command}\` passed before the piece ran, so it says nothing about its work`
      : `check \`${v.check.command}\` ${v.check.passed ? "passed" : "FAILED"}`);
  }
  const detail = parts.join("; ");
  if (v.ok) return `${header}${handoff}\nverified — ${detail}\n${body}`;
  const why = v.check && !v.check.passed
    ? ` The check failed${v.check.output ? `:\n${v.check.output}` : "."}`
    : " The delegate reported success but the runtime did not observe the change.";
  return `${header}${handoff}\nUNVERIFIED — ${detail}.${why}\nTreat its account below as a claim, not a result.\n${body}`;
}

export function createDelegateTool(opts: DelegateToolOptions): Tool {
  const { from, depth, maxDepth, run } = opts;
  const width = opts.maxParallel ?? DEFAULT_MAX_PARALLEL;
  const targets = delegationTargets(from);
  const names = targets.map((p) => p.name);
  const roster = targets.map((p) => `${p.name} (${p.tier}/${p.modelClass}) — ${p.description}`).join("; ");

  const pieceProperties: Record<string, unknown> = {
    ...(opts.models?.length ? { model: { type: "string", enum: opts.models.map(row => row.id),
      description: "Choose a different model for independent review or complementary expertise. Omit to keep the inherited model. Available: " +
        opts.models.map(row => `${row.id} (${row.local ? "this machine" : "remote"}${row.tools === false ? ", text-only: include the evidence in task" : ""})`).join(", ") } } : {}),
    contextFiles: {
      type: "array",
      items: { type: "string" },
      description:
        "Workspace paths whose contents this piece needs. They are read and put in front of " +
        "the task — cite the path, do not paste the file.",
    },
    produces: {
      type: "array",
      items: { type: "string" },
      description:
        "Workspace paths this piece should create or change. Each is hashed before and after " +
        "and reported back as created/modified/unchanged/missing, so its success is checked. " +
        "Declare these whenever the piece touches a file. A piece with no `produces` comes " +
        "back unverified: its result is taken on the delegate's word, it is priced at lower " +
        "confidence downstream, and it teaches the router nothing.",
    },
    capabilities: {
      type: "array",
      items: { type: "string", enum: ["vision", "audio", "tools", "long_context", "image_generation"] },
      description:
        "What this piece needs the machine to be able to do: see a picture (vision), hear a " +
        "recording (audio), call tools rather than describe them (tools), read more at once than " +
        "a small model accepts (long_context), or make a picture (image_generation). Checked " +
        "against what this machine has before anything is dispatched, so a piece nothing here can " +
        "do comes back naming the gap and what would fill it, instead of failing mid-run.",
    },
    tools: {
      type: "array",
      items: { type: "string" },
      description:
        "Tools this piece needs by name. Checked against what the runtime will actually offer; a " +
        "plan resting on a tool nobody registered is refused while refusing is still free.",
    },
    tokenBudget: {
      type: "number",
      description:
        "Tokens this piece may spend in total, input plus output. Enforced by the runtime: a " +
        "piece that runs out fails, and its dependents are held back rather than fed a " +
        "truncated result. Use it on work you expect to be cheap, so a wrong turn is bounded. " +
        "Each call re-sends the delegate's instructions and tools, several thousand tokens, so less than " +
        "12000 is refused. The built worker also checks the actual instructions, tools and supplied context before dispatch; " +
        "if it reports a larger minimum, narrow the input or explicitly choose a sufficient allowance. Omit this field when no per-piece cap is needed.",
    },
    requires: {
      description:
        "How sure this piece has to be. \"deterministic\" means the result must be established " +
        "rather than believed, so the piece needs `produces` or a `check`, and everything it " +
        "depends on needs one too. Or { confidence: 0..1 } for a floor on the computed " +
        "confidence. Checked before anything runs: a plan that cannot meet its own " +
        "requirement is refused rather than attempted.",
      oneOf: [
        { type: "string", enum: ["deterministic"] },
        {
          type: "object",
          properties: { confidence: { type: "number", minimum: 0, maximum: 1 } },
          required: ["confidence"],
        },
      ],
    },
    contextKnowledge: {
      type: "array",
      items: { type: "string" },
      description:
        "Knowledge-store item ids this piece needs. They are packaged for the cost class the " +
        "delegate runs on; if that model cannot take them, the piece fails instead of running " +
        "with part of its context missing.",
    },
    contextQuery: {
      type: "string",
      description:
        "Plain-words search over the knowledge store, resolved just in time: matching current " +
        "items are assembled under the delegate's budget and prepended to the task. Use when " +
        "you do not know item ids; use contextKnowledge when you do.",
    },
    check: {
      type: "string",
      description:
        "A shell command that must exit 0 for this piece to count as done, run in bash in the workspace " +
        "folder after the delegate finishes (e.g. `npx tsc --noEmit`, `grep -q 'PORT = 9000' src/config.ts`). " +
        "A file outside that folder -- one read from a watched folder, say -- is named by its full path. " +
        "`produces` proves the delegate changed the file; `check` proves it changed it correctly. " +
        "Prefer a check whenever one can be stated.",
    },
  };

  return {
    name: "delegate_to_agent",
    mutating: true,
    description:
      "Hand a focused subtask to a lower-tier specialist agent and use its result. Available: " +
      (roster || "(nobody — you are at the bottom of the ladder)") +
      ". Each delegate starts fresh and does NOT see your conversation, so `task` must carry everything " +
      "it needs. Pass several tasks at once to run them concurrently. Submit a whole decomposition in " +
      "ONE call: give each piece an `id`, and list in `needs` the ids whose results it depends on. " +
      "Pieces run as soon as their dependencies finish, and each one is handed those results " +
      "automatically — so you never have to copy an earlier delegate's output into a later task by hand. " +
      "Name files in `contextFiles` instead of pasting their contents, and name the files a piece should " +
      "create or change in `produces` — those are checked against the filesystem afterwards and reported " +
      "back to you as verified or UNVERIFIED. A piece whose dependency fails, or whose dependency " +
      "produced nothing, is skipped rather than run without its input. When the person asked for " +
      "something computed, checked or verified, have that piece write its result to a file in `produces` " +
      "and give it a `check` that computes the answer from the source and compares it with that file (a " +
      "python3 or shell command that exits non-zero on a mismatch). A check that does not read the " +
      "piece's file already passes before the piece runs, and verifies nothing; a sum a delegate did in " +
      "its head is a claim, and the runtime reports it as one.",
    parameters: {
      type: "object",
      properties: {
        persona: { type: "string", enum: names, description: "Which specialist to delegate to (single task)." },
        task: { type: "string", description: "The self-contained subtask, including all needed context." },
        ...pieceProperties,
        tasks: {
          type: "array",
          description:
            "The pieces of a decomposition. Independent pieces run at the same time; use `needs` to " +
            "order the ones that are not independent.",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "Short label for this piece so others can name it in `needs` (e.g. \"find\").",
              },
              persona: { type: "string", enum: names },
              task: { type: "string" },
              needs: {
                type: "array",
                items: { type: "string" },
                description:
                  "Ids of pieces in this same call whose results this piece needs. Their output is " +
                  "prepended to this task automatically — do not restate it yourself.",
              },
              ...pieceProperties,
            },
            required: ["persona", "task"],
          },
        },
      },
    },
    async run(input, ctx): Promise<ToolResult> {
      if (depth >= maxDepth) {
        return {
          output:
            `Delegation depth limit reached (${depth}/${maxDepth}) — do this piece yourself or report ` +
            `that it needs to come back up to your caller.`,
          isError: true,
        };
      }

      if (process.env.IMBRA_GATEWAY_DEBUG_DELEGATE) {
        await appendFile(process.env.IMBRA_GATEWAY_DEBUG_DELEGATE, `${JSON.stringify(input)}\n`, "utf8");
      }
      const parsed = parseRequests(input);
      if (typeof parsed === "string") return { output: `delegate_to_agent: ${parsed}`, isError: true };

      for (const req of parsed) {
        if (req.model && !opts.models?.some(row => row.id === req.model)) return {
          output: `Unknown or unavailable delegation model "${req.model}". Available: ${opts.models?.map(row => row.id).join(", ") || "none"}. Omit model to keep the inherited binding.`, isError: true,
        };
        const target = getPersona(req.persona);
        if (!target) {
          return {
            output: `Unknown persona "${req.persona}". You may delegate to: ${names.join(", ") || "(nobody)"}.`,
            isError: true,
          };
        }
        if (!canDelegate(from.tier, target.tier)) {
          return {
            output:
              `"${req.persona}" is a ${target.tier} and you are a ${from.tier} — delegation only goes ` +
              `down the ladder. You may delegate to: ${names.join(", ") || "(nobody)"}.`,
            isError: true,
          };
        }
        if (!names.includes(req.persona)) {
          return {
            output: `You are not permitted to delegate to "${req.persona}". Allowed: ${names.join(", ") || "(nobody)"}.`,
            isError: true,
          };
        }
      }

      const waves = planWaves(parsed);
      if (typeof waves === "string") return { output: `delegate_to_agent: ${waves}`, isError: true };

      const unmet = unmetRequirements(parsed);
      if (unmet) return { output: `delegate_to_agent: ${unmet}`, isError: true };

      const available = await opts.available?.();
      if (available) {
        const gaps = planGaps(parsed, available);
        if (gaps.length > 0) return { output: `delegate_to_agent: ${gapsInWords(gaps)}`, isError: true };
      }

      for (const wave of waves) {
        const claimed = new Map<string, string>();
        for (const req of wave) {
          for (const path of req.produces ?? []) {

            if (!insideWorkspace(ctx.cwd, path)) {
              return {
                output:
                  `delegate_to_agent: "${req.id}" would produce "${path}", which is outside the workspace ` +
                  `(${ctx.cwd}). Produced files are verified by hashing them inside the workspace, so name a ` +
                  `path under it.`,
                isError: true,
              };
            }
            const other = claimed.get(path);
            if (other) {
              return {
                output:
                  `delegate_to_agent: "${other}" and "${req.id}" both claim to produce "${path}" and would ` +
                  `run at the same time, so neither can be verified. Order them with \`needs\`.`,
                isError: true,
              };
            }
            claimed.set(path, req.id as string);
          }
        }
      }

      const host = ctx.onEvent ?? ((): void => {});

      const observed: AgentEvent[] = [];
      const emit = (ev: AgentEvent): void => {
        if (ev.type !== "delegation_event") observed.push(ev);
        host(ev);
      };
      const labelled = parsed.some((r) => (r.needs?.length ?? 0) > 0);

      emit({
        type: "delegation_plan",
        nodes: waves.flatMap((wave, index) =>
          wave.map((req) => {
            const target = getPersona(req.persona) as Persona;
            return {
              taskId: req.id as string,
              persona: req.persona,
              tier: target.tier,
              modelClass: target.modelClass,
              needs: req.needs ?? [],
              task: req.task,
              wave: index,
              contextFiles: req.contextFiles?.length ?? 0,
              contextKnowledge: req.contextKnowledge?.length ?? 0,
              ...(req.contextFiles?.length ? { contextFileRefs: req.contextFiles } : {}),
              ...(req.contextKnowledge?.length ? { contextKnowledgeRefs: req.contextKnowledge } : {}),
              ...(req.check ? { check: req.check } : {}),
              ...(req.requires ? { requires: req.requires } : {}),
              ...(req.tokenBudget != null ? { tokenBudget: req.tokenBudget } : {}),
            };
          }),
        ),
      });

      const placed = parsed.map((req) => ({ req, at: opts.where?.(req.persona, req.model) }));
      const remote = placed.some(({ at }) => at?.local === false);
      const pieces = placed.map(({ req, at }) => {
        const runsOn = at?.model ? `${at.model}${at.local === false ? " (remote)" : " (this machine)"}` : "the session's model";
        const task = req.task.replace(/\s+/g, " ").trim();
        return `${req.persona} on ${runsOn}: ${task.length > 90 ? `${task.slice(0, 89)}…` : task}`;
      });

      const notRun = (why: string): void => {
        for (const req of parsed) {
          emit({ type: "delegation_skipped", taskId: req.id as string, persona: req.persona, blockedBy: [], summary: pieceLine(req.id, req.persona, `was not run: ${why}.`) });
        }
      };
      let approved: boolean;
      try {
        approved = await ctx.approve({
          tool: "delegate_to_agent",
          summary: `Hand ${parsed.length} piece${parsed.length === 1 ? "" : "s"} to specialists${remote ? ", some on a remote model" : ""} — ${pieces.join("; ")}`,

          effects: remote ? ["read", "external"] : ["read"],
        });
      } catch (error) {
        notRun("the delegation was not approved before the run ended");
        throw error;
      }
      if (!approved) {
        notRun("the person declined the delegation");
        return {
          output: "The person declined this delegation. Do what you can with your own tools, and say plainly what is left undone and why.",
          isError: true,
        };
      }
      const completed = new Map<string, DelegationOutcome>();
      const verified = new Map<string, Verification>();

      const grounded = new Map<string, Grounding>();
      const confidence = new Map<string, Confidence>();
      const receipts = new Map<string, KnowledgeViewReceipt>();
      const skipped = new Map<string, string>();

      const readings = recordedReadings(opts.knowledge);

      const failed = (id: string): boolean =>
        skipped.has(id) || completed.get(id)?.error != null || verified.get(id)?.ok === false;

      for (const wave of waves) {

        const blocked = wave.filter((req) => (req.needs ?? []).some(failed));
        for (const req of blocked) {
          const blockedBy = (req.needs ?? []).filter(failed);
          skipped.set(req.id as string, blockedBy.join(", "));
          emit({
            type: "delegation_skipped",
            taskId: req.id as string,
            persona: req.persona,
            blockedBy,
            summary: pieceLine(req.id, req.persona, `was not run: it needed ${blockedBy.map((id) => `"${id}"`).join(", ")}, which did not succeed.`),
          });
        }
        const runnable = wave.filter((req) => !skipped.has(req.id as string));
        if (runnable.length === 0) continue;
        const outcomes = await withConcurrency(
          runnable.map((req) => async () => {
            const target = getPersona(req.persona) as Persona;

            let dispatchClass: ModelClass = opts.models?.find(row => row.id === req.model)?.modelClass ?? target.modelClass;

            const needed = requiredConfidence(req);
            if (!req.model && needed != null && !req.escalatedTo && opts.reliability) {
              const climb = classMeeting(needed, target.modelClass, opts.reliability);
              if (climb && climb !== target.modelClass) {
                dispatchClass = climb;
                emit({
                  type: "router_precheck",
                  taskId: req.id as string,
                  persona: target.name,
                  fromClass: target.modelClass,
                  score: needed,
                  threshold: rateOf(target.modelClass, opts.reliability) ?? 0,
                  trainedOn: checkedOf(target.modelClass, opts.reliability),
                  escalatedTo: climb,
                  note: "escalated to meet a declared requirement, not by the trained router",
                });
              }
            }
            if (!req.model && opts.embedder && !req.escalatedTo && dispatchClass === target.modelClass) {
              const pre = await precheckEscalation(
                ctx.cwd,
                target.modelClass,
                req.task,
                { needs: req.needs?.length ?? 0, files: req.contextFiles?.length ?? 0, knowledge: req.contextKnowledge?.length ?? 0, produces: req.produces?.length ?? 0 },
                opts.embedder,
              );
              if (pre) {
                const up = nextClassUp(target.modelClass);
                const escalated = pre.escalate && up != null;
                if (escalated) dispatchClass = up;
                emit({
                  type: "router_precheck",
                  taskId: req.id as string,
                  persona: target.name,
                  fromClass: target.modelClass,
                  score: pre.score,
                  threshold: pre.threshold,
                  trainedOn: pre.trainedOn,
                  escalatedTo: escalated ? up : undefined,

                  ...(pre.escalate && up == null ? { note: "router advised escalation but the class is already frontier" } : {}),
                });
              }
            }
            const dispatch: DelegationRequest = !req.model && dispatchClass !== target.modelClass ? { ...req, escalatedTo: dispatchClass } : req;
            let packed: PackedKnowledge | undefined;
            if ((req.contextKnowledge?.length ?? 0) > 0) {
              try {
                if (!opts.knowledge) {
                  throw new KnowledgePackError("no knowledge store is configured", "unknown_item");
                }
                packed = await packKnowledgeForClass({
                  source: opts.knowledge,
                  itemIds: req.contextKnowledge as string[],
                  task: req.task,
                  modelClass: dispatchClass,
                  ...(opts.knowledgeCapabilities ? { capabilities: opts.knowledgeCapabilities } : {}),
                  ...(opts.maxItemLossFraction != null
                    ? { maxItemLossFraction: opts.maxItemLossFraction }
                    : {}),
                });
              } catch (e) {

                return {
                  persona: req.persona,
                  tier: target.tier,
                  modelClass: target.modelClass,
                  model: "(not started)",
                  steps: 0,
                  maxSteps: 0,
                  usage: {},
                  text: "",
                  error: `knowledge handoff refused: ${(e as Error).message}`,
                } satisfies DelegationOutcome;
              }
            }
            if (packed) receipts.set(req.id as string, packed.receipt);

            let jit: string | undefined;
            if (req.contextQuery && opts.knowledge) {
              try {
                const assembled = await assembleContext(opts.knowledge, req.contextQuery, {
                  forClass: dispatchClass,

                  tokenBudget: rationsFor(windowFor(dispatchClass, ctx.cwd)).knowledge,
                  ...(opts.embedder ? { embedder: opts.embedder } : {}),
                });
                if (assembled) {
                  jit = assembled.packed.text;
                  emit({
                    type: "context_assembled",
                    taskId: req.id as string,
                    query: req.contextQuery,
                    included: assembled.includedIds,
                    dropped: assembled.dropped.length,
                    tokensUsed: assembled.tokensUsed,
                    tokenBudget: assembled.tokenBudget,
                    forClass: dispatchClass,
                  });
                }
              } catch (error) {

                emit({
                  type: "context_assembly_failed",
                  taskId: req.id as string,
                  query: req.contextQuery,
                  because: error instanceof Error ? error.message : "the knowledge store could not be searched",
                });
              }
            }
            const files = await readContext(ctx.cwd, req.contextFiles ?? [], readings, ctx);
            const before = await snapshot(ctx.cwd, req.produces ?? []);

            const checkBefore = req.check ? await runCheck(ctx.cwd, req.check, ctx.signal) : undefined;
            const outcome = await run(
              { ...dispatch, task: composeTask(req, completed, files, jit ?? packed?.text ? [jit, packed?.text].filter(Boolean).join("\n\n") : undefined, dispatchClass, ctx.cwd) },
              emit,
              ctx.signal,
              ctx.costLedger,
              ctx.pauseGate,
            );

            if (!outcome.error && target.name === READER.name && outcome.read && !((req.produces?.length ?? 0) > 0 || req.check)) {
              const g = groundingOf(outcome.text, outcome.read);
              if (g) {
                grounded.set(req.id as string, g);
                const ok = g.quotes.missing.length === 0 && g.numbers.missing.length === 0;
                const unfound = [...g.quotes.missing.map((quote) => `"${quote.slice(0, 60)}"`), ...g.numbers.missing].slice(0, 6).join(", ");
                emit({
                  type: "delegation_grounded",
                  taskId: req.id as string,
                  persona: target.name,
                  ok,
                  quotes: g.quotes,
                  numbers: g.numbers,
                  summary: pieceLine(req.id as string, target.name, ok
                    ? "what it quoted and every number it gave are in what it read."
                    : `said ${unfound}, which appear in nothing it read.`),
                });
              }
            }

            if ((req.produces?.length ?? 0) > 0 || (!outcome.error && req.check)) {
              const observed = await verify(ctx.cwd, req.produces ?? [], before, outcome.error ? undefined : req.check, ctx.signal, checkBefore?.passed);
              const v = outcome.error ? { ...observed, ok: false } : observed;
              verified.set(req.id as string, v);
              emit({
                type: "delegation_verified",
                taskId: req.id as string,
                ok: v.ok,
                states: v.states,
                ...(v.check ? { check: { passed: v.check.passed, command: v.check.command, ...(v.check.vacuous ? { vacuous: true } : {}) } } : {}),
              });
            }

            if (outcome.writes && opts.knowledgeSink) {
              const v = verified.get(req.id as string);

              const g = grounded.get(req.id as string);
              const trusted = !outcome.error && (v ? v.ok : g ? g.quotes.missing.length === 0 && g.numbers.missing.length === 0 : true);
              const kept: PendingWrites = {
                contributions: trusted ? outcome.writes.contributions : [],
                gaps: outcome.writes.gaps,
                skills: trusted ? outcome.writes.skills : [],
              };

              let skillsSaved: string[] = [];
              if (kept.skills.length && opts.userSkillDir) {
                for (const draft of kept.skills) {
                  try {
                    await writeSkill(opts.userSkillDir, draft.name, draft.description, draft.body);
                    skillsSaved.push(draft.name);
                  } catch {

                  }
                }
              }
              if (kept.contributions.length || kept.gaps.length) {
                try {
                  const delta = await buildDelta(opts.knowledgeSink, kept, {
                    persona: target.name,
                    modelClass: target.modelClass,
                    ...(outcome.model && outcome.model !== "(not started)" ? { model: outcome.model } : {}),
                  });
                  await opts.knowledgeSink.applyDelta(delta);
                  emit({
                    type: "knowledge_written",
                    taskId: req.id as string,
                    persona: target.name,
                    items: kept.contributions.map((c) => c.id),
                    gaps: kept.gaps.map((g) => g.id),
                    skills: skillsSaved,
                    heldBack:
                      outcome.writes.contributions.length - kept.contributions.length +
                      outcome.writes.skills.length - kept.skills.length,
                  });
                } catch (e) {

                  emit({
                    type: "knowledge_written",
                    taskId: req.id as string,
                    persona: target.name,
                    items: [],
                    gaps: [],
                    skills: skillsSaved,
                    heldBack: outcome.writes.contributions.length + (outcome.writes.skills.length - kept.skills.length),
                    error: (e as Error).message,
                  });
                }
              } else if (outcome.writes.contributions.length || outcome.writes.skills.length) {
                emit({
                  type: "knowledge_written",
                  taskId: req.id as string,
                  persona: target.name,
                  items: [],
                  gaps: [],
                  skills: skillsSaved,
                  heldBack: outcome.writes.contributions.length + (outcome.writes.skills.length - kept.skills.length),
                });
              }
            }
            return outcome;
          }),
          width,
        );
        runnable.forEach((req, i) => {
          const id = req.id as string;
          completed.set(id, outcomes[i]!);

          const inputs = (req.needs ?? [])
            .map((n) => ({ id: n, c: confidence.get(n) }))
            .filter((x): x is { id: string; c: Confidence } => x.c != null);
          confidence.set(
            id,
            confidenceOf(basisFor(verified.get(id)), inputs, reliabilityOfModel(opts.reliability, outcomes[i]?.modelClass)),
          );
        });
      }

      const rendered = parsed
        .map((req) => {
          const id = req.id as string;
          const reason = skipped.get(id);
          if (reason) {
            return `[${id} · ${req.persona} · not run]\nSKIPPED: it needed ${reason}, which did not succeed.`;
          }

          return renderOutcome(completed.get(id)!, labelled ? id : undefined, verified.get(id), receipts.get(id), confidence.get(id), grounded.get(id));
        })
        .join("\n\n");

      if (opts.traces) {
        try {
          const derived = tracesFromEvents(observed);
          for (const trace of derived) await opts.traces.record(trace);
          if (process.env["IMBRA_GATEWAY_DEBUG_TRACES"]) {
            process.stderr.write(`delegate: recorded ${derived.length} trace(s) from ${observed.length} events\n`);
          }
        } catch (error) {

          process.stderr.write(
            `delegate: could not record ${String((error as Error)?.message ?? error)}\n`,
          );
        }
      } else if (process.env["IMBRA_GATEWAY_DEBUG_TRACES"]) {
        process.stderr.write("delegate: no trace sink on this session; nothing recorded\n");
      }

      const anySucceeded = parsed.some((req) => !failed(req.id as string));
      return { output: rendered, isError: !anySucceeded };
    },
  };
}

export type SessionBuilder = (opts: BuildSessionOptions) => Promise<BuiltSession>;

let delegationSeq = 0;

export function makePersonaRunner(
  build: SessionBuilder,
  base: BuildSessionOptions = {},
  childDepth = 1,
): PersonaRunner {
  return async (req, emit, signal, ledger, pauseGate) => {
    const persona = getPersona(req.persona) as Persona;
    const id = `delegation-${++delegationSeq}-${persona.name}`;
    let steps = 0;
    const usage: Usage = {};
    let text = "";
    let failure: string | undefined;

    const read: string[] = [];
    let readBytes = 0;

    const startedAt = Date.now();

    const writes: PendingWrites = { contributions: [], gaps: [], skills: [] };
    let built: BuiltSession | undefined;

    const ranAs = (): ModelClass => ((req.model || namesItsModel(base)) && built ? built.modelClass : req.escalatedTo ?? persona.modelClass);
    try {

      const escalation = !req.model && req.escalatedTo ? bindingFor(req.escalatedTo, base.cwd ?? process.cwd()) : undefined;
      built = await build({
        ...delegateBinding(base, req.model),
        persona: persona.name,
        depth: childDepth,
        knowledgeWrites: writes,
        ...(req.tokenBudget != null ? { tokenBudget: req.tokenBudget } : {}),

        ...(ledger ? { costBudget: { limit: ledger.remaining, currency: ledger.currency, ledger } } : {}),
        ...(escalation?.provider ? { provider: escalation.provider } : {}),
        ...(escalation?.model ? { model: escalation.model } : {}),
      });
      if (req.tokenBudget != null && typeof built.session.minimumWorkBudget === "function") {
        const estimate = built.session.minimumWorkBudget(req.task);
        if (req.tokenBudget < estimate.minimumTokens) throw new Error(
          `Token budget ${req.tokenBudget} is too small for this assignment before any model call. ` +
          `Its instructions, tools and supplied context require about ${estimate.inputTokens} input tokens per initial request. ` +
          `Allow at least ${estimate.minimumTokens} tokens for an initial tool round and reply, or narrow the context/tools. ` +
          "This is a heuristic minimum, not an exact tokenizer count; additional tool results or retries need more allowance.");
      }
      emit({
        type: "delegation_start",
        id,
        ...(req.id ? { taskId: req.id } : {}),
        persona: persona.name,
        tier: persona.tier,
        modelClass: ranAs(),
        model: built.model,
        ...(built.session.dispatch ? { dispatch: built.session.dispatch } : {}),
        depth: childDepth,
        maxSteps: built.maxSteps,
        task: req.task,
      });
      const chunks: string[] = [];
      const outcome = await built.session.run(
        req.task,
        (ev) => {
          if (ev.type === "assistant_text") chunks.push(ev.text);
          else if (ev.type === "tool_result" && !ev.isError && readBytes < READ_KEPT) {
            const kept = ev.output.slice(0, READ_KEPT - readBytes);
            read.push(kept);
            readBytes += kept.length;
          }
          else if (ev.type === "step") steps = ev.step;
          else if (ev.type === "usage") {
            if (ev.usage.inputTokens != null) usage.inputTokens = (usage.inputTokens ?? 0) + ev.usage.inputTokens;
            if (ev.usage.outputTokens != null) usage.outputTokens = (usage.outputTokens ?? 0) + ev.usage.outputTokens;
          }
          emit({ type: "delegation_event", id, persona: persona.name, depth: childDepth, event: ev });
        },
        signal,
        pauseGate ? { gate: pauseGate } : undefined,
      );
      text = chunks.join("").trim();

      if (outcome.terminal !== "done") {
        failure = outcome.message ?? `the delegate ended without finishing (${outcome.terminal})`;
      } else if (outcome.stopReason === "max_tokens") {
        failure = "the delegate was truncated at its output limit, so its answer is incomplete";
      }
    } catch (e) {
      failure = (e as Error).message;
    } finally {
      if (built) closeMcp(built.mcpClients);
    }

    emit({
      type: "delegation_end",
      id,
      ...(req.id ? { taskId: req.id } : {}),
      persona: persona.name,
      depth: childDepth,
      steps,
      usage,

      ms: Date.now() - startedAt,

      ...(failure ? { isError: true, error: failure, summary: pieceLine(req.id, persona.name, `failed: ${failure}`) } : {}),
      ...(text ? { text } : {}),

      ...(built?.session.dispatch ? { dispatch: built.session.dispatch } : {}),
    });

    return {
      persona: persona.name,
      tier: persona.tier,
      modelClass: ranAs(),
      model: built?.model ?? "(not started)",
      steps,
      maxSteps: built?.maxSteps ?? 0,
      usage,
      text,
      ...(failure ? { error: failure } : {}),
      ...(writes.contributions.length || writes.gaps.length || writes.skills.length ? { writes } : {}),
      ...(read.length > 0 ? { read } : {}),
    };
  };
}
