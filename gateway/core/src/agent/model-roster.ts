import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { IMAGE_PIPELINES, inspectImageModel, probeRuntime, type ImagePipeline, type RuntimeProbe } from "./image-generation.js";

export class RosterError extends Error {}

export const MODEL_ROLES = [
  "text",
  "vision",
  "embedding",
  "document_ocr",
  "document_structure",
  "speech",
  "fine_tune_base",
  "image_generation",
] as const;

export type ModelRole = (typeof MODEL_ROLES)[number];

export type ServedBy = "ollama" | "mlx" | "python" | "remote" | "none";

export interface RosterEntry {
  role: ModelRole;

  model: string;
  servedBy: ServedBy;

  path?: string;

  revision?: string;

  why?: string;

  python?: string;

  available?: boolean;

  connected?: boolean;

  because?: string;

  pipeline?: ImagePipeline;

  location?: string;
}

export interface Roster {
  schema_version: "1.0.0";

  root: string;
  entries: RosterEntry[];
}

const ROLE_SET = new Set<string>(MODEL_ROLES);
const SERVED_SET = new Set<string>(["ollama", "mlx", "python", "remote", "none"]);

export const ROSTER_ENV = "IMBRA_GATEWAY_MODEL_ROSTER";

export function defaultRosterPath(home: string = homedir()): string {
  return join(home, "models", "roster.json");
}
export const DEFAULT_ROSTER = defaultRosterPath();

export function readRosterFrom(raw: unknown, root: string): Roster {
  const source = (raw ?? {}) as { entries?: unknown; root?: unknown };
  const declared = Array.isArray(source.entries) ? source.entries : [];
  const entries: RosterEntry[] = [];
  for (const value of declared) {
    const row = (value ?? {}) as Record<string, unknown>;
    const role = String(row["role"] ?? "");
    const model = String(row["model"] ?? "");
    const servedBy = String(row["servedBy"] ?? "none");
    if (!ROLE_SET.has(role) || !SERVED_SET.has(servedBy)) continue;

    entries.push({
      role: role as ModelRole,
      model,
      servedBy: servedBy as ServedBy,
      ...(typeof row["path"] === "string" ? { path: row["path"] } : {}),
      ...(typeof row["revision"] === "string" ? { revision: row["revision"] } : {}),
      ...(typeof row["why"] === "string" ? { why: row["why"] } : {}),
      ...(typeof row["python"] === "string" && row["python"] !== "" ? { python: row["python"] } : {}),
    });
  }
  return {
    schema_version: "1.0.0",
    root: typeof source.root === "string" ? source.root : root,
    entries,
  };
}

export function withGaps(roster: Roster): RosterEntry[] {
  return MODEL_ROLES.flatMap((role) => {
    const declared = roster.entries.filter((e) => e.role === role);
    return declared.length > 0 ? declared : [{
      role,
      model: "",
      servedBy: "none" as const,
      available: false,
      because: "No model is declared for this role.",
    }];
  });
}

export interface VerifyOptions {

  ollamaHas?: (model: string) => Promise<boolean>;

  exists?: (path: string) => Promise<boolean>;

  probe?: (python: string) => Promise<RuntimeProbe | undefined>;

  waitForRuntime?: boolean;
}

async function imageModelReady(entry: RosterEntry, resolved: string, options: VerifyOptions): Promise<RosterEntry> {
  const found = await inspectImageModel(resolved);
  if (found.pipeline === null) {
    return { ...entry, location: resolved, available: false, because: `Declared at ${resolved}. ${found.because}` };
  }
  const known = { ...entry, location: resolved, pipeline: found.pipeline };
  if (found.missing.length > 0) {
    return { ...known, available: false, because: `Declared at ${resolved} as ${found.because} It may still be downloading, or its download stopped.` };
  }
  const weights = `Weights present at ${resolved}${entry.revision ? ` (${entry.revision.slice(0, 8)})` : ""}`;
  if (entry.python === undefined) {
    return { ...known, available: false, because: `${weights}, and no python is declared to run them, so nothing here can open them.` };
  }
  const runtime = IMAGE_PIPELINES[found.pipeline].runtime;
  if (!(await access(entry.python).then(() => true, () => false))) {
    return { ...known, available: false, because: `${weights}, and the python declared to run them, ${entry.python}, is not there.` };
  }
  let probed: RuntimeProbe | undefined;
  try {
    probed = options.probe
      ? await options.probe(entry.python)
      : await probeRuntime(entry.python, { wait: options.waitForRuntime === true });
  } catch {
    return { ...known, because: `${weights}; ${entry.python} did not say whether it has ${runtime}, so whether it can run them is unknown — not that it cannot.` };
  }
  if (probed === undefined) {
    return { ...known, because: `${weights}; whether ${entry.python} has ${runtime} is being checked.` };
  }
  const version = probed.packages[runtime];
  if (!version) {
    return { ...known, available: false, because: `${weights}, and ${entry.python} does not have ${runtime}, which ${found.pipeline} needs.` };
  }
  return { ...known, available: true, because: `${weights}; ${runtime} ${version} in ${entry.python} runs them.` };
}

async function defaultOllamaHas(model: string): Promise<boolean> {
  const base = process.env["OLLAMA_HOST"] ?? "http://127.0.0.1:11434";
  const response = await fetch(`${base.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new RosterError(`the local runtime answered ${response.status}`);
  const body = (await response.json()) as { models?: Array<{ name?: unknown }> };
  const names = (body.models ?? []).map((m) => String(m.name ?? ""));

  const wanted = model.split(":")[0];
  return names.some((name) => name === model || name.split(":")[0] === wanted);
}

const weightsPresent = async (directory: string): Promise<boolean> => {
  try {
    await access(join(directory, "config.json"));
  } catch {
    return false;
  }

  const index = join(directory, "model.safetensors.index.json");
  try {
    const parsed = JSON.parse(await readFile(index, "utf8")) as { weight_map?: Record<string, string> };
    const shards = new Set(Object.values(parsed.weight_map ?? {}));
    if (shards.size === 0) return false;
    for (const shard of shards) {
      await access(join(directory, shard));
    }
    return true;
  } catch (error) {

    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
    const hasIndex = await access(index).then(() => true).catch(() => false);
    if (hasIndex) return false;
  }

  for (const name of ["model.safetensors", "weights.safetensors", "model.npz"]) {
    try {
      await access(join(directory, name));
      return true;
    } catch {   }
  }
  return false;
};

export async function verifyRoster(roster: Roster, options: VerifyOptions = {}): Promise<RosterEntry[]> {
  const exists = options.exists ?? weightsPresent;
  const out: RosterEntry[] = [];
  for (const entry of withGaps(roster)) {
    if (entry.model === "") { out.push(entry); continue; }
    if (entry.servedBy === "ollama") {

      const ask = options.ollamaHas ?? defaultOllamaHas;
      let there: boolean | undefined;
      try {
        there = await ask(entry.model);
      } catch {
        there = undefined;
      }
      out.push({
        ...entry,
        ...(there === undefined ? {} : { available: there }),
        because: there === undefined
          ? "The local runtime did not answer, so whether it serves this is unknown — not that it does not."
          : there
            ? `Served by the local runtime as ${entry.model}.`
            : `The local runtime does not list it. \`ollama pull ${entry.model}\` would fix it.`,
      });
      continue;
    }
    if (entry.servedBy === "remote") {

      out.push({ ...entry, available: true, because: "Reached through a provider entry; not checked here." });
      continue;
    }
    if (entry.path === undefined) {
      out.push({ ...entry, available: false, because: `Served from disk as ${entry.servedBy} and no path is declared.` });
      continue;
    }
    const resolved = entry.path.startsWith("/") ? entry.path : join(roster.root, entry.path);

    if (entry.role === "image_generation") {
      out.push(await imageModelReady(entry, resolved, options));
      continue;
    }
    const there = await exists(resolved).catch(() => false);
    out.push({
      ...entry,
      available: there,
      because: there
        ? `Weights present at ${resolved}${entry.revision ? ` (${entry.revision.slice(0, 8)})` : ""}.`
        : `Declared at ${resolved} and nothing openable is there. It may still be downloading.`,
    });
  }
  return out.map((entry) => {

    if (entry.model === "") return entry;
    const path = executionPath(entry.role, entry.servedBy);
    return path.connected
      ? { ...entry, connected: true }
      : { ...entry, connected: false, because: `${entry.because ?? ""} Not connected: ${path.because}.`.trim() };
  });
}

export function executionPath(
  role: ModelRole,
  servedBy: ServedBy,
): { connected: true; by: string } | { connected: false; because: string } {
  switch (role) {
    case "text":
      if (servedBy === "ollama") return { connected: true, by: "the local runtime, when a message or a cost class names it" };
      if (servedBy === "remote") return { connected: true, by: "its provider entry" };
      return { connected: false, because: "text is answered through the local runtime or a provider entry, and neither opens a model served this way" };
    case "vision":
      if (servedBy === "ollama") return { connected: true, by: "the local runtime, which describes pictures with it" };
      return { connected: false, because: "pictures are described through the local runtime, which cannot open a model served this way" };
    case "embedding":
      if (servedBy === "ollama") return { connected: true, by: "the local runtime, which embeds passages with it" };
      return { connected: false, because: "passages are embedded through the local runtime, which cannot open a model served this way, so retrieval keeps the runtime's own embedding model" };
    case "image_generation":
      if (servedBy === "mlx" || servedBy === "python") return { connected: true, by: "the picture pipelines, through the python it declares" };
      return { connected: false, because: "pictures are made only by a declared python running a pipeline" };
    case "fine_tune_base":
      if (servedBy === "mlx") return { connected: true, by: "the MLX trainer, when a training request names it as the base" };
      return { connected: false, because: "the trainer opens MLX directories only" };
    case "speech":
      return { connected: false, because: "transcription runs the backend IMBRA_GATEWAY_SPEECH (or IMBRA_GATEWAY_TRANSCRIBER) names, and nothing reads this entry" };
    case "document_ocr":
    case "document_structure":
      return { connected: false, because: "nothing here calls a document model; pages are read by the built-in decoders and the text recogniser" };
  }
}

function connectedEntry(entry: Pick<RosterEntry, "role" | "servedBy" | "connected">): boolean {
  return entry.connected ?? executionPath(entry.role, entry.servedBy).connected;
}

export async function readDeclaredRoster(path: string = process.env[ROSTER_ENV] ?? defaultRosterPath()): Promise<Roster | null> {
  try {
    return readRosterFrom(JSON.parse(await readFile(path, "utf8")), path.replace(/\/[^/]*$/, ""));
  } catch {
    return null;
  }
}

export function sameLocalModel(a: string, b: string): boolean {
  const tagged = (name: string): string => (name.includes(":") ? name : `${name}:latest`);
  return a === b || tagged(a) === tagged(b);
}

export function localModelFor(
  role: "vision" | "embedding",
  listed: ReadonlyArray<{ name: string; capabilities?: readonly string[] }>,
  roster: Pick<Roster, "entries"> | null | undefined,
): { model: string; declared: boolean } | undefined {
  for (const entry of roster?.entries ?? []) {
    if (entry.role !== role || entry.servedBy !== "ollama" || entry.model.trim() === "") continue;
    const served = listed.find((row) => sameLocalModel(row.name, entry.model));
    if (served) return { model: served.name, declared: true };
  }
  const found = listed.find((row) => row.capabilities?.includes(role));
  return found ? { model: found.name, declared: false } : undefined;
}

export async function loadRoster(options: VerifyOptions & { path?: string } = {}): Promise<{
  path: string; roster: Roster; entries: RosterEntry[]; because: string;
}> {
  const path = options.path ?? process.env[ROSTER_ENV] ?? DEFAULT_ROSTER;
  let raw: unknown = {};
  let because = `Read from ${path}.`;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch {

    because = `No roster at ${path}, so every role reads as undeclared. Write one to say what this machine serves.`;
  }
  const roster = readRosterFrom(raw, path.replace(/\/[^/]*$/, ""));
  return { path, roster, entries: await verifyRoster(roster, options), because };
}

export async function imageModels(options: VerifyOptions & { path?: string } = {}): Promise<RosterEntry[]> {
  const path = options.path ?? process.env[ROSTER_ENV] ?? DEFAULT_ROSTER;
  let raw: unknown = {};
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch {
    return [];
  }
  const roster = readRosterFrom(raw, path.replace(/\/[^/]*$/, ""));
  const declared = { ...roster, entries: roster.entries.filter((e) => e.role === "image_generation" && e.model !== "") };
  if (declared.entries.length === 0) return [];
  return (await verifyRoster(declared, options)).filter((e) => e.role === "image_generation");
}

export function rosterInWords(entries: readonly RosterEntry[]): string {
  const roles = [...new Set(entries.map((e) => e.role))];
  const state = (role: ModelRole): "filled" | "unknown" | "missing" => {
    const declared = entries.filter((e) => e.role === role);
    if (declared.some((e) => e.available === true)) return "filled";
    return declared.some((e) => e.available === undefined) ? "unknown" : "missing";
  };
  const filled = roles.filter((role) => state(role) === "filled").length;
  const missing = roles.filter((role) => state(role) === "missing");
  const unknown = roles.filter((role) => state(role) === "unknown");

  const idle = roles.filter((role) =>
    state(role) === "filled" && !entries.some((e) => e.role === role && e.available === true && connectedEntry(e)));
  return `${filled} of ${roles.length} roles filled` +
    `${missing.length === 0 ? "" : `; nothing serves ${missing.join(", ")}`}` +
    `${unknown.length === 0 ? "" : `; ${unknown.join(", ")} could not be checked, which is not the same as unfilled`}` +
    `${idle.length === 0 ? "" : `; ${idle.join(", ")} ${idle.length === 1 ? "is" : "are"} not connected: the weights are here and nothing runs them`}` +
    ". " + NOT_IN_USE;
}

export const NOT_IN_USE =
  "Filled means the weights are on this machine, not that anything uses them: pictures are made with " +
  "the model this roster names, the local runtime describes pictures and embeds passages with the ones " +
  "it names when it serves them, and a role nothing here runs is not connected.";
