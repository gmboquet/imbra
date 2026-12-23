#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import {
  SmartGisClient,
  smartGisAuthStatusFromEnvironment,
  smartGisConfigFromEnvironment,
  smartGisEnvironmentWithStoredCredential,
  smartGisLoginURLs,
  storeSmartGisCredential,
  type SmartGisAnalysisInput,
  type SmartGisSearchInput,
} from "@imbra/gateway-smartgis";
import { averageOver, HypothesisError, updateBelief } from "@imbra/gateway-core";
import { assimilate, invert, InversionError } from "@imbra/gateway-core";
import { checkAll, impactOf, RuleError } from "@imbra/gateway-core";
import { readRuleCheckRequest, RuleRequestError } from "./rule-request.js";
import { byteRange, PLAYABLE } from "./media-preview.js";
import { watchAddedFolders, whenFree } from "./folder-watch.js";
import { stopWithin } from "./shutdown.js";
import { acceptObservations, observationSession, ObservationError } from "./observations.js";
import { whileAnswering } from "./yield-to-runs.js";
import { createReadStream } from "node:fs";

import * as core from "@imbra/gateway-core";
import { readCitation as readCitationContract, resolveCitation } from "@imbra/gateway-core";
import { checkSystem, comparable as comparableResults, CouplingError, StandardError, type Computed, type Coupling, type Formula } from "@imbra/gateway-core";
import { datumOf, reproject, ReprojectError } from "@imbra/gateway-core";
import { AUDIBLE, citeSpan, envelopeOf, spectrumOf, WaveformError } from "@imbra/gateway-core";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, relative, sep } from "node:path";
import { readFile as readFileBytes, realpath, stat as statFile } from "node:fs/promises";
import { isWellLog, logTracks, readWellLog } from "@imbra/gateway-core";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { createServer as secureServer } from "node:https";
import { browserAssets } from "./browser.js";
import {
  authenticate,
  canHostAgent,
  permitsRequest,
  CHANNEL_CATALOGUE,
  countByKind,
  speechModelIdentity,
  devicesAsResources,
  EventStore,
  type BridgeEvent,
  type ChannelRunnerStatus,
  type InboundMessage,
  defaultChannelAuthority,
  describeChannels,
  framed,
  startChannels,
  TOKEN_VARIABLES,
  workspaceScope,
  globalConfigPath,
  importWorkspaceTasks,
  LinkStore,
  ResourceStore,
  ResourceEditTokenError,
  StaleResourceError,
  ValidityStore,
  narrowItems,
  projectItems,
  workspaceHere,
  completePairing,
  createFileDeviceStore,
  gateway,
  generateCode,
  imbraContracts,
  mayBindNetwork,
  PairingError,
  type AgentConfig,
  type AgentIdentity,
  type DeviceStore,
  type PairedDevice,
  type PairingOffer,
  createFileRoutineStore,
  createRoutineRunner,
  createChannelBridge,
  createTelegramChannel,
  ExportRefused,
  type ChannelBinding,
  CorrectionLog,
  IndexJobs,
  oneLightFile,
  briefIndexJob,
  folderAsRecorded,
  folderKey,
  plainIndexError,
  type IndexJob,
  PeopleStore,
  type HeardRecording,
  PersonEditTokenError,
  StalePersonError,
  WorkStore,
  BranchStore,
  standingOf as branchStandingOf,
  QuestionStore,
  questionStandingOf,
  capture,
  clip,
  waitForQuiet,
  type PacingState,
} from "@imbra/gateway-core";

const { WorkbenchStore, GatewayCommandError, EventLogError } = gateway;
const { parseCanonicalJson, CanonicalValueError, SHA256_PATTERN } = imbraContracts;

const HOST = process.env.IMBRA_GATEWAY_HOST ?? "127.0.0.1";
const PORT = Number(process.env.IMBRA_GATEWAY_PORT ?? 8732);

const DESKTOP_SHELL_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost"]);

type PairingState = { offer: PairingOffer | null; attemptsLeft: number };
const PAIRING_ATTEMPTS = 3;

// A simulator on the secure device listener gets the same authority as a remote phone.
const deviceRequests = new WeakSet<IncomingMessage>();
function isLoopback(req: IncomingMessage): boolean {
  if (deviceRequests.has(req)) return false;
  const remote = req.socket.remoteAddress ?? "";
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

const deviceHost = process.env.IMBRA_GATEWAY_DEVICE_HOST;
const transport = process.env.IMBRA_GATEWAY_TLS_CERT && !deviceHost ? "https" : "http";

function localHost(req: IncomingMessage): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(req.headers.host ?? "");
}

function fromAnotherSite(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return req.headers["sec-fetch-site"] === "cross-site";
  if (DESKTOP_SHELL_ORIGINS.has(origin)) return false;
  if (origin === "http://localhost:5731" || origin === "http://127.0.0.1:5731") return false;
  if (origin === process.env.IMBRA_GATEWAY_WEB_ORIGIN && origin !== "null") return false;
  return !localHost(req) || origin !== transport + "://" + req.headers.host;
}

function cors(res: ServerResponse, req: IncomingMessage): void {
  if (req.headers.origin) res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, idempotency-key, x-chunk-sha256, x-total-length, range");
}

function mediaResponse(req: IncomingMessage, res: ServerResponse, type: string, size: number): { start: number; end: number } | undefined {
  const range = byteRange(headerString(req, "range"), size);
  if (range.kind === "unsatisfiable") {
    res.writeHead(416, { "accept-ranges": "bytes", "content-range": `bytes */${size}`, "content-length": "0" });
    res.end();
    return;
  }
  const [start, end] = range.kind === "part" ? [range.start, range.end] : [0, size - 1];
  res.writeHead(range.kind === "part" ? 206 : 200, {
    "content-type": type,
    "content-length": String(size === 0 ? 0 : end - start + 1),
    "accept-ranges": "bytes",
    ...(range.kind === "part" ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === "HEAD" || size === 0) { res.end(); return; }
  return { start, end };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text, "utf8"),
  });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>): void {
  sendJson(res, status, { code, message, ...(details ? { details } : {}) });
}

async function readRawBody(req: IncomingMessage, limit = Infinity): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new ObservationError(413, "Request exceeds the permitted size.");
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage, limit?: number): Promise<unknown> {
  const raw = await readRawBody(req, limit);
  if (raw.length === 0) return {};
  return parseCanonicalJson(raw.toString("utf8"), "request body");
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

async function zero2xJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > 64 * 1024) throw new Error("Zero2x authentication returned an oversized response");
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > 64 * 1024) throw new Error("Zero2x authentication returned an oversized response");
  try { return JSON.parse(body) as unknown; } catch { throw new Error("Zero2x authentication returned invalid JSON"); }
}

function zero2xLoginToken(value: unknown): string | undefined {
  const item = Array.isArray(value) ? value[0] : value;
  const result = plainObject(plainObject(item)?.["result"]);
  const data = plainObject(result?.["data"]);
  const token = data?.["json"];
  return typeof token === "string" && token.trim() ? token.trim() : undefined;
}

function headerString(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return typeof value === "string" ? value : Array.isArray(value) ? (value[0] ?? "") : "";
}

async function authorize(
  req: IncomingMessage,
  devices?: DeviceStore,
): Promise<{ ok: true; device?: PairedDevice } | { ok: false; message: string }> {
  if (isLoopback(req) && req.headers.authorization === undefined) return { ok: true };
  if (!devices) return { ok: false, message: "this daemon accepts loopback connections only" };

  const header = headerString(req, "authorization");
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) return { ok: false, message: "a paired device token is required over the network" };
  const device = authenticate(await devices.list(), token);
  if (!device) return { ok: false, message: "unknown or revoked device" };
  return { ok: true, device };
}

export function createDaemonServer(
  store: InstanceType<typeof WorkbenchStore>,
  devices?: DeviceStore,
  agents?: AgentHost,
) {

  store.setModelDownloads?.(modelDownloadsFor(store));
  const pairingState: PairingState = { offer: null, attemptsLeft: 0 };

  const web = process.env.IMBRA_GATEWAY_WEB === "1" ? browserAssets() : undefined;
  function request(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    if (isLoopback(req) && !localHost(req) && !req.headers.authorization) {
      return sendError(res, 403, "forbidden_host", "Local clients must use a loopback address.");
    }
    if (fromAnotherSite(req)) {
      return sendJson(res, 403, {
        code: "forbidden_origin",
        message: "request refused: it came from another site",
      });
    }
    cors(res, req);
    if (isLoopback(req) && localHost(req) && web?.(req, res, transport)) return;
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    void (async () => {

      const isPairing = req.method === "POST" && (req.url ?? "").split("?")[0] === "/v1/devices";
      let device: PairedDevice | undefined;
      if (!isPairing) {
        const allowed = await authorize(req, devices);
        if (!allowed.ok) return sendError(res, 401, "unauthorized", allowed.message);

        if (allowed.device) {
          device = allowed.device;
          const may = permitsRequest(allowed.device, req.method ?? "GET", (req.url ?? "").split("?")[0]!);
          if (!may.ok) return sendError(res, 403, "forbidden", may.because);
        }
      }

      return route(store, req, res, pairingState, agents, devices, device);
    })().catch((error) => {
      if (!res.headersSent) sendError(res, 500, "internal_error", (error as Error).message);
    });
  }
  const cert = process.env.IMBRA_GATEWAY_TLS_CERT;
  const key = process.env.IMBRA_GATEWAY_TLS_KEY;
  if (deviceHost) {
    if (!cert || !key || !["127.0.0.1", "localhost", "::1"].includes(HOST)) throw Error("Invalid device configuration");
    const devices = secureServer({ cert: readFileSync(cert), key: readFileSync(key), minVersion: "TLSv1.2" }, (req, res) => {
      deviceRequests.add(req);
      request(req, res);
    });
    const host = createServer(request);
    host.once("listening", () => {
      devices.listen(Number(process.env.IMBRA_GATEWAY_DEVICE_PORT), deviceHost, () => {
        const bound = devices.address();
        if (bound && typeof bound === "object") {
          process.stdout.write("Paired devices listening on https://" + (deviceHost.includes(":") ? "[" + deviceHost + "]" : deviceHost) + ":" + bound.port + "/\n");
        }
      });
    });
    host.once("close", () => devices.close());
    return host;
  }
  if (cert && key) return secureServer({ cert: readFileSync(cert), key: readFileSync(key), minVersion: "TLSv1.2" }, request);
  if (cert || key || !["127.0.0.1", "localhost", "::1"].includes(HOST)) throw Error("Network listeners require TLS");
  return createServer(request);
}

export interface AgentHost {
  availableAdapters(): Promise<string[]>;
  stage(agent: AgentIdentity): Promise<void>;
  assume(agentId: string): Promise<boolean>;
  readHome(agentId: string): Promise<string | undefined>;
  writeHome(agentId: string, home: string): Promise<void>;
}

const REFUSES_AGENTS: AgentHost = {
  async availableAdapters() {
    return [];
  },
  async stage() {
    throw new GatewayCommandError(501, "agents_not_accepted", "this installation does not accept agents");
  },
  async assume() {
    return false;
  },
  async readHome() {
    return undefined;
  },
  async writeHome() {
    throw new GatewayCommandError(501, "agents_not_accepted", "this installation does not accept agents");
  },
};

const peopleStores = new Map<string, PeopleStore>();
const workStores = new Map<string, WorkStore>();
const branchStores = new Map<string, BranchStore>();
const questionStores = new Map<string, QuestionStore>();

const indexQueues = new Map<string, IndexJobs>();

const modelDownloads = new Map<string, InstanceType<typeof core.ModelDownloads>>();
function modelDownloadsFor(store: InstanceType<typeof WorkbenchStore>): InstanceType<typeof core.ModelDownloads> {
  const held = modelDownloads.get(store.cwd);
  if (held) return held;
  const made = core.ModelDownloads.fromEnvironment(join(store.cwd, ".imbra-gateway"), (event, payload) => store.modelsChanged(event, payload));
  modelDownloads.set(store.cwd, made);
  return made;
}

function refineModel(): { modelDir: string; identity: string } | null {
  const modelDir = (process.env["IMBRA_GATEWAY_SPEECH_REFINE_MODEL"] ?? "").trim();
  if (modelDir === "") return null;
  const identity = speechModelIdentity(modelDir);
  return identity === null ? null : { modelDir, identity };
}

function pacingNote(pace: string): string {
  return pace === "fast"
    ? "Reading as fast as the machine allows. Expect it to be busy."
    : "Reading when the machine is otherwise idle, so it stays usable. This takes longer.";
}
function indexQueueFor(store: InstanceType<typeof WorkbenchStore>): IndexJobs {
  const held = indexQueues.get(store.cwd);
  if (held) return held;
  const made = new IndexJobs(
    async (run) =>

      store.indexFolder(run.path, run.visionModel, run.language, {
        signal: run.signal,
        onProgress: run.onProgress,
        beforeEachFile: run.beforeEachFile,
        pace: run.pace,

        ...(run.purpose === "rehear" && refineModel() !== null ? { hearWith: refineModel()! } : {}),

        ...(run.purpose === "reread" ? { reread: true } : {}),

        ...(run.purpose === "reread" && run.origin === "person" ? { hearAgain: true } : {}),
      }),

    (() => {
      let carried: PacingState = { waiting: false };
      return async (pace, signal, onWaiting) => {

        const behind = pace === "fast" ? 0 : await whileAnswering(() => store.answering, signal, onWaiting);
        const result = await waitForQuiet(pace, { signal, onWaiting, state: carried });
        carried = result.state;
        return behind + result.waitedMs;
      };
    })(),

    { journal: join(store.cwd, ".imbra-gateway", "daemon", "index-queue.json"), light: oneLightFile },
  );
  indexQueues.set(store.cwd, made);
  return made;
}

async function waitOnJob(queue: IndexJobs, jobId: string, res: ServerResponse): Promise<IndexJob | null> {
  const gone = new AbortController();
  const hungUp = (): void => {
    if (!res.writableEnded) gone.abort();
  };
  res.on("close", hungUp);
  try {
    return await queue.finished(jobId, gone.signal);
  } finally {
    res.off("close", hungUp);
  }
}

function unfinishedRead(res: ServerResponse, job: IndexJob, what: string): void {
  if (job.state === "stopped") {
    return sendError(res, 409, "index_stopped", `Reading ${what} was stopped before it finished. What was already read is kept.`);
  }
  if (/\b(EPERM|EACCES)\b/.test(job.errorDetail ?? "")) {
    return sendError(res, 403, "not_permitted", job.error ?? `This machine will not let the daemon read ${what}.`);
  }
  return sendError(res, 500, "index_failed", job.error ?? `Reading ${what} ${job.state} before it finished.`);
}

const meaningProgress = new WeakMap<object, { pending: number; reading: boolean; at: string }>();

export function folderSync(
  store: InstanceType<typeof WorkbenchStore>,
  say: (line: string) => void = (line) => void process.stdout.write(line),
): () => Promise<"ran" | "skipped"> {
  let looking = false;

  const queuedFor = new Map<string, string>();
  return async () => {
    const queue = indexQueueFor(store);

    if (looking) return "skipped";
    looking = true;
    try {
      const due = await store.foldersToSync().catch(() => ({ folders: [] as string[], checked: 0 }));
      const fresh = due.folders.filter((folder) => {
        const held = queuedFor.get(folder);
        return held === undefined || !queue.isOutstanding(held);
      });
      for (const folder of fresh) queuedFor.set(folder, queue.add(folder, "idle").jobId);
      if (fresh.length > 0) {
        say(`sync: ${fresh.length} of ${due.checked} added folder(s) changed since they were read; queued to be read while the machine is idle.\n`);
      }
      return "ran";
    } finally {
      looking = false;
    }
  };
}
const eventStores = new Map<string, EventStore>();
function eventStoreFor(cwd: string): EventStore {
  const held = eventStores.get(cwd);
  if (held) return held;
  const made = new EventStore(cwd);
  eventStores.set(cwd, made);
  return made;
}
const resourceStores = new Map<string, ResourceStore>();
function resourceStoreFor(cwd: string): ResourceStore {
  const held = resourceStores.get(cwd);
  if (held) return held;
  const made = new ResourceStore(cwd);
  resourceStores.set(cwd, made);
  return made;
}
const linkStores = new Map<string, LinkStore>();
function linkStoreFor(cwd: string): LinkStore {
  const held = linkStores.get(cwd);
  if (held) return held;
  const made = new LinkStore(cwd);
  linkStores.set(cwd, made);
  return made;
}
function workStoreFor(cwd: string): WorkStore {
  const held = workStores.get(cwd);
  if (held) return held;
  const made = new WorkStore(cwd);
  workStores.set(cwd, made);
  return made;
}
function branchStoreFor(cwd: string): BranchStore {
  const held = branchStores.get(cwd);
  if (held) return held;
  const made = new BranchStore(cwd);
  branchStores.set(cwd, made);
  return made;
}
function questionStoreFor(cwd: string): QuestionStore {
  const held = questionStores.get(cwd);
  if (held) return held;
  const made = new QuestionStore(cwd);
  questionStores.set(cwd, made);
  return made;
}
function peopleStoreFor(cwd: string): PeopleStore {
  const held = peopleStores.get(cwd);
  if (held) return held;
  const made = new PeopleStore(cwd);
  peopleStores.set(cwd, made);
  return made;
}

async function renamingVoices<T>(store: InstanceType<typeof WorkbenchStore>, act: () => Promise<T>): Promise<{ result: T; renaming: number }> {
  const people = peopleStoreFor(store.cwd);
  const recordings = await people.heardRecordings().catch((): HeardRecording[] => []);
  const namesOf = async (): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    for (const recording of recordings) {
      out.set(recording.contentHash, JSON.stringify([...(await people.namesFor(recording, recording.contentHash).catch(() => new Map()))].sort()));
    }
    return out;
  };
  const before = await namesOf();
  const result = await act();
  const after = await namesOf();

  const folders = (await store.libraryRoots().catch(() => [])).map((root) => folderKey(root.path));
  const kept = (file: string): boolean => folders.some((folder) => {
    const rel = relative(folder, folderKey(file));
    return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  });
  let renaming = 0;
  for (const recording of recordings) {

    if (before.get(recording.contentHash) === after.get(recording.contentHash) || !kept(recording.path) || !existsSync(recording.path)) continue;
    try {
      indexQueueFor(store).add(recording.path, undefined, "reread", { origin: "person" });
      renaming += 1;
    } catch (error) {
      console.error("imbra-gateway daemon: a recording was not queued to have its voices named again:", error);
    }
  }
  return { result, renaming };
}

/** A paired reader sees the active problem and its evidence, without the host's admin panels. */
function pairedWorkbench(view: gateway.WorkbenchDocument, device: PairedDevice) {
  const session = observationSession(view.session, device);
  const { problem, result, execution } = view;
  const approvals = view.approvals.filter(item =>
    session.authority.approvals.some(id => id === "*" || id === item.approval_id)
  ).map(item => ({
    ...item,
    requested_authority: { ...item.requested_authority, principals: [session.principal_id] },
  }));
  return {
    schema_version: view.schema_version, session,
    problem: { ...problem, authority: session.authority, extensions: {} },
    execution: { run_id: execution.run_id, status: execution.status },
    result, approvals,
  };
}

/** Keep pagination intact without forwarding tool inputs, local paths or configuration records. */
function pairedEvents(page: imbraContracts.EventPage): imbraContracts.EventPage {
  const visible = new Set(["problem.submitted", "run.started", "run.finished", "approval.requested", "approval.decided"]);
  const events = page.events.filter(event => visible.has(event.event_type)).map(event => {
    const payload: imbraContracts.JsonObject = {};
    for (const key of ["status", "state", "problem_id"]) {
      const value = event.payload[key];
      if (typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) payload[key] = value;
    }
    return { ...event, payload, extensions: {}, artifacts: [] };
  });
  return { ...page, events };
}

async function route(
  store: InstanceType<typeof WorkbenchStore>,
  req: IncomingMessage,
  res: ServerResponse,
  pairingState: PairingState,
  agents: AgentHost = REFUSES_AGENTS,
  devices?: DeviceStore,
  device?: PairedDevice,
): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;

  try {
    if (path.startsWith("/v1/smartgis")) {
      const remote = req.socket.remoteAddress ?? "";
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) {
        return sendError(res, 403, "forbidden", "SmartGIS analysis can only be started from this machine.");
      }
      if (path === "/v1/smartgis/auth/email-code/request" && method === "POST") {
        const body = plainObject(await readJsonBody(req));
        const email = typeof body?.["email"] === "string" ? body["email"].trim() : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
          return sendError(res, 422, "invalid_email", "Enter the email address for the Zero2x account that can use SmartGIS.");
        }
        const { portalURL } = smartGisLoginURLs(process.env);
        const endpoint = new URL(`${portalURL}/auth/verify/email`);
        endpoint.searchParams.set("email", email);
        const response = await fetch(endpoint, { redirect: "error", signal: AbortSignal.timeout(20_000) });
        const reply = plainObject(await zero2xJson(response));
        if (!response.ok || reply?.["code"] !== "00000") {
          return sendError(res, 502, "smartgis_verification_unavailable", "Zero2x did not accept the verification-code request.");
        }
        return sendJson(res, 202, { schema_version: "1.0.0", accepted: true });
      }
      if (path === "/v1/smartgis/auth/email-code/complete" && method === "POST") {
        const body = plainObject(await readJsonBody(req));
        const email = typeof body?.["email"] === "string" ? body["email"].trim() : "";
        const code = typeof body?.["code"] === "string" ? body["code"].trim() : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320 || !/^\d{4,8}$/.test(code)) {
          return sendError(res, 422, "invalid_login", "Enter the Zero2x account email and its verification code.");
        }
        const { loginURL } = smartGisLoginURLs(process.env);
        const response = await fetch(`${loginURL}/trpc/auth.loginByEmail`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json: { email, code } }),
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        });
        const token = zero2xLoginToken(await zero2xJson(response));
        if (!response.ok || !token) {
          return sendError(res, 401, "smartgis_login_rejected", "Zero2x rejected that email verification code.");
        }
        const acceptedEnvironment = { ...process.env, SMARTGIS_TOKEN: token };
        const acceptedClient = new SmartGisClient(smartGisConfigFromEnvironment(acceptedEnvironment));
        await Promise.all([acceptedClient.listServices(), acceptedClient.listModels()]);
        storeSmartGisCredential(token, process.env);
        const authentication = smartGisAuthStatusFromEnvironment(acceptedEnvironment);
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          configured: true,
          ...authentication,
          authenticated: true,
          authentication_state: "accepted",
          checked_at: new Date().toISOString(),
          capabilities: ["services", "models", "dataset_search", "analysis", "map_layers"],
        });
      }
      if (path === "/v1/smartgis/status" && method === "GET") {
        const authentication = smartGisAuthStatusFromEnvironment(smartGisEnvironmentWithStoredCredential(process.env));
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          configured: authentication.credential_present && authentication.identity_present,
          auth: "environment",
          ...authentication,
          capabilities: ["services", "models", "dataset_search", "analysis", "map_layers"],
        });
      }
      const smartGisEnvironment = smartGisEnvironmentWithStoredCredential(process.env);
      const authentication = smartGisAuthStatusFromEnvironment(smartGisEnvironment);
      if (!authentication.credential_present) {
        return sendError(res, 503, "smartgis_not_configured", "Connect a supported Zero2x login-session bearer in the daemon environment to use SmartGIS.");
      }
      if (!authentication.identity_present) {
        return sendError(res, 503, "smartgis_identity_not_configured", "SmartGIS also requires the login identity from the session JWT subject or a service-owner-provided SMARTGIS_USER_ID.");
      }
      const smartgis = new SmartGisClient(smartGisConfigFromEnvironment(smartGisEnvironment));
      if (path === "/v1/smartgis/services" && method === "GET") {
        return sendJson(res, 200, { schema_version: "1.0.0", services: await smartgis.listServices() });
      }
      if (path === "/v1/smartgis/models" && method === "GET") {
        return sendJson(res, 200, { schema_version: "1.0.0", models: await smartgis.listModels() });
      }
      if (path === "/v1/smartgis/datasets/search" && method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          datasets: await smartgis.searchDatasets(body as SmartGisSearchInput),
        });
      }
      if (path === "/v1/smartgis/analyze" && method === "POST") {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const runId = typeof body["run_id"] === "string" ? body["run_id"].trim() : "";
        const instruction = typeof body["instruction"] === "string" ? body["instruction"].trim() : "";
        const tool = typeof body["tool"] === "string" && body["tool"].trim() ? body["tool"].trim() : undefined;
        const sessionId = typeof body["session_id"] === "string" && body["session_id"].trim()
          ? body["session_id"].trim()
          : undefined;
        const projectId = typeof body["project_id"] === "string" && body["project_id"].trim()
          ? body["project_id"].trim()
          : undefined;
        const requestId = typeof body["request_id"] === "string" ? body["request_id"].trim() : "";
        if (!runId || !instruction || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(requestId)) {
          return sendError(res, 422, "invalid_request", "run_id, instruction, and a portable request_id are required.");
        }
        const started = Date.now();
        const input: SmartGisAnalysisInput = {
          instruction,
          ...(tool ? { tool } : {}),
          ...(sessionId ? { session_id: sessionId } : {}),
          ...(projectId ? { project_id: projectId } : {}),
        };
        let result: Awaited<ReturnType<SmartGisClient["runAnalysis"]>>;
        try {
          result = await smartgis.runAnalysis(input);
        } catch (error) {
          result = {
            session_id: sessionId ?? "unavailable",
            answer: "",
            status: "error",
            progress: [],
            error: error instanceof Error ? error.message : "SmartGIS analysis failed",
          };
        }
        const callId = `smartgis:${requestId}`;
        await store.recordExternalToolCall({
          runId,
          callId,
          tool: "smartgis.run_analysis",
          args: input as unknown as Record<string, unknown>,
          result: result as unknown as Record<string, unknown>,
          ok: result.status === "success",
          modality: "geospatial",
          durationSeconds: (Date.now() - started) / 1000,
        });
        return sendJson(res, 200, { schema_version: "1.0.0", call_id: callId, result });
      }
      return sendError(res, 405, "method_not_allowed", "Use a supported SmartGIS operation.");
    }
    if (path === "/v1/artifacts/stage-group" && method === "POST") {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return sendError(res, 403, "forbidden", "Uploaded file groups can only be prepared from this machine.");
      return sendJson(res, 200, await store.stageArtifactGroup(await readJsonBody(req)));
    }
    if (path === "/v1/connections" && method === "GET") {
      return sendJson(res, 200, await store.connections.list());
    }
    if (path === "/v1/model-catalog" && method === "GET") {
      return sendJson(res, 200, await store.modelCatalog());
    }
    if (path === "/v1/resource-preview" && method === "GET") {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return sendError(res, 403, "forbidden", "Resource previews can only be read from this machine.");
      if ([...url.searchParams.keys()].some(key => !["path", "artifact_id", "band"].includes(key))) return sendError(res, 422, "invalid_request", "Unsupported preview query field.");
      const band = url.searchParams.get("band");
      return sendJson(res, 200, await store.resourcePreview({ ...(url.searchParams.has("path") ? { path: url.searchParams.get("path")! } : {}),
        ...(url.searchParams.has("artifact_id") ? { artifactId: url.searchParams.get("artifact_id")! } : {}), ...(band !== null ? { band: Number(band) } : {}) }));
    }

    if (path === "/v1/connections/probe" && method === "POST") {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return sendError(res, 403, "forbidden", "Connection settings and operations are managed from this machine.");
      return sendJson(res, 200, await store.connections.probe(await readJsonBody(req) as Record<string, unknown>));
    }

    if (path.startsWith("/v1/models/")) {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return sendError(res, 403, "forbidden", "Models are added to and deleted from this machine only from this machine.");
      const answered = await core.modelRoute(modelDownloadsFor(store), method, path, url.searchParams, () => readJsonBody(req));
      if (answered) return sendJson(res, answered.status, answered.body);
    }
    const connectionRoute = /^\/v1\/connections\/([a-z][a-z0-9_-]{0,63})(?:\/(test|list|query))?$/.exec(path);
    if (connectionRoute) {
      const remote = req.socket.remoteAddress ?? "";
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) return sendError(res, 403, "forbidden", "Connection settings and operations are managed from this machine.");
      const id = connectionRoute[1]!, operation = connectionRoute[2];
      if (!operation && method === "PUT") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { schema_version: "1.0.0", connection: await store.connections.store.put(id, body as Record<string, unknown>) });
      }
      if (!operation && method === "DELETE") {
        const revision = url.searchParams.get("expected_revision");
        await store.connections.store.drop(id, revision === null ? undefined : Number(revision));
        return sendJson(res, 200, { schema_version: "1.0.0", connection_id: id, removed: true });
      }
      if (operation && method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await store.connections.operate(id, operation as "test" | "list" | "query", body as Record<string, unknown>));
      }
      return sendError(res, 405, "method_not_allowed", "Use the supported connection method.");
    }

    if (path === "/v1/web-search" && (method === "GET" || method === "PUT")) {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return sendError(res, 403, "forbidden", "Web search settings are managed from this machine.");
      const settings = { cwd: store.cwd, connections: store.connections.store, models: await store.sessionModels() };
      if (method === "GET") return sendJson(res, 200, await core.webSearchSettings(settings));
      return sendJson(res, 200, await core.saveWebSearchSettings({ ...settings, body: await readJsonBody(req) }));
    }
    if (method === "GET" && path === "/health") {
      return sendJson(res, 200, { service: "imbra-gateway", ready: true });
    }
    if ((method === "GET" || method === "HEAD") && path === "/v1/workbench") {

      await store.refreshWorkbenchRead(devices ? await devices.list() : []);
      const view = store.getWorkbench();
      return sendJson(res, 200, device ? pairedWorkbench(view, device) : view);
    }

    if (method === "POST" && path === "/v1/data/observation-proposals") {
      const body = await readJsonBody(req, 1024 * 1024);
      // A device can be revoked while its request is still uploading.
      const current = await authorize(req, devices);
      if (!current.ok) return sendError(res, 401, "unauthorized", current.message);
      const receipts = await acceptObservations(store.cwd, body, store.getWorkbench().session, current.device);
      return sendJson(res, 200, receipts);
    }

    if (method === "POST" && path === "/v1/commands") {
      const body = await readJsonBody(req);

      const problem = imbraContracts.commandEnvelopeProblem(body);
      if (problem !== null) return sendError(res, 422, "invalid_command", problem);
      const receipt = await store.submitCommand(body as Parameters<typeof store.submitCommand>[0]);
      return sendJson(res, 202, receipt);
    }

    const approvalMatch = /^\/v1\/approvals\/([^/]+)\/decisions$/.exec(path);
    if (method === "POST" && approvalMatch) {
      const approvalId = decodeURIComponent(approvalMatch[1]!);
      const body = plainObject(await readJsonBody(req, 64 * 1024));
      if (!body) return sendError(res, 400, "invalid_decision", "An approval decision is required.");
      if (body["approval_id"] !== undefined && body["approval_id"] !== approvalId) {
        return sendError(res, 400, "invalid_decision", "approval_id in the body does not match the URL.");
      }
      if (device) {
        const current = await authorize(req, devices);
        if (!current.ok || !current.device) return sendError(res, 401, "unauthorized", "Device authorization expired.");
        const view = pairedWorkbench(store.getWorkbench(), current.device);
        const request = view.approvals.find(item => item.approval_id === approvalId);
        if (!request || !(Date.parse(request.expires_at) > Date.now()) || !(Date.parse(view.session.expires_at) > Date.now())) {
          return sendError(res, 409, "stale_approval", "Refresh the approval queue.");
        }
        if (body.principal_id !== view.session.principal_id || typeof body.decision_id !== "string" ||
            !body.decision_id.trim() || typeof body.state !== "string" || !["approved", "denied", "narrowed"].includes(body.state) ||
            (body.state === "approved" && JSON.stringify(body.effective_authority) !==
              JSON.stringify(imbraContracts.canonicalJsonObject(request.requested_authority)))) {
          return sendError(res, 403, "invalid_decision", "Decision does not match the requested authority.");
        }
      }
      const receipt = await store.decideApproval({ ...body, approval_id: approvalId } as Parameters<typeof store.decideApproval>[0]);
      return sendJson(res, 200, receipt);
    }

    if (method === "GET" && path === "/v1/events/stream") {
      await store.eventLog.check();
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",

        "x-accel-buffering": "no",
      });

      res.write(": connected\n\n");
      const stop = store.watch((event) => {
        try {
          res.write(`id: ${store.eventLog.cursorFor(event.sequence)}\n`);
          res.write(`event: ${event.event_type}\n`);
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        } catch {

        }
      });

      const beat = setInterval(() => {
        try {
          res.write(": beat\n\n");
        } catch {

        }
      }, 20_000);
      const close = (): void => {
        clearInterval(beat);
        stop();
      };
      req.on("close", close);
      req.on("error", close);
      res.on("error", close);
      return;
    }

    if ((method === "GET" || method === "HEAD") && path === "/v1/events") {

      const cursor = url.searchParams.get("cursor") || null;

      const pageSizeRaw = url.searchParams.get("pageSize");
      const pageSize = pageSizeRaw === null ? undefined : Number(pageSizeRaw);
      if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1)) {
        return sendError(res, 400, "invalid_request", "pageSize query parameter must be a positive integer.");
      }
      const page = await store.replayEvents(cursor, pageSize);
      return sendJson(res, 200, device ? pairedEvents(page) : page);
    }

    const uploadMatch = /^\/v1\/artifacts\/([^/]+)\/uploads\/([^/]+)$/.exec(path);
    if (method === "PUT" && uploadMatch) {
      const artifactId = decodeURIComponent(uploadMatch[1]!);
      const uploadId = decodeURIComponent(uploadMatch[2]!);
      const offsetRaw = url.searchParams.get("offset");
      const offset = offsetRaw === null ? NaN : Number(offsetRaw);
      if (!Number.isInteger(offset) || offset < 0) {
        return sendError(res, 400, "invalid_artifact_chunk", "offset query parameter must be a non-negative integer.");
      }
      const totalLengthRaw = headerString(req, "x-total-length");
      const totalLength = Number(totalLengthRaw);
      if (!Number.isInteger(totalLength) || totalLength < 1) {
        return sendError(res, 400, "invalid_artifact_chunk", "X-Total-Length header must be a positive integer.");
      }
      const chunkSha256 = headerString(req, "x-chunk-sha256");
      if (!SHA256_PATTERN.test(chunkSha256)) {
        return sendError(res, 400, "invalid_artifact_chunk", "X-Chunk-SHA256 header must be a lowercase SHA-256 digest.");
      }
      const content = await readRawBody(req);
      const receipt = await store.uploadArtifactChunk({ artifactId, uploadId, offset, totalLength, chunkSha256, content });
      return sendJson(res, 200, receipt);
    }

    if (method === "POST" && path === "/v1/agents/can-host") {
      const body = (await readJsonBody(req)) as { agent?: AgentIdentity };
      if (!body?.agent) return sendError(res, 400, "invalid_request", "an `agent` is required");
      const verdict = canHostAgent(body.agent, {
        availableAdapters: await agents.availableAdapters(),
        capabilities: [],
      });

      return sendJson(res, 200, verdict.ok ? { ok: true } : { ok: false, missing: verdict.missing });
    }

    if (method === "POST" && path === "/v1/agents/stage") {
      const body = (await readJsonBody(req)) as { agent?: AgentIdentity };
      if (!body?.agent) return sendError(res, 400, "invalid_request", "an `agent` is required");
      await agents.stage(body.agent);

      return sendJson(res, 202, { staged: body.agent.agentId });
    }

    if (method === "POST" && path === "/v1/agents/assume") {
      const body = (await readJsonBody(req)) as { agent_id?: string };
      const id = body?.agent_id;
      if (!id) return sendError(res, 400, "invalid_request", "an `agent_id` is required");
      const assumed = await agents.assume(id);
      return sendJson(res, 200, { assumed });
    }

    const homeMatch = /^\/v1\/agents\/([^/]+)\/home$/.exec(path);
    if (homeMatch) {
      const id = decodeURIComponent(homeMatch[1]!);
      if (method === "GET") {
        const home = await agents.readHome(id);
        if (home === undefined) return sendError(res, 404, "unknown_agent", `no home recorded for ${id}`);
        return sendJson(res, 200, { agent_id: id, home });
      }
      if (method === "POST") {
        const body = (await readJsonBody(req)) as { home?: string };
        if (!body?.home) return sendError(res, 400, "invalid_request", "a `home` is required");
        await agents.writeHome(id, body.home);
        return sendJson(res, 200, { agent_id: id, home: body.home });
      }
    }

      if (method === "POST" && path === "/v1/devices/pairing-offers") {
        if (!isLoopback(req) || device) {
          return sendError(res, 403, "forbidden", "a pairing code can only be created on this machine.");
        }
        if (!devices) return sendError(res, 503, "unavailable", "Device pairing is disabled.");
        const options = plainObject(await readJsonBody(req, 4096));
        if (!options || (options.allow_observations !== undefined && typeof options.allow_observations !== "boolean")) {
          return sendError(res, 400, "invalid_request", "allow_observations must be a boolean.");
        }
        const offer = generateCode(new Date());
        if (options.allow_observations === true) {
          const session = store.getWorkbench().session;
          const scope = core.workspaceScope(store.cwd);
          if (!(Date.parse(session.expires_at) > Date.now()) || !session.authority.allowed_effects.includes("write") ||
              !session.authority.writable_scopes.includes(scope)) {
            return sendError(res, 403, "forbidden", "This project cannot receive observation proposals.");
          }
          offer.observationScope = scope;
        }
        pairingState.offer = offer;
        pairingState.attemptsLeft = PAIRING_ATTEMPTS;
        return sendJson(res, 200, { code: offer.code, expires_at: offer.expiresAt, observation_scope: offer.observationScope });
      }

      if (method === "POST" && path === "/v1/devices") {

        if (!isLoopback(req) && !pairingState.offer) {
          return sendError(
            res,
            403,
            "forbidden",
            "no pairing code is open. Create one on the machine running the daemon first.",
          );
        }
        const pairing = plainObject(await readJsonBody(req, 4096));
        if (typeof pairing?.code !== "string" || typeof pairing.label !== "string" || pairing.label.trim() === "" ||
            pairing.label.length > 128) {
          return sendError(res, 400, "invalid_request", "a code and a label for the device are required.");
        }
        if (!pairingState.offer) {
          return sendError(res, 409, "no_offer", "no pairing code is open. Create one, then enter it.");
        }
        try {
          const paired = completePairing(
            pairingState.offer,
            pairing.code,
            {
              deviceId: `device-${randomUUID()}`,
              label: pairing.label.trim(),
              principal: store.getWorkbench().session.principal_id,
            },
            new Date(),
          );

          pairingState.offer = null;
          await devices?.put(paired.device);

          return sendJson(res, 200, {
            device_id: paired.device.deviceId,
            label: paired.device.label,
            token: paired.token,
            authority: observationSession(store.getWorkbench().session, paired.device).authority,
            observation_scope: paired.device.observationScope,
          });
        } catch (error) {
          if (error instanceof PairingError) {
            const pairingAttemptsLeft = --pairingState.attemptsLeft;
            if (pairingAttemptsLeft <= 0) pairingState.offer = null;
            return sendError(
              res,
              400,
              "pairing_failed",
              pairingAttemptsLeft > 0
                ? `${error.message} — ${pairingAttemptsLeft} attempt(s) left.`
                : `${error.message} That code is now closed; create a new one.`,
            );
          }
          throw error;
        }
      }

      const revokeMatch = /^\/v1\/devices\/([^/]+)$/.exec(path);
      if (method === "DELETE" && revokeMatch) {

        if (!isLoopback(req)) {
          return sendError(res, 403, "forbidden", "devices are revoked from the machine running the daemon.");
        }
        const deviceId = decodeURIComponent(revokeMatch[1]!);
        const known = (await devices?.list()) ?? [];
        if (!known.some((d) => d.deviceId === deviceId)) {
          return sendError(res, 404, "not_found", `no device ${deviceId}.`);
        }

        await devices?.revoke(deviceId, new Date());
        return sendJson(res, 200, { device_id: deviceId, revoked: true });
      }

      if (method === "GET" && path === "/v1/devices") {
        const paired = (await devices?.list()) ?? [];
        return sendJson(res, 200, {
          devices: paired.map((device) => ({
            device_id: device.deviceId,
            label: device.label,
            paired_at: device.pairedAt,
            observation_scope: device.observationScope,
            revoked_at: device.revokedAt ?? null,
          })),

          may_bind_network: mayBindNetwork(paired),
        });
      }

    if (method === "GET" && path === "/v1/preview/welllog") {
      if (!isLoopback(req)) {
        return sendError(res, 403, "forbidden", "a preview can only be read from this machine.");
      }
      const target = new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("path") ?? "";
      if (target.trim() === "") return sendError(res, 400, "invalid_request", "path is required.");
      const askedBuckets = Number.parseInt(new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("steps") ?? "", 10);
      const buckets = Number.isInteger(askedBuckets) && askedBuckets > 0 ? Math.min(askedBuckets, 4000) : 600;
      try {
        const stat = await statFile(target);
        if (!stat.isFile()) return sendError(res, 415, "unsupported", "only a file can be read.");

        if (stat.size > 64 * 1024 * 1024) return sendError(res, 413, "too_large", "that log is too large to preview.");
        const bytes = await readFileBytes(target);
        if (!isWellLog(bytes)) return sendError(res, 415, "unsupported", "that file is not a Log ASCII Standard log.");
        return sendJson(res, 200, { schema_version: "1.0.0", path: target, ...logTracks(readWellLog(bytes), buckets) });
      } catch (error) {

        const because = error instanceof Error ? error.message : "that log could not be read.";
        return sendError(res, /wrapped|LAS 3|Standard/.test(because) ? 422 : 404, "welllog_unreadable", because);
      }
    }

    if (method === "GET" && (path === "/v1/audio/envelope" || path === "/v1/audio/spectrum")) {
      if (!isLoopback(req)) {
        return sendError(res, 403, "forbidden", "a recording is read from a file on this machine and can only be asked for from it.");
      }
      const target = (url.searchParams.get("path") ?? "").trim();
      if (target === "") return sendError(res, 400, "invalid_request", "path is required.");
      if (!AUDIBLE.has(extname(target).toLowerCase())) {
        return sendError(res, 415, "unsupported",
          `only a recording can be read this way, and ${extname(target) || "a file with no extension"} is not one of ` +
          `${[...AUDIBLE].join(", ")}.`);
      }

      const num = (name: string, fallback: number): number => {
        const raw = url.searchParams.get(name);
        if (raw === null || raw.trim() === "") return fallback;
        const value = Number(raw);
        return Number.isFinite(value) ? value : fallback;
      };
      const from = Math.max(0, num("from", 0));
      const to = num("to", path.endsWith("spectrum") ? from + 5 : 3600);
      try {
        const stat = await statFile(target);
        if (!stat.isFile()) return sendError(res, 415, "unsupported", "only a file can be read.");

        if (stat.size > 512 * 1024 * 1024) {
          return sendError(res, 413, "too_large", "that recording is too large to decode. Ask for a span.");
        }
        const cite = citeSpan(target, from, to);
        if (path.endsWith("spectrum")) {
          const window = Math.trunc(num("window", 4096));
          const spectrum = await spectrumOf(target, { from, to, window: window > 0 ? window : 4096 });
          return sendJson(res, 200, { schema_version: "1.0.0", path: target, citation: cite, ...spectrum });
        }
        const buckets = Math.trunc(num("buckets", 800));
        const envelope = await envelopeOf(target, { from, to, buckets: buckets > 0 ? Math.min(buckets, 4000) : 800 });
        return sendJson(res, 200, { schema_version: "1.0.0", path: target, citation: cite, ...envelope });
      } catch (error) {

        if (error instanceof WaveformError) return sendError(res, 422, "audio_unreadable", error.message);
        return sendError(res, 404, "not_found",
          error instanceof Error ? error.message : "that recording could not be read.");
      }
    }

    if (method === "GET" && path === "/v1/preview") {

      const remote = req.socket.remoteAddress ?? "";
      if (!(remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1")) {
        return sendError(res, 403, "forbidden", "a preview can only be read from this machine.");
      }
      const target = new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("path") ?? "";
      if (target.trim() === "") return sendError(res, 400, "invalid_request", "path is required.");
      const type = PREVIEWABLE[extname(target).toLowerCase()];
      if (!type) return sendError(res, 415, "unsupported", "only pictures can be previewed.");
      try {
        const stat = await statFile(target);
        if (!stat.isFile()) return sendError(res, 415, "unsupported", "only a file can be previewed.");
        if (stat.size > MAX_PREVIEW_BYTES) {
          return sendError(res, 413, "too_large", "that picture is too large to preview.");
        }
        const bytes = await readFileBytes(target);
        res.writeHead(200, { "content-type": type, "content-length": String(bytes.length) });
        res.end(bytes);
        return;
      } catch {

        return sendError(res, 404, "not_found", "that picture could not be read.");
      }
    }

    if (method === "GET" && path === "/v1/spreadsheet") {
      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "a spreadsheet can only be opened from this machine.");
      try {
        return sendJson(res, 200, await core.openLibrarySpreadsheet(url.searchParams.get("path") ?? "", await store.libraryRoots()));
      } catch (error) {
        if (error instanceof core.LibraryFileError) return sendError(res, error.status, error.code, error.message);
        throw error;
      }
    }

    if (method === "POST" && path === "/v1/spreadsheet/save") {
      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "a spreadsheet can only be saved from this machine.");
      try {
        const request = core.readSpreadsheetSaveRequest(await readJsonBody(req));
        const saved = await core.saveLibrarySpreadsheet({
          ...request,
          roots: await store.libraryRoots(),
          backupDir: join(store.cwd, ".imbra-gateway", "backups", "spreadsheets"),
        });

        await store
          .recordLibraryEvent("library.spreadsheet_saved", saved.path, {
            path: saved.path,
            previous_sha256: saved.previous_sha256,
            sha256: saved.sha256,
            backup_path: saved.backup_path,
            edited_cells: saved.edited_cells,
          })
          .catch((error: unknown) => console.error("imbra-gateway daemon: a spreadsheet save was not recorded in the event log:", error));

        let reread: { job_id: string; path: string } | null = null;
        try {
          const job = indexQueueFor(store).add(saved.reread_path);
          reread = { job_id: job.jobId, path: job.path };
        } catch (error) {
          console.error("imbra-gateway daemon: a saved spreadsheet was not queued to be read again:", error);
        }
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          path: saved.path,
          sha256: saved.sha256,
          previous_sha256: saved.previous_sha256,
          backup_path: saved.backup_path,
          edited: saved.edited,
          reread,
        });
      } catch (error) {
        if (error instanceof core.LibraryFileError) return sendError(res, error.status, error.code, error.message);
        throw error;
      }
    }

    if ((method === "GET" || method === "HEAD") && path === "/v1/preview/media") {

      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "a recording can only be played from this machine.");
      let file: Awaited<ReturnType<typeof core.resolveLibraryFile>>;
      try {
        file = await core.resolveLibraryFile(url.searchParams.get("path") ?? "", await store.libraryRoots());
      } catch (error) {
        if (error instanceof core.LibraryFileError) return sendError(res, error.status, error.code, error.message);
        throw error;
      }
      const type = PLAYABLE[extname(file.real).toLowerCase()];
      if (!type) return sendError(res, 415, "unsupported", `only a recording or a video can be played, and ${extname(file.real) || "a file with no extension"} is neither.`);
      const size = file.stats.size;
      const slice = mediaResponse(req, res, type, size);
      if (!slice) return;
      const { start, end } = slice;
      const stream = createReadStream(file.real, { start, end });

      res.on("close", () => stream.destroy());
      stream.on("error", (error) => res.destroy(error));
      stream.pipe(res);
      return;
    }

    if (method === "GET" && path === "/v1/knowledge/search") {
      const query = (url.searchParams.get("q") ?? "").trim();
      if (query === "") return sendError(res, 400, "invalid_request", "q is required.");
      const asked = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
      const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 200) : 40;
      try {
        const found = await store.searchClaims(query, limit);
        return sendJson(res, 200, { schema_version: "1.0.0", query, ...found });
      } catch (error) {
        return sendError(res, 500, "search_failed", error instanceof Error ? error.message : "search failed.");
      }
    }

    if (method === "GET" && path === "/v1/workspace") {
      const here = workspaceHere();
      return sendJson(res, 200, {
        schema_version: "1.0.0",

        open: join(store.cwd, ".imbra-gateway"),
        store: here.store,
        root: here.root,
        source: here.source,
        default_root: join(homedir(), "Imbra-Experiments", "Gateway"),
        also_found: here.alsoFound.map((a) => join(a, ".imbra-gateway")),

        also_above: here.alsoFound.map((a) => join(a, ".imbra-gateway")),
        restart_needed: here.store !== join(store.cwd, ".imbra-gateway"),
        because:
          here.store === join(store.cwd, ".imbra-gateway")
            ? here.because
            : `${here.because} This daemon is still reading ${join(store.cwd, ".imbra-gateway")}; restart it to switch.`,
      });
    }

    if (method === "POST" && path === "/v1/workspace") {
      const body = (await readJsonBody(req)) as { root?: unknown } | null;
      const wanted = typeof body?.root === "string" ? body.root.trim() : "";
      if (wanted === "") {
        return sendError(res, 400, "invalid_request", "Name the directory that should hold the store.");
      }
      const expanded = wanted.startsWith("~") ? join(homedir(), wanted.slice(1)) : wanted;
      if (!isAbsolute(expanded)) {
        return sendError(res, 400, "invalid_request", "Give a full path, not one relative to wherever the daemon happens to be running.");
      }

      if (!existsSync(expanded)) {
        return sendError(res, 400, "no_such_directory", `There is no directory at ${expanded}.`);
      }
      if (!statSync(expanded).isDirectory()) {
        return sendError(res, 400, "not_a_directory", `${expanded} is a file, not a directory.`);
      }
      const configPath = globalConfigPath();
      let held: Record<string, unknown> = {};
      try {
        held = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      } catch {

        if (existsSync(configPath)) {
          return sendError(res, 409, "unreadable_config", `${configPath} could not be read as JSON. Fix or move it first; it is not being overwritten.`);
        }
      }
      mkdirSync(dirname(configPath), { recursive: true });
      writeFileSync(configPath, `${JSON.stringify({ ...held, knowledgeStore: expanded }, null, 2)}\n`);
      const store_ = join(expanded, ".imbra-gateway");
      const pinned = Boolean(process.env.IMBRA_GATEWAY_HOME);
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        store: store_,
        root: expanded,
        restart_needed: true,
        because:
          pinned ? "Saved. Restart without --workspace or a workspace environment override to use this setting."
          : existsSync(store_)
            ? `Saved. A store already exists at ${store_}; restart the daemon to read it. Nothing was moved or merged.`
            : `Saved. ${store_} will be created when the daemon restarts. Your current store at ${join(store.cwd, ".imbra-gateway")} is left where it is — copy it across yourself if you want its contents.`,
      });
    }

    if (method === "GET" && path === "/v1/knowledge/jobs") {
      const jobs = indexQueueFor(store).list();
      const count = (state: string): number => jobs.filter((j) => j.state === state).length;
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        jobs: jobs.map(briefIndexJob),
        because: jobs.length === 0
          ? "Nothing is being indexed."
          : jobs.some((j) => j.state === "waiting")

            ? "Some of this is waiting for the machine to be free, and carries on when it is quiet."
            : `${count("reading")} reading, ${count("queued")} queued` +

              (count("paused") > 0 ? `, ${count("paused")} paused for a quicker read, or one somebody asked for.` : "."),

        meaning: meaningProgress.get(store) ?? null,
      });
    }

    if (method === "GET" && path.startsWith("/v1/knowledge/jobs/")) {
      const id = decodeURIComponent(path.slice("/v1/knowledge/jobs/".length));
      const job = indexQueueFor(store).get(id);
      if (!job) return sendError(res, 404, "no_such_job", "There is no such indexing job. Finished ones are kept for a while, then forgotten.");
      return sendJson(res, 200, { schema_version: "1.0.0", job });
    }

    if (method === "GET" && path.startsWith("/v1/research/runs/")) {
      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "a run's calls can only be read from this machine.");
      const id = decodeURIComponent(path.slice("/v1/research/runs/".length));
      const run = /^run-[A-Za-z0-9-]{1,160}$/.test(id) ? await store.researchRun(id) : null;
      if (!run) return sendError(res, 404, "no_such_run", "There is no such run.");
      return sendJson(res, 200, { schema_version: "1.0.0", ...run });
    }

    if (method === "DELETE" && path.startsWith("/v1/knowledge/jobs/")) {
      const id = decodeURIComponent(path.slice("/v1/knowledge/jobs/".length));
      const stopped = indexQueueFor(store).stop(id);
      if (!stopped) return sendError(res, 404, "no_such_job", "There is no such indexing job.");

      if (stopped.state === "stopping" || stopped.state === "stopped") await store.holdFolder(stopped.path).catch(() => undefined);

      return sendJson(res, 200, {
        schema_version: "1.0.0",
        job: briefIndexJob(stopped),
        because: stopped.state === "stopping"
          ? "Stopping once the file being read now is finished. What was already read is kept."
          : stopped.state === "stopped"
            ? "Stopped. What was already read is kept."
            : stopped.state === "done"
              ? "It had already finished."
              : "It had already stopped, with an error.",
      });
    }

    if (path === "/v1/code-projects" || path.startsWith("/v1/code-projects/")) {
      try {
        const schema_version = "imbra.code-projects/1";
        if ((path === "/v1/code-projects/github/inspect" || path === "/v1/code-projects/github/import") && method === "POST") {
          const body = await readJsonBody(req) as Record<string, unknown>;
          const importing = path.endsWith("/import");
          if (Object.keys(body).some(k => !["repository", ...(importing ? ["expected_commit"] : [])].includes(k)) || typeof body["repository"] !== "string" || (importing && typeof body["expected_commit"] !== "string")) return sendError(res, 422, "invalid_github_repository", "Provide repository and, for import, the inspected expected_commit.");
          if (importing) return sendJson(res, 201, { schema_version, project: await store.codeProjects.importGitHub(body["repository"], body["expected_commit"] as string) });
          return sendJson(res, 200, { schema_version, github: await store.codeProjects.inspectGitHub(body["repository"]) });
        }
        const githubStatus = /^\/v1\/code-projects\/([a-f0-9-]{36})\/github$/.exec(path);
        if (githubStatus && method === "GET") return sendJson(res, 200, { schema_version, ...await store.codeProjects.githubStatus(githubStatus[1]!) });
        const publication = /^\/v1\/code-projects\/([a-f0-9-]{36})\/github\/(prepare|publish|publications)$/.exec(path);
        if (publication) {
          const id = publication[1]!, action = publication[2]!;
          if (action === "publications" && method === "GET") return sendJson(res, 200, { schema_version, publications: await store.codeProjects.githubPublications(id) });
          if (action !== "publications" && method === "POST") {
            const body = await readJsonBody(req) as Record<string, unknown>;
            const fields = action === "prepare" ? ["branch", "title", "body"] : ["review_id"];
            if (!body || Array.isArray(body) || Object.keys(body).some(k => !fields.includes(k)) || fields.some(k => typeof body[k] !== "string")) return sendError(res, 422, "invalid_publication", "Provide branch, title and body for review, or review_id for publication.");
            const review = action === "prepare" ? await store.codeProjects.prepareGitHubPublication(id, { branch: body["branch"] as string, title: body["title"] as string, body: body["body"] as string }) : await store.codeProjects.publishGitHubPublication(id, body["review_id"] as string);
            return sendJson(res, 200, { schema_version, review });
          }
          return sendError(res, 405, "unsupported_method", "Unsupported publication operation.");
        }
        if (path === "/v1/code-projects" && method === "GET") return sendJson(res, 200, { schema_version, projects: await store.codeProjects.list(), team_execution: store.teamExecutionCatalog() });
        if (path === "/v1/code-projects" && method === "POST") {
          const body = await readJsonBody(req) as Record<string, unknown>;
          if (Object.keys(body).some(k => k !== "title") || typeof body["title"] !== "string") return sendError(res, 422, "invalid_code_project", "Provide a project title.");
          return sendJson(res, 201, { schema_version, project: await store.codeProjects.create(body["title"]) });
        }
        if (method === "GET" && path.startsWith("/v1/code-projects/")) return sendJson(res, 200, { schema_version, ...await store.codeProjects.inspect(path.slice("/v1/code-projects/".length)) });
        return sendError(res, 405, "unsupported_method", "Unsupported code project operation.");
      } catch (error) { return sendError(res, 422, "invalid_code_project", (error as Error).message); }
    }

    if (path === "/v1/work" && (method === "GET" || method === "POST")) {
      const work = workStoreFor(store.cwd);
      try {
        if (method === "GET") {
          return sendJson(res, 200, { schema_version: "1.0.0", tasks: await work.tasks(), projects: await work.projects() });
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        if (typeof body["project_title"] === "string") {
          const project = await work.putProject({
            title: body["project_title"],
            ...(typeof body["project_id"] === "string" ? { projectId: body["project_id"] } : {}),
            ...(typeof body["notes"] === "string" ? { notes: body["notes"] } : {}),
          });
          return sendJson(res, 200, { schema_version: "1.0.0", project });
        }
        if (typeof body["title"] !== "string") return sendError(res, 400, "invalid_request", "title is required.");
        const task = await work.putTask({
          title: body["title"],
          confidence: body["confidence"],
          ...(typeof body["task_id"] === "string" ? { taskId: body["task_id"] } : {}),
          ...(typeof body["project_id"] === "string" ? { projectId: body["project_id"] } : {}),
          ...(typeof body["assignee"] === "string" ? { assignee: body["assignee"] } : {}),
          ...(Array.isArray(body["dependencies"]) ? { dependencies: body["dependencies"] as string[] } : {}),
          ...(typeof body["starts_after"] === "string" ? { startsAfter: body["starts_after"] } : {}),
          ...(body["estimate"] === undefined ? {} : { estimate: body["estimate"] as never }),
          ...(Array.isArray(body["needs"]) ? { needs: body["needs"] as never } : {}),
          ...(typeof body["state"] === "string" ? { state: body["state"] as never } : {}),
          ...(typeof body["notes"] === "string" ? { notes: body["notes"] } : {}),
        });
        return sendJson(res, 200, { schema_version: "1.0.0", task });
      } catch (error) {
        return sendError(res, 422, "work_failed", error instanceof Error ? error.message : "that could not be saved.");
      }
    }

    if (path === "/v1/branches" && (method === "GET" || method === "POST")) {
      const branches = branchStoreFor(store.cwd);
      try {
        const now = await store.knowledgeSnapshot();
        if (method === "GET") {
          const all = await branches.branches();
          return sendJson(res, 200, {
            schema_version: "1.0.0",
            scope: store.evidenceScope("workspace"),
            branches: all.map((branch) => ({ ...branch, standing: branchStandingOf(branch.snapshot, now) })),
            count: all.length,
            because: all.length === 0
              ? "No alternatives have been taken in this workspace. An alternative is another explanation of the same evidence, not a rerun of the same one."
              : `${all.length} ${all.length === 1 ? "alternative is" : "alternatives are"} open; each is reported against the snapshot this workspace is on now.`,
          });
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        if (typeof body["label"] !== "string") {
          return sendError(res, 400, "invalid_request", "label is required: say what makes this a different explanation.");
        }

        const branch = await branches.putBranch({
          label: body["label"],
          snapshot: now,
          ...(typeof body["branch_id"] === "string" ? { branchId: body["branch_id"] } : {}),
          ...(typeof body["parent_id"] === "string" ? { parentId: body["parent_id"] } : {}),
          ...(typeof body["problem_id"] === "string" ? { problemId: body["problem_id"] } : {}),
          ...(Array.isArray(body["changes"])
            ? { changes: (body["changes"] as unknown[]).filter((c): c is string => typeof c === "string") }
            : {}),
        });
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          branch: { ...branch, standing: branchStandingOf(branch.snapshot, now) },
        });
      } catch (error) {
        return sendError(res, 422, "branch_failed", error instanceof Error ? error.message : "that could not be saved.");
      }
    }

    if (path === "/v1/questions" && (method === "GET" || method === "POST")) {
      const questions = questionStoreFor(store.cwd);
      try {
        const now = await store.knowledgeSnapshot();
        if (method === "GET") {
          const all = await questions.questions();
          return sendJson(res, 200, {
            schema_version: "1.0.0",
            scope: store.evidenceScope("workspace"),
            questions: all.map((question) => ({ ...question, standing: questionStandingOf(question, now) })),
            count: all.length,
            because: all.length === 0
              ? "No questions have been recorded in this workspace. A case carries one question; this is where an investigation keeps the several it is actually pursuing."
              : `${all.length} ${all.length === 1 ? "question is" : "questions are"} recorded; each is reported against the snapshot this workspace is on now.`,
          });
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>;

        if (typeof body["assessment"] === "string") {
          if (typeof body["question_id"] !== "string") {
            return sendError(res, 400, "invalid_request", "question_id is required to record an assessment.");
          }
          const updated = await questions.assess({
            questionId: body["question_id"],
            text: body["assessment"],
            snapshot: now,
            ...(Array.isArray(body["supports"])
              ? { supports: (body["supports"] as unknown[]).filter((v): v is string => typeof v === "string") }
              : {}),
            ...(Array.isArray(body["challenges"])
              ? { challenges: (body["challenges"] as unknown[]).filter((v): v is string => typeof v === "string") }
              : {}),
          });
          return sendJson(res, 200, { schema_version: "1.0.0", question: { ...updated, standing: questionStandingOf(updated, now) } });
        }
        if (typeof body["text"] !== "string") {
          return sendError(res, 400, "invalid_request", "text is required: say what this question is trying to establish.");
        }
        const question = await questions.putQuestion({
          text: body["text"],
          ...(typeof body["question_id"] === "string" ? { questionId: body["question_id"] } : {}),
          ...(typeof body["problem_id"] === "string" ? { problemId: body["problem_id"] } : {}),
          ...(body["state"] === undefined ? {} : { state: body["state"] }),
        });
        return sendJson(res, 200, { schema_version: "1.0.0", question: { ...question, standing: questionStandingOf(question, now) } });
      } catch (error) {
        return sendError(res, 422, "question_failed", error instanceof Error ? error.message : "that could not be saved.");
      }
    }

    if (method === "DELETE" && path.startsWith("/v1/questions/")) {
      const id = decodeURIComponent(path.slice("/v1/questions/".length));
      await questionStoreFor(store.cwd).withdraw(id);
      return sendJson(res, 200, { schema_version: "1.0.0", withdrawn: id });
    }

    if (method === "DELETE" && path.startsWith("/v1/branches/")) {
      const id = decodeURIComponent(path.slice("/v1/branches/".length));
      await branchStoreFor(store.cwd).drop(id);
      return sendJson(res, 200, { schema_version: "1.0.0", dropped: id });
    }

    if (method === "DELETE" && path.startsWith("/v1/work/")) {
      const id = decodeURIComponent(path.slice("/v1/work/".length));
      await workStoreFor(store.cwd).drop(id);
      return sendJson(res, 200, { schema_version: "1.0.0", dropped: id });
    }

    if (method === "POST" && path === "/v1/work/import") {
      const body = (await readJsonBody(req)) as Record<string, unknown> | null;
      const projectId = typeof body?.["project_id"] === "string" ? body["project_id"].trim() : "";
      const baseUrl = typeof body?.["base_url"] === "string" && body["base_url"].trim() !== ""
        ? body["base_url"].trim()
        : "http://127.0.0.1:8891/";
      if (projectId === "") return sendError(res, 400, "invalid_request", "Name the project to import.");
      if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(baseUrl)) {

        return sendError(res, 400, "invalid_request", "The workspace service must be on this machine.");
      }
      try {
        const report = await importWorkspaceTasks(workStoreFor(store.cwd), { baseUrl, projectId });
        return sendJson(res, 200, { schema_version: "1.0.0", ...report });
      } catch (error) {
        return sendError(res, 502, "workspace_unreachable", error instanceof Error ? error.message : "The workspace service could not be asked.");
      }
    }

    if (method === "POST" && path === "/v1/knowledge/validity") {
      const body = (await readJsonBody(req)) as Record<string, unknown> | null;
      const claimId = typeof body?.["claim_id"] === "string" ? body["claim_id"] : "";
      const because = typeof body?.["because"] === "string" ? body["because"] : "";
      if (claimId === "") return sendError(res, 400, "invalid_request", "Name the claim.");
      try {
        const validity = await new ValidityStore(store.cwd).close({
          claimId,
          validTo: typeof body?.["valid_to"] === "string" ? body["valid_to"] : null,
          ...(typeof body?.["valid_from"] === "string" ? { validFrom: body["valid_from"] } : {}),
          because,
        });
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          validity,
          because:
            validity.validTo === null

              ? "Reopened. This claim reads as current again."
              : `Closed as of ${validity.validTo.slice(0, 10)}. It stays quotable as a past fact and stops reading as current.`,
        });
      } catch (error) {
        return sendError(res, 400, "invalid_validity", error instanceof Error ? error.message : "That was refused.");
      }
    }

    if (method === "GET" && path === "/v1/knowledge/validity") {
      const all = await new ValidityStore(store.cwd).all();
      const closed = all.filter((v) => v.validTo !== null);
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        validity: all,
        because:
          all.length === 0

            ? "Nobody has said that any claim stopped being true."
            : `${closed.length} claim${closed.length === 1 ? "" : "s"} no longer read as current.`,
      });
    }

    if (path === "/v1/resources" && (method === "GET" || method === "POST")) {
      const resources = resourceStoreFor(store.cwd);
      if (method === "GET") {
        const entered = await resources.list();
        const paired = devicesAsResources((devices ? await devices.list() : []) as unknown as Record<string, unknown>[]);
        const held = new Set(entered.map((r) => r.resourceId));
        const all = [...entered, ...paired.filter((r) => !held.has(r.resourceId))];
        const blocked = all.filter((r) => r.state === "requested" || r.state === "unavailable");
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          resources: all,
          because:
            all.length === 0
              ? "Nothing is recorded as a resource yet, and no device is paired."
              : `${all.length} resource${all.length === 1 ? "" : "s"}` +

                (blocked.length > 0 ? `, ${blocked.length} not usable yet.` : ", all usable."),
        });
      }
      const body = (await readJsonBody(req)) as Record<string, unknown> | null;
      try {
        const resource = await resources.put({
          label: typeof body?.["label"] === "string" ? body["label"] : "",
          kind: body?.["kind"] as never,
          ...(body?.["resource_id"] === undefined ? {} : { resourceId: String(body["resource_id"]) }),
          ...(body?.["capacity"] === undefined ? {} : { capacity: body["capacity"] as number | null }),
          ...(body?.["unit"] === undefined ? {} : { unit: body["unit"] as string | null }),
          ...(body?.["state"] === undefined ? {} : { state: body["state"] as never }),
          ...(body?.["device_id"] === undefined ? {} : { deviceId: body["device_id"] as string | null }),
          ...(body?.["notes"] === undefined ? {} : { notes: body["notes"] as string | null }),
          ...(body?.["expected_updated_at"] === undefined ? {} : { expectedUpdatedAt: body["expected_updated_at"] as string }),
        });
        return sendJson(res, 200, { schema_version: "1.0.0", resource, because: `${resource.label} is ${resource.state}.` });
      } catch (error) {
        if (error instanceof ResourceEditTokenError) return sendError(res, 400, "invalid_request", error.message);
        if (error instanceof StaleResourceError) return sendError(res, 409, "stale_resource", error.message);
        return sendError(res, 400, "invalid_resource", error instanceof Error ? error.message : "The resource was refused.");
      }
    }

    if (method === "DELETE" && path.startsWith("/v1/resources/")) {
      const id = decodeURIComponent(path.slice("/v1/resources/".length));
      if (id.startsWith("device:")) {

        return sendError(res, 400, "projected_resource", "That is a paired device, not an entered resource. Revoke its pairing instead.");
      }
      try {
        await resourceStoreFor(store.cwd).drop(id, url.searchParams.get("expected_updated_at") ?? undefined);
        return sendJson(res, 200, { schema_version: "1.0.0", dropped: id });
      } catch (error) {
        if (error instanceof ResourceEditTokenError) return sendError(res, 400, "invalid_request", error.message);
        if (error instanceof StaleResourceError) return sendError(res, 409, "stale_resource", error.message);
        return sendError(res, 400, "invalid_resource", error instanceof Error ? error.message : "The resource could not be removed.");
      }
    }

    if (method === "GET" && path === "/v1/items") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const kinds = new Set(url.searchParams.getAll("kind").flatMap((k) => k.split(",")).map((k) => k.trim()).filter((k) => k !== ""));
      const query = url.searchParams.get("q");
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 200) || 200, 1000);

      await store.refreshWorkbenchRead(devices ? await devices.list() : []);
      const document = store.getWorkbench() as unknown as Record<string, unknown>;
      const extensions = ((document["session"] as Record<string, unknown> | undefined)?.["extensions"] ?? {}) as Record<string, unknown>;
      const list = (key: string): Record<string, unknown>[] =>
        Array.isArray(extensions[key]) ? (extensions[key] as Record<string, unknown>[]) : [];

      const work = workStoreFor(store.cwd);
      const tasks = await work.tasks().catch(() => []);
      const projects = await work.projects().catch(() => []);

      const events = eventStoreFor(store.cwd);
      const meetings = await events.meetings().catch(() => []);
      const messages = await events.messages().catch(() => []);
      const entered = await resourceStoreFor(store.cwd).list().catch(() => []);
      const paired = devicesAsResources((devices ? await devices.list() : []) as unknown as Record<string, unknown>[]);
      const held = new Set(entered.map((r) => r.resourceId));
      const resources = [...entered, ...paired.filter((r) => !held.has(r.resourceId))];
      const items = projectItems({
        claims: ((document["knowledge"] as Record<string, unknown> | undefined)?.["claims"] ?? []) as Record<string, unknown>[],
        artifacts: (document["artifacts"] ?? []) as Record<string, unknown>[],
        people: (await peopleStoreFor(store.cwd).list().catch(() => [])) as unknown as Record<string, unknown>[],
        agents: list("imbra.app:participants"),
        models: list("imbra.app:local_models"),
        tasks: tasks as unknown as Record<string, unknown>[],
        projects: projects as unknown as Record<string, unknown>[],
        meetings: meetings as unknown as Record<string, unknown>[],
        messages: messages as unknown as Record<string, unknown>[],
        resources: resources as unknown as Record<string, unknown>[],
        asserted: await linkStoreFor(store.cwd).live(),
      });

      const narrowed = narrowItems(items, { kinds, query, limit });
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        items: narrowed,
        counts: countByKind(items),
        total: items.length,
        showing: narrowed.length,
        because:
          items.length === 0
            ? "This store holds nothing yet."
            : narrowed.length === 0
              ? "Nothing here matches. The counts say what widening the filter would find."
              : `${narrowed.length} of ${items.length}.`,
      });
    }

    if (method === "POST" && /^\/v1\/items\/[^/]+\/links$/.test(path)) {
      const fromId = decodeURIComponent(path.slice("/v1/items/".length, path.length - "/links".length));
      const body = (await readJsonBody(req)) as Record<string, unknown> | null;
      const toId = typeof body?.["to"] === "string" ? body["to"] : "";
      const kind = typeof body?.["kind"] === "string" ? body["kind"] : "";
      const confidence = body?.["confidence"];
      if (confidence !== undefined && !["confirmed", "suggested", "inferred"].includes(String(confidence))) {
        return sendError(res, 400, "invalid_request", "A link is confirmed, suggested or inferred.");
      }
      try {
        const link = await linkStoreFor(store.cwd).assert({
          fromId,
          toId,
          kind,
          ...(confidence === undefined ? {} : { confidence: confidence as "confirmed" | "suggested" | "inferred" }),
          ...(typeof body?.["asserted_by"] === "string" ? { assertedBy: body["asserted_by"] } : {}),
          ...(typeof body?.["because"] === "string" ? { because: body["because"] } : {}),
        });
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          link,
          because: `${link.fromId} ${link.kind} ${link.toId}, ${link.confidence}.`,
        });
      } catch (error) {
        return sendError(res, 400, "invalid_link", error instanceof Error ? error.message : "The link was refused.");
      }
    }

    if (method === "DELETE" && path.startsWith("/v1/links/")) {
      const id = decodeURIComponent(path.slice("/v1/links/".length));
      try {
        const link = await linkStoreFor(store.cwd).retract(id, null);
        return sendJson(res, 200, { schema_version: "1.0.0", link, because: "Withdrawn. The record that it was made stays." });
      } catch (error) {
        return sendError(res, 404, "no_such_link", error instanceof Error ? error.message : "There is no such link.");
      }
    }

    if (method === "POST" && path === "/v1/items/merge") {
      const body = (await readJsonBody(req)) as Record<string, unknown> | null;
      const fromId = typeof body?.["from"] === "string" ? body["from"] : "";
      const intoId = typeof body?.["into"] === "string" ? body["into"] : "";
      if (fromId === "" || intoId === "") return sendError(res, 400, "invalid_request", "A merge needs both a `from` and an `into`.");
      if (fromId === intoId) return sendError(res, 400, "invalid_request", "An item cannot be merged into itself.");

      const people = peopleStoreFor(store.cwd);
      const known = new Set((await people.list()).map((p) => p.personId));
      let person: unknown = null;
      if (known.has(fromId) && known.has(intoId)) {
        try {
          person = await people.merge(fromId, intoId);
        } catch (error) {
          return sendError(res, 400, "merge_refused", error instanceof Error ? error.message : "The merge was refused.");
        }
      } else if (known.has(fromId) !== known.has(intoId)) {

        return sendError(res, 400, "merge_refused", "One of these is a person and the other is not. Only items of the same kind can be merged.");
      }
      const moved = await linkStoreFor(store.cwd).repoint(fromId, intoId);
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        person,
        links: moved,
        because:

          `${moved.moved} link${moved.moved === 1 ? " now points" : "s now point"} at ${intoId}` +
          (moved.dropped > 0 ? `, and ${moved.dropped} were withdrawn because both ends became the same item.` : "."),
      });
    }

    if (method === "GET" && /^\/v1\/people\/[^/]+\/record$/.test(path)) {
      const personId = decodeURIComponent(path.slice("/v1/people/".length, path.length - "/record".length));
      const person = (await peopleStoreFor(store.cwd).list()).find((p) => p.personId === personId);
      if (!person) return sendError(res, 404, "no_such_person", "There is no such person.");
      const { out, in: incoming } = await linkStoreFor(store.cwd).touching(personId);
      const grouped: Record<string, Array<{ id: string; direction: "from" | "to"; confidence: string; because: string | null }>> = {};

      const touching = new Set([...out.map((l) => l.toId), ...incoming.map((l) => l.fromId)]);

      const projected = projectItems({
        meetings: (await eventStoreFor(store.cwd).meetings().catch(() => [])) as unknown as Record<string, unknown>[],
        messages: (await eventStoreFor(store.cwd).messages().catch(() => [])) as unknown as Record<string, unknown>[],
        tasks: (await workStoreFor(store.cwd).tasks().catch(() => [])) as unknown as Record<string, unknown>[],
      });
      const derived = projected.flatMap((item) =>
        item.links
          .filter((l) => l.targetId === personId || l.targetId === `person:${personId}`)
          .map((l) => ({ fromId: item.id, toId: personId, kind: l.kind, confidence: l.confidence, because: null as string | null })),
      );
      const activity = projected
        .filter((item) => touching.has(item.id) || item.links.some((l) => l.targetId === personId || l.targetId === `person:${personId}`))
        .map((item) => ({
          id: item.id,
          kind: item.kind,
          label: item.label,
          at: item.validFrom ?? item.recordedAt,
          dated: item.validFrom !== null ? ("when it happened" as const) : ("when it was recorded" as const),
        }))

        .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));

      for (const l of out) (grouped[l.kind] ??= []).push({ id: l.toId, direction: "from", confidence: l.confidence, because: l.because });
      for (const l of incoming) (grouped[l.kind] ??= []).push({ id: l.fromId, direction: "to", confidence: l.confidence, because: l.because });
      for (const l of derived) (grouped[l.kind] ??= []).push({ id: l.fromId, direction: "to", confidence: l.confidence, because: l.because });
      const total = out.length + incoming.length + derived.length;
      const both = [...out, ...incoming, ...derived];
      const byConfidence: Record<string, number> = {};
      for (const l of both) byConfidence[l.confidence] = (byConfidence[l.confidence] ?? 0) + 1;
      const confirmed = byConfidence["confirmed"] ?? 0;
      const ambiguous = byConfidence["ambiguous"] ?? 0;
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        person,
        linked: grouped,
        activity,
        counts: { total, ...byConfidence, dated: activity.filter((a) => a.at !== null).length },
        because:
          total === 0

            ? `Nothing is linked to ${person.displayName} yet.`

            : `${total} thing${total === 1 ? "" : "s"}, ${confirmed} confirmed` +
              (ambiguous > 0 ? `, ${ambiguous} where the evidence points at more than one person` : "") +
              (confirmed === total ? "." : `. The other ${total - confirmed} are the system's guesses.`),
      });
    }

    if (method === "GET" && path === "/v1/channels") {
      const ready = CHANNEL_CATALOGUE.filter((c) => c.state === "ready");
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        channels: CHANNEL_CATALOGUE.map((c) => ({
          ...c,
          token_variable: TOKEN_VARIABLES[c.channel] ?? null,
          token_set: (process.env[TOKEN_VARIABLES[c.channel] ?? ""] ?? "").trim() !== "",
        })),
        because:
          `${ready.length} can be connected now. Slack, Discord and Teams are not built yet. ` +
          `iMessage and Signal have no API a third-party agent can use, and that will not change.`,
      });
    }

    if (path.startsWith("/v1/channels/") && (method === "GET" || method === "POST" || method === "DELETE")) {
      const kind = decodeURIComponent(path.slice("/v1/channels/".length)).split("/")[0] ?? "";
      if (kind === "") return sendError(res, 400, "invalid_request", "Name the channel kind, as in /v1/channels/telegram.");
      const known = CHANNEL_CATALOGUE.find((c) => c.channel === kind);
      if (method === "POST" && known?.state !== "ready") {

        return sendError(res, 400, "channel_unavailable",
          known === undefined
            ? `There is no ${kind} adapter. GET /v1/channels lists what can be connected.`
            : known.because);
      }
      const file = join(store.cwd, ".imbra-gateway", "channel-bindings.json");
      const held: Array<Record<string, unknown>> = await (async () => {
        try {
          const rows = JSON.parse(readFileSync(file, "utf8")) as unknown;
          return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
        } catch {
          return [];
        }
      })();

      if (method === "GET") {
        const mine = held.filter((b) => b["channel"] === kind);
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          channel: kind,
          bindings: mine,
          because:
            mine.length === 0

              ? `No ${kind} conversation is registered. Nothing from ${kind} can reach this agent.`
              : `${mine.length} ${kind} conversation${mine.length === 1 ? "" : "s"} registered.`,
        });
      }

      const body = (await readJsonBody(req)) as Record<string, unknown> | null;
      const conversationId = typeof body?.["conversation_id"] === "string" ? body["conversation_id"].trim() : "";
      if (conversationId === "") return sendError(res, 400, "invalid_request", "Name the conversation to bind.");

      if (method === "DELETE") {
        const at = new Date().toISOString();
        let found = false;
        const next = held.map((b) => {
          if (b["channel"] !== kind || b["conversationId"] !== conversationId) return b;
          found = true;

          return { ...b, revokedAt: at };
        });
        if (!found) return sendError(res, 404, "no_such_binding", "That conversation is not registered.");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
        return sendJson(res, 200, { schema_version: "1.0.0", because: `${kind} ${conversationId} can no longer reach this agent.` });
      }

      const principal = typeof body?.["principal"] === "string" && body["principal"].trim() !== "" ? body["principal"].trim() : "channel-guest";
      const senderIds = Array.isArray(body?.["sender_ids"]) ? (body["sender_ids"] as unknown[]).filter((v): v is string => typeof v === "string") : [];

      const isDirect = body?.["direct"] === true;
      if (!isDirect && senderIds.length === 0) {
        return sendError(res, 400, "invalid_request", "A group conversation must list who may be heard. Pass `direct: true` only for a one-to-one conversation.");
      }
      if (held.some((b) => b["channel"] === kind && b["conversationId"] === conversationId && b["revokedAt"] === undefined)) {
        return sendError(res, 409, "already_registered", "That conversation is already registered.");
      }

      const binding = {
        channel: kind,
        conversationId,
        senderIds,
        principal,

        authority: defaultChannelAuthority(principal),
        requiresMention: !isDirect,
      };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify([...held, binding], null, 2)}\n`);
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        binding,
        because:
          `${kind} ${conversationId} may now reach this agent as ${principal}. It can read and approve, never write` +
          `${binding.requiresMention ? ", and only when a message names the bot." : "."}`,
      });
    }

    if (path === "/v1/people" && (method === "GET" || method === "POST")) {
      const people = peopleStoreFor(store.cwd);
      try {
        if (method === "GET") {
          return sendJson(res, 200, { schema_version: "1.0.0", people: await people.list() });
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        if (typeof body?.["merge_from"] === "string" && typeof body["merge_into"] === "string") {
          if (body["expected_revision"] !== undefined) return sendError(res, 400, "invalid_request", "expected_revision applies to person edits, not merges.");
          const { result: merged } = await renamingVoices(store, () => people.merge(String(body["merge_from"]), String(body["merge_into"])));
          return sendJson(res, 200, { schema_version: "1.0.0", person: merged });
        }
        if (typeof body?.["display_name"] !== "string") {
          return sendError(res, 400, "invalid_request", "display_name is required.");
        }
        const { result: person } = await renamingVoices(store, () => people.upsert({
          displayName: String(body["display_name"]),
          ...(typeof body["person_id"] === "string" ? { personId: body["person_id"] } : {}),
          ...(Array.isArray(body["aliases"]) ? { aliases: body["aliases"] as string[] } : {}),
          ...(Array.isArray(body["handles"]) ? { handles: body["handles"] as string[] } : {}),
          ...(typeof body["notes"] === "string" ? { notes: body["notes"] } : {}),
          ...(body["expected_revision"] === undefined ? {} : { expectedRevision: body["expected_revision"] as string }),
        }));
        return sendJson(res, 200, { schema_version: "1.0.0", person });
      } catch (error) {
        if (error instanceof PersonEditTokenError) return sendError(res, 400, "invalid_request", error.message);
        if (error instanceof StalePersonError) return sendError(res, 409, "stale_person", error.message);
        return sendError(res, 422, "people_failed", error instanceof Error ? error.message : "that could not be done.");
      }
    }

    if (method === "DELETE" && path.startsWith("/v1/people/")) {
      const id = decodeURIComponent(path.slice("/v1/people/".length));
      const voiceOnly = url.searchParams.get("voice_only") === "true";
      try {
        const people = peopleStoreFor(store.cwd);
        const expectedRevision = url.searchParams.get("expected_revision") ?? undefined;
        await renamingVoices(store, () => voiceOnly ? people.forgetVoice(id, expectedRevision) : people.forget(id, expectedRevision));
        return sendJson(res, 200, { schema_version: "1.0.0", forgot: voiceOnly ? "voice" : "person", person_id: id });
      } catch (error) {
        if (error instanceof PersonEditTokenError) return sendError(res, 400, "invalid_request", error.message);
        if (error instanceof StalePersonError) return sendError(res, 409, "stale_person", error.message);
        return sendError(res, 422, "forget_failed", error instanceof Error ? error.message : "that could not be forgotten.");
      }
    }

    if (method === "POST" && path === "/v1/capture/transcribe") {
      const remoteHost = req.socket.remoteAddress ?? "";
      if (!(remoteHost === "127.0.0.1" || remoteHost === "::1" || remoteHost === "::ffff:127.0.0.1")) {
        return sendError(res, 403, "forbidden", "transcription reads a file on this machine and can only be asked for from it.");
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const audioPath = typeof body?.["audio_path"] === "string" ? body["audio_path"].trim() : "";
      if (audioPath === "") return sendError(res, 400, "invalid_request", "audio_path is required.");
      try {
        const result = await capture(audioPath, {
          ...(typeof body["media_type"] === "string" ? { mediaType: body["media_type"] } : {}),
          ...(typeof body["max_duration_ms"] === "number" ? { maxDurationMs: body["max_duration_ms"] } : {}),

          ...(body["correct"] === false ? {} : { correctionModel: await store.aCorrectionModel() }),
        });
        const people = peopleStoreFor(store.cwd);

        const identities = await people.whoAre(result.speakers, result.stages.embedding);
        const identified = result.speakers.map((speaker) => ({
          ...speaker,

          identity: identities.get(speaker.id) ?? null,
        }));

        const meeting = await eventStoreFor(store.cwd)
          .putMeeting({
            audioPath,
            speakers: identified.map((sp) => sp.identity?.personId ?? sp.id),
            turns: result.turns.length,
            ...(result.turns[0]?.startMs === undefined ? {} : {}),
          })
          .catch(() => null);
        return sendJson(res, 200, { schema_version: "1.0.0", ...result, speakers: identified, meeting });
      } catch (error) {
        return sendError(res, 422, "capture_failed", error instanceof Error ? error.message : "that recording could not be read.");
      }
    }

    if (method === "GET" && /^\/v1\/people\/[^/]+\/voice-samples$/.test(path)) {
      const personId = decodeURIComponent(path.split("/")[3] ?? "");
      const print = (await peopleStoreFor(store.cwd).voiceprints()).find((v) => v.personId === personId);
      if (!print) return sendJson(res, 200, { schema_version: "1.0.0", samples: [], because: "This person has no enrolled voice." });
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        voiceprint_id: print.voiceprintId,
        model: print.model,
        enrolled_from: print.samples,
        verified: print.verified ?? false,
        samples: print.sampledFrom.map((s, at) => ({ index: at, audio_path: s.audioPath, start_ms: s.startMs, end_ms: s.endMs })),
        because: print.sampledFrom.length === 0

          ? "This voice was enrolled before samples were kept, so there is nothing to listen to. Enrol it again from a recording to be able to check it."
          : `${print.sampledFrom.length} sample${print.sampledFrom.length === 1 ? "" : "s"} to listen to.`,
      });
    }

    if (method === "GET" && path === "/v1/capture/clip") {
      const remoteClip = req.socket.remoteAddress ?? "";
      if (!(remoteClip === "127.0.0.1" || remoteClip === "::1" || remoteClip === "::ffff:127.0.0.1")) {
        return sendError(res, 403, "forbidden", "a clip is cut from a file on this machine and can only be asked for from it.");
      }
      const audioPath = (url.searchParams.get("audio_path") ?? "").trim();
      const startMs = Number.parseInt(url.searchParams.get("start_ms") ?? "", 10);
      const endMs = Number.parseInt(url.searchParams.get("end_ms") ?? "", 10);
      if (audioPath === "" || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        return sendError(res, 400, "invalid_request", "audio_path, start_ms and end_ms are required.");
      }
      try {
        const cut = await clip(audioPath, startMs, endMs);
        res.writeHead(200, {
          "content-type": cut.mediaType,
          "content-length": cut.bytes.length,

          "cache-control": "no-store",
        });
        return void res.end(cut.bytes);
      } catch (error) {
        return sendError(res, 422, "clip_failed", error instanceof Error ? error.message : "that clip could not be cut.");
      }
    }

    if (method === "POST" && /^\/v1\/people\/[^/]+\/verify-voice$/.test(path)) {
      const personId = decodeURIComponent(path.split("/")[3] ?? "");
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const isThem = body["is_them"] === true;
      const people = peopleStoreFor(store.cwd);
      try {
        const { result: print } = await renamingVoices(store, () => people.markVoiceVerified(personId, isThem));
        await new CorrectionLog(store.cwd).record({
          subjectId: print.voiceprintId,
          task: "voice_signature",
          verdict: isThem ? "confirmed" : "corrected",
          proposed: personId,
          actual: isThem ? personId : null,
          context: `voiceprint ${print.voiceprintId} enrolled from ${print.samples} sample(s) with ${print.model}`,
          model: print.model,
        });
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          person_id: personId,
          verified: isThem,
          because: isThem
            ? "Confirmed by ear. Matches against this voice can now be trusted further."
            : "Rejected. The voiceprint has been dropped, so it will not attribute anything to this person again.",
        });
      } catch (error) {
        return sendError(res, 422, "verify_failed", error instanceof Error ? error.message : "that could not be recorded.");
      }
    }

    if (method === "GET" && path === "/v1/voices/heard") {
      const hash = (url.searchParams.get("content_hash") ?? "").trim();
      const at = (url.searchParams.get("path") ?? "").trim();
      if (hash === "" && at === "") return sendError(res, 400, "invalid_request", "content_hash or path is required.");
      const people = peopleStoreFor(store.cwd);

      const recording = (await people.heardRecordings()).find((r) => hash !== "" ? r.contentHash === hash : r.path === at);
      if (!recording) {
        return sendJson(res, 200, { schema_version: "1.0.0", recording: null,
          because: "No voices were told apart in this recording. They are when it is heard with speakers, the next time it is read." });
      }

      const names = await people.namesFor(recording, recording.contentHash);
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        recording: {
          path: recording.path, content_hash: recording.contentHash, model: recording.model,
          voices: recording.voices.map((voice) => {
            const found = names.get(voice.label);
            const person = found ? { person_id: found.personId, display_name: found.name, by: found.by } : null;
            return { label: voice.label, turns: voice.turns, speaking_ms: voice.speakingMs,
              sample: { start_ms: voice.sample.startMs, end_ms: voice.sample.endMs }, person };
          }),
        },
      });
    }

    if (method === "POST" && path === "/v1/voices/name") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const personId = typeof body?.["person_id"] === "string" ? body["person_id"] : "";
      const hash = typeof body?.["content_hash"] === "string" ? body["content_hash"] : "";
      const at = typeof body?.["path"] === "string" ? body["path"] : "";
      const label = typeof body?.["label"] === "string" ? body["label"] : "";
      if (personId === "" || (hash === "" && at === "") || label === "") {
        return sendError(res, 400, "invalid_request", "person_id, label, and content_hash or path are required.");
      }
      const people = peopleStoreFor(store.cwd);
      const recording = (await people.heardRecordings()).find((r) => hash !== "" ? r.contentHash === hash : r.path === at);
      const voice = recording?.voices.find((v) => v.label === label);
      if (!recording || !voice) return sendError(res, 404, "not_found", `${label} was not told apart in that recording.`);
      try {

        const { result: print, renaming } = await renamingVoices(store, async () => {
          const taught = await people.enrolVoice(personId, voice.embedding, recording.model, new Date(),
            { audioPath: recording.path, startMs: voice.sample.startMs, endMs: voice.sample.endMs });
          await people.nameInRecording(recording.contentHash, label, taught.personId);
          return taught;
        });
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          voiceprint: { voiceprint_id: print.voiceprintId, person_id: print.personId, model: print.model, samples: print.samples, enrolled_at: print.enrolledAt },
          renaming,
        });
      } catch (error) {
        return sendError(res, 422, "enrol_failed", error instanceof Error ? error.message : "that voice could not be enrolled.");
      }
    }

    if (method === "POST" && path === "/v1/voiceprints") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const personId = typeof body?.["person_id"] === "string" ? body["person_id"] : "";
      const embedding = Array.isArray(body?.["embedding"]) ? (body["embedding"] as number[]) : null;
      const model = typeof body?.["model"] === "string" ? body["model"] : "";
      if (personId === "" || embedding === null || model === "") {
        return sendError(res, 400, "invalid_request", "person_id, embedding and model are all required.");
      }

      const audioPath = typeof body["audio_path"] === "string" ? body["audio_path"] : null;
      const startMs = typeof body["start_ms"] === "number" ? body["start_ms"] : null;
      const endMs = typeof body["end_ms"] === "number" ? body["end_ms"] : null;
      const from = audioPath !== null && startMs !== null && endMs !== null
        ? { audioPath, startMs, endMs }
        : undefined;
      try {
        const print = await peopleStoreFor(store.cwd).enrolVoice(personId, embedding, model, new Date(), from);

        return sendJson(res, 200, {
          schema_version: "1.0.0",
          voiceprint: {
            voiceprint_id: print.voiceprintId, person_id: print.personId, model: print.model,
            samples: print.samples, enrolled_at: print.enrolledAt,
            verified: print.verified ?? false,
            playable: print.sampledFrom.length,
          },
          because: print.sampledFrom.length === 0
            ? "Enrolled, but with no audio recorded against it — so nobody can listen to it and check it is the right person. Enrol from a recording to be able to verify."
            : "Enrolled. Listen to it under the person to confirm it is really them.",
        });
      } catch (error) {
        return sendError(res, 422, "enrol_failed", error instanceof Error ? error.message : "that voice could not be enrolled.");
      }
    }

if (method === "GET" && path === "/v1/knowledge/similar") {
      const query = (url.searchParams.get("q") ?? "").trim();
      if (query === "") return sendError(res, 400, "invalid_request", "q is required.");
      const asked = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
      const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 200) : 20;
      const floorRaw = Number.parseFloat(url.searchParams.get("floor") ?? "");

      const floor = Number.isFinite(floorRaw) && floorRaw >= 0 && floorRaw <= 1 ? floorRaw : undefined;
      const modality = url.searchParams.get("modality")?.trim() || undefined;

      const day = (name: string): string | undefined => {
        const raw = url.searchParams.get(name)?.trim();
        return raw && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(raw) ? raw : undefined;
      };
      const from = day("from");
      const to = day("to");
      const about = from === undefined && to === undefined
        ? undefined
        : { from: from ?? null, to: to === undefined ? null : (to.length === 4 ? `${to}-12-31` : to) };
      try {
        const found = await store.similarClaims(query, {
          limit,
          ...(floor === undefined ? {} : { floor }),
          ...(modality === undefined ? {} : { modality }),
          ...(about === undefined ? {} : { about }),
          ...(url.searchParams.get("recent") === "true" ? { recentFirst: true } : {}),
        });
        return sendJson(res, 200, { schema_version: "1.0.0", query, ...found });
      } catch (error) {
        return sendError(res, 500, "similarity_failed", error instanceof Error ? error.message : "similarity search failed.");
      }
    }

    if (method === "GET" && path === "/v1/knowledge/topics") {
      const askedK = Number.parseInt(url.searchParams.get("k") ?? "", 10);

      const k = Number.isInteger(askedK) && askedK > 0 ? Math.min(askedK, 40) : 8;
      const askedMembers = Number.parseInt(url.searchParams.get("members") ?? "", 10);
      const members = Number.isInteger(askedMembers) && askedMembers > 0 ? Math.min(askedMembers, 20) : 6;
      try {
        const found = await store.knowledgeTopics({ k, members });
        return sendJson(res, 200, { schema_version: "1.0.0", ...found });
      } catch (error) {
        return sendError(res, 500, "topics_failed", error instanceof Error ? error.message : "topics failed.");
      }
    }

    if (method === "GET" && path === "/v1/knowledge/graph") {
      const asked = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
      const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 500) : 100;
      const cursor = url.searchParams.get("cursor");

      const named = url.searchParams.get("ids");
      const ids = named === null ? undefined : [...new Set(named.split(",").map((id) => id.trim()).filter((id) => id !== ""))];
      if (ids !== undefined && ids.length === 0) return sendError(res, 400, "invalid_request", "ids names no claim.");
      if (ids !== undefined && ids.length > 200) return sendError(res, 400, "too_many", "At most 200 claims can be drawn by id at once.");
      try {

        const people = (await peopleStoreFor(store.cwd).list().catch(() => []))
          .map((person) => ({ id: person.personId, name: person.displayName, aliases: [...person.aliases, ...person.handles] }));
        return sendJson(res, 200, await store.knowledgeGraph({ limit, cursor, people, ...(ids === undefined ? {} : { ids }) }));
      } catch (error) {
        return sendError(res, 500, "graph_failed", error instanceof Error ? error.message : "graph failed.");
      }
    }

    const turnMatch = /^\/v1\/runs\/([^/]+)\/turn$/.exec(path);
    if (method === "GET" && turnMatch) {
      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "a conversation can only be read from this machine.");
      let runId = "";
      try { runId = decodeURIComponent(turnMatch[1]!); } catch {   }

      if (!/^run-[A-Za-z0-9._:-]{1,160}$/.test(runId)) return sendError(res, 404, "not_found", "No such run is recorded here.");
      try {
        const turn = await store.runTurn(runId);
        if (turn === null) return sendError(res, 404, "not_found", `No run ${runId} is recorded here.`);
        return sendJson(res, 200, { schema_version: "1.0.0", ...turn });
      } catch (error) {
        return sendError(res, 500, "turn_failed", error instanceof Error ? error.message : "the run could not be read.");
      }
    }

    if (method === "POST" && path === "/v1/knowledge/summarize") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const ids = Array.isArray((body as { ids?: unknown }).ids)
        ? ((body as { ids: unknown[] }).ids.filter((v): v is string => typeof v === "string"))
        : [];
      if (ids.length === 0) return sendError(res, 400, "invalid_request", "ids is required.");

      if (ids.length > 200) return sendError(res, 400, "too_many", "At most 200 claims can be summarised at once.");
      try {
        const model = typeof (body as { model?: unknown }).model === "string" ? (body as { model: string }).model : undefined;
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.summariseClaims(ids, model ? { model } : {}) });
      } catch (error) {
        return sendError(res, 500, "summarize_failed", error instanceof Error ? error.message : "summarize failed.");
      }
    }

    if (method === "GET" && path === "/v1/knowledge/belief") {
      const query = (url.searchParams.get("q") ?? "").trim();
      if (query === "") return sendError(res, 400, "invalid_request", "q is required.");
      const day = (name: string): string | undefined => {
        const raw = url.searchParams.get(name)?.trim();
        if (!raw || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(raw)) return undefined;
        return raw.length === 4 ? `${raw}-01-01` : raw.length === 7 ? `${raw}-01` : raw;
      };
      const from = day("from");
      const to = day("to");
      if (from === undefined || to === undefined) {
        return sendError(res, 400, "invalid_request", "from and to are required, as yyyy, yyyy-mm or yyyy-mm-dd.");
      }
      if (to <= from) return sendError(res, 400, "invalid_request", "from must be before to.");
      const askedSteps = Number.parseInt(url.searchParams.get("steps") ?? "", 10);

      const steps = Number.isInteger(askedSteps) && askedSteps > 1 ? Math.min(askedSteps, 200) : 48;
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", query, from, to, ...await store.beliefCurve(query, from, to, { steps }) });
      } catch (error) {
        return sendError(res, 500, "belief_failed", error instanceof Error ? error.message : "belief failed.");
      }
    }

    if (method === "POST" && path === "/v1/knowledge/share") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const ids = Array.isArray(body["ids"]) ? (body["ids"] as unknown[]).filter((v): v is string => typeof v === "string") : [];
      if (ids.length === 0) return sendError(res, 400, "invalid_request", "ids is required.");
      if (ids.length > 1000) return sendError(res, 400, "too_many", "At most 1000 claims can be shared at once.");
      const format = body["format"] === "json" ? "json" : "markdown";
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.shareClaims(ids, format) });
      } catch (error) {
        if (error instanceof GatewayCommandError) return sendError(res, error.status, error.code, error.message);
        return sendError(res, 500, "share_failed", error instanceof Error ? error.message : "share failed.");
      }
    }

    if (method === "POST" && path === "/v1/derivations/scope") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const refs = Array.isArray(body["refs"])
        ? (body["refs"] as unknown[]).filter((v): v is string => typeof v === "string" && v.trim() !== "")
        : [];
      if (refs.length === 0) return sendError(res, 400, "invalid_request", "refs is required.");
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.recalculationScope(refs) });
      } catch (error) {
        return sendError(res, 500, "scope_failed", error instanceof Error ? error.message : "scope failed.");
      }
    }

    if (method === "POST" && path === "/v1/derivations/rerun") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const refs = Array.isArray(body["refs"])
        ? (body["refs"] as unknown[]).filter((v): v is string => typeof v === "string" && v.trim() !== "")
        : [];
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.rerunResults(refs) });
      } catch (error) {

        if (error instanceof GatewayCommandError) return sendError(res, error.status, error.code, error.message);
        return sendError(res, 500, "rerun_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && /^\/v1\/derivations\/[^/]+$/.test(path)) {
      const ref = decodeURIComponent(path.split("/")[3] ?? "");
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.reproducibilityOf(ref) });
      } catch (error) {
        return sendError(res, 500, "reproducibility_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/derivations") {
      try {
        const all = await store.derivations();
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          scope: store.evidenceScope(),
          derivations: all,
          count: all.length,
          because: all.length === 0
            ? "Nothing in this workspace has recorded how it was produced, so no result here can be re-derived."
            : `${all.length} result${all.length === 1 ? " records" : "s record"} what produced ${all.length === 1 ? "it" : "them"}.`,
        });
      } catch (error) {
        return sendError(res, 500, "derivations_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/standards/comparable") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const result = (key: string): Computed | null => {
        const raw = body[key];
        if (typeof raw !== "object" || raw === null) return null;
        const r = raw as Record<string, unknown>;
        if (typeof r["value"] !== "number" || typeof r["formulaID"] !== "string" || typeof r["version"] !== "string") return null;
        const parameters = typeof r["parameters"] === "object" && r["parameters"] !== null
          ? Object.fromEntries(Object.entries(r["parameters"] as Record<string, unknown>)
              .filter(([, v]) => typeof v === "number")) as Record<string, number>
          : {};
        return { value: r["value"], formulaID: r["formulaID"], version: r["version"], parameters };
      };
      const a = result("a");
      const b = result("b");
      if (a === null || b === null) {
        return sendError(res, 400, "invalid_request", "a and b are required, each with value, formulaID and version.");
      }
      const formulas = Array.isArray(body["formulas"]) ? body["formulas"] as unknown as Formula[] : [];
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...comparableResults(a, b, formulas) });
      } catch (error) {
        if (error instanceof StandardError) return sendError(res, 422, "bad_standard", error.message);
        return sendError(res, 500, "comparable_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/coupled/check") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const couplings = Array.isArray(body["couplings"]) ? body["couplings"] as unknown as Coupling[] : [];
      if (couplings.length === 0) return sendError(res, 400, "invalid_request", "couplings is required.");
      const wrong = couplings.find((c) =>
        typeof c?.id !== "string" || typeof c?.from?.model !== "string" || typeof c?.to?.model !== "string" ||
        typeof c?.from?.unit !== "string" || typeof c?.to?.unit !== "string");
      if (wrong !== undefined) {
        return sendError(res, 400, "invalid_request",
          "each coupling needs an id and, on both from and to, a model, a quantity and a unit.");
      }
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...checkSystem(couplings) });
      } catch (error) {
        if (error instanceof CouplingError) return sendError(res, 422, "bad_coupling", error.message);
        return sendError(res, 500, "coupled_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/rules/check") {
      const body = await readJsonBody(req);
      try {
        const { rules, records: before, after } = readRuleCheckRequest(body);
        if (after.length === 0) {
          return sendJson(res, 200, { schema_version: "1.0.0", ...checkAll(rules, before) });
        }
        const derivations = await store.derivations();
        return sendJson(res, 200, { schema_version: "1.0.0", ...impactOf(derivations, rules, before, after) });
      } catch (error) {
        if (error instanceof RuleRequestError) return sendError(res, 400, "invalid_request", error.message);
        if (error instanceof RuleError) return sendError(res, 422, "bad_rule", error.message);
        return sendError(res, 500, "check_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/inversion/fit") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const parameters = typeof body["parameters"] === "number" ? Math.round(body["parameters"]) : 0;
      const observations = Array.isArray(body["observations"])
        ? (body["observations"] as unknown[]).flatMap((raw) => {
            if (typeof raw !== "object" || raw === null) return [];
            const o = raw as Record<string, unknown>;
            if (typeof o["value"] !== "number" || typeof o["sigma"] !== "number") return [];
            const sensitivity = Array.isArray(o["sensitivity"])
              ? (o["sensitivity"] as unknown[]).map((v) => (typeof v === "number" && Number.isFinite(v) ? v : Number.NaN))
              : [];
            if (sensitivity.some((v) => Number.isNaN(v))) return [];
            return [{
              value: o["value"], sigma: o["sigma"], sensitivity,
              ...(typeof o["id"] === "string" ? { id: o["id"] } : {}),
            }];
          })
        : [];
      if (observations.length === 0 || parameters < 1) {
        return sendError(res, 400, "invalid_request",
          "observations (each with value, sigma and a numeric sensitivity row) and a parameter count are required.");
      }
      try {
        const damping = typeof body["damping"] === "number" && body["damping"] >= 0 ? body["damping"] : undefined;
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          ...invert(observations, parameters, damping === undefined ? {} : { damping }),
        });
      } catch (error) {
        if (error instanceof InversionError) return sendError(res, 422, "ill_posed", error.message);
        return sendError(res, 500, "fit_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/inversion/assimilate") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const state = (key: string): { value: number; sigma: number } | null => {
        const raw = body[key];
        if (typeof raw !== "object" || raw === null) return null;
        const r = raw as Record<string, unknown>;
        return typeof r["value"] === "number" && typeof r["sigma"] === "number"
          ? { value: r["value"], sigma: r["sigma"] } : null;
      };
      const prior = state("prior");
      const observation = state("observation");
      if (prior === null || observation === null) {
        return sendError(res, 400, "invalid_request", "prior and observation are required, each with value and sigma.");
      }
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...assimilate(prior, observation) });
      } catch (error) {
        if (error instanceof InversionError) return sendError(res, 422, "cannot_assimilate", error.message);
        return sendError(res, 500, "assimilate_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/hypotheses/belief") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const hypotheses = Array.isArray(body["hypotheses"])
        ? (body["hypotheses"] as unknown[]).flatMap((raw) => {
            if (typeof raw !== "object" || raw === null) return [];
            const h = raw as Record<string, unknown>;
            const id = typeof h["id"] === "string" ? h["id"].trim() : "";

            if (id === "" || typeof h["prior"] !== "number" || !Number.isFinite(h["prior"])) return [];
            return [{ id, statement: typeof h["statement"] === "string" ? h["statement"] : id, prior: h["prior"] }];
          })
        : [];
      if (hypotheses.length === 0) {
        return sendError(res, 400, "invalid_request", "hypotheses is required: each needs an id and a numeric prior.");
      }
      const evidence = Array.isArray(body["evidence"])
        ? (body["evidence"] as unknown[]).flatMap((raw) => {
            if (typeof raw !== "object" || raw === null) return [];
            const e = raw as Record<string, unknown>;
            const id = typeof e["id"] === "string" ? e["id"].trim() : "";
            if (id === "") return [];
            const likelihoods = typeof e["likelihoods"] === "object" && e["likelihoods"] !== null
              ? Object.fromEntries(Object.entries(e["likelihoods"] as Record<string, unknown>)
                  .filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0)) as Record<string, number>
              : {};
            return [{
              id,
              what: typeof e["what"] === "string" ? e["what"] : id,
              likelihoods,
              ...(typeof e["sourceGroup"] === "string" && e["sourceGroup"].trim() !== ""
                ? { sourceGroup: e["sourceGroup"].trim() } : {}),
            }];
          })
        : [];
      try {
        const belief = updateBelief(hypotheses, evidence, { exhaustive: body["exhaustive"] === true });
        const raw = typeof body["prediction"] === "object" && body["prediction"] !== null
          ? body["prediction"] as Record<string, unknown> : null;
        const under = raw !== null && typeof raw["under"] === "object" && raw["under"] !== null
          ? Object.fromEntries(Object.entries(raw["under"] as Record<string, unknown>)
              .filter(([, v]) => typeof v === "number" && Number.isFinite(v))) as Record<string, number>
          : null;
        const prediction = raw !== null && under !== null && Object.keys(under).length > 0
          ? averageOver(belief, {
              what: typeof raw["what"] === "string" ? raw["what"] : "the prediction",
              under,
              ...(typeof raw["unit"] === "string" ? { unit: raw["unit"] } : {}),
            })
          : null;
        return sendJson(res, 200, { schema_version: "1.0.0", ...belief, ...(prediction ? { prediction } : {}) });
      } catch (error) {
        if (error instanceof HypothesisError) return sendError(res, 422, "incoherent", error.message);
        return sendError(res, 500, "belief_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/spatial/reproject") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const x = Number(url.searchParams.get("x"));
      const y = Number(url.searchParams.get("y"));
      const from = (url.searchParams.get("from") ?? "").trim();
      const to = (url.searchParams.get("to") ?? "").trim();
      if (!Number.isFinite(x) || !Number.isFinite(y) || from === "" || to === "") {
        return sendError(res, 400, "invalid_request", "x, y, from and to are required.");
      }

      const number = (key: string): number | null => {
        const raw = url.searchParams.get(key);
        if (raw === null || raw.trim() === "") return null;
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
      };
      const dx = number("dx"); const dy = number("dy"); const dz = number("dz");
      const accuracyM = number("accuracy");
      const source = (url.searchParams.get("source") ?? "").trim();
      const parts = [dx, dy, dz, accuracyM].filter((v) => v !== null).length;
      if (parts > 0 && (parts < 4 || source === "")) {
        return sendError(res, 400, "invalid_request",
          "a datum transformation needs dx, dy, dz, accuracy and source together: three parameters " +
          "with no stated accuracy give a result whose error nobody can quote.");
      }
      const shift = parts === 4
        ? { from: datumOf(from) ?? "", to: datumOf(to) ?? "", dx: dx!, dy: dy!, dz: dz!, accuracyM: accuracyM!, source }
        : undefined;
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...reproject({ x, y }, from, to, shift) });
      } catch (error) {

        if (error instanceof ReprojectError) return sendError(res, 422, "no_route", error.message);
        return sendError(res, 500, "reproject_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/spatial/near") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const x = Number(url.searchParams.get("x"));
      const y = Number(url.searchParams.get("y"));
      const crs = (url.searchParams.get("crs") ?? "").trim();
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return sendError(res, 400, "invalid_request", "x and y are required.");
      }

      if (crs === "") return sendError(res, 400, "invalid_request", "crs is required: a coordinate with no system is three numbers.");
      const radius = Number(url.searchParams.get("radius"));
      const limit = Number(url.searchParams.get("limit"));
      try {
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          ...await store.whatIsNear({ x, y }, crs, {
            ...(Number.isFinite(radius) && radius > 0 ? { radius } : {}),
            ...(Number.isFinite(limit) && limit > 0 ? { limit: Math.min(Math.round(limit), 500) } : {}),
          }),
        });
      } catch (error) {
        return sendError(res, 500, "near_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/spatial/inside") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const crs = typeof body["crs"] === "string" ? body["crs"].trim() : "";
      if (crs === "") return sendError(res, 400, "invalid_request", "crs is required.");
      const numbers = (raw: unknown): number[] =>
        Array.isArray(raw) ? raw.filter((v): v is number => typeof v === "number" && Number.isFinite(v)) : [];
      const extent = numbers(body["extent"]);
      const ring = Array.isArray(body["ring"])
        ? (body["ring"] as unknown[]).flatMap((p) => {
            if (typeof p !== "object" || p === null) return [];
            const r = p as Record<string, unknown>;
            return typeof r["x"] === "number" && typeof r["y"] === "number"
              ? [{ x: r["x"], y: r["y"] }] : [];
          })
        : [];
      if (ring.length === 0 && extent.length !== 4) {
        return sendError(res, 400, "invalid_request", "give either a 4-number extent or a ring of at least 3 points.");
      }
      if (ring.length > 0 && ring.length < 3) {
        return sendError(res, 400, "invalid_request", "a ring with fewer than three points encloses nothing.");
      }
      try {
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          ...await store.whatIsInside(ring.length > 0
            ? { ring, crs }
            : { extent: extent as [number, number, number, number], crs }),
        });
      } catch (error) {
        return sendError(res, 500, "inside_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/support") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const number = (key: string): number | null => {
        const raw = url.searchParams.get(key);
        if (raw === null || raw.trim() === "") return null;
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
      };
      const west = number("west"); const south = number("south");
      const east = number("east"); const north = number("north");
      if (west === null || south === null || east === null || north === null) {
        return sendError(res, 400, "invalid_request", "west, south, east and north are required.");
      }
      if (east <= west || north <= south) {
        return sendError(res, 400, "invalid_request", "the extent is empty or inverted.");
      }

      const width = Math.min(Math.max(Math.round(number("width") ?? 64), 1), 256);
      const height = Math.min(Math.max(Math.round(number("height") ?? 64), 1), 256);
      try {
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          ...await store.observationSupport({ west, south, east, north, width, height }),
        });
      } catch (error) {
        return sendError(res, 500, "support_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/support/at") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const x = Number(url.searchParams.get("x"));
      const y = Number(url.searchParams.get("y"));
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return sendError(res, 400, "invalid_request", "x and y are required.");
      }
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.supportAtPoint({ x, y }) });
      } catch (error) {
        return sendError(res, 500, "support_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && path === "/v1/citations/resolve") {
      const remote = req.socket.remoteAddress ?? "";
      if (!(remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1")) {
        return sendError(res, 403, "forbidden", "a citation can only be followed from this machine.");
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>;

      const citation = readCitationContract(body["citation"] ?? body);
      if (citation === null) {
        return sendError(res, 400, "invalid_request",
          "citation is required: a source, and a locator with a kind and the fields that kind needs.");
      }
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await resolveCitation(citation) });
      } catch (error) {
        return sendError(res, 500, "resolve_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/tasks") {
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.taskOutline() });
      } catch (error) {
        return sendError(res, 500, "tasks_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/sources") {
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.sourceInventory(), scope: store.evidenceScope() });
      } catch (error) {
        return sendError(res, 500, "sources_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/sources/absence") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const what = (url.searchParams.get("what") ?? "").trim();
      const where = (url.searchParams.get("where") ?? "").trim();
      if (what === "") return sendError(res, 400, "invalid_request", "what is required.");
      try {
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          ...await store.absenceOf(what, where === "" ? null : where),
        });
      } catch (error) {
        return sendError(res, 500, "absence_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/case") {
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", case: await store.caseRecord(),
          scope: { ...store.evidenceScope("mixed"), field_scopes: { question: "run", execution: "run",
            studyArea: "workspace", evidenceRevision: "workspace", sourceSystems: "workspace", permittedOperations: "workspace" } } });
      } catch (error) {
        return sendError(res, 500, "case_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "GET" && path === "/v1/capabilities/qualifications") {
      try {
        const all = await store.qualifications();
        const established = all.filter((q) => q.standing.standing === "established").length;
        return sendJson(res, 200, {
          schema_version: "1.0.0",
          scope: store.evidenceScope(),
          qualifications: all,
          count: all.length,
          because: all.length === 0
            ? "Nothing has been fitted in this workspace, so no capability has an establishment to check."
            : `${established} of ${all.length} ${all.length === 1 ? "capability is" : "capabilities are"} established; ` +
              "the rest are unevaluated, too small to distinguish from luck, contaminated, or have a split nobody recorded.",
        });
      } catch (error) {
        return sendError(res, 500, "qualifications_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && /^\/v1\/capabilities\/[^/]+\/reaches$/.test(path)) {
      const id = decodeURIComponent(path.split("/")[3] ?? "");
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const raw = typeof body["population"] === "object" && body["population"] !== null
        ? body["population"] as Record<string, unknown> : {};
      const population = Object.fromEntries(
        Object.entries(raw).filter(([, v]) => typeof v === "string" && v.trim() !== "")
          .map(([k, v]) => [k, (v as string).trim()]),
      );
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.capabilityReaches(id, population) });
      } catch (error) {
        return sendError(res, 500, "reaches_failed", error instanceof Error ? error.message : "failed.");
      }
    }

    if (method === "POST" && /^\/v1\/artifacts\/[^/]+\/conversions$/.test(path)) {
      const id = decodeURIComponent(path.split("/")[3] ?? "");
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const to = typeof body["to"] === "string" ? body["to"] : "";
      if (to === "") return sendError(res, 400, "invalid_request", "to is required.");
      try {
        return sendJson(res, 200, { schema_version: "1.0.0", ...await store.convertArtifact(id, to) });
      } catch (error) {
        if (error instanceof GatewayCommandError) return sendError(res, error.status, error.code, error.message);
        return sendError(res, 500, "convert_failed", error instanceof Error ? error.message : "convert failed.");
      }
    }

    if (method === "POST" && path === "/v1/knowledge/folders") {

      const remote = req.socket.remoteAddress ?? "";
      if (!(remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1")) {
        return sendError(res, 403, "forbidden", "a folder can only be added from this machine.");
      }
      const body = (await readJsonBody(req)) as {
        path?: unknown;

        wait?: unknown;

        pace?: unknown;
        vision_model?: unknown;
        language?: unknown;

        reread?: unknown;
      };
      if (typeof body.path !== "string" || body.path.trim() === "") {
        return sendError(res, 400, "invalid_request", "path is required.");
      }
      const vision = typeof body.vision_model === "string" && body.vision_model.trim() !== ""
        ? body.vision_model.trim()
        : undefined;

      const language = typeof body.language === "string" && body.language.trim() !== ""
        ? body.language.trim()
        : undefined;

      if (language !== undefined && !/^[a-z]{3}(_[a-z]{2,8})?(\+[a-z]{3}(_[a-z]{2,8})?)*$/i.test(language)) {
        return sendError(res, 400, "invalid_request", `${language} is not a language name.`);
      }

      const typed = body.path.trim();
      const named = typed.startsWith("~") ? join(homedir(), typed.slice(1)) : typed;
      if (!isAbsolute(named)) {
        return sendError(res, 400, "invalid_request", "Give the folder's full path, not one relative to wherever the daemon happens to be running.");
      }
      const found = await statFile(named).catch((error: NodeJS.ErrnoException) => error);
      if (found instanceof Error) {

        if (found.code === "EPERM" || found.code === "EACCES") {
          return sendError(
            res,
            403,
            "not_permitted",
            `macOS will not let this daemon read ${named}. Grant Full Disk Access to the program running the daemon in System Settings › Privacy & Security, or move the file somewhere it can read.`,
          );
        }
        if (found.code === "ENOENT" || found.code === "ENOTDIR") {
          return sendError(res, 404, "no_such_path", `There is nothing at ${named} on this machine.`);
        }
        return sendError(res, 400, "unreadable_path", plainIndexError(found, named));
      }
      const where = await folderAsRecorded(await store.libraryRoots(), named);

      const queue = indexQueueFor(store);
      const before = new Set(queue.list().map((job) => job.jobId));
      await store.releaseFolder(where).catch(() => undefined);
      const job = queue.add(where, body.pace, body.reread === true ? "reread" : "read", { origin: "person", folder: found.isDirectory(), visionModel: vision, language });
      if (body.wait === true) {
        const finished = await waitOnJob(queue, job.jobId, res);

        if (finished === null) return;
        if (finished.state !== "done") return unfinishedRead(res, finished, where);
        return sendJson(res, 200, finished.report);
      }
      const because = before.has(job.jobId)
        ? folderKey(job.path) === folderKey(where)
          ? `${job.path} is already ${job.state === "queued" ? "waiting to be read" : "being read"}; this is that read.`
          : `${where} is inside ${job.path}, which is still waiting to be read, so it is read as part of it.`
        : pacingNote(job.pace);
      return sendJson(res, 202, { schema_version: "1.0.0", job: briefIndexJob(job), because });
    }

    if (method === "GET" && path === "/v1/knowledge/folders") {
      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "the folders added here can only be listed from this machine.");
      const queue = indexQueueFor(store);
      const reading = queue.list().filter((job) => queue.isOutstanding(job.jobId));
      const folders = (await store.addedFolders()).map((folder) => {
        const job = reading.find((each) => folderKey(each.path) === folderKey(folder.path));
        return { ...folder, job: job ? { jobId: job.jobId, state: job.state, pace: job.pace, purpose: job.purpose } : null };
      });
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        folders,
        because: folders.length === 0
          ? "No folders have been added."
          : "Each is watched, and read again soon after its files change.",
      });
    }

    if (method === "DELETE" && path === "/v1/knowledge/folders") {
      if (!isLoopback(req)) return sendError(res, 403, "forbidden", "a folder can only be removed from this machine.");
      const named = (url.searchParams.get("path") ?? "").trim();
      if (named === "") return sendError(res, 400, "invalid_request", "path is required.");
      const queue = indexQueueFor(store);
      const result = await store.forgetFolder(named);

      const on = new Set([folderKey(named), ...result.forgot.map(folderKey)]);
      const real = await realpath(folderKey(named)).then(folderKey, () => null);
      if (real !== null) on.add(real);
      const stillAdded = new Set((await store.libraryRoots()).map((root) => folderKey(root.path)));
      const under = (job: IndexJob): boolean => {
        const key = folderKey(job.path);
        return !stillAdded.has(key) &&
          [...on].some((folder) => { const rel = relative(folder, key); return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)); });
      };
      const stopping = queue.list().filter((job) => queue.isOutstanding(job.jobId) && under(job));
      for (const job of stopping) queue.stop(job.jobId);
      if (result.forgot.length === 0 && stopping.length === 0) {
        return sendError(res, 404, "no_such_folder", `No folder at ${named} has been added here.`);
      }

      for (const job of stopping.filter((each) => each.state === "stopping")) {
        void queue.finished(job.jobId).then(() => {
          const readdedSince = queue.list().some((each) => queue.isOutstanding(each.jobId) && each.state !== "stopping" && under(each));
          return readdedSince ? undefined : store.forgetFolder(named);
        }).catch(() => undefined);
      }
      return sendJson(res, 200, {
        schema_version: "1.0.0",
        forgot: result.forgot,
        stopped: stopping.map((job) => job.jobId),
        passages_kept: result.passages,
        because:
          `${named} is no longer read or kept in step, and its files are no longer opened from here. ` +
          `The ${result.passages} passage(s) already read from it are kept, and can still be found: this store cannot take ` +
          "a reading back and read it again, so retiring them would leave the folder unreadable if it were added again. " +
          "Retire any claim that should stop answering on its own.",
      });
    }

    if (method === "POST" && path === "/v1/knowledge/artifacts") {

      const remote = req.socket.remoteAddress ?? "";
      if (!(remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1")) {
        return sendError(res, 403, "forbidden", "an uploaded file can only be read from this machine.");
      }
      const body = (await readJsonBody(req)) as {
        artifact_id?: unknown;
        filename?: unknown;
        vision_model?: unknown;
      };
      if (typeof body.artifact_id !== "string" || body.artifact_id.trim() === "") {
        return sendError(res, 400, "invalid_request", "artifact_id is required.");
      }
      if (typeof body.filename !== "string" || body.filename.trim() === "") {

        return sendError(
          res,
          400,
          "invalid_request",
          "filename is required: its extension is what says how to read the bytes.",
        );
      }
      const vision = typeof body.vision_model === "string" && body.vision_model.trim() !== ""
        ? body.vision_model.trim()
        : undefined;

      const staged = await store.stageArtifact(body.artifact_id, body.filename);
      const queue = indexQueueFor(store);
      const job = queue.add(staged, "fast", "read", { origin: "person", visionModel: vision });
      const finished = await waitOnJob(queue, job.jobId, res);

      if (finished === null) return;
      if (finished.state !== "done") return unfinishedRead(res, finished, body.filename);
      const report = finished.report && typeof finished.report === "object" ? (finished.report as Record<string, unknown>) : {};
      return sendJson(res, 200, { ...report, path: staged });
    }

    const artifactMatch = /^\/v1\/artifacts\/([^/]+)$/.exec(path);
    if ((method === "GET" || method === "HEAD") && artifactMatch) {
      const artifactId = decodeURIComponent(artifactMatch[1]!);
      if (device) {
        const { problem, result, approvals } = pairedWorkbench(store.getWorkbench(), device);
        const available = [result.output, ...result.evidence, ...problem.inputs, ...approvals.flatMap(item => item.evidence)];
        if (!available.some(ref => ref?.artifact_id === artifactId)) {
          return sendError(res, 404, "artifact_not_found", "This artifact is not part of the current workbench.");
        }
      }
      const { content, mediaType } = await store.getArtifactContent(artifactId);
      if (mediaType.startsWith("video/") || mediaType.startsWith("audio/")) {
        const slice = mediaResponse(req, res, mediaType, content.byteLength);
        if (slice) res.end(content.subarray(slice.start, slice.end + 1));
        return;
      }
      const extension = mediaType === "application/x-npy" ? ".npy" : mediaType === "application/json" ? ".json" : mediaType === "text/plain" ? ".txt" : "";
      res.writeHead(200, { "content-type": mediaType, "content-length": content.byteLength,
        ...(artifactId.startsWith("seismic-") && extension ? { "content-disposition": `attachment; filename="${artifactId}${extension}"` } : {}) });
      return void res.end(content);
    }

    return sendError(res, 404, "not_found", `no route for ${method} ${path}`);
  } catch (error) {
    if (error instanceof ConnectionError) return sendError(res, error.status, error.code, error.message);
    if (error instanceof ResourcePreviewError) return sendError(res, error.code === "forbidden" ? 403 : error.code === "unavailable" ? 404 : error.code === "unsupported" ? 415 : error.code === "too_large" ? 413 : 422, error.code, error.message);
    if (path.startsWith("/v1/connections")) return sendError(res, 503, "connections_unavailable", "Connection settings or operation are unavailable. No credential details are included in this error.");
    if (path.startsWith("/v1/smartgis")) return sendError(res, 502, "smartgis_unavailable", "SmartGIS could not complete this operation. No credential details are included in this error.");
    if (path === "/v1/web-search") return sendError(res, 503, "web_search_unavailable", "Web search settings are unavailable. No credential details are included in this error.");
    if (error instanceof GatewayCommandError) {
      return sendError(res, error.status, error.code, error.message);
    }
    if (error instanceof EventLogError) {
      return sendError(res, error.status, error.code, error.message, {
        operation: path === "/v1/commands" ? "problem.submit" : "event_history",
        recoverable: error.recoveryAction !== "none", recovery_action: error.recoveryAction,
        ...(Object.keys(error.diagnostics).length ? { diagnostics: error.diagnostics } : {}),
      });
    }
    if (error instanceof ObservationError) return sendError(res, error.status, "proposal_error", error.message);
    if (error instanceof CanonicalValueError) return sendError(res, 400, "invalid_request", error.message);

    if (error instanceof ExportRefused) {
      return sendError(res, 422, "export_refused", error.message);
    }
    throw error;
  }
}

const PREVIEWABLE: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".tiff": "image/tiff",
  ".heic": "image/heic",
  ".svg": "image/svg+xml",
};

const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;

export async function startGateway(): Promise<{ server: ReturnType<typeof createDaemonServer>; store: InstanceType<typeof WorkbenchStore> }> {

  const workspace = workspaceHere();
  const cwd = workspace.root;
  const store = new WorkbenchStore({ cwd });

  const stopReading = (code: number) => () => {
    const queue = indexQueueFor(store);
    stopWithin(15_000, [queue.close(), store.stopIndexing(), modelDownloadsFor(store).close()], () => process.exit(code));
  };
  process.once("SIGTERM", stopReading(143));
  process.once("SIGINT", stopReading(130));

  const devices = createFileDeviceStore(join(cwd, ".imbra-gateway"));
  const server = createDaemonServer(store, devices);
  await new Promise<void>((resolve) => {

    store.startScraping();

    store.startProviderModelDiscovery();

    void modelDownloadsFor(store).restore().catch(() => undefined);

    store.setLibraryReader(async (path) => {
      indexQueueFor(store).add(path, "fast", "read", { origin: "person" });
    });

    void store.closeInterruptedTraining().then((closed) => {
      if (closed > 0) process.stdout.write(`training: ${closed} job(s) the last stop interrupted are now recorded as interrupted.\n`);
    }).catch(() => undefined);
    if ((process.env["IMBRA_GATEWAY_SELF_TRAINING"] ?? "").trim().toLowerCase() !== "off") {

      store.startSelfTraining({
        busy: () => (indexQueueFor(store).personWaiting ? "a folder somebody asked for is being read" : null),
        holdReads: () => indexQueueFor(store).holdUpkeep(),
      });
      process.stdout.write(
        "self-training: routers refit on each verdict, and on other labels at most every five minutes; specialists are fitted while the machine is idle on mains power. " +
          "IMBRA_GATEWAY_SELF_TRAINING=off turns this off.\n",
      );
    }

    const trials = core.trialPolicyFrom(process.env["IMBRA_GATEWAY_ROUTING_TRIALS"]);
    process.stdout.write(trials.every > 0
      ? `routing trials: one in ${trials.every} messages a class is passed over for goes to it anyway, at most ${trials.perDay} a day for its model. ` +
        "IMBRA_GATEWAY_ROUTING_TRIALS=off turns them off; a number N makes it one in N.\n"
      : "Routing trials disabled.\n");

    server.listen(PORT, HOST, () => {
      const bound = server.address();
      const port = typeof bound === "object" && bound ? bound.port : PORT;
      process.stdout.write("Imbra gateway listening on " + transport + "://" + (HOST.includes(":") ? "[" + HOST + "]" : HOST) + ":" + port + "/\n");

      process.stdout.write(`workspace ${workspace.store}\n`);
      process.stdout.write(`  ${workspace.because}\n`);
      for (const other of workspace.alsoFound) {

        process.stdout.write(
          `note: another store exists at ${join(other, ".imbra-gateway")}. This daemon is not reading it; ` +
            `set IMBRA_GATEWAY_HOME or the knowledge store setting to ${other} to use it.\n`,
        );
      }

      void startChannels({
        cwd,
        answer: async (message: InboundMessage, binding: ChannelBinding) => {
          const at = new Date().toISOString();

          await eventStoreFor(cwd)
            .putMessage({
              messageId: message.messageId,
              channel: message.address.channel,
              conversationId: message.address.conversationId,
              senderId: message.address.senderId,
              text: message.text,
              at: message.receivedAt ?? at,
              admitted: true,
            })
            .catch(() => undefined);

          const said = await peopleStoreFor(cwd)
            .byHandle(message.address.senderId)
            .catch(() => null);
          if (said !== null) {
            await linkStoreFor(cwd)
              .assert({
                fromId: `message:${message.address.channel}:${message.messageId}`,
                toId: said.personId,
                kind: "said",
                confidence: "confirmed",
                assertedBy: "handle binding",
                because: `${message.address.senderId} is bound to ${said.displayName}.`,
              })
              .catch(() => undefined);
          }
          const receipt = await store.submitCommand({
            schema_version: imbraContracts.CLIENT_PROTOCOL_VERSION,
            command_id: `command-channel-${randomUUID()}`,
            client_request_id: `channel:${binding.channel}:${binding.conversationId}`,
            idempotency_key: `channel:${message.address.channel}:${message.messageId}`,
            command_type: "problem.submit",
            target_id: store.getWorkbench().session.session_id,
            scope: workspaceScope(cwd),

            authority: binding.authority,
            issued_at: at,
            deadline: new Date(Date.parse(at) + 10 * 60_000).toISOString(),
            expected_revision: null,
            extensions: {},

            payload: { objective: framed(message, message.text) },
          });
          return (
            `Working on it. I will not act outside this workspace without asking first.` +
            ` (${receipt.state}, ${receipt.command_id.slice(0, 24)})`
          );
        },
        report: (event: BridgeEvent) => {

          if (event.type !== "channel_message") process.stdout.write(`channel: ${JSON.stringify(event)}\n`);
        },
      })
        .then((channels: ChannelRunnerStatus) => {
          for (const line of describeChannels(channels)) process.stdout.write(`${line}\n`);
        })
        .catch((error: unknown) => {
          process.stdout.write(`note: no chat bridge started: ${error instanceof Error ? error.message : "unknown"}\n`);
        });

      const refine = refineModel();
      const configuredRefine = (process.env["IMBRA_GATEWAY_SPEECH_REFINE_MODEL"] ?? "").trim();
      if (refine === null) {
        process.stdout.write(
          configuredRefine === ""
            ? "no second-pass speech model nominated; transcripts stay as the first pass heard them.\n"
            : `note: IMBRA_GATEWAY_SPEECH_REFINE_MODEL names ${configuredRefine}, whose model identity cannot be read, so no second pass will run.\n`,
        );
      } else {
        const tick = async (): Promise<void> => {
          const due = await store.foldersToRehear(refine.identity).catch(() => ({ folders: [] as string[], transcripts: 0, unreachable: 0, unsettled: [] as string[] }));
          for (const folder of due.folders) indexQueueFor(store).add(folder, "idle", "rehear");
          if (due.transcripts > 0) {
            process.stdout.write(
              `second pass: ${due.transcripts} transcript passage(s)` +
                (due.folders.length > 0 ? `, in ${due.folders.length} folder(s) queued to be re-heard with ${refine.identity}` : ", none queued") +
                (due.unreachable > 0 ? `; ${due.unreachable} folder(s) could not be found again` : "") +

                (due.unsettled.length > 0 ? `; ${due.unsettled.length} folder(s) left alone after reads that did not settle them: ${due.unsettled.join(", ")}` : "") + ".\n",
            );
          }
        };
        void tick();

        setInterval(() => void tick(), 60 * 60_000).unref();
        process.stdout.write(`second pass: recordings will be re-heard with ${refine.identity} while the machine is idle.\n`);
      }

      const reread = async (): Promise<void> => {
        const due = await store.foldersToReread().catch(() => ({ folders: [] as string[], passages: 0, unreachable: 0, unsettled: [] as string[] }));
        for (const folder of due.folders) indexQueueFor(store).add(folder, "idle");
        if (due.passages > 0) {
          process.stdout.write(
            `re-read: ${due.passages} passage(s) written by an older decoder` +

              (due.folders.length > 0 ? `, ${due.folders.length} file(s) or folder(s) queued to be read again while the machine is idle` : ", none queued") +
              (due.unreachable > 0 ? `; ${due.unreachable} folder(s) could not be found again` : "") +
              (due.unsettled.length > 0 ? `; ${due.unsettled.length} folder(s) left alone after reads that did not settle them: ${due.unsettled.join(", ")}` : "") + ".\n",
          );
        }
      };
      void reread();
      setInterval(() => void reread(), 60 * 60_000).unref();

      void store.retireEchoedMemory()
        .then((retired) => { if (retired > 0) process.stdout.write(`memory: ${retired} remembered sentence(s) that only said the person's words back were retired.\n`); })
        .catch(() => undefined);

      const readForMeaning = (() => {
        let running = false;
        let carried: PacingState = { waiting: false };

        let lastFailure = "";
        return async (): Promise<void> => {
          if (running) return;
          running = true;
          let embedded = 0;
          try {

            const queue = indexQueueFor(store);
            while (!queue.personWaiting && !queue.upkeepHeld) {
              const step = await store.warmMeaning({ batch: 64 });
              embedded += step.embedded;
              if (!step.deferred) meaningProgress.set(store, { pending: step.pending, reading: step.pending > 0 && step.embedded > 0, at: new Date().toISOString() });
              if (step.deferred || step.pending === 0 || step.embedded === 0) break;
              carried = (await waitForQuiet("idle", { state: carried })).state;
            }
            lastFailure = "";
          } catch (error) {
            const failure = error instanceof Error ? error.message : "unknown";
            if (failure !== lastFailure) process.stdout.write(`meaning: stopped after ${embedded} item(s): ${failure}\n`);
            lastFailure = failure;
          } finally {
            running = false;
          }
          if (embedded > 0) process.stdout.write(`meaning: ${embedded} item(s) read for meaning while the machine was idle.\n`);
        };
      })();
      void readForMeaning();
      setInterval(() => void readForMeaning(), 60_000).unref();

      void indexQueueFor(store).resume().then((resumed) => {
        if (resumed > 0) process.stdout.write(`index: ${resumed} folder(s) still to be read when the daemon last stopped, queued again.\n`);
      });

      const sync = folderSync(store);
      void sync();
      setInterval(() => void sync(), 15 * 60_000).unref();

      const syncSoon = whenFree(sync);
      const own = join(store.cwd, ".imbra-gateway");
      const watched = watchAddedFolders({
        folders: async () => [...new Set((await store.libraryRoots()).map((root) => root.path))]
          .filter((path) => { const r = relative(own, path); return r.startsWith("..") || isAbsolute(r); }),
        changed: () => syncSoon(),
      });
      let watchedOnce = false;
      const rewatch = (): void => void watched.refresh().then((added) => {
        if (added.length > 0 && watchedOnce) syncSoon();
        watchedOnce = true;
      });
      rewatch();
      setInterval(rewatch, 60_000).unref();

      void devices.list().then((paired) => {
        const usable = paired.filter((d) => !d.revokedAt).length;

        process.stdout.write(
          usable === 0
            ? "No devices paired. POST /v1/devices/pairing-offers from this machine to pair one.\n"
            : `${usable} device(s) paired. Set IMBRA_GATEWAY_HOST to bind beyond loopback.\n`,
        );
      });
      resolve();
    });
  });

  const routines = createFileRoutineStore(join(cwd, ".imbra-gateway"));
  const stored = await routines.list().catch(() => []);
  const live = stored.filter((r) => r.enabled);
  if (live.length > 0) {
    const runner = createRoutineRunner({
      store: routines,
      submit: (routine) => store.runRoutine(routine),
      report: (event) => process.stdout.write(`routine ${event.id}: ${event.type.replace("routine_", "")}\n`),
    });
    runner.start();
    process.stdout.write(
      `${live.length} routine(s) enabled; this daemon will run work unattended. ` +
        `They are in .imbra-gateway/routines.json.\n`,
    );
  }

  const token = process.env["IMBRA_GATEWAY_TELEGRAM_TOKEN"];
  const bindings = await readChannelBindings(join(cwd, ".imbra-gateway")).catch(() => []);
  const usable = bindings.filter((b) => b.revokedAt === undefined);
  if (token && usable.length > 0) {
    const bridge = createChannelBridge({
      channel: createTelegramChannel({ token }),
      bindings: async () => (await readChannelBindings(join(cwd, ".imbra-gateway")).catch(() => [])),
      handle: (message, binding) => store.runFromChannel(message.text, binding),

      onApprovalNeeded: (notify) =>
        store.onApprovalNeeded((approval) =>
          notify({ ...approval, conversationId: usable[0]!.conversationId }),
        ),
      decide: async (approvalId, granted) => store.answerApproval(approvalId, granted),
      report: (event) => {

        if (event.type === "channel_refused") {
          process.stdout.write(`channel: refused a message in ${event.conversationId} — ${event.because}\n`);
        } else if (event.type === "channel_error") {
          process.stdout.write(`channel: ${event.because}\n`);
        }
      },
    });
    bridge.start();
    process.stdout.write(
      `channel bridge listening on ${usable.length} bound conversation(s). ` +
        `This agent can now be reached from outside this machine.\n`,
    );
  } else if (token) {
    process.stdout.write(
      "a channel token is set but no conversation is bound, so nothing is listening. " +
        "Add a binding to .imbra-gateway/channel-bindings.json.\n",
    );
  }

  return { server, store };
}

async function readChannelBindings(root: string): Promise<ChannelBinding[]> {
  try {
    const raw = await readFileBytes(join(root, "channel-bindings.json"), "utf8");
    const parsed = JSON.parse(raw) as ChannelBinding[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export type { AgentConfig };
import { ConnectionError, ResourcePreviewError } from "@imbra/gateway-core";

process.env["UV_THREADPOOL_SIZE"] ??= "16";
