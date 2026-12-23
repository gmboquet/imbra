import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { localRuntimeBase } from "../config.js";
import { checkHubToken, HUB_CONNECTION_ID, HUB_ENDPOINT } from "../connections/hub-token.js";
import { ConnectionStore } from "../connections/store.js";
import { forgetLocalModel } from "./admin-extensions.js";
import { GATED_WITHOUT_TOKEN, GGUF_PUBLISHERS, HuggingFaceHub, listQuants, quantOf, runtimeNameFor, safeRelative, type HubFile, type HubListing, type HubModel } from "./model-hub.js";
import { OllamaRuntime, type RuntimeModel } from "./ollama-runtime.js";

export type ModelJobState = "queued" | "downloading" | "checking" | "importing" | "done" | "failed";

export type FoundAt = "runtime" | "hub_cache" | "folder";

export interface ModelJobFile {

  path: string;
  size: number;
  sha256: string | null;

  local: string | null;
  found: FoundAt | null;
}

export interface ModelJob {
  job_id: string;
  source: "ollama" | "huggingface" | "file";

  model: string;
  repo: string | null;
  revision: string | null;
  quant: string | null;
  files: ModelJobFile[];

  folder: string | null;
  state: ModelJobState;

  received: number;
  total: number | null;

  rate: number | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  error: string | null;

  reused: FoundAt | null;

  interrupted: boolean;

  via?: "chat";
}

export interface ModelSettings {

  folder: string;

  chosen: string | null;
  default: string;
  hub_cache: string;
  runtime: string;
  free_bytes: number | null;

  hub_token: "saved" | "environment" | null;
}

export interface LocalModelRow {
  name: string;
  size: number;

  shared_with: string[];

  frees: number;

  added: { source: ModelJob["source"]; repo: string | null; quant: string | null } | null;

  kept_file: string | null;
}

export interface FoundFile {

  path: string;

  size: number;
  where: "hub_cache" | "folder";

  model: string;
  repo: string | null;
  quant: string | null;

  files: string[];
}

interface Provenance {
  source: ModelJob["source"];
  repo: string | null;
  quant: string | null;
  reused: FoundAt | null;

  kept_file: string | null;
  at: string;
}

export class ModelSourceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export type ModelStartRequest =
  | { source: "ollama"; name: string }
  | { source: "huggingface"; repo: string; quant: string }
  | { source: "file"; path: string };

export interface ModelDownloadsOptions {

  home: string;
  runtime?: OllamaRuntime;
  hub?: HuggingFaceHub;

  hubEndpoint?: string | undefined;
  hubToken?: string | null | undefined;

  connections?: ConnectionStore;
  hubCache?: string;

  registry?: string;
  fetch?: typeof fetch;

  changed?: (event: string, payload: Record<string, unknown>) => Promise<void> | void;
  now?: () => Date;

  stallMs?: number;
}

const OLLAMA_NAME = /^(?:[A-Za-z0-9.-]+(?::\d+)?\/)?(?:[A-Za-z0-9][A-Za-z0-9._-]{0,79}\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,79}(?::[A-Za-z0-9._-]{1,80})?$/;
const ACTIVE: ReadonlySet<ModelJobState> = new Set(["queued", "downloading", "checking", "importing"]);

const KEEP_DONE_MS = 60 * 60 * 1000;

const SPARE_BYTES = 1024 ** 3;

function hubCacheDefault(): string {
  const explicit = (process.env["HF_HUB_CACHE"] ?? process.env["HUGGINGFACE_HUB_CACHE"] ?? "").trim();
  if (explicit) return explicit;
  const hfHome = (process.env["HF_HOME"] ?? "").trim();
  return hfHome ? join(hfHome, "hub") : join(homedir(), ".cache", "huggingface", "hub");
}

function inside(folder: string, path: string): boolean {
  const rel = relative(resolve(folder), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

async function hashFile(path: string, onBytes: (read: number) => void, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  let read = 0;
  for await (const chunk of createReadStream(path, signal ? { signal } : {})) {
    hash.update(chunk as Buffer);
    read += (chunk as Buffer).length;
    onBytes(read);
  }
  return hash.digest("hex");
}

export class ModelDownloads {
  readonly home: string;
  readonly runtime: OllamaRuntime;
  readonly hub: HuggingFaceHub;
  readonly hubCache: string;
  private readonly connections: ConnectionStore;
  private readonly hubEnvToken: boolean;
  private readonly registry: string;
  private readonly fetch: typeof fetch;
  private readonly changed: ModelDownloadsOptions["changed"];
  private readonly now: () => Date;
  private readonly stallMs: number;
  private readonly statePath: string;
  private folderChoice: string | null = null;
  private list: ModelJob[] = [];
  private added = new Map<string, Provenance>();
  private loaded: Promise<void> | null = null;
  private readonly running = new Map<string, { controller: AbortController; done: Promise<void>; cancelled: boolean }>();
  private writing: Promise<void> = Promise.resolve();
  private lastWrite = 0;
  private readonly samples = new Map<string, Array<{ at: number; bytes: number }>>();
  private closed = false;

  constructor(options: ModelDownloadsOptions) {
    this.home = options.home;
    this.fetch = options.fetch ?? fetch;
    this.runtime = options.runtime ?? new OllamaRuntime(localRuntimeBase(), this.fetch);
    this.connections = options.connections ?? new ConnectionStore(dirname(this.home));
    this.hubEnvToken = !!options.hubToken?.trim();
    this.hub = options.hub ?? new HuggingFaceHub({ endpoint: options.hubEndpoint, token: options.hubToken ?? null, savedToken: () => this.savedHubToken(), fetch: this.fetch });
    this.hubCache = options.hubCache ?? hubCacheDefault();
    this.registry = (options.registry ?? "https://registry.ollama.ai").replace(/\/+$/, "");
    this.changed = options.changed;
    this.now = options.now ?? (() => new Date());
    this.stallMs = options.stallMs ?? 60_000;
    this.statePath = join(this.home, "daemon", "models.json");
  }

  static fromEnvironment(home: string, changed?: ModelDownloadsOptions["changed"]): ModelDownloads {
    const token = (process.env["HF_TOKEN"] ?? process.env["HUGGING_FACE_HUB_TOKEN"] ?? "").trim() || null;
    const registry = (process.env["IMBRA_GATEWAY_OLLAMA_REGISTRY"] ?? "").trim() || undefined;
    return new ModelDownloads({
      home,
      hubEndpoint: (process.env["HF_ENDPOINT"] ?? "").trim() || undefined,
      hubToken: token,
      ...(registry ? { registry } : {}),
      ...(changed ? { changed } : {}),
    });
  }

  private load(): Promise<void> {
    if (!this.loaded) {
      this.loaded = (async () => {
        try {
          const raw = JSON.parse(await readFile(this.statePath, "utf8")) as { folder?: unknown; jobs?: unknown; added?: unknown };
          this.folderChoice = typeof raw.folder === "string" && isAbsolute(raw.folder) ? raw.folder : null;
          const added = raw.added && typeof raw.added === "object" && !Array.isArray(raw.added) ? raw.added as Record<string, Provenance> : {};
          this.added = new Map(Object.entries(added).filter(([, entry]) => entry && typeof entry === "object" && typeof entry.source === "string"));
          const jobs = Array.isArray(raw.jobs) ? (raw.jobs as ModelJob[]) : [];
          this.list = jobs.filter((job) => job && typeof job.job_id === "string" && typeof job.model === "string" && Array.isArray(job.files));

          for (const job of this.list) {
            if (ACTIVE.has(job.state)) Object.assign(job, { state: "failed", interrupted: true, rate: null, error: "Stopped when the daemon stopped." });
          }
        } catch {
          this.list = [];
        }
      })();
    }
    return this.loaded;
  }

  private persist(force = true): Promise<void> {
    const at = Date.now();
    if (!force && at - this.lastWrite < 2_000) return this.writing;
    this.lastWrite = at;
    const snapshot = JSON.stringify({ schema_version: 1, folder: this.folderChoice, jobs: this.list, added: Object.fromEntries(this.added) }, null, 1);
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.statePath), { recursive: true });
      const temporary = `${this.statePath}.${process.pid}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.statePath);
    }).catch(() => undefined);
    return this.writing;
  }

  async restore(): Promise<void> {
    await this.load();
    const interrupted = this.list.filter((job) => job.interrupted && job.state === "failed");
    for (const job of interrupted) Object.assign(job, { state: "queued", error: null, interrupted: false, updated_at: this.stamp() });
    if (interrupted.length) await this.persist();
    for (const job of interrupted) this.launch(job);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const [, run] of this.running) run.controller.abort(new Error("shutdown"));
    await Promise.allSettled([...this.running.values()].map((run) => run.done));
    await this.persist();
  }

  private defaultFolder(): string {
    return join(this.home, "models");
  }

  private async folder(): Promise<string> {
    await this.load();
    return this.folderChoice ?? this.defaultFolder();
  }

  async settings(): Promise<ModelSettings> {
    const folder = await this.folder();
    let free: number | null = null;
    try {
      const probe = await this.existingParent(folder);
      const info = await statfs(probe);
      free = Number(info.bavail) * Number(info.bsize);
    } catch {
      free = null;
    }
    const hubToken = (await this.savedHubToken()) ? "saved" as const : this.hubEnvToken ? "environment" as const : null;
    return { folder, chosen: this.folderChoice, default: this.defaultFolder(), hub_cache: this.hubCache, runtime: this.runtime.base, free_bytes: free, hub_token: hubToken };
  }

  private async savedHubToken(): Promise<string | null> {
    try {
      const held = (await this.connections.enabledOf("hub")).find((each) => each.record.connection_id === HUB_CONNECTION_ID);
      return held?.credentials["api_key"]?.trim() || null;
    } catch {
      return null;
    }
  }

  async setHubToken(value: unknown): Promise<ModelSettings> {
    const existing = (await this.connections.list()).find((row) => row.connection_id === HUB_CONNECTION_ID);
    if (value === null || (typeof value === "string" && value.trim() === "")) {
      if (existing) await this.connections.drop(HUB_CONNECTION_ID, existing.revision);
      return this.settings();
    }
    const token = checkHubToken(value);
    await this.connections.put(HUB_CONNECTION_ID, {
      expected_revision: existing?.revision ?? 0, label: "Hugging Face", category: "hub", protocol: "huggingface", endpoint: HUB_ENDPOINT,
      local: false, enabled: true, auth_type: "api_key", model: null, capabilities: null, options: {}, credentials: { api_key: token },
    });
    return this.settings();
  }

  private async existingParent(path: string): Promise<string> {
    let at = resolve(path);
    for (;;) {
      try {
        if ((await stat(at)).isDirectory()) return at;
      } catch {

      }
      const up = dirname(at);
      if (up === at) return at;
      at = up;
    }
  }

  async setFolder(value: unknown): Promise<ModelSettings> {
    await this.load();
    if (value === null || value === "") {
      this.folderChoice = null;
      await this.persist();
      return this.settings();
    }
    if (typeof value !== "string" || /[\x00]/.test(value) || value.length > 1024) throw new ModelSourceError(422, "invalid_folder", "Enter a folder on this machine.");
    const expanded = value.trim().replace(/^~(?=\/|$)/, homedir());
    if (!isAbsolute(expanded)) throw new ModelSourceError(422, "invalid_folder", "Enter the folder's full path, starting with / or ~.");
    const folder = resolve(expanded);
    if (folder === sep) throw new ModelSourceError(422, "invalid_folder", "Choose a folder, not the whole disk.");
    try {
      const info = await stat(folder);
      if (!info.isDirectory()) throw new ModelSourceError(422, "invalid_folder", `${folder} is a file, not a folder.`);
    } catch (error) {
      if (error instanceof ModelSourceError) throw error;

      await mkdir(folder, { recursive: true }).catch(() => {
        throw new ModelSourceError(422, "invalid_folder", `${folder} cannot be made on this machine.`);
      });
    }
    this.folderChoice = folder;
    await this.persist();
    return this.settings();
  }

  async local(): Promise<{ reachable: boolean; runtime: string; models: LocalModelRow[] }> {
    await this.load();
    let models: RuntimeModel[];
    try {
      models = await this.runtime.models();
    } catch {
      return { reachable: false, runtime: this.runtime.base, models: [] };
    }
    const rows = await Promise.all(models.map(async (model): Promise<LocalModelRow> => {
      const shared = models.filter((other) => other !== model && model.digest !== "" && other.digest === model.digest).map((other) => other.name);
      const how = this.added.get(model.name);
      const leftovers = await this.leftovers(model.name);
      return {
        name: model.name,
        size: model.size,
        shared_with: shared,
        frees: (shared.length ? 0 : model.size) + leftovers.reduce((sum, file) => sum + file.size, 0),
        added: how ? { source: how.source, repo: how.repo, quant: how.quant } : null,
        kept_file: how?.kept_file ?? null,
      };
    }));
    return { reachable: true, runtime: this.runtime.base, models: rows };
  }

  async ollamaCheck(name: string): Promise<{ name: string; on_machine: boolean; size: number | null; reachable: boolean }> {
    const wanted = name.trim();
    if (!OLLAMA_NAME.test(wanted)) throw new ModelSourceError(422, "invalid_name", `${wanted || "That"} is not a model name the local runtime takes, such as qwen3:8b.`);
    let models: RuntimeModel[] | null = null;
    try {
      models = await this.runtime.models();
    } catch {
      models = null;
    }
    const present = models ? OllamaRuntime.find(models, wanted) : undefined;
    if (present) return { name: present.name, on_machine: true, size: present.size, reachable: true };
    return { name: wanted, on_machine: false, size: await this.librarySize(wanted), reachable: models !== null };
  }

  private async librarySize(name: string): Promise<number | null> {
    const [repository, tag = "latest"] = name.split(":");

    const parts = (repository ?? "").split("/");
    if (!repository || parts.length > 2 || (parts.length === 2 && /[.:]/.test(parts[0]!))) return null;
    const path = repository.includes("/") ? repository : `library/${repository}`;
    try {
      const response = await this.fetch(`${this.registry}/v2/${path}/manifests/${tag}`, {
        headers: { accept: "application/vnd.docker.distribution.manifest.v2+json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return null;
      const manifest = (await response.json()) as { layers?: Array<{ size?: unknown }>; config?: { size?: unknown } };
      const total = [...(manifest.layers ?? []), manifest.config ?? {}].reduce((sum, layer) => sum + (typeof layer.size === "number" ? layer.size : 0), 0);
      return total > 0 ? total : null;
    } catch {
      return null;
    }
  }

  async hubSearch(query: string, publisher: string | null): Promise<HubModel[]> {
    const author = publisher === null || publisher === "" ? null : GGUF_PUBLISHERS.find((each) => each.id === publisher)?.author;
    if (author === undefined) throw new ModelSourceError(422, "invalid_publisher", "That publisher is not one offered here.");
    if (!query.trim() && author === null) return [];
    return this.hub.search(query, author);
  }

  async hubListing(repo: string): Promise<HubListing & { signed_in: boolean; on_machine: Record<string, "added" | FoundAt> }> {
    const listing = await this.hub.listing(repo);
    let names: Set<string> = new Set();
    try {
      names = new Set((await this.runtime.models()).map((model) => model.name));
    } catch {

    }
    const folderIndex = await this.folderIndex();
    const cacheRoots = await this.cacheRoots();

    const projector = listing.projector ? await this.cheapFind(listing.projector, cacheRoots, folderIndex) : undefined;
    const onMachine: Record<string, "added" | FoundAt> = {};
    for (const quant of listing.quants) {
      if (names.has(runtimeNameFor(repo, quant.quant))) { onMachine[quant.quant] = "added"; continue; }
      const places = [...await Promise.all(quant.files.map((file) => this.cheapFind(file, cacheRoots, folderIndex))), ...(projector === undefined ? [] : [projector])];
      if (places.every((place) => place === "runtime")) onMachine[quant.quant] = "runtime";
      else if (places.every((place) => place !== null)) onMachine[quant.quant] = places.includes("folder") ? "folder" : "hub_cache";
    }
    return { ...listing, signed_in: await this.hub.signedIn(), on_machine: onMachine };
  }

  private async cheapFind(file: { path: string; size: number; sha256: string | null }, cacheRoots: string[], folderIndex: Map<string, string[]>): Promise<FoundAt | null> {
    if (file.sha256) {
      if (await this.runtime.hasBlob(file.sha256).catch(() => false)) return "runtime";
      for (const root of cacheRoots) if ((await sizeOf(join(root, "blobs", file.sha256))) === file.size) return "hub_cache";
    }
    return folderIndex.has(`${basename(file.path)}\u0000${file.size}`) ? "folder" : null;
  }

  private async cacheRoots(): Promise<string[]> {
    try {
      return (await readdir(this.hubCache, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith("models--"))
        .map((entry) => join(this.hubCache, entry.name));
    } catch {
      return [];
    }
  }

  private async folderIndex(): Promise<Map<string, string[]>> {
    const folder = await this.folder();
    const index = new Map<string, string[]>();
    let budget = 5000;
    const walk = async (at: string, depth: number): Promise<void> => {
      if (depth > 4 || budget <= 0) return;
      let entries;
      try {
        entries = await readdir(at, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (--budget <= 0) return;
        if (entry.name.startsWith(".")) continue;
        const path = join(at, entry.name);
        if (entry.isDirectory()) await walk(path, depth + 1);
        else if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
          const size = await sizeOf(path);
          if (size === null) continue;
          const key = `${entry.name}\u0000${size}`;
          index.set(key, [...(index.get(key) ?? []), path]);
        }
      }
    };
    await walk(folder, 0);
    return index;
  }

  async found(): Promise<{ runtime_models: number; reachable: boolean; files: FoundFile[] }> {
    await this.load();
    let models: RuntimeModel[] = [];
    let reachable = true;
    try {
      models = await this.runtime.models();
    } catch {
      reachable = false;
    }
    const names = new Set(models.map((model) => model.name));
    const parents = new Set(models.flatMap((model) => (model.parent ? [model.parent] : [])));
    const files: FoundFile[] = [];

    const grouped = async (root: string, paths: readonly string[]) => {
      const listed: HubFile[] = [];
      for (const path of paths) {
        const size = await sizeOf(path);
        if (size !== null) listed.push({ path: relative(root, path), size, sha256: null });
      }
      const { quants, projector } = listQuants(listed);
      return quants.map((quant) => {
        const parts = [...quant.files, ...(projector ? [projector] : [])];
        return { first: quant.files[0]!.path, quant: quantOf(quant.files[0]!.path), size: parts.reduce((sum, file) => sum + file.size, 0), files: parts.map((file) => join(root, file.path)) };
      });
    };
    for (const root of await this.cacheRoots()) {
      const repo = basename(root).slice("models--".length).split("--").join("/");
      const snapshots = join(root, "snapshots");
      let revisions: string[] = [];
      try {
        revisions = await readdir(snapshots);
      } catch {
        continue;
      }
      for (const revision of revisions.slice(0, 4)) {
        const snapshot = join(snapshots, revision);
        for (const each of await grouped(snapshot, await this.ggufUnder(snapshot, 3))) {
          const model = each.quant ? runtimeNameFor(repo, each.quant) : `hf.co/${repo}:latest`;
          if (names.has(model) || files.some((file) => file.model === model)) continue;
          files.push({ path: join(snapshot, each.first), size: each.size, where: "hub_cache", model, repo, quant: each.quant, files: each.files });
        }
      }
    }

    const byFolder = new Map<string, string[]>();
    for (const paths of (await this.folderIndex()).values()) for (const path of paths) byFolder.set(dirname(path), [...(byFolder.get(dirname(path)) ?? []), path]);
    for (const [folder, paths] of byFolder) {
      const encoders = paths.filter((path) => basename(path).toLowerCase().startsWith("mmproj"));
      const byModel = new Map<string, string[]>();
      for (const path of paths) {
        if (encoders.includes(path)) continue;
        const stem = folderModelName(basename(path)).split(":")[0]!;
        byModel.set(stem, [...(byModel.get(stem) ?? []), path]);
      }
      for (const weights of byModel.values()) {
        for (const each of await grouped(folder, byModel.size === 1 ? [...weights, ...encoders] : weights)) {
          const name = basename(each.first);
          const model = folderModelName(name);
          if (parents.has(name) || names.has(model) || files.some((file) => file.path === join(folder, each.first))) continue;
          files.push({ path: join(folder, each.first), size: each.size, where: "folder", model, repo: null, quant: each.quant, files: each.files });
        }
      }
    }
    return { runtime_models: models.length, reachable, files: files.slice(0, 200) };
  }

  private async ggufUnder(at: string, depth: number): Promise<string[]> {
    if (depth < 0) return [];
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const entry of entries) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) out.push(...(await this.ggufUnder(path, depth - 1)));
      else if (/\.gguf$/i.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) out.push(path);
    }
    return out;
  }

  async jobs(): Promise<ModelJob[]> {
    await this.load();
    const cutoff = this.now().getTime() - KEEP_DONE_MS;
    const before = this.list.length;
    this.list = this.list.filter((job) => job.state !== "done" || Date.parse(job.finished_at ?? job.updated_at) >= cutoff);
    if (this.list.length !== before) await this.persist();
    return this.list.map((job) => structuredClone(job));
  }

  async start(request: unknown, via: "resources" | "chat" = "resources"): Promise<ModelJob> {
    await this.load();
    if (this.closed) throw new ModelSourceError(503, "stopping", "The daemon is stopping; add the model once it is back.");
    const asked = (request && typeof request === "object" ? request : {}) as Record<string, unknown>;
    let job: ModelJob;
    if (asked["source"] === "ollama") job = await this.ollamaJob(String(asked["name"] ?? ""));
    else if (asked["source"] === "huggingface") job = await this.hubJob(String(asked["repo"] ?? ""), String(asked["quant"] ?? ""));
    else if (asked["source"] === "file") job = await this.fileJob(String(asked["path"] ?? ""));
    else throw new ModelSourceError(422, "invalid_source", "Say where the model comes from: ollama, huggingface or file.");
    const same = this.list.find((each) => each.model === job.model && (ACTIVE.has(each.state) || this.running.has(each.job_id)));
    if (same) throw new ModelSourceError(409, "already_adding", `${job.model} is already being added.`);
    if (via === "chat") job.via = "chat";

    this.list = this.list.filter((each) => each.model !== job.model);
    this.list.push(job);
    await this.persist();
    this.launch(job);
    return structuredClone(job);
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private blank(fields: Pick<ModelJob, "source" | "model" | "repo" | "revision" | "quant" | "files" | "folder">): ModelJob {
    const at = this.stamp();
    return { job_id: `model-job-${randomUUID()}`, ...fields, state: "queued", received: 0, total: null, rate: null,
      started_at: at, updated_at: at, finished_at: null, error: null, reused: null, interrupted: false };
  }

  private async present(name: string): Promise<RuntimeModel | undefined> {
    return OllamaRuntime.find(await this.runtime.models().catch((error: unknown) => {
      throw new ModelSourceError(503, "runtime_unavailable", error instanceof Error ? error.message : "The local runtime is not answering.");
    }), name);
  }

  private async ollamaJob(name: string): Promise<ModelJob> {
    const wanted = name.trim();
    if (!OLLAMA_NAME.test(wanted)) throw new ModelSourceError(422, "invalid_name", `${wanted || "That"} is not a model name the local runtime takes, such as qwen3:8b.`);
    const there = await this.present(wanted);
    if (there) throw new ModelSourceError(409, "on_machine", `${there.name} is already on this machine.`);
    return this.blank({ source: "ollama", model: wanted, repo: null, revision: null, quant: null, files: [], folder: null });
  }

  private async hubJob(repo: string, quant: string): Promise<ModelJob> {

    const listing = await this.hub.listing(repo);
    const chosen = listing.quants.find((each) => each.quant === quant);
    if (!chosen) throw new ModelSourceError(404, "no_such_size", `${repo} has no ${quant || "such"} file.`);
    const model = runtimeNameFor(repo, chosen.quant);
    const there = await this.present(model);
    if (there) throw new ModelSourceError(409, "on_machine", `${there.name} is already on this machine.`);
    const files = [...chosen.files, ...(listing.projector ? [listing.projector] : [])]
      .map((file): ModelJobFile => ({ path: file.path, size: file.size, sha256: file.sha256, local: null, found: null }));
    return this.blank({ source: "huggingface", model, repo, revision: listing.revision, quant: chosen.quant, files, folder: await this.folder() });
  }

  private async fileJob(path: string): Promise<ModelJob> {

    const offered = (await this.found()).files.find((file) => file.path === path);
    if (!offered) throw new ModelSourceError(404, "no_such_file", "That file is not one found on this machine; refresh the list.");
    const there = await this.present(offered.model);
    if (there) throw new ModelSourceError(409, "on_machine", `${there.name} is already on this machine.`);

    const files: ModelJobFile[] = [];
    for (const local of offered.files) {
      const size = await sizeOf(local);
      if (size === null) throw new ModelSourceError(404, "no_such_file", `${basename(local)} is no longer there; refresh the list.`);
      files.push({ path: basename(local), size, sha256: offered.where === "hub_cache" ? await this.cacheDigest(local) : null, local, found: offered.where });
    }
    return this.blank({ source: "file", model: offered.model, repo: offered.repo, revision: null, quant: offered.quant, files, folder: null });
  }

  private async cacheDigest(path: string): Promise<string | null> {
    try {
      const name = basename(await realpath(path));
      return /^[0-9a-f]{64}$/.test(name) ? name : null;
    } catch {
      return null;
    }
  }

  async pull(name: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let job: ModelJob;
    let mine = true;
    try {
      job = await this.start({ source: "ollama", name }, "chat");
    } catch (error) {
      if (error instanceof ModelSourceError && error.code === "on_machine") return;
      const same = error instanceof ModelSourceError && error.code === "already_adding"
        ? this.list.find((each) => each.model === name.trim() && (ACTIVE.has(each.state) || this.running.has(each.job_id)))
        : undefined;
      if (!same) throw error;
      job = same;
      mine = false;
    }
    const run = this.running.get(job.job_id);

    let wake = (): void => undefined;
    const woken = new Promise<void>((resolve) => { wake = resolve; });
    const stop = (): void => {
      if (mine) void this.cancel(job.job_id).catch(() => undefined);
      wake();
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    try {
      await Promise.race([run?.done ?? Promise.resolve(), woken]);
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    signal?.throwIfAborted();
    const now = this.list.find((each) => each.job_id === job.job_id);
    if (run?.cancelled || !now) throw new ModelSourceError(409, "cancelled", `The download of ${job.model} was cancelled in Resources.`);
    if (now.state !== "done") throw new ModelSourceError(502, "not_added", now.error ?? `${job.model} was not added.`);
  }

  async resume(jobId: string): Promise<ModelJob> {
    await this.load();
    const job = this.list.find((each) => each.job_id === jobId);
    if (!job) throw new ModelSourceError(404, "no_such_job", "There is no such download; it may have finished or been discarded.");
    if (this.running.has(job.job_id) || ACTIVE.has(job.state)) return structuredClone(job);
    if (job.state === "done") throw new ModelSourceError(409, "finished", `${job.model} was already added.`);
    Object.assign(job, { state: "queued", error: null, interrupted: false, updated_at: this.stamp() });
    await this.persist();
    this.launch(job);
    return structuredClone(job);
  }

  async cancel(jobId: string): Promise<{ job: ModelJob; freed_bytes: number }> {
    await this.load();
    const job = this.list.find((each) => each.job_id === jobId);
    if (!job) throw new ModelSourceError(404, "no_such_job", "There is no such download.");
    const run = this.running.get(jobId);
    if (run) {
      run.cancelled = true;
      run.controller.abort(new Error("cancelled"));
      await run.done;
    }
    const freed = await this.discardFiles(job);
    this.list = this.list.filter((each) => each.job_id !== jobId);
    await this.persist();
    return { job: structuredClone(job), freed_bytes: freed };
  }

  private async ownFiles(job: ModelJob): Promise<Array<{ path: string; size: number }>> {
    if (!job.folder || job.source !== "huggingface" || !job.repo) return [];
    const out: Array<{ path: string; size: number }> = [];
    for (const file of job.files) {
      if (file.found !== null) continue;
      const target = this.targetFor(job, file);
      for (const path of [target, `${target}.partial`]) {
        if (!inside(job.folder, path)) continue;
        const size = await sizeOf(path);
        if (size !== null) out.push({ path, size });
      }
    }
    return out;
  }

  private async discardFiles(job: ModelJob): Promise<number> {
    let freed = 0;
    for (const file of await this.ownFiles(job)) {
      await rm(file.path, { force: true });
      freed += file.size;
      await this.pruneEmpty(job, dirname(file.path));
    }
    return freed;
  }

  private async pruneEmpty(job: ModelJob, from: string): Promise<void> {
    if (!job.folder) return;
    for (let at = from; inside(job.folder, at); at = dirname(at)) {
      try {
        await rmdir(at);
      } catch {
        return;
      }
    }
  }

  private async leftovers(model: string): Promise<Array<{ path: string; size: number }>> {
    const out: Array<{ path: string; size: number }> = [];
    for (const job of this.list.filter((each) => each.model === model)) out.push(...(await this.ownFiles(job)));
    return out;
  }

  private repoFolder(job: ModelJob): string {
    return join(job.folder!, job.repo!.replace("/", "--"));
  }

  private targetFor(job: ModelJob, file: ModelJobFile): string {
    if (!safeRelative(file.path)) throw new ModelSourceError(422, "invalid_path", "The repository named a file this app will not write.");
    return join(this.repoFolder(job), ...file.path.split("/"));
  }

  private launch(job: ModelJob): void {
    const controller = new AbortController();
    const run = { controller, cancelled: false, done: Promise.resolve() };
    run.done = this.run(job, controller.signal).then(
      async () => {
        Object.assign(job, { state: "done", rate: null, error: null, interrupted: false, finished_at: this.stamp(), updated_at: this.stamp() });
        this.added.set(job.model, { source: job.source, repo: job.repo, quant: job.quant, reused: job.reused,
          kept_file: job.files.find((file) => file.found === "folder" || file.found === "hub_cache")?.local ?? null, at: this.stamp() });
        this.samples.delete(job.job_id);
        await this.persist();
      },
      async (error: unknown) => {
        this.samples.delete(job.job_id);
        if (run.cancelled) return;
        const shutdown = controller.signal.aborted && this.closed;

        if (this.running.get(job.job_id) === run) this.running.delete(job.job_id);
        Object.assign(job, {
          state: "failed", rate: null, interrupted: shutdown, updated_at: this.stamp(),
          error: shutdown ? "Stopped when the daemon stopped." : error instanceof Error ? error.message : String(error),
        });
        await this.persist();
      },
    ).finally(() => {

      if (this.running.get(job.job_id) === run) this.running.delete(job.job_id);
    });
    this.running.set(job.job_id, run);
  }

  private progress(job: ModelJob, received: number, total: number | null): void {
    job.received = received;
    job.total = total;
    job.updated_at = this.stamp();
    if (job.state === "downloading") {
      const now = Date.now();
      const held = (this.samples.get(job.job_id) ?? []).filter((sample) => now - sample.at <= 4_000);
      held.push({ at: now, bytes: received });
      this.samples.set(job.job_id, held);
      const first = held[0]!;
      job.rate = now - first.at >= 500 && received >= first.bytes ? Math.round(((received - first.bytes) * 1000) / (now - first.at)) : job.rate;
    } else job.rate = null;
    void this.persist(false);
  }

  private step(job: ModelJob, state: ModelJobState, total: number | null): void {
    Object.assign(job, { state, received: 0, total, rate: null, updated_at: this.stamp() });
    this.samples.delete(job.job_id);
    void this.persist();
  }

  private async run(job: ModelJob, signal: AbortSignal): Promise<void> {
    if (job.source === "ollama") {
      this.step(job, "downloading", null);
      await this.runtime.pull(job.model, (done, total) => this.progress(job, done, total), signal);
      forgetLocalModel(job.model);
      await this.tell("model.pulled", { model: job.model, via: job.via ?? "resources" });
      return;
    }

    const missing: ModelJobFile[] = [];
    for (const file of job.files) {
      signal.throwIfAborted();
      if (job.source === "file") {

        if (!file.sha256 && file.local) {
          this.step(job, "checking", file.size);
          file.sha256 = await hashFile(file.local, (read) => this.progress(job, read, file.size), signal);
        }
        continue;
      }
      if (file.found === "runtime") continue;
      if (file.local !== null && (await sizeOf(file.local)) === file.size) continue;
      Object.assign(file, { local: null, found: null });
      const found = await this.findOnMachine(job, file, signal);
      if (found) {
        Object.assign(file, { found: found.where, local: found.path });
        job.reused = job.reused ?? found.where;
        await this.persist();
        continue;
      }
      missing.push(file);
    }
    const total = missing.reduce((sum, file) => sum + file.size, 0);
    let before = 0;
    for (const file of missing) {
      file.local = await this.download(job, file, signal, before, total);
      before += file.size;
      await this.persist();
    }

    const sending: ModelJobFile[] = [];
    for (const file of job.files) {
      if (file.found === "runtime") continue;
      if (!file.sha256 || !file.local) throw new ModelSourceError(500, "no_digest", `${file.path} has no digest to hand to the runtime.`);
      if (!(await this.runtime.hasBlob(file.sha256))) sending.push(file);
    }
    const sendingTotal = sending.reduce((sum, file) => sum + file.size, 0);
    this.step(job, "importing", sendingTotal);
    let sent = 0;
    for (const file of sending) {
      await this.runtime.uploadBlob(file.sha256!, file.local!, (bytes) => this.progress(job, sent + bytes, sendingTotal), signal);
      sent += file.size;
    }
    await this.runtime.create(job.model, Object.fromEntries(job.files.map((file) => [basename(file.path), `sha256:${file.sha256}`])), signal);
    forgetLocalModel(job.model);

    for (const file of job.files) {
      if (file.found !== null || !file.local || !job.folder || !inside(job.folder, file.local)) continue;
      await rm(file.local, { force: true });
      await this.pruneEmpty(job, dirname(file.local));
      file.local = null;
    }
    await this.tell("model.added", { model: job.model, source: job.source, repo: job.repo, quant: job.quant, reused: job.reused });
  }

  private async tell(event: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await this.changed?.(event, payload);
    } catch {

    }
  }

  private async findOnMachine(job: ModelJob, file: ModelJobFile, signal: AbortSignal): Promise<{ where: FoundAt; path: string | null } | null> {
    if (!file.sha256) return null;
    if (await this.runtime.hasBlob(file.sha256).catch(() => false)) return { where: "runtime", path: null };
    for (const root of await this.cacheRoots()) {
      const blob = join(root, "blobs", file.sha256);
      if ((await sizeOf(blob)) === file.size) return { where: "hub_cache", path: blob };
    }
    const candidates = (await this.folderIndex()).get(`${basename(file.path)}\u0000${file.size}`) ?? [];
    for (const path of candidates) {
      this.step(job, "checking", file.size);
      const digest = await hashFile(path, (read) => this.progress(job, read, file.size), signal);
      if (digest === file.sha256) return { where: "folder", path };
    }
    return null;
  }

  private async download(job: ModelJob, file: ModelJobFile, signal: AbortSignal, before: number, total: number): Promise<string> {
    const target = this.targetFor(job, file);
    const partial = `${target}.partial`;

    if ((await sizeOf(target)) !== null) throw new ModelSourceError(409, "occupied", `A different file is already at ${target}; move it, then try again.`);
    await mkdir(dirname(target), { recursive: true });
    let have = (await sizeOf(partial)) ?? 0;
    if (have > file.size) {
      await rm(partial, { force: true });
      have = 0;
    }
    await this.roomFor(job.folder!, file.size - have);
    if (job.state !== "downloading") this.step(job, "downloading", total);
    let hash = createHash("sha256");
    if (have > 0) {
      for await (const chunk of createReadStream(partial, { signal })) hash.update(chunk as Buffer);
      this.progress(job, before + have, total);
    }
    const url = this.hub.fileUrl(job.repo!, job.revision!, file.path);
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(new Error("stalled")), this.stallMs);
    const both = AbortSignal.any([signal, stall.signal]);
    let received = have;
    try {
      let response: Response;
      const auth = await this.hub.headersFor(url);
      try {
        response = await this.fetch(url, { headers: { ...auth, ...(have > 0 ? { range: `bytes=${have}-` } : {}) }, signal: both, redirect: "follow" });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new ModelSourceError(503, "hub_unreachable", `Hugging Face could not be reached for ${file.path}; try again to carry on.`);
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        throw new ModelSourceError(403, "gated", auth["authorization"]
          ? `Hugging Face refused the token for ${job.repo}: accept its terms on its Hugging Face page, or replace the token in Settings › Credentials.`
          : GATED_WITHOUT_TOKEN);
      }
      if (response.status === 416 && have === file.size) {
        await response.body?.cancel().catch(() => undefined);
      } else {
        if (response.status === 206) {
          const range = /bytes (\d+)-/.exec(response.headers.get("content-range") ?? "");
          if (!range || Number(range[1]) !== have) throw new ModelSourceError(502, "bad_range", "Hugging Face sent a different part of the file than was asked for; try again.");
        } else if (response.status === 200) {
          if (have > 0) {
            have = 0;
            received = 0;
            hash = createHash("sha256");
          }
        } else {
          throw new ModelSourceError(502, "hub_refused", `Hugging Face answered ${response.status} for ${file.path}.`);
        }
        if (!response.body) throw new ModelSourceError(502, "hub_empty", "Hugging Face sent no file.");
        const counter = new Transform({
          transform: (chunk: Buffer, _encoding, done) => {
            clearTimeout(timer);
            timer = setTimeout(() => stall.abort(new Error("stalled")), this.stallMs);
            hash.update(chunk);
            received += chunk.length;
            this.progress(job, before + received, total);
            done(null, chunk);
          },
        });
        try {
          await pipeline(Readable.fromWeb(response.body as never), counter, createWriteStream(partial, { flags: have > 0 ? "a" : "w" }), { signal: both });
        } catch (error) {
          if (signal.aborted) throw error;
          if (stall.signal.aborted) throw new ModelSourceError(504, "stalled", `The download of ${file.path} stopped arriving; try again to carry on from ${Math.round(received / 1e6)} MB.`);
          throw new ModelSourceError(502, "interrupted", `The download of ${file.path} was cut off; try again to carry on from where it stopped.`);
        }
      }
    } finally {
      clearTimeout(timer);
    }
    const size = await sizeOf(partial);
    const digest = hash.digest("hex");
    if (size !== file.size || (file.sha256 && digest !== file.sha256)) {
      await rm(partial, { force: true });
      throw new ModelSourceError(502, "corrupt", `${file.path} did not arrive intact (it is not the file Hugging Face listed), so it was deleted; try again.`);
    }
    file.sha256 = digest;
    await rename(partial, target);
    return target;
  }

  private async roomFor(folder: string, bytes: number): Promise<void> {
    try {
      const info = await statfs(await this.existingParent(folder));
      const free = Number(info.bavail) * Number(info.bsize);
      if (free < bytes + SPARE_BYTES) {
        throw new ModelSourceError(507, "no_room", `Not enough room in ${folder}: this needs ${gigabytes(bytes)} and ${gigabytes(free)} is free.`);
      }
    } catch (error) {
      if (error instanceof ModelSourceError) throw error;
    }
  }

  async deleteFromMachine(name: unknown): Promise<{ model: string; freed_bytes: number; shared_with: string[]; kept_file: string | null }> {
    await this.load();
    if (typeof name !== "string" || name.trim() === "") throw new ModelSourceError(422, "invalid_name", "Name the model to delete.");
    let models: RuntimeModel[];
    try {
      models = await this.runtime.models();
    } catch (error) {
      throw new ModelSourceError(503, "runtime_unavailable", error instanceof Error ? error.message : "The local runtime is not answering.");
    }
    const target = OllamaRuntime.find(models, name.trim());
    if (!target) throw new ModelSourceError(404, "no_such_model", `The local runtime has no model named ${name.trim()}.`);
    if ([...this.running.keys()].some((id) => this.list.find((job) => job.job_id === id)?.model === target.name)) {
      throw new ModelSourceError(409, "being_added", `${target.name} is still being added; cancel that first.`);
    }
    const shared = models.filter((other) => other !== target && target.digest !== "" && other.digest === target.digest).map((other) => other.name);
    const jobs = this.list.filter((job) => job.model === target.name);
    const kept = this.added.get(target.name)?.kept_file ?? null;
    await this.runtime.remove(target.name);
    forgetLocalModel(target.name);
    let freed = shared.length ? 0 : target.size;
    for (const job of jobs) freed += await this.discardFiles(job);
    this.list = this.list.filter((job) => job.model !== target.name);
    this.added.delete(target.name);
    await this.persist();
    await this.tell("model.deleted", { model: target.name, freed_bytes: freed, via: "resources" });
    return { model: target.name, freed_bytes: freed, shared_with: shared, kept_file: kept };
  }
}

export function folderModelName(file: string): string {
  const stem = file.replace(/\.gguf$/i, "");
  const quant = quantOf(file);
  const base = (quant ? stem.slice(0, stem.toUpperCase().lastIndexOf(quant)) : stem).replace(/[-_.]+$/, "");
  const clean = (base || stem).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 80) || "model";
  return `${clean}:${quant ?? "latest"}`;
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;
}
