import { createDatasetConnectionTransport, type DatasetConnectionTransport } from "./project-dataset-connections.js";
import { decodeWorkspace, parseCanonicalJson, type HumanTaskRequest, type LibraryFileRequest, type ProjectCreate, type ProjectPlanDocument, type ProjectProgramRequest, type WorkspaceTypes } from "@imbra/client-contracts";
import { decodeProjectDataset, type DatasetTypes } from "@imbra/client-contracts";
import { createProjectDatasetTransport } from "./project-dataset-gateway.js";
import { createProjectDatasetExchangeTransport, type ProjectDatasetExchangeTransport } from "./project-dataset-exchange.js";
import type { ProjectDatasetTransport } from "./project-datasets.js";

export interface WorkspaceGateway extends ProjectDatasetTransport, ProjectDatasetExchangeTransport, DatasetConnectionTransport {}

export class WorkspaceGatewayError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}

const envelope = (values: Record<string, unknown>) => ({ schema_version: "1.0.0", ...values, extensions: {} });

/** Separate versioned service boundary; no local draft is treated as an execution receipt. */
export class WorkspaceGateway {
  readonly baseURL: URL;
  constructor(baseURL: string, private readonly token: () => string | null,
    private readonly transport: typeof fetch = (...args) => fetch(...args), private readonly timeoutMs = 10_000) {
    this.baseURL = new URL(baseURL);
    if (this.baseURL.username || this.baseURL.password || this.baseURL.search || this.baseURL.hash
      || !["http:", "https:"].includes(this.baseURL.protocol)) throw new Error("Use a workspace URL without credentials or query parameters.");
    if (this.baseURL.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(this.baseURL.hostname)) {
      throw new Error("Remote workspaces require HTTPS.");
    }
    if (!this.baseURL.pathname.endsWith("/")) this.baseURL.pathname += "/";
    const decodeDataset = <T>(value: unknown, definition: string): T => decodeProjectDataset(value, definition as keyof DatasetTypes) as T;
    Object.assign(this, createProjectDatasetTransport(this, decodeDataset), createProjectDatasetExchangeTransport(this, decodeDataset), createDatasetConnectionTransport(this, decodeDataset));
  }

  private async request<K extends keyof WorkspaceTypes>(path: string, definition: K, body?: unknown, signal?: AbortSignal): Promise<WorkspaceTypes[K]> {
    return this.serviceRequest(path, value => decodeWorkspace(value, definition), body, signal);
  }

  /** A pinned service decoder shares this connection without exposing its credential. */
  async serviceRequest<T>(path: string, decode: (value: unknown) => T, body?: unknown, signal?: AbortSignal, timeoutMs = this.timeoutMs): Promise<T> {
    let decodedPath = path.split("?")[0]!;
    try { for (let i = 0; i < 3; i++) decodedPath = decodeURIComponent(decodedPath); }
    catch { throw new Error("Use a valid workspace service path."); }
    const destination = new URL(path, this.baseURL);
    if (!path.startsWith("v1/") || path.includes(String.fromCharCode(92)) || path.includes("#")
      || decodedPath.split(String.fromCharCode(92)).join("/").split("/").some(segment => segment === "." || segment === "..")
      || destination.origin !== this.baseURL.origin || !destination.pathname.startsWith(`${this.baseURL.pathname}v1/`)) {
      throw new Error("Workspace requests must stay inside the connected service.");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) throw new Error("Invalid workspace request deadline.");
    if (signal?.aborted) throw new DOMException("The request was paused.", "AbortError");
    const token = this.token();
    if (!token) throw new WorkspaceGatewayError("Connect with a workspace access token.", 401, "authentication_required");
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const serialized = body === undefined ? undefined : JSON.stringify(body);
      if (serialized !== undefined && new TextEncoder().encode(serialized).byteLength > 8 * 1024 * 1024) throw new Error("The workspace request exceeds the supported page size.");
      const response = await this.transport(destination, {
        method: body === undefined ? "GET" : "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { accept: "application/json", authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(serialized === undefined ? {} : { body: serialized }), signal: controller.signal,
      });
      if (!response.body) throw new Error("The workspace returned an empty response.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let text = "", bytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 8 * 1024 * 1024) throw new Error("The workspace response exceeds the supported page size.");
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      /*
       * The status first, then the body.
       *
       * The body was parsed before `response.ok` was looked at, so an HTML error page — a 404 from a
       * static file server, a 502 from a proxy — threw a parser error, and the Projects view showed
       * "document is not valid JSON: SyntaxError: Unexpected token '<'" with no status at all. A failed
       * request's body is only a better message when it happens to be JSON.
       */
      if (!response.ok) {
        let error: { message?: unknown; code?: unknown } | undefined;
        try {
          error = (parseCanonicalJson(text) as { error?: { message?: unknown; code?: unknown } })?.error;
        } catch {
          error = undefined;
        }
        throw new WorkspaceGatewayError(typeof error?.message === "string" ? error.message : `Workspace request failed (${response.status}).`, response.status, typeof error?.code === "string" ? error.code : "request_failed");
      }
      return decode(parseCanonicalJson(text));
    } catch (error) {
      if (signal?.aborted) throw new DOMException("The request was paused.", "AbortError");
      if (controller.signal.aborted) throw new Error("The workspace did not respond in time. Retry to check the saved state.");
      throw error;
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  }

  private path(project: string, action = ""): string { return `v1/projects/${encodeURIComponent(project)}${action ? `/${action}` : ""}`; }
  policy() { return this.request("v1/workspace", "workspace_policy"); }
  projects(after: string | null = null) { return this.request(`v1/projects?limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`, "project_list"); }
  create(value: ProjectCreate) { return this.request("v1/projects", "project_detail", decodeWorkspace(value, "project_create")); }
  project(id: string) { return this.request(this.path(id), "project_detail"); }
  tasks(id: string, after = 0) { return this.request(`${this.path(id, "tasks")}?limit=50&after=${after}`, "task_page"); }
  changes(id: string, after = 0) { return this.request(`${this.path(id, "changes")}?limit=50&after=${after}`, "change_page"); }
  cancel(id: string, revision: number, reason: string) { return this.request(this.path(id, "cancel"), "revision_result", envelope({ expected_revision: revision, reason })); }
  reviseLimit(id: string, revision: number, resource: string, ceiling: number) { return this.request(this.path(id, "limits"), "revision_result", envelope({ expected_revision: revision, resource, ceiling })); }
  pulse(id: string, after = 0) { return this.request(this.path(id, "pulse"), "pulse_result", envelope({ after, limit: 100 })); }
  dispatch(id: string) { return this.request(this.path(id, "dispatch"), "dispatch_result", envelope({ limit: 64 })); }
  plan(id: string) { return this.request(this.path(id, "plan"), "plan_snapshot"); }
  planHistory(id: string, after = 0) { return this.request(`${this.path(id, "plan-history")}?limit=50&after=${after}`, "change_page"); }
  savePlan(id: string, revision: number, request: string, plan: ProjectPlanDocument) {
    return this.request(this.path(id, "plan"), "plan_snapshot", envelope({ expected_revision: revision, request, plan: decodeWorkspace(plan, "plan_document") }));
  }
  programBindings(id: string, revision: number) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Choose a saved plan revision.");
    return this.request(`${this.path(id, "programs")}?revision=${revision}`, "program_result");
  }
  admitPrograms(id: string, request: ProjectProgramRequest) {
    return this.request(this.path(id, "programs"), "program_result", decodeWorkspace(request, "program_request"));
  }
  result(id: string, task: string) {
    return this.request(this.path(id, "result"), "task_result", decodeWorkspace(envelope({ task }), "result_request"));
  }
  resultPreview(id: string, task: string, role: "output" | "evidence", index = 0) {
    return this.request(this.path(id, "result-preview"), "result_preview", decodeWorkspace(envelope({ task, role, index }), "result_preview_request"));
  }
  humanTasks(id: string, revision: number, after = 0) {
    if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(after) || after < 0) throw new Error("Choose a saved plan and valid task page.");
    return this.request(`${this.path(id, "human-tasks")}?revision=${revision}&after=${after}&limit=50`, "human_task_page");
  }
  completeHumanTask(id: string, request: HumanTaskRequest) {
    return this.request(this.path(id, "human-tasks"), "human_completion", decodeWorkspace(request, "human_completion_request"));
  }

  libraryPolicy() { return this.request("v1/library/policy", "library_policy"); }
  libraryBatches(after: string | null = null) {
    return this.request(`v1/library/batches?limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`, "library_batch_page");
  }
  libraryBeginBatch(request: string, title: string) {
    return this.request("v1/library/batches", "library_batch_result", decodeWorkspace(envelope({ request, title }), "library_batch_request"));
  }
  libraryBeginFile(batch: string, request: LibraryFileRequest, signal?: AbortSignal) {
    return this.request(`v1/library/batches/${encodeURIComponent(batch)}/files`, "library_upload_result", decodeWorkspace(request, "library_file_request"), signal);
  }
  libraryFiles(batch: string, after = 0) {
    return this.request(`v1/library/batches/${encodeURIComponent(batch)}?after=${after}&limit=50`, "library_file_page");
  }
  libraryCloseBatch(batch: string) {
    return this.request(`v1/library/batches/${encodeURIComponent(batch)}/close`, "library_batch_result", envelope({}));
  }
  libraryUpload(upload: string, signal?: AbortSignal) {
    return this.request(`v1/library/uploads/${encodeURIComponent(upload)}`, "library_upload_result", undefined, signal);
  }
  libraryUploadChunks(upload: string, after = 0, signal?: AbortSignal) {
    return this.request(`v1/library/uploads/${encodeURIComponent(upload)}/chunks?after=${after}&limit=100`, "library_upload_chunks", undefined, signal);
  }
  libraryAppend(upload: string, offset: number, sha256: string, content: string, signal?: AbortSignal) {
    return this.request(`v1/library/uploads/${encodeURIComponent(upload)}/chunks`, "library_upload_result", decodeWorkspace(envelope({ offset, sha256, content }), "library_chunk_request"), signal);
  }
  librarySeal(upload: string, request = "initial", signal?: AbortSignal) {
    return this.request(`v1/library/uploads/${encodeURIComponent(upload)}/seal`, "library_job_result", decodeWorkspace(envelope({ request }), "library_queue_request"), signal);
  }
  libraryReindex(upload: string, request: string) {
    return this.request(`v1/library/uploads/${encodeURIComponent(upload)}/reindex`, "library_job_result", decodeWorkspace(envelope({ request }), "library_queue_request"));
  }
  libraryCancelUpload(upload: string) {
    return this.request(`v1/library/uploads/${encodeURIComponent(upload)}/cancel`, "library_upload_result", envelope({}));
  }
  libraryJobs(after = 0, upload?: string) {
    return this.request(`v1/library/jobs?after=${after}&limit=50&order=desc${upload ? `&upload=${encodeURIComponent(upload)}` : ""}`, "library_job_page");
  }
  libraryJob(job: string) {
    return this.request("v1/library/jobs/read", "library_job_result", decodeWorkspace(envelope({ job }), "library_job_request"));
  }
  libraryCancelJob(job: string) {
    return this.request("v1/library/jobs/cancel", "library_job_result", decodeWorkspace(envelope({ job }), "library_job_request"));
  }
  libraryItems(query = "", after = 0, signal?: AbortSignal) {
    return this.request(`v1/library/items?after=${after}&limit=50&order=desc&query=${encodeURIComponent(query)}`, "library_item_page", undefined, signal);
  }
  libraryItem(work: string) {
    return this.request("v1/library/items/read", "library_item", decodeWorkspace(envelope({ work }), "library_item_request"));
  }
  libraryParts(work: string, after = 0) {
    return this.request("v1/library/items/parts", "library_part_page", decodeWorkspace(envelope({ work, after, limit: 50 }), "library_part_request"));
  }
  libraryCandidates(work: string, after = 0) {
    return this.request("v1/library/items/candidates", "library_candidate_page", decodeWorkspace(envelope({ work, after, limit: 50 }), "library_part_request"));
  }
  libraryPreview(work: string, ordinal: number) {
    return this.request("v1/library/items/preview", "library_preview", decodeWorkspace(envelope({ work, ordinal }), "library_preview_request"));
  }
  libraryNative(work: string, number: number, signal?: AbortSignal) {
    return this.request("v1/library/items/native", "library_native_chunk", decodeWorkspace(envelope({ work, number }), "library_native_request"), signal);
  }
  chats(before = 0, archived = false) {
    return this.request(`v1/chats?before=${before}&limit=50&archived=${archived}`, "chat_page");
  }
  chatIdentities(after = "") {
    return this.request(`v1/chats/identities?after=${encodeURIComponent(after)}&limit=100`, "chat_identity_page");
  }
  createChat(request: string, title: string, kind: "direct" | "group", members: string[]) {
    return this.request("v1/chats", "chat_detail", decodeWorkspace(envelope({ request, title, kind, members }), "chat_create"));
  }
  chat(chat: string) {
    return this.request("v1/chats/read", "chat_detail", decodeWorkspace(envelope({ chat }), "chat_request"));
  }
  updateChat(chat: string, expected_revision: number, title: string, members: string[], archived: boolean) {
    return this.request("v1/chats/update", "chat_changed", decodeWorkspace(envelope({ chat, expected_revision, title, members, archived }), "chat_update"));
  }
  chatMessages(chat: string, after = 0) {
    return this.request("v1/chats/messages", "chat_message_page", decodeWorkspace(envelope({ chat, after, limit: 50 }), "chat_messages_request"));
  }
  sendChat(chat: string, request: string, text: string, recipient: string | null = null, reply_to: string | null = null) {
    return this.request("v1/chats/send", "chat_message_result", decodeWorkspace(envelope({ chat, request, text, recipient, reply_to }), "chat_send"));
  }
  async submitChat(chat: string, request: string, text: string, recipient: string | null = null, reply_to: string | null = null, signal?: AbortSignal, source?: string) {
    const value = decodeWorkspace(envelope({ chat, request, text, recipient, reply_to,
      ...(source ? { schema_version: "1.1.0", source } : {}) }), "chat_send");
    const result = await this.request("v1/chats/submit", "chat_submission_result", value, signal);
    const message = result.message, job = result.execution;
    if (message.chat !== value.chat || message.text !== value.text || message.recipient !== value.recipient
      || message.reply_to !== value.reply_to || job.chat !== message.chat || job.message !== message.id
      || message.source?.id !== value.source
      || !message.participants.some(identity => identity.id === job.identity)
      || (value.recipient !== null && job.identity !== value.recipient)) {
      throw new Error("The workspace returned a reply request for a different question. Retry with the same request identity to recover the saved state.");
    }
    return result;
  }
  async prepareChatSources(works: string[], signal?: AbortSignal) {
    const value = decodeWorkspace(envelope({ works }), "chat_source_prepare");
    const result = await this.request("v1/chats/sources/prepare", "chat_source_detail", value, signal);
    if (result.files.length !== value.works.length || result.files.some((file, index) => file.work !== value.works[index])) {
      throw new Error("The workspace returned a different source selection. Your message has not been sent.");
    }
    return result;
  }
  async chatSources(id: string, signal?: AbortSignal) {
    const result = await this.request("v1/chats/sources/read", "chat_source_detail", decodeWorkspace(envelope({ id }), "chat_source_request"), signal);
    if (result.id !== id) throw new Error("The workspace returned a different source preparation.");
    return result;
  }
  private async chatExecutionControl(action: "read" | "cancel" | "retry", chat: string, message: string, signal?: AbortSignal) {
    const value = decodeWorkspace(envelope({ chat, message }), "chat_execution_request");
    const result = await this.request(`v1/chats/execution/${action}`, "chat_execution", value, signal);
    if (result.chat !== value.chat || result.message !== value.message) throw new Error("The workspace returned reply status for a different question.");
    return result;
  }
  chatExecution(chat: string, message: string, signal?: AbortSignal) { return this.chatExecutionControl("read", chat, message, signal); }
  stopChatReply(chat: string, message: string, signal?: AbortSignal) { return this.chatExecutionControl("cancel", chat, message, signal); }
  retryChatReply(chat: string, message: string, signal?: AbortSignal) { return this.chatExecutionControl("retry", chat, message, signal); }
}
