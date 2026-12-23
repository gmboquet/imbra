/**
 * Where a model can be added from, and what adding and removing one means, as the daemon reports them.
 *
 * The daemon owns the downloads (`v1/models/*`): each addition is a job it runs, so it outlives this page
 * and a reload shows it where it got to. This file reads its answers defensively and holds the rules the
 * views draw from, so they can be tested without a DOM.
 */
import type { CatalogModel } from "./model-catalog.js";

export type JobState = "queued" | "downloading" | "checking" | "importing" | "done" | "failed";

export interface ModelJob {
  jobId: string;
  source: "ollama" | "huggingface" | "file";
  model: string;
  state: JobState;
  received: number;
  total: number | null;
  rate: number | null;
  error: string | null;
  reused: string | null;
  finishedAt: string | null;
}

export interface HubRepo { repo: string; downloads: number; updated: string | null; gated: boolean }
export interface HubQuant { quant: string; size: number; parts: number }
export interface HubListing {
  repo: string;
  gated: boolean;
  signedIn: boolean;
  quants: HubQuant[];
  preferred: string | null;
  projectorSize: number | null;
  /** Per size: "added" as a model already, or where its bytes already are on this machine. */
  onMachine: Record<string, string>;
}
export interface RuntimeRow { name: string; size: number; frees: number; sharedWith: string[]; keptFile: string | null }
export interface FoundFile { path: string; size: number; where: "hub_cache" | "folder"; model: string }
export interface ModelFolder {
  folder: string; chosen: string | null; defaultFolder: string; hubCache: string; freeBytes: number | null;
  /** The Hugging Face token gated repositories are downloaded with: saved here, the daemon's HF_TOKEN, or none. Never the token. */
  hubToken: "saved" | "environment" | null;
}

/** What the Add dialog can add from, in the order it offers them. */
export const SOURCES = ["ollama", "huggingface", "unsloth", "bartowski", "lmstudio-community", "machine", "service"] as const;
export type Source = (typeof SOURCES)[number];
/** The Hugging Face publishers offered by name: each is the Hugging Face source, searching their files. */
export const PUBLISHERS: ReadonlySet<Source> = new Set(["unsloth", "bartowski", "lmstudio-community"]);

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
const maybe = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const STATES: readonly JobState[] = ["queued", "downloading", "checking", "importing", "done", "failed"];

export function readJobs(raw: unknown): ModelJob[] {
  const jobs = record(raw)["jobs"];
  return (Array.isArray(jobs) ? jobs : []).flatMap((value): ModelJob[] => {
    const job = record(value);
    const state = STATES.find((each) => each === job["state"]);
    const source = job["source"] === "ollama" || job["source"] === "huggingface" || job["source"] === "file" ? job["source"] : null;
    if (!text(job["job_id"]) || !text(job["model"]) || !state || !source) return [];
    return [{ jobId: text(job["job_id"]), source, model: text(job["model"]), state, received: count(job["received"]), total: maybe(job["total"]),
      rate: maybe(job["rate"]), error: text(job["error"]) || null, reused: text(job["reused"]) || null, finishedAt: text(job["finished_at"]) || null }];
  });
}

export function readRepos(raw: unknown): HubRepo[] {
  const models = record(raw)["models"];
  return (Array.isArray(models) ? models : []).flatMap((value): HubRepo[] => {
    const row = record(value);
    return text(row["repo"]) ? [{ repo: text(row["repo"]), downloads: count(row["downloads"]), updated: text(row["updated"]) || null, gated: row["gated"] === true }] : [];
  });
}

export function readListing(raw: unknown): HubListing {
  const listing = record(record(raw)["listing"]);
  const quants = (Array.isArray(listing["quants"]) ? listing["quants"] : []).flatMap((value): HubQuant[] => {
    const row = record(value);
    return text(row["quant"]) ? [{ quant: text(row["quant"]), size: count(row["size"]), parts: Array.isArray(row["files"]) ? row["files"].length : 1 }] : [];
  });
  const onMachine = Object.fromEntries(Object.entries(record(listing["on_machine"])).filter(([, where]) => typeof where === "string")) as Record<string, string>;
  const projector = record(listing["projector"]);
  return { repo: text(listing["repo"]), gated: listing["gated"] === true, signedIn: listing["signed_in"] === true, quants,
    preferred: text(listing["preferred"]) || null, projectorSize: maybe(projector["size"]), onMachine };
}

export function readRuntime(raw: unknown): { reachable: boolean; runtime: string; models: RuntimeRow[] } {
  const body = record(raw);
  const models = (Array.isArray(body["models"]) ? body["models"] : []).flatMap((value): RuntimeRow[] => {
    const row = record(value);
    if (!text(row["name"])) return [];
    return [{ name: text(row["name"]), size: count(row["size"]), frees: count(row["frees"]),
      sharedWith: Array.isArray(row["shared_with"]) ? row["shared_with"].filter((name): name is string => typeof name === "string") : [], keptFile: text(row["kept_file"]) || null }];
  });
  return { reachable: body["reachable"] === true, runtime: text(body["runtime"]), models };
}

export function readFound(raw: unknown): { runtimeModels: number; reachable: boolean; files: FoundFile[] } {
  const body = record(raw);
  const files = (Array.isArray(body["files"]) ? body["files"] : []).flatMap((value): FoundFile[] => {
    const row = record(value);
    const where = row["where"] === "hub_cache" || row["where"] === "folder" ? row["where"] : null;
    return text(row["path"]) && text(row["model"]) && where ? [{ path: text(row["path"]), size: count(row["size"]), where, model: text(row["model"]) }] : [];
  });
  return { runtimeModels: count(body["runtime_models"]), reachable: body["reachable"] !== false, files };
}

export function readFolder(raw: unknown): ModelFolder {
  const settings = record(record(raw)["settings"]);
  const token = settings["hub_token"];
  return { folder: text(settings["folder"]), chosen: text(settings["chosen"]) || null, defaultFolder: text(settings["default"]),
    hubCache: text(settings["hub_cache"]), freeBytes: maybe(settings["free_bytes"]), hubToken: token === "saved" || token === "environment" ? token : null };
}

/** The daemon's model routes, over whatever function sends a request to it. */
export interface ModelSourcesGateway {
  jobs(): Promise<ModelJob[]>;
  start(request: { source: "ollama"; name: string } | { source: "huggingface"; repo: string; quant: string } | { source: "file"; path: string }): Promise<ModelJob>;
  resume(jobId: string): Promise<void>;
  /** Cancel a running job or discard a finished one; resolves with what its download took up. */
  cancel(jobId: string): Promise<number>;
  ollamaCheck(name: string): Promise<{ name: string; onMachine: boolean; size: number | null; reachable: boolean }>;
  search(query: string, publisher: string | null): Promise<HubRepo[]>;
  listing(repo: string): Promise<HubListing>;
  found(): Promise<{ runtimeModels: number; reachable: boolean; files: FoundFile[] }>;
  runtime(): Promise<{ reachable: boolean; runtime: string; models: RuntimeRow[] }>;
  deleteFromMachine(model: string): Promise<{ model: string; freed: number }>;
  folder(): Promise<ModelFolder>;
  setFolder(folder: string | null): Promise<ModelFolder>;
  /** Save the Hugging Face token (null removes it); the daemon keeps it as it keeps every key and never says it back. */
  setHubToken(token: string | null): Promise<ModelFolder>;
}

type Send = (path: string, init?: RequestInit & { timeoutMilliseconds?: number }) => Promise<unknown>;

/** The gateway's own request function, when it has one (the daemon's HTTP gateway); null otherwise. */
export function modelSourcesGateway(gateway: unknown): ModelSourcesGateway | null {
  const request = (gateway as { request?: unknown } | null)?.request;
  if (typeof request !== "function") return null;
  const send: Send = (path, init) => (request as Send).call(gateway, path, init);
  const post = (path: string, body: unknown) => send(path, { method: "POST", body: JSON.stringify(body) });
  return {
    jobs: async () => readJobs(await send("v1/models/downloads")),
    start: async (request) => readJobs({ jobs: [record(await post("v1/models/downloads", request))["job"]] })[0]!,
    resume: async (jobId) => { await send(`v1/models/downloads/${encodeURIComponent(jobId)}/resume`, { method: "POST" }); },
    cancel: async (jobId) => count(record(await send(`v1/models/downloads/${encodeURIComponent(jobId)}`, { method: "DELETE" }))["freed_bytes"]),
    ollamaCheck: async (name) => {
      const body = record(await send(`v1/models/ollama?${new URLSearchParams({ name })}`));
      return { name: text(body["name"]) || name, onMachine: body["on_machine"] === true, size: maybe(body["size"]), reachable: body["reachable"] !== false };
    },
    search: async (query, publisher) => readRepos(await send(`v1/models/hub/search?${new URLSearchParams({ q: query, ...(publisher ? { publisher } : {}) })}`, { timeoutMilliseconds: 30_000 })),
    listing: async (repo) => readListing(await send(`v1/models/hub/listing?${new URLSearchParams({ repo })}`, { timeoutMilliseconds: 30_000 })),
    found: async () => readFound(await send("v1/models/found", { timeoutMilliseconds: 30_000 })),
    runtime: async () => readRuntime(await send("v1/models/local")),
    deleteFromMachine: async (model) => {
      const body = record(await post("v1/models/local/delete", { model }));
      return { model: text(body["model"]) || model, freed: count(body["freed_bytes"]) };
    },
    folder: async () => readFolder(await send("v1/models/settings")),
    setFolder: async (folder) => readFolder(await post("v1/models/settings", { folder })),
    setHubToken: async (token) => readFolder(await post("v1/models/hub/token", { token })),
  };
}

/**
 * A size as the model's publishers write it: decimal gigabytes, "4.7 GB", so the number on Hugging Face
 * and on ollama.com is the number here. One decimal below ten of a unit, none above.
 */
export function sizeText(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
  return unit === 0 ? `${bytes} B` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export const ACTIVE: ReadonlySet<JobState> = new Set(["queued", "downloading", "checking", "importing"]);

/** Seconds left at the current rate, when there is one to go by. */
export function secondsLeft(job: Pick<ModelJob, "state" | "received" | "total" | "rate">): number | null {
  if (job.state !== "downloading" || !job.rate || job.total === null || job.total <= job.received) return null;
  return Math.ceil((job.total - job.received) / job.rate);
}

/**
 * What removing a directory row can do, from the sources that listed it.
 *
 * Two different things, and a row can offer either or both: stop using it here (a saved connection, or
 * a provider in this machine's configuration -- nothing leaves the disk), or delete it from this
 * machine (the local runtime's model, and whatever this app downloaded for it). Null when neither
 * applies: a roster entry or a registered specialist is removed where it is declared.
 */
export interface RemovalTarget {
  label: string;
  runtime: string | null;
  connection: { id: string; revision: number; label: string } | null;
  provider: { id: string; label: string } | null;
}

export function removalTarget(model: CatalogModel, members: readonly CatalogModel[],
  configured: ReadonlyArray<{ source_provider_id: string; model: string; removable?: boolean }> = []): RemovalTarget | null {
  const all = [model, ...members];
  const runtime = all.find((member) => member.origin === "local_runtime" && member.model)?.model ?? null;
  const saved = model.editable_connection;
  const savedLabel = all.find((member) => member.origin === "managed_connection")?.label ?? model.label;
  const fromConfig = all.some((member) => member.origin === "configured_provider")
    ? configured.find((entry) => entry.removable === true && all.some((member) => member.origin === "configured_provider" && member.model === entry.model)) : undefined;
  if (!runtime && !saved && !fromConfig) return null;
  return {
    label: model.label,
    runtime,
    connection: saved ? { id: saved.connection_id, revision: saved.revision, label: savedLabel } : null,
    provider: fromConfig ? { id: fromConfig.source_provider_id, label: fromConfig.source_provider_id } : null,
  };
}
