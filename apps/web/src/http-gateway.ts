import { readModelCatalog, type ModelCatalog } from "./model-catalog.js";
import { readRelationshipPage, readRelationshipReceipt, validateRelationship, type RelationshipSave } from "./item-relationships.js";
import { readResource, resourceSave, type ResourceSave } from "./resource-inventory.js";
import { readArtifactGroup, validateGroupFiles, type GroupUpload, type ArtifactGroup } from "./artifact-groups.js";
import { publicConnection, readConnectionCatalog, type ConnectionCatalog, type ConnectionSave, type PublicConnection, type ConnectionOperation, type ConnectionResult } from "./connections.js";
import { readResourcePreview, type ResourcePreview, type ResourcePreviewTarget } from "./resource-preview-data.js";
import { readSpreadsheet, readSpreadsheetSaved, type SpreadsheetDocument, type SpreadsheetEdit, type SpreadsheetSaved } from "./spreadsheet-data.js";
import {
  readSmartGisAnalysisReceipt,
  readSmartGisAcceptedConnection,
  readSmartGisStatus,
  readSmartGisVerificationRequestReceipt,
  type SmartGisAcceptedConnection,
  type SmartGisAnalysisInput,
  type SmartGisAnalysisReceipt,
  type SmartGisStatus,
  type SmartGisVerificationRequestReceipt,
} from "./smartgis.js";
import { readRunTurn, type RunTurn } from "./run-turn.js";
import { ClientGateway, GatewayError, type AddedFolder, type IndexedArtifact, type IndexFolderReport, type IndexJob, type IndexOptions, type RemovedFolder, type BeliefCurve, type ClaimSummary, type KnowledgeTopics, type SimilarClaims, type StoreLocation, type StoredPerson, type StoredResource, type StoredTask, type VoiceSamples, type HeardVoices } from "./gateway.js";
import { decodeClientSession, parseCanonicalJson } from "@imbra/client-contracts";
import type {
  ApprovalDecision,
  ArtifactUpload,
  CommandEnvelope,
  EventPage,
} from "@imbra/client-contracts";
import type {
  ApprovalReceipt,
  ArtifactChunkReceipt,
  CommandReceipt,
  KnowledgeClaim,
  WorkbenchDocument,
} from "./workbench-models.js";

/**
 * How long to wait for a folder to be read.
 *
 * Reading a folder is not a request that should be quick — it decodes every document and describes
 * every sampled frame of every video on a local vision model, which is minutes on a machine doing it
 * properly. Ten minutes is chosen to be longer than the work rather than a guess at it; the failure
 * this replaces was reporting an error at ten seconds while the daemon kept going and finished.
 */
const INDEXING_BUDGET_MS = 600_000;
/**
 * After the wait runs out, how long to keep following the job, and how often to ask.
 *
 * Ten minutes was chosen to be longer than the work, and a folder of scanned maps on a local vision
 * model is hours. The daemon keeps reading after the request times out and lists the job on
 * `v1/knowledge/jobs` with its finished report; nothing here asked, so a long index reported as an
 * error while it went on finishing. Following the job is the difference between "it timed out" and
 * the report the person was waiting for.
 */
const INDEX_FOLLOW_MS = 4 * 60 * 60_000;
const INDEX_POLL_MS = 5_000;
/** The first look at a queued job comes quickly: a file dropped into a conversation is often read in a second. */
const INDEX_FIRST_POLL_MS = 500;
const JOB_STATES = new Set(["queued", "reading", "waiting", "paused", "stopping", "done", "failed", "stopped"]);

/** A queue entry as the daemon sends it, or null for anything that is not one. */
function readIndexJob(value: unknown): IndexJob | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as IndexJob;
  return typeof row.jobId === "string" && typeof row.path === "string" && typeof row.state === "string" &&
    typeof row.startedAt === "string" ? row : null;
}

function completedIndexReport(value: unknown): IndexFolderReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The service did not return a completed indexing report.");
  const row = value as Record<string, unknown>;
  if (row["job"]) throw new Error("The service queued indexing instead of returning its completed report. It may still be running; do not add the files again.");
  const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === "string");
  const issues = (value: unknown) => Array.isArray(value) && value.every(item => item && typeof item === "object" && typeof item.path === "string" && typeof item.because === "string");
  if (typeof row["root"] !== "string" || typeof row["summary"] !== "string" || ["indexed", "passages", "unchanged"].some(key => !Number.isSafeInteger(row[key]) || Number(row[key]) < 0) ||
      !strings(row["awaitingVision"]) || (row["awaitingHearing"] !== undefined && !strings(row["awaitingHearing"])) || !issues(row["failed"]) || !issues(row["skipped"]))
    throw new Error("The service returned an incomplete indexing report. The file's reading status is not confirmed.");
  const inspected = row["inspected_sources"];
  if (inspected !== undefined && (!Array.isArray(inspected) || inspected.some(item => !item || typeof item !== "object" || item.path !== row["root"] || typeof item.format !== "string" || !item.format || !/^[a-f0-9]{64}$/.test(item.content_sha256) || !Number.isSafeInteger(item.size_bytes) || item.size_bytes < 1 || item.ready_for !== "analysis")))
    throw new Error("The service did not confirm this source's inspected identity and analysis readiness.");
  return row as unknown as IndexFolderReport;
}


/**
 * Whether a failed request is the daemon *answering* — a refusal about the input — or no answer.
 *
 * Nine methods here caught every error and returned it as a `{code}` reply, and each panel renders a
 * `{code}` reply as a finding about the science. So a daemon that was down came back as
 * "INCOHERENT · The Imbra gateway could not be reached" in the belief panel, and a slow re-run came
 * back as "DECLINED · The gateway did not answer … It may still be working" — a transport failure
 * printed as a verdict, with the title bar agreeing. And every panel's own `.catch`, written to
 * report exactly those failures, could never run.
 *
 * The comments over those methods said what was meant — "an incoherent set comes back as a 422 with
 * a reason" — and the catch did not check. Only a 4xx is the daemon refusing the input. A status of
 * 0 is a network failure or a timeout, a 5xx is the daemon breaking, and an invalid body on a 200 is
 * not an answer either; all of those are rethrown so the panel says a request failed, which is true.
 */
function refusalFrom(error: unknown): string | null {
  if (!(error instanceof GatewayError)) return null;
  if (error.status < 400 || error.status >= 500) return null;
  /*
   * Except a route the daemon does not have. It answers `404 not_found "no route for GET …"`, which is
   * the daemon saying it has no such feature — not a verdict about what was asked — and read as a
   * refusal it printed "INCOHERENT · no route for …" as a finding about the science.
   */
  if (isMissingRoute(error)) return null;
  return error.message;
}

/** Whether a 404 is the daemon's router saying it has no such route, rather than a missing thing. */
export function isMissingRoute(error: unknown): boolean {
  return error instanceof GatewayError && error.status === 404 && error.code === "not_found" &&
    /^no route for /i.test(error.message);
}

export class HttpGateway extends ClientGateway {
  private readonly baseURL: URL;
  readonly where: string;
  /** The daemon this client is bound to, as a stable string to scope browser storage by. */
  readonly workspace: string;
  private readonly accessToken: (() => Promise<string | null>) | undefined;
  private readonly timeoutMilliseconds: number;

  constructor({
    baseURL,
    accessToken,
    timeoutMilliseconds = 10_000,
    localText = false,
  }: {
    baseURL: string;
    accessToken?: () => Promise<string | null>;
    timeoutMilliseconds?: number;
    localText?: boolean;
  }) {
    super();
    this.baseURL = new URL(baseURL, window.location.href);
    // Host and port only: the path carries nothing a reader needs, and a bare address is what they
    // would type or check.
    this.where = this.baseURL.host;
    /*
     * Which daemon this client is talking to, for anything that must not be shared between them.
     *
     * The conversation archive is held in the browser, keyed by the page's own origin — so pointing
     * one page at a second workspace showed the *first* workspace's transcript. A fresh daemon with
     * two events in its log rendered a full conversation from somewhere else. Workspaces are this
     * app's privacy boundary; the transcript store ignored it.
     */
    this.workspace = this.baseURL.origin + this.baseURL.pathname.replace(/\/+$/, "") + (localText ? "#local-text" : "");
    this.accessToken = accessToken;
    this.timeoutMilliseconds = timeoutMilliseconds;
  }

  /**
   * Open the live event stream.
   *
   * `fetch` with a reader rather than `EventSource`, because `EventSource` cannot carry an
   * `Authorization` header and a paired device's stream needs one — and because it reconnects on its
   * own schedule, which would fight the bounded backoff `followEventStream` already implements.
   *
   * The paged route stays the authority for catching up and for recovering after a gap. This is only
   * the live edge, so a failure here costs promptness and nothing else.
   */
  async openEventStream(
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<{ chunks: AsyncIterable<Uint8Array>; close(): void }> {
    const url = new URL("v1/events/stream", this.baseURL);
    if (cursor) url.searchParams.set("cursor", cursor);
    const token = this.accessToken ? await this.accessToken() : null;
    const response = await fetch(url, {
      headers: {
        accept: "text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal,
    });
    if (!response.ok || !response.body) {
      let problem: Record<string, unknown> = {};
      try {
        const raw: unknown = await response.json();
        if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) problem = raw as Record<string, unknown>;
      } catch { /* A non-JSON failure still retains its HTTP status. */ }
      throw new GatewayError(typeof problem["message"] === "string" ? problem["message"] : `Event stream refused: ${response.status}`, {
        status: response.status, code: typeof problem["code"] === "string" ? problem["code"] : "event_stream_unavailable", details: problem,
      });
    }
    const reader = response.body.getReader();
    return {
      chunks: {
        async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) return;
              if (value) yield value;
            }
          } finally {
            // Released whichever way the loop ends — an abort, a close, or the server hanging up. A
            // reader left locked keeps the connection open and the next attempt cannot use the body.
            reader.releaseLock();
          }
        },
      },
      close: () => {
        void reader.cancel().catch(() => undefined);
      },
    };
  }

  async modelCatalog(): Promise<ModelCatalog> { return readModelCatalog(await this.request<unknown>("v1/model-catalog")); }
  async connections(): Promise<ConnectionCatalog> { return readConnectionCatalog(await this.request<unknown>("v1/connections")); }
  async saveConnection(id: string, value: ConnectionSave): Promise<PublicConnection> {
    const reply = await this.request<{ schema_version: string; connection: unknown }>(`v1/connections/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(value) });
    if (reply.schema_version !== "1.0.0") throw new Error("The gateway did not confirm this connection save.");
    const saved = publicConnection(reply.connection);
    if (saved.connection_id !== id || saved.revision <= value.expected_revision) throw new Error("The gateway did not confirm this connection save.");
    return saved;
  }
  async removeConnection(id: string, revision: number): Promise<void> {
    const reply = await this.request<{ schema_version: string; connection_id: string; removed: boolean }>(`v1/connections/${encodeURIComponent(id)}?expected_revision=${revision}`, { method: "DELETE" });
    if (reply.schema_version !== "1.0.0" || reply.connection_id !== id || reply.removed !== true) throw new Error("The gateway did not confirm removing this connection.");
  }
  async probeConnection(value: import("./connections.js").ConnectionProbe): Promise<import("./connections.js").ProbeResult> {
    const reply = await this.request<{ schema_version?: unknown; summary?: unknown; items?: unknown; truncated?: unknown }>("v1/connections/probe", { method: "POST", body: JSON.stringify(value) });
    if (reply.schema_version !== "1.0.0" || typeof reply.summary !== "string" || !Array.isArray(reply.items)) throw new Error("The gateway did not list this endpoint's models.");
    const items = reply.items.flatMap((item: unknown) => {
      const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return typeof row["id"] === "string" && row["id"] ? [{ id: row["id"], label: typeof row["label"] === "string" && row["label"] ? row["label"] : row["id"] }] : [];
    });
    return { summary: reply.summary, items, truncated: reply.truncated === true };
  }
  async webSearch(): Promise<unknown> { return this.request<unknown>("v1/web-search"); }
  async saveWebSearch(body: unknown): Promise<unknown> { return this.request<unknown>("v1/web-search", { method: "PUT", body: JSON.stringify(body) }); }
  async saveSearchEngine(id: string, body: unknown): Promise<unknown> {
    const reply = await this.request<{ schema_version?: unknown; connection?: { connection_id?: unknown } }>(`v1/connections/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
    if (reply.schema_version !== "1.0.0" || reply.connection?.connection_id !== id) throw new Error("The gateway did not confirm this search engine save.");
    return reply.connection;
  }
  async operateConnection(id: string, operation: ConnectionOperation, input: import("./connections.js").ConnectionQuery): Promise<ConnectionResult> {
    const reply = await this.request<ConnectionResult>(`v1/connections/${encodeURIComponent(id)}/${operation}`, { method: "POST", body: JSON.stringify(input) });
    if (reply.schema_version !== "1.0.0" || reply.connection_id !== id || reply.connection_revision !== input.expected_revision || reply.operation !== operation || reply.status !== "ok") throw new Error("The gateway did not confirm this connection operation.");
    if (input.embedding_connection_id !== undefined) {
      const e = reply.embedding;
      if (!e || e.connection_id !== input.embedding_connection_id || e.revision !== input.embedding_connection_revision || typeof e.model !== "string" || !Number.isSafeInteger(e.dimensions) || e.dimensions < 1 || e.dimensions > 65536) throw new Error("The service did not confirm the embedding model used for this query.");
    }
    if (reply.coverage !== undefined || reply.next_cursor !== undefined) {
      const c = reply.coverage;
      if (!c || c.scope !== "live_file_store" || typeof c.complete !== "boolean" ||
          [c.files_scanned, c.total_files, c.start_index, c.next_index, c.bytes_read].some(value => !Number.isSafeInteger(value) || value < 0) ||
          c.next_index < c.start_index || c.next_index > c.total_files || c.files_scanned !== c.next_index - c.start_index ||
          (reply.next_cursor !== null && (typeof reply.next_cursor !== "string" || !reply.next_cursor || reply.next_cursor.length > 16384)) ||
          c.complete !== (reply.next_cursor === null) || c.complete !== (c.next_index === c.total_files) || (!c.complete && (reply.truncated !== true || c.next_index === c.start_index)))
        throw new Error("The service did not confirm this search's coverage and continuation.");
    }
    return reply;
  }

  async resourcePreview(target: ResourcePreviewTarget, band?: number): Promise<ResourcePreview> {
    const key = typeof target === "string" ? "path" : "artifact_id";
    const value = typeof target === "string" ? target : target.artifactId;
    if (typeof value !== "string" || !value.trim()) throw new Error("Select a file or artifact to preview.");
    if (band !== undefined && (!Number.isSafeInteger(band) || band < 0)) throw new Error("Preview band must be a nonnegative whole number.");
    const query = new URLSearchParams({ [key]: value });
    if (band !== undefined) query.set("band", String(band));
    return readResourcePreview(await this.request<unknown>(`v1/resource-preview?${query}`));
  }

  /** Run SmartGIS behind the loopback daemon so its credential never enters browser storage. */
  async smartGisAnalyze(input: SmartGisAnalysisInput): Promise<SmartGisAnalysisReceipt> {
    if (!input.run_id || !input.request_id || !input.instruction.trim()) throw new Error("Choose a run and describe the GIS analysis.");
    return readSmartGisAnalysisReceipt(await this.request<unknown>("v1/smartgis/analyze", {
      method: "POST",
      body: JSON.stringify(input),
      timeoutMilliseconds: 120_000,
    }));
  }

  /** Read local credential readiness without claiming that the remote service accepted it. */
  async smartGisStatus(): Promise<SmartGisStatus> {
    return readSmartGisStatus(await this.request<unknown>("v1/smartgis/status"));
  }

  /** Prove the configured session using only read-only SmartGIS catalogue requests. */
  async smartGisCheckConnection(): Promise<SmartGisAcceptedConnection> {
    const status = await this.smartGisStatus();
    if (!status.credential_present) throw new Error("No supported Zero2x SmartGIS session credential is configured.");
    if (!status.identity_present) throw new Error("The SmartGIS session identity is missing.");
    await Promise.all([
      this.request<unknown>("v1/smartgis/services"),
      this.request<unknown>("v1/smartgis/models"),
    ]);
    return {
      ...status,
      authenticated: true,
      authentication_state: "accepted",
      checked_at: new Date().toISOString(),
    };
  }

  async smartGisRequestEmailCode(email: string): Promise<SmartGisVerificationRequestReceipt> {
    if (!email.trim()) throw new Error("Enter the email address for your Zero2x account.");
    return readSmartGisVerificationRequestReceipt(await this.request<unknown>("v1/smartgis/auth/email-code/request", {
      method: "POST",
      body: JSON.stringify({ email: email.trim() }),
    }));
  }

  async smartGisCompleteEmailLogin(email: string, code: string): Promise<SmartGisAcceptedConnection> {
    if (!email.trim() || !code.trim()) throw new Error("Enter the Zero2x account email and verification code.");
    return readSmartGisAcceptedConnection(await this.request<unknown>("v1/smartgis/auth/email-code/complete", {
      method: "POST",
      body: JSON.stringify({ email: email.trim(), code: code.trim() }),
      timeoutMilliseconds: 30_000,
    }));
  }

  artifactUrl(artifactId: string): string {
    return new URL(`v1/artifacts/${encodeURIComponent(artifactId)}`, this.baseURL).toString();
  }

  /**
   * Where a picture on this machine can be fetched from.
   *
   * A URL rather than the bytes, so the caller decides whether to fetch it at all. The desktop
   * window's content policy admits images from itself, `blob:` and `data:` and nothing else, so a
   * picture on disk reaches the screen by being fetched here and turned into a blob.
   */
  previewUrl(path: string): string {
    const url = new URL("v1/preview", this.baseURL);
    url.searchParams.set("path", path);
    return url.toString();
  }

  /** Where a recording on this machine can be played from. Streamed with ranges, so seeking works. */
  mediaUrl(path: string): string {
    const url = new URL("v1/preview/media", this.baseURL);
    url.searchParams.set("path", path);
    return url.toString();
  }

  async searchClaims(query: string, limit = 40): Promise<{ claims: KnowledgeClaim[]; searched: number }> {
    const url = new URL("v1/knowledge/search", this.baseURL);
    url.searchParams.set("q", query);
    url.searchParams.set("limit", String(limit));
    // Path-relative like every other request here, so the same base URL rules apply.
    return this.request<{ claims: KnowledgeClaim[]; searched: number }>(
      `${url.pathname.replace(/^\//, "")}${url.search}`,
    );
  }

  /**
   * The store, searched by meaning.
   *
   * Its own route rather than a mode on `searchClaims`, because the two fail differently: this one
   * needs a model installed and an index that fills over several calls, and the response says which
   * of those is the case. A caller that could not tell them apart would report "nothing like this in
   * the store" for a machine that simply has no embedding model.
   */
  async similarClaims(
    query: string,
    options: { limit?: number; modality?: string; from?: string; to?: string } = {},
  ): Promise<SimilarClaims> {
    const url = new URL("v1/knowledge/similar", this.baseURL);
    url.searchParams.set("q", query);
    url.searchParams.set("limit", String(options.limit ?? 20));
    if (options.modality !== undefined) url.searchParams.set("modality", options.modality);
    /*
     * The period the content is about, not when the store read it.
     *
     * Forwarded here because this is the third time a control in this app has been set on a
     * form and never read out of it — `route`, `model` and `persona` each went out missing for
     * months, and the failure is silent: the request succeeds and answers a different question.
     */
    if (options.from !== undefined) url.searchParams.set("from", options.from);
    if (options.to !== undefined) url.searchParams.set("to", options.to);
    return this.request<SimilarClaims>(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  async knowledgeTopics(options: { k?: number; members?: number } = {}): Promise<KnowledgeTopics> {
    const url = new URL("v1/knowledge/topics", this.baseURL);
    url.searchParams.set("k", String(options.k ?? 8));
    url.searchParams.set("members", String(options.members ?? 6));
    return this.request<KnowledgeTopics>(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  async knowledgeGraph(options: { limit?: number; cursor?: string | null } = {}): Promise<unknown> {
    const url = new URL("v1/knowledge/graph", this.baseURL);
    url.searchParams.set("limit", String(options.limit ?? 100));
    if (options.cursor) url.searchParams.set("cursor", options.cursor);
    return this.request<unknown>(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  /** `GET v1/knowledge/graph?ids=a,b`: those facts and the lines touching them, as one page. */
  async knowledgeGraphNodes(ids: readonly string[]): Promise<unknown> {
    const url = new URL("v1/knowledge/graph", this.baseURL);
    url.searchParams.set("ids", ids.join(","));
    return this.request<unknown>(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  /** `GET v1/runs/{id}/turn`: what a run was asked and what it answered, read-only. */
  async runTurn(runId: string): Promise<RunTurn> {
    return readRunTurn(await this.request<unknown>(`v1/runs/${encodeURIComponent(runId)}/turn`), runId);
  }

  async beliefCurve(query: string, from: string, to: string): Promise<BeliefCurve> {
    const url = new URL("v1/knowledge/belief", this.baseURL);
    url.searchParams.set("q", query);
    url.searchParams.set("from", from);
    url.searchParams.set("to", to);
    url.searchParams.set("steps", "40");
    return this.request<BeliefCurve>(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  /**
   * The case this daemon is working on.
   *
   * Fetched rather than assembled here, because only the daemon knows what is in scope. What comes
   * back for a case nobody has started is not empty — it is a record whose fields each say which kind
   * of absence they are, which is exactly what `readCaseState` is built to read.
   */
  async getCase(): Promise<unknown> {
    return this.request<unknown>("v1/case");
  }

  /**
   * Update belief across competing explanations, optionally averaging a prediction over them.
   *
   * An incoherent set comes back as a 422 with a reason, which the panel shows as a finding about the
   * argument rather than as a broken request.
   */
  async believe(body: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/hypotheses/belief", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "incoherent", message: refused };
    }
  }

  /**
   * Fit a model to observations.
   *
   * An ill-posed problem comes back as a 422 with its reason, which the panel shows as a finding
   * about the observations rather than as a failed request.
   */
  async fitModel(body: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/inversion/fit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "ill_posed", message: refused };
    }
  }

  /** Check standing rules against records. A bad rule comes back as a reason, not a thrown error. */
  async checkRules(body: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/rules/check", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "bad_rule", message: refused };
    }
  }

  /**
   * Check how a set of models is wired together.
   *
   * A refusal comes back as a reason rather than a throw, for the same purpose as the other two: a
   * system whose units do not connect is an answer about the wiring, and an exception would make the
   * panel look broken instead.
   */
  async checkCoupled(body: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/coupled/check", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "bad_coupling", message: refused };
    }
  }

  /**
   * The amplitude envelope of a recording on this machine.
   *
   * Loopback-guarded at the daemon, because it names a path on that machine's disk. What comes back
   * is a few hundred numbers derived from the samples, never the samples.
   */
  async audioEnvelope(path: string, options: { buckets: number }): Promise<unknown> {
    const url = new URL("v1/audio/envelope", this.baseURL);
    url.searchParams.set("path", path);
    url.searchParams.set("buckets", String(options.buckets));
    try {
      return await this.request<unknown>(`${url.pathname.replace(/^\//, "")}${url.search}`);
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "audio_unreadable", message: refused };
    }
  }

  /** What frequencies a stretch of a recording contains. */
  async audioSpectrum(path: string, options: { from: number; to: number }): Promise<unknown> {
    const url = new URL("v1/audio/spectrum", this.baseURL);
    url.searchParams.set("path", path);
    url.searchParams.set("from", String(options.from));
    url.searchParams.set("to", String(options.to));
    try {
      return await this.request<unknown>(`${url.pathname.replace(/^\//, "")}${url.search}`);
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "audio_unreadable", message: refused };
    }
  }

  /**
   * Follow a citation to the passage it names.
   *
   * Loopback-guarded at the daemon, because a locator names a path on that machine. Two failures are
   * kept apart in the reply rather than collapsed: a citation that cannot be followed *here* (the
   * file is elsewhere) and one that cannot be followed *at all* (a step in its chain lost position).
   */
  async resolveCitation(citation: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/citations/resolve", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ citation }),
      });
    } catch (error) {
      // The same rule as every method above. This one turned an unreachable daemon into "Needs: a
      // gateway that can follow it", which reads as a fact about the citation.
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { needs: "a citation this daemon can follow", because: refused };
    }
  }

  /**
   * What is near a place, in the coordinate system the caller names.
   *
   * `crs` is passed through rather than defaulted. The daemon refuses a mismatch with both systems
   * named, and that refusal arrives as a 200 with an empty list and a reason — it is an answer about
   * the coordinates, not a transport failure.
   */
  async spatialNear(query: { x: number; y: number; crs: string; radius: number | null; limit: number }): Promise<unknown> {
    const url = new URL("v1/spatial/near", this.baseURL);
    url.searchParams.set("x", String(query.x));
    url.searchParams.set("y", String(query.y));
    url.searchParams.set("crs", query.crs);
    url.searchParams.set("limit", String(query.limit));
    if (query.radius !== null) url.searchParams.set("radius", String(query.radius));
    return this.request(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  /**
   * Move a point between coordinate systems, recording what it went through.
   *
   * A datum change without its parameters is refused rather than warned about, and the refusal comes
   * back as a reason — by the time a warning is attached to a computed number it has been used.
   */
  async spatialReproject(query: {
    x: number; y: number; from: string; to: string;
    shift: { dx: number; dy: number; dz: number; accuracy: number; source: string } | null;
  }): Promise<unknown> {
    const url = new URL("v1/spatial/reproject", this.baseURL);
    url.searchParams.set("x", String(query.x));
    url.searchParams.set("y", String(query.y));
    url.searchParams.set("from", query.from);
    url.searchParams.set("to", query.to);
    if (query.shift !== null) {
      for (const [key, value] of Object.entries(query.shift)) url.searchParams.set(key, String(value));
    }
    try {
      return await this.request<unknown>(`${url.pathname.replace(/^\//, "")}${url.search}`);
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "no_route", message: refused };
    }
  }

  /** What holds up a surface at one point: measured, between known points, or beyond them entirely. */
  async supportAt(x: number, y: number, signal?: AbortSignal): Promise<unknown> {
    const url = new URL("v1/support/at", this.baseURL);
    url.searchParams.set("x", String(x));
    url.searchParams.set("y", String(y));
    return this.request(`${url.pathname.replace(/^\//, "")}${url.search}`, signal ? { signal } : {});
  }

  /** Fold one observation into a prior estimate, reporting the gain and whether they are consistent. */
  async assimilate(body: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/inversion/assimilate", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "cannot_assimilate", message: refused };
    }
  }

  /** Which observations fall inside a shape, tested against the boundary rather than its box. */
  async spatialInside(shape: { crs: string; ring: { x: number; y: number }[] | null; extent: number[] | null }): Promise<unknown> {
    return this.request<unknown>("v1/spatial/inside", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        crs: shape.crs,
        ...(shape.ring !== null ? { ring: shape.ring } : {}),
        ...(shape.extent !== null ? { extent: shape.extent } : {}),
      }),
    });
  }

  /** Which parts of a surface over this extent are held up by data. */
  async supportOver(grid: {
    west: number; south: number; east: number; north: number; width: number; height: number;
  }, signal?: AbortSignal): Promise<unknown> {
    const url = new URL("v1/support", this.baseURL);
    for (const [key, value] of Object.entries(grid)) url.searchParams.set(key, String(value));
    return this.request(`${url.pathname.replace(/^\//, "")}${url.search}`, signal ? { signal } : {});
  }

  /** What this workspace has read, by source, with the date that makes a gap stale. */
  async sources(): Promise<{ sources: unknown[]; because: string }> {
    return this.request<{ sources: unknown[]; because: string }>("v1/sources");
  }

  /**
   * The alternatives this workspace is holding open, each beside what is current now.
   *
   * `standing` is the part a client cannot work out for itself: a branch pins a knowledge snapshot,
   * and only the daemon knows which snapshot the workspace is on at the moment of the read. A list
   * kept here could show the alternatives and never say which of them had gone stale underneath.
   */
  async branches(): Promise<{ branches: unknown[]; because: string }> {
    return this.request<{ branches: unknown[]; because: string }>("v1/branches");
  }

  /**
   * The questions this investigation is pursuing, each with its standing.
   *
   * `standing` carries the flag a client cannot work out: whether the newest assessment was made
   * against evidence the workspace has since moved past. Only the daemon knows what it is on now.
   */
  async questions(): Promise<{ questions: unknown[]; because: string }> {
    return this.request<{ questions: unknown[]; because: string }>("v1/questions");
  }

  async askQuestion(input: { text: string; problemId: string | null }): Promise<{ question: unknown }> {
    return this.request<{ question: unknown }>("v1/questions", {
      method: "POST",
      body: JSON.stringify({ text: input.text, ...(input.problemId === null ? {} : { problem_id: input.problemId }) }),
    });
  }

  /** Appends. The daemon pins the snapshot; nothing here replaces what was believed before. */
  async assessQuestion(input: { questionId: string; assessment: string; supports: string[]; challenges: string[] }): Promise<{ question: unknown }> {
    return this.request<{ question: unknown }>("v1/questions", {
      method: "POST",
      body: JSON.stringify({
        question_id: input.questionId,
        assessment: input.assessment,
        ...(input.supports.length === 0 ? {} : { supports: input.supports }),
        ...(input.challenges.length === 0 ? {} : { challenges: input.challenges }),
      }),
    });
  }

  /**
   * Take an alternative.
   *
   * No snapshot is sent. The daemon pins it from its own live knowledge document, because a client
   * holding a stale case record would otherwise pin a revision the workspace had already moved past
   * and the branch would claim to have been read against evidence it never saw.
   */
  async takeBranch(input: { label: string; parentId: string | null; problemId: string | null; changes: string[] }): Promise<{ branch: unknown }> {
    return this.request<{ branch: unknown }>("v1/branches", {
      method: "POST",
      body: JSON.stringify({
        label: input.label,
        ...(input.parentId === null ? {} : { parent_id: input.parentId }),
        ...(input.problemId === null ? {} : { problem_id: input.problemId }),
        ...(input.changes.length === 0 ? {} : { changes: input.changes }),
      }),
    });
  }

  /** What an absence is entitled to mean, given what was actually looked at. */
  async absenceOf(what: string, where: string | null): Promise<{
    entitlement: { kind: string; sources: string[]; because: string };
  }> {
    const url = new URL("v1/sources/absence", this.baseURL);
    url.searchParams.set("what", what);
    if (where !== null) url.searchParams.set("where", where);
    return this.request(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  /** What each fitted capability was established on, and whether that establishment can be trusted. */
  async capabilityQualifications(): Promise<unknown> {
    return this.request<unknown>("v1/capabilities/qualifications");
  }

  /** Whether a capability's establishment reaches a named population. */
  async capabilityReaches(capabilityID: string, population: Record<string, string>): Promise<unknown> {
    return this.request<unknown>(`v1/capabilities/${encodeURIComponent(capabilityID)}/reaches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ population }),
    });
  }

  /** What recomputing these results would touch, before any of it is recomputed. */
  async recalculationScope(refs: readonly string[]): Promise<unknown> {
    return this.request<unknown>("v1/derivations/scope", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refs: [...refs] }),
    });
  }

  /** Everything this workspace records about how its results were made. */
  async derivations(): Promise<unknown> {
    return this.request<unknown>("v1/derivations");
  }

  /** The program as a tree and the run as jobs. */
  async taskOutline(): Promise<unknown> {
    return this.request<unknown>("v1/tasks");
  }

  /** Whether two results computed under a standard can be put beside each other. */
  async comparableResults(body: unknown): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/standards/comparable", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "bad_standard", message: refused };
    }
  }

  /**
   * Make a set of results again and say what came back.
   *
   * Bounded by the caller, and the daemon bounds it again at 200: an unbounded re-run held the
   * gateway for minutes and surfaced as "the gateway did not answer", which reads as a broken server
   * rather than as a request nobody should have made. A 413 comes back as a reason, not a throw.
   */
  async rerunDerivations(refs: string[]): Promise<unknown> {
    try {
      return await this.request<unknown>("v1/derivations/rerun", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refs }),
      });
    } catch (error) {
      const refused = refusalFrom(error);
      if (refused === null) throw error;
      return { code: "rerun_declined", message: refused };
    }
  }

  /**
   * A well log reduced to depth tracks.
   *
   * By path rather than by artifact, because a log is a file on this machine that was indexed, not
   * bytes the daemon stored. Loopback-only on the far side, like the picture preview beside it.
   */
  async wellLogTracks(path: string): Promise<unknown> {
    const url = new URL("v1/preview/welllog", this.baseURL);
    url.searchParams.set("path", path);
    url.searchParams.set("steps", "500");
    return this.request<unknown>(`${url.pathname.replace(/^\//, "")}${url.search}`);
  }

  /** A workbook the Library holds, as cells. By path, and loopback-only on the far side like the log above. */
  async spreadsheet(path: string): Promise<SpreadsheetDocument> {
    return readSpreadsheet(await this.request<unknown>(`v1/spreadsheet?${new URLSearchParams({ path })}`));
  }

  /** Overwrite a workbook with edited cells; refused by the daemon if the file changed since `expectedSha256`. */
  async saveSpreadsheet(input: { path: string; expectedSha256: string; edits: readonly SpreadsheetEdit[] }): Promise<SpreadsheetSaved> {
    return readSpreadsheetSaved(await this.request<unknown>("v1/spreadsheet/save", {
      method: "POST",
      body: JSON.stringify({ path: input.path, expected_sha256: input.expectedSha256, edits: input.edits }),
      timeoutMilliseconds: 60_000,
    }));
  }

  async summariseClaims(ids: readonly string[]): Promise<ClaimSummary> {
    return this.request<ClaimSummary>("v1/knowledge/summarize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [...ids] }),
    });
  }

  async workspaceLocation(): Promise<StoreLocation> {
    return this.request<StoreLocation>("v1/workspace");
  }

  async setWorkspaceRoot(root: string): Promise<StoreLocation> {
    return this.request<StoreLocation>("v1/workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root }),
    });
  }

  async relationshipItems(query: string) { return readRelationshipPage(await this.request<unknown>(`v1/items?limit=1000&q=${encodeURIComponent(query)}`)); }
  async addRelationship(from: string, input: RelationshipSave) { return readRelationshipReceipt(await this.request<unknown>(`v1/items/${encodeURIComponent(from)}/links`, {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(validateRelationship(from,input))})); }
  async retractRelationship(id: string) { if(!id)throw new Error("Choose a stored relationship.");return readRelationshipReceipt(await this.request<unknown>(`v1/links/${encodeURIComponent(id)}`,{method:"DELETE"})); }

  async resources(): Promise<{ resources: StoredResource[] }> {
    const result = await this.request<{ schema_version?: string; resources?: unknown[] }>("v1/resources");
    if (result.schema_version !== "1.0.0" || !Array.isArray(result.resources)) throw new Error("The workspace returned an unreadable resource inventory.");
    return { resources: result.resources.map(readResource) };
  }
  async saveResource(input: ResourceSave): Promise<StoredResource> {
    const value = resourceSave(input);
    const result = await this.request<{ schema_version?: string; resource?: unknown }>("v1/resources", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({resource_id:value.resourceId,label:value.label,kind:value.kind,state:value.state,capacity:value.capacity,unit:value.unit,device_id:value.deviceId,notes:value.notes,...(value.expectedUpdatedAt === undefined ? {} : {expected_updated_at:value.expectedUpdatedAt})})});
    if (result.schema_version !== "1.0.0") throw new Error("Unsupported resource inventory response.");
    const saved=readResource(result.resource);if(saved.resourceId!==value.resourceId)throw new Error("The resource save returned another resource identity.");return saved;
  }
  async removeResource(id: string, expectedUpdatedAt?: string): Promise<void> {
    if (!id || id.startsWith("device:")) throw new Error("Manage paired computers from device settings.");
    if (expectedUpdatedAt !== undefined && (!expectedUpdatedAt || !Number.isFinite(Date.parse(expectedUpdatedAt)))) throw new Error("Use the saved resource update time from the workspace.");
    const result=await this.request<{schema_version?:string;dropped?:string}>(`v1/resources/${encodeURIComponent(id)}${expectedUpdatedAt === undefined ? "" : `?expected_updated_at=${encodeURIComponent(expectedUpdatedAt)}`}`,{method:"DELETE"});
    if(result.schema_version!=="1.0.0"||result.dropped!==id)throw new Error("The workspace did not confirm this resource removal.");
  }

  async people(): Promise<{ people: StoredPerson[] }> {
    const result = await this.request<{ people: StoredPerson[] }>("v1/people");
    if (!Array.isArray(result.people) || result.people.some(person => person.revision !== undefined && (typeof person.revision !== "string" || !/^[a-f0-9]{64}$/.test(person.revision)))) throw new Error("The workspace returned an unreadable person revision.");
    return result;
  }

  async work(): Promise<{ tasks: StoredTask[]; projects: { projectId: string; title: string }[] }> {
    return this.request<{ tasks: StoredTask[]; projects: { projectId: string; title: string }[] }>("v1/work");
  }

  async addPerson(input: { personId?: string; expectedRevision?: string; displayName: string; aliases?: string[]; handles?: string[]; notes?: string }): Promise<StoredPerson> {
    if (!input.displayName.trim()) throw new Error("Enter a name for this person.");
    if(input.expectedRevision !== undefined && (!input.personId || !/^[a-f0-9]{64}$/.test(input.expectedRevision))) throw new Error("Use the saved person revision from the workspace.");
    const { person } = await this.request<{ person: StoredPerson }>("v1/people", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        display_name: input.displayName,
        ...(input.personId === undefined ? {} : { person_id: input.personId }),
        ...(input.expectedRevision === undefined ? {} : { expected_revision: input.expectedRevision }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.aliases === undefined ? {} : { aliases: input.aliases }),
        ...(input.handles === undefined ? {} : { handles: input.handles }),
      }),
    });
    if (!person || typeof person.personId !== "string" || !person.personId || typeof person.displayName !== "string" || (input.personId !== undefined && person.personId !== input.personId)) throw new Error("The gateway did not confirm this person save.");
    if (person.revision !== undefined && (typeof person.revision !== "string" || !/^[a-f0-9]{64}$/.test(person.revision))) throw new Error("The workspace returned an unreadable person revision.");
    return person;
  }

  async mergePeople(fromId: string, intoId: string): Promise<StoredPerson> {
    const { person } = await this.request<{ person: StoredPerson }>("v1/people", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ merge_from: fromId, merge_into: intoId }),
    });
    return person;
  }

  async forgetPerson(personId: string, expectedRevision?: string): Promise<unknown> {
    if (!personId || (expectedRevision !== undefined && !/^[a-f0-9]{64}$/.test(expectedRevision))) throw new Error("Use the saved person identity and revision from the workspace.");
    return this.request<unknown>(`v1/people/${encodeURIComponent(personId)}${expectedRevision === undefined ? "" : `?expected_revision=${encodeURIComponent(expectedRevision)}`}`, { method: "DELETE" });
  }

  async voiceSamples(personId: string): Promise<VoiceSamples> {
    const raw = await this.request<{
      voiceprint_id?: string; model?: string; enrolled_from?: number; verified?: boolean;
      samples: { index: number; audio_path: string; start_ms: number; end_ms: number }[]; because: string;
    }>(`v1/people/${encodeURIComponent(personId)}/voice-samples`);
    return {
      ...(raw.voiceprint_id === undefined ? {} : { voiceprintId: raw.voiceprint_id }),
      ...(raw.model === undefined ? {} : { model: raw.model }),
      ...(raw.enrolled_from === undefined ? {} : { enrolledFrom: raw.enrolled_from }),
      ...(raw.verified === undefined ? {} : { verified: raw.verified }),
      samples: (raw.samples ?? []).map((s) => ({ index: s.index, audioPath: s.audio_path, startMs: s.start_ms, endMs: s.end_ms })),
      because: raw.because,
    };
  }

  clipUrl(audioPath: string, startMs: number, endMs: number): string {
    const url = new URL("v1/capture/clip", this.baseURL);
    url.searchParams.set("audio_path", audioPath);
    url.searchParams.set("start_ms", String(Math.round(startMs)));
    url.searchParams.set("end_ms", String(Math.round(endMs)));
    return url.toString();
  }

  async verifyVoice(personId: string, isThem: boolean): Promise<{ verified: boolean; because: string }> {
    return this.request<{ verified: boolean; because: string }>(
      `v1/people/${encodeURIComponent(personId)}/verify-voice`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ is_them: isThem }) },
    );
  }

  async heardVoices(path: string): Promise<HeardVoices | null> {
    const raw = await this.request<{ recording: null | { path: string; voices: Array<{
      label: string; turns: number; speaking_ms: number; sample: { start_ms: number; end_ms: number };
      person: { person_id: string; display_name: string; by?: string } | null;
    }> } }>(`v1/voices/heard?path=${encodeURIComponent(path)}`);
    if (!raw.recording) return null;
    return {
      path: raw.recording.path,
      voices: raw.recording.voices.map((voice) => ({
        label: voice.label, turns: voice.turns, speakingMs: voice.speaking_ms,
        sample: { startMs: voice.sample.start_ms, endMs: voice.sample.end_ms },
        person: voice.person === null ? null : { personId: voice.person.person_id, displayName: voice.person.display_name,
          ...(voice.person.by === "person" || voice.person.by === "voice" ? { by: voice.person.by } : {}) },
      })),
    };
  }

  async nameVoice(personId: string, path: string, label: string): Promise<{ renaming: number }> {
    const said = await this.request<{ renaming?: number }>("v1/voices/name", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ person_id: personId, path, label }),
    });
    return { renaming: typeof said.renaming === "number" ? said.renaming : 0 };
  }

  async getResearchRun(runId: string): Promise<unknown> {
    return this.request<unknown>(`v1/research/runs/${encodeURIComponent(runId)}`);
  }

  /** How often a job that outlived its request is asked about. A test sets it low; nobody else should. */
  indexPollMilliseconds = INDEX_POLL_MS;

  /**
   * Read a folder through the daemon's queue, and answer with its report once it is read.
   *
   * The daemon is asked to queue it, not to hold the request open until it is read: with `wait: true`
   * it was read beside the queue, unpaced, unlisted and unstoppable, and after ten minutes this side
   * reported a timeout over a read that was still going. The job comes back at once and is followed
   * by its id. A daemon from before the queue answers with the finished report itself, and that is
   * still accepted.
   */
  async indexFolder(path: string, visionModel?: string, options: IndexOptions = {}): Promise<IndexFolderReport> {
    const started = new Date().toISOString();
    let reply: unknown;
    try {
      reply = await this.request<unknown>("v1/knowledge/folders", {
        method: "POST",
        body: JSON.stringify({ path, ...(visionModel ? { vision_model: visionModel } : {}), ...(options.pace ? { pace: options.pace } : {}), ...(options.reread ? { reread: true } : {}) }),
        // Answered at once by a daemon that queues. One from before the queue holds the connection
        // open while it reads the whole folder -- minutes of real work by design -- and on the
        // ten-second budget the rest of the routes use, a folder with one eight-second clip reported
        // failure while the daemon was still working.
        timeoutMilliseconds: INDEXING_BUDGET_MS,
      });
    } catch (error) {
      if (!(error instanceof GatewayError) || error.code !== "timeout") throw error;
      return completedIndexReport(await this.followIndexJobAt((job) => job.path === path, started, error));
    }
    if (!reply || typeof reply !== "object" || !("job" in reply)) return completedIndexReport(reply);
    const job = readIndexJob((reply as { job?: unknown }).job);
    if (!job) throw new Error("The service queued this read without saying which job it is, so it cannot be followed. It may still be running; do not add the files again.");
    options.onQueued?.(job);
    return completedIndexReport(await this.followIndexJob(job));
  }

  async stopIndexJob(jobId: string): Promise<void> {
    await this.request(`v1/knowledge/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
  }

  /** What is still to be read for meaning, as the last listing of the queue said. */
  private meaningLast: { pending: number; reading: boolean } | null = null;
  meaningProgress(): { pending: number; reading: boolean } | null {
    return this.meaningLast;
  }

  async listIndexJobs(): Promise<IndexJob[]> {
    const reply = await this.request<{ jobs?: unknown; meaning?: unknown }>("v1/knowledge/jobs");
    const meaning = reply?.meaning && typeof reply.meaning === "object" ? reply.meaning as { pending?: unknown; reading?: unknown } : null;
    this.meaningLast = meaning && typeof meaning.pending === "number" && Number.isFinite(meaning.pending)
      ? { pending: meaning.pending, reading: meaning.reading === true } : null;
    const rows = Array.isArray(reply?.jobs) ? reply.jobs : [];
    return rows.map(readIndexJob).filter((job): job is IndexJob => job !== null);
  }

  /**
   * One job, with its whole report.
   *
   * A daemon from before `GET v1/knowledge/jobs/{id}` is asked for its list instead, which carried
   * every report in full.
   */
  async getIndexJob(jobId: string): Promise<IndexJob | null> {
    try {
      const reply = await this.request<{ job?: unknown }>(`v1/knowledge/jobs/${encodeURIComponent(jobId)}`);
      return readIndexJob(reply?.job);
    } catch (error) {
      if (isMissingRoute(error)) return (await this.listIndexJobs()).find((job) => job.jobId === jobId) ?? null;
      if (error instanceof GatewayError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * Follow a queued job to its end, and return what it produced.
   *
   * Asked about often at first and then every few seconds, for up to four hours. A failed request along
   * the way is not the job failing -- the daemon may be restarting, and a restarted daemon picks the job
   * up again under the same id -- so only the daemon saying it has no such job ends the wait early.
   */
  private async followIndexJob(queued: IndexJob): Promise<unknown> {
    const deadline = Date.now() + INDEX_FOLLOW_MS;
    for (let asked = 0; Date.now() < deadline; asked += 1) {
      const pause = Math.min(this.indexPollMilliseconds, INDEX_FIRST_POLL_MS * 2 ** asked);
      await new Promise((resolve) => setTimeout(resolve, pause));
      let job: IndexJob | null;
      try {
        job = await this.getIndexJob(queued.jobId);
      } catch {
        continue;
      }
      if (!job) {
        throw new GatewayError(
          "Reading did not finish: the daemon no longer holds the job. Nothing further of it will be read; add the folder again.",
          { code: "index_lost", details: { jobId: queued.jobId } },
        );
      }
      if (job.state === "done" && job.report) return job.report;
      if (job.state === "stopped") {
        throw new GatewayError(`Reading ${job.path} was stopped before it finished. What was already read is kept.`, { code: "index_stopped", details: job });
      }
      if (job.state === "failed") {
        throw new GatewayError(job.error ?? `Reading ${job.path} failed before it finished.`, { code: "index_failed", details: job });
      }
    }
    throw new GatewayError(
      `${queued.path} is still being read after four hours. It carries on in the background, where its progress is listed.`,
      { code: "index_still_running", details: { jobId: queued.jobId } },
    );
  }

  /** The folders the daemon keeps in step, or null when it has no such list. */
  async listAddedFolders(): Promise<AddedFolder[] | null> {
    let reply: { folders?: unknown };
    try {
      reply = await this.request<{ folders?: unknown }>("v1/knowledge/folders");
    } catch (error) {
      if (isMissingRoute(error)) return null;
      throw error;
    }
    const rows = Array.isArray(reply?.folders) ? reply.folders : [];
    return rows.flatMap((value): AddedFolder[] => {
      const row = value as Record<string, unknown> | null;
      if (!row || typeof row["path"] !== "string") return [];
      const kind = row["kind"] === "file" || row["kind"] === "missing" ? row["kind"] : "folder";
      const held = row["job"] as { jobId?: unknown; state?: unknown } | null | undefined;
      const reading = held && typeof held.jobId === "string" && typeof held.state === "string" && JOB_STATES.has(held.state)
        ? { jobId: held.jobId, state: held.state as IndexJob["state"] } : null;
      return [{
        path: row["path"],
        addedAt: typeof row["added_at"] === "string" ? row["added_at"] : "",
        kind,
        lastReadAt: typeof row["last_read_at"] === "string" ? row["last_read_at"] : null,
        due: row["due"] === true,
        job: reading,
        ...(unreadOf(row["sync"]) ? { unread: unreadOf(row["sync"])! } : {}),
        ...(unreadableOf(row["sync"]) ? { unreadable: unreadableOf(row["sync"])! } : {}),
        ...(row["sync"] && typeof row["sync"] === "object" && "held" in row["sync"] ? { held: true as const } : {}),
      }];
    });
  }

  async removeAddedFolder(path: string): Promise<RemovedFolder> {
    const reply = await this.request<{ forgot?: unknown; passages_kept?: unknown; because?: unknown }>(
      `v1/knowledge/folders?path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    );
    return {
      forgot: Array.isArray(reply?.forgot) ? reply.forgot.filter((each): each is string => typeof each === "string") : [],
      passagesKept: typeof reply?.passages_kept === "number" ? reply.passages_kept : 0,
      because: typeof reply?.because === "string" ? reply.because : "",
    };
  }

  /**
   * Follow a job the request could not wait for, and return what it produced.
   *
   * For a daemon that held the request open and ran out of time, so no job id came back. Only a job
   * started for this request counts — one begun since the request was sent, at this path — so a stale
   * entry for the same folder cannot answer for a run that never got queued. No such job means nothing
   * is reading it, and the timeout stands as the honest answer.
   */
  private async followIndexJobAt(match: (job: IndexJob) => boolean, since: string, timedOut: GatewayError): Promise<unknown> {
    const deadline = Date.now() + INDEX_FOLLOW_MS;
    let seen = false;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, this.indexPollMilliseconds));
      const jobs = await this.listIndexJobs().catch(() => null);
      if (jobs === null) continue;
      const job = jobs.filter((row) => match(row) && row.startedAt >= since).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      /*
       * A job that was listed and is listed no more: the daemon restarted, and the index went with
       * it. Said as that, not as a timeout — a folder added during a restart was reported as "timed
       * out" while the store held nothing of it, and nothing said to add it again. A job that was
       * never listed at all is the timeout it always was.
       */
      if (!job) {
        if (!seen) throw timedOut;
        throw new GatewayError(
          "Indexing did not finish: the daemon no longer lists the job, which happens when it restarts. Nothing of it was kept; add the folder again.",
          { code: "index_lost", details: { since } },
        );
      }
      seen = true;
      if (job.state === "done") {
        // A listing carries only a summary of each report now; the whole one is asked for by id.
        const full = await this.getIndexJob(job.jobId).catch(() => null);
        const report = full?.report ?? job.report;
        if (report) return report;
      }
      if (job.state === "failed" || job.state === "stopped") {
        throw new GatewayError(job.error ?? `Indexing ${job.path} ${job.state} before it finished.`, { code: "index_failed", details: job });
      }
    }
    throw timedOut;
  }

  /**
   * The pathless twin of `indexFolder`, on the same budget.
   *
   * It runs the very same reader over the very same kind of file — decoding a document, describing a
   * picture on a local vision model — so it takes minutes for the same reasons, and the ten-second
   * budget the ordinary routes use would report failure while the daemon was still looking at the
   * image somebody dropped.
   */
  async stageArtifactGroup(files: readonly GroupUpload[]): Promise<ArtifactGroup> {
    const input = validateGroupFiles(files);
    const reply = await this.request<unknown>("v1/artifacts/stage-group", { method: "POST", body: JSON.stringify({ files: input }), timeoutMilliseconds: 60_000 });
    return readArtifactGroup(reply, input);
  }

  async indexArtifact(
    artifactId: string,
    filename: string,
    visionModel?: string,
  ): Promise<IndexedArtifact> {
    const started = new Date().toISOString();
    let result: unknown;
    try {
      result = await this.request<unknown>("v1/knowledge/artifacts", {
        method: "POST",
        body: JSON.stringify({
          artifact_id: artifactId,
          filename,
          ...(visionModel ? { vision_model: visionModel } : {}),
        }),
        timeoutMilliseconds: INDEXING_BUDGET_MS,
      });
    } catch (error) {
      if (!(error instanceof GatewayError) || error.code !== "timeout") throw error;
      // An uploaded file is staged under a content-addressed folder and read from there, so the job
      // is known by the name it was given rather than by a path this side chose.
      const followed = await this.followIndexJobAt((job) => job.path.endsWith(`/${filename}`), started, error);
      result = followed && typeof followed === "object" && !Array.isArray(followed)
        ? { ...(followed as Record<string, unknown>), path: (followed as Record<string, unknown>)["root"] } : followed;
    }
    const report = completedIndexReport(result), path = (result as Record<string, unknown>)["path"];
    if (typeof path !== "string" || !path.startsWith("/")) throw new Error("The service did not confirm where this uploaded file was read.");
    return { ...report, path };
  }

  async codeProjects(): Promise<unknown> { return this.request("v1/code-projects"); }
  async createCodeProject(title: string): Promise<unknown> {
    // Creation is not idempotent. Never automatically retry this request.
    return this.request("v1/code-projects", { method: "POST", body: JSON.stringify({ title }) });
  }
  async codeProject(id: string): Promise<unknown> { return this.request(`v1/code-projects/${encodeURIComponent(id)}`); }
  async inspectGitHubProject(repository: string): Promise<unknown> {
    return this.request("v1/code-projects/github/inspect", { method: "POST", body: JSON.stringify({ repository }), timeoutMilliseconds: 45000 });
  }
  async importGitHubProject(repository: string, expectedCommit: string): Promise<unknown> {
    // Non-idempotent: a lost response must be reconciled through the project list, never retried here.
    return this.request("v1/code-projects/github/import", { method: "POST", body: JSON.stringify({ repository, expected_commit: expectedCommit }), timeoutMilliseconds: 120000 });
  }
  async codeProjectGitHub(id: string): Promise<unknown> {
    return this.request(`v1/code-projects/${encodeURIComponent(id)}/github`, { timeoutMilliseconds: 45000 });
  }

  async githubPublications(id: string): Promise<unknown> {
    return this.request(`v1/code-projects/${encodeURIComponent(id)}/github/publications`);
  }
  async prepareGitHubPublication(id: string, input: { branch: string; title: string; body: string }): Promise<unknown> {
    return this.request(`v1/code-projects/${encodeURIComponent(id)}/github/prepare`, { method: "POST", body: JSON.stringify(input), timeoutMilliseconds: 90000 });
  }
  async publishGitHubPublication(id: string, reviewId: string): Promise<unknown> {
    // Explicit action only. A lost response keeps the same review_id for host reconciliation.
    return this.request(`v1/code-projects/${encodeURIComponent(id)}/github/publish`, { method: "POST", body: JSON.stringify({ review_id: reviewId }), timeoutMilliseconds: 180000 });
  }

  async request<T>(
    path: string,
    options: RequestInit & { timeoutMilliseconds?: number } = {},
  ): Promise<T> {
    const { timeoutMilliseconds = this.timeoutMilliseconds, ...init } = options;
    const url = new URL(path.replace(/^\//, ""), this.baseURL);
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const token = await this.accessToken?.();
    if (token) headers.set("Authorization", `Bearer ${token}`);

    const timeout = AbortSignal.timeout(timeoutMilliseconds);
    const combined = new AbortController();
    const cancel = (): void => combined.abort(init.signal?.reason);
    const expire = (): void => combined.abort(timeout.reason);
    init.signal?.addEventListener("abort", cancel, { once: true });
    timeout.addEventListener("abort", expire, { once: true });
    if (init.signal?.aborted) cancel();
    let response: Response;
    let responseText: string;
    try {
      response = await fetch(url, {
        ...init,
        headers,
        credentials: "omit",
        redirect: "error",
        signal: combined.signal,
      });
      responseText = await response.text();
    } catch (error) {
      // A request that ran out of time is not a gateway that cannot be reached, and saying so put the
      // app into a disconnected state — the caller matches on that wording — while the daemon was
      // answering everything else normally. The two need different words because they need different
      // reactions: one means check the connection, the other means it is still going.
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      const cancelled = init.signal?.aborted === true && !timedOut;
      throw new GatewayError(
        cancelled ? "The request was cancelled. The server may finish work already started." : timedOut
          ? `The gateway did not answer within ${Math.round(timeoutMilliseconds / 1000)} seconds. It may still be working.`
          : "The Imbra gateway could not be reached.",
        { code: cancelled ? "request_cancelled" : timedOut ? "timeout" : "network_error", details: String(error) },
      );
    } finally {
      init.signal?.removeEventListener("abort", cancel);
      timeout.removeEventListener("abort", expire);
    }
    let document: any = null;
    try {
      document = parseCanonicalJson(responseText, "gateway response");
    } catch (error) {
      if (response.ok) {
        throw new GatewayError(
          "Gateway returned invalid canonical JSON.",
          {
            status: response.status,
            code: "invalid_gateway_json",
            details: String(error),
          },
        );
      }
    }
    if (!response.ok) {
      throw new GatewayError(document?.message ?? `Gateway returned ${response.status}.`, {
        status: response.status,
        code: document?.code ?? "http_error",
        details: document,
      });
    }
    return document as T;
  }

  /**
   * The workbench, with its session held to the pinned schema rather than cast to it.
   *
   * `system-spec.md` says live output is held to the pinned schemas "through the client's **own
   * decoders** — `decodeClientSession`, `decodeEventPage`, `decodeArtifactRef`", and that "a fixture
   * check passes whenever the shape happens to match; this asks whether everything emitted is a legal
   * v1 document." Two of the three were wired. This one was not, and the document it validates is the
   * one carrying `authority`: the principals, the readable and writable scopes, and the effects this
   * client is allowed to ask for.
   *
   * Decoded for its verdict, not for its value. The rest of the document has no decoder and is used as
   * it arrives, exactly as before — so this adds a check without changing what anything reads.
   */
  async getWorkbench(): Promise<WorkbenchDocument> {
    const document = await this.request<WorkbenchDocument>("v1/workbench");
    /*
     * A daemon speaking a shape this client cannot validate is worth saying out loud, and is not worth
     * blanking the workbench over. The panels render from the document either way; what changes is
     * that the violation is reported instead of passing silently, which is the whole point of asking.
     */
    try {
      decodeClientSession((document as { session?: unknown }).session);
      // Cleared on a good one, or a daemon that has since been fixed stays complained about forever.
      this.sessionComplaint = null;
    } catch (error) {
      this.sessionComplaint = error instanceof Error ? error.message : String(error);
    }
    return document;
  }


  submitProblem(command: CommandEnvelope): Promise<CommandReceipt> {
    return this.request<CommandReceipt>("v1/commands", {
      method: "POST",
      body: JSON.stringify(command),
    });
  }

  submitCommand(command: CommandEnvelope): Promise<CommandReceipt> {
    return this.request<CommandReceipt>("v1/commands", {
      method: "POST",
      body: JSON.stringify(command),
    });
  }

  decideApproval(decision: ApprovalDecision): Promise<ApprovalReceipt> {
    return this.request<ApprovalReceipt>(
      `v1/approvals/${encodeURIComponent(decision.approval_id)}/decisions`,
      { method: "POST", body: JSON.stringify(decision) },
    );
  }

  replayEvents(cursor: string | null, pageSize?: number): Promise<EventPage> {
    const query = new URLSearchParams();
    if (cursor) query.set("cursor", cursor);
    if (pageSize !== undefined) query.set("pageSize", String(pageSize));
    return this.request<EventPage>(`v1/events${query.size ? `?${query}` : ""}`);
  }

  getArtifact(artifactId: string): Promise<unknown> {
    return this.request<unknown>(`v1/artifacts/${encodeURIComponent(artifactId)}`);
  }

  uploadArtifactChunk(
    upload: ArtifactUpload,
    content: Uint8Array,
  ): Promise<ArtifactChunkReceipt> {
    if (content.byteLength !== upload.length) {
      throw new GatewayError("Artifact chunk length does not match its envelope.", {
        status: 400,
        code: "invalid_artifact_chunk",
      });
    }
    return this.request<ArtifactChunkReceipt>(
      `v1/artifacts/${encodeURIComponent(upload.artifact.artifact_id)}/uploads/` +
        `${encodeURIComponent(upload.upload_id)}?offset=${upload.offset}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Idempotency-Key": upload.idempotency_key,
          "X-Chunk-SHA256": upload.chunk_sha256,
          "X-Total-Length": String(upload.total_length),
        },
        body: content.buffer.slice(
          content.byteOffset,
          content.byteOffset + content.byteLength,
        ) as ArrayBuffer,
      },
    );
  }
}

/** The files a folder's last read could not read, from the daemon's record of it, or null when none. */
function unreadOf(sync: unknown): NonNullable<AddedFolder["unread"]> | null {
  const retry = (sync as { retry?: unknown } | null | undefined)?.retry as Record<string, unknown> | undefined;
  if (!retry || !Array.isArray(retry["paths"])) return null;
  const because = (retry["because"] ?? {}) as Record<string, unknown>;
  const files = retry["paths"].filter((path): path is string => typeof path === "string")
    .map((path) => ({ path, because: typeof because[path] === "string" ? because[path] as string : "" }));
  const more = typeof retry["more"] === "number" ? retry["more"] : 0;
  if (files.length === 0 && more === 0) return null;
  return {
    files, more,
    attempts: typeof retry["attempts"] === "number" ? retry["attempts"] : 1,
    nextAt: retry["needsAttention"] === true || typeof retry["nextAt"] !== "string" ? null : retry["nextAt"],
  };
}

/** The files a folder holds that cannot be read as they are, from the daemon's record, or null when none. */
function unreadableOf(sync: unknown): NonNullable<AddedFolder["unreadable"]> | null {
  const kept = (sync as { unreadable?: unknown } | null | undefined)?.unreadable as Record<string, unknown> | undefined;
  if (!kept || !Array.isArray(kept["paths"])) return null;
  const because = (kept["because"] ?? {}) as Record<string, unknown>;
  const files = kept["paths"].filter((path): path is string => typeof path === "string")
    .map((path) => ({ path, because: typeof because[path] === "string" ? because[path] as string : "" }));
  const more = typeof kept["more"] === "number" ? kept["more"] : 0;
  return files.length === 0 && more === 0 ? null : { files, more };
}
