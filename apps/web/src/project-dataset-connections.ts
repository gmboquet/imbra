import { canonicalJsonValue } from "@imbra/client-contracts";
import type { DatasetDecoder } from "./project-dataset-gateway.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import type { DatasetContext } from "./project-datasets.js";
export type { DatasetConnectionConfig, DatasetConnection } from "@imbra/client-contracts";
import type { DatasetConnectionConfig, DatasetConnection, DatasetConnectionSaveRequest, DatasetConnectionRemoveRequest, DatasetConnectionMutationResult, DatasetConnectionStatusResult } from "@imbra/client-contracts";
export type DatasetConnectionSave = DatasetConnectionSaveRequest;
export type DatasetConnectionRemove = DatasetConnectionRemoveRequest;
export type DatasetConnectionMutation = DatasetConnectionMutationResult;
export type DatasetConnectionRecovery = DatasetConnectionStatusResult;
export interface DatasetConnectionTransport {
  datasetConnectionStatus(project: string, id: string, request: string): Promise<DatasetConnectionRecovery>;
  prepareDatasetConnectionSave(value: unknown): DatasetConnectionSave;
  datasetConnections(project: string): Promise<{ schema_version: "1.0.0"; project: string; connections: DatasetConnection[]; can_manage: boolean }>;
  saveDatasetConnection(project: string, id: string, value: DatasetConnectionSave): Promise<DatasetConnectionMutation>;
  removeDatasetConnection(project: string, id: string, value: DatasetConnectionRemove): Promise<DatasetConnectionMutation>;
  testDatasetConnection(project: string, id: string, revision: number): Promise<{ schema_version: "1.0.0"; project: string; connection: DatasetConnection }>;
}
export const supportsDatasetConnections = (context: DatasetContext): boolean => {
  const caps = context.policy.extensions["imbra.workspace:capabilities"];
  return Array.isArray(caps) && caps.includes("project-dataset-connections-v1");
};
export const datasetConnectionScope = (context: DatasetContext): string => JSON.stringify([context.endpoint, context.policy.account.account, context.policy.principal, context.project]);
export function datasetConnectionTransport(value: unknown): DatasetConnectionTransport | null {
  const item = value as Record<string, unknown> | null;
  return item && ["datasetConnectionStatus", "prepareDatasetConnectionSave", "datasetConnections", "saveDatasetConnection", "removeDatasetConnection", "testDatasetConnection"].every(key => typeof item[key] === "function") ? item as unknown as DatasetConnectionTransport : null;
}
export function createDatasetConnectionTransport(gateway: WorkspaceGateway, decode: DatasetDecoder): DatasetConnectionTransport {
  const path = (project: string, id?: string, action?: string) => `v1/projects/${encodeURIComponent(project)}/datasets/exchange/connections${id ? `/${encodeURIComponent(id)}/${action}` : ""}`;
  return {
    prepareDatasetConnectionSave: value => decode(value, "dataset_connection_save_request"),
    datasetConnectionStatus: (project, id, request) => gateway.serviceRequest(path(project, id, "status"), value => decode(value, "dataset_connection_status_result"), decode({ schema_version: "1.0.0", extensions: {}, request }, "dataset_connection_status_request")),
    datasetConnections: project => gateway.serviceRequest(path(project), value => decode(value, "dataset_connection_list")),
    saveDatasetConnection: (project, id, input) => gateway.serviceRequest(path(project, id, "save"), value => decode(value, "dataset_connection_mutation_result"), decode(input, "dataset_connection_save_request")),
    removeDatasetConnection: (project, id, input) => gateway.serviceRequest(path(project, id, "remove"), value => decode(value, "dataset_connection_mutation_result"), decode(input, "dataset_connection_remove_request")),
    testDatasetConnection: (project, id, revision) => gateway.serviceRequest(path(project, id, "test"), value => decode(value, "dataset_connection_test_result"), decode({ schema_version: "1.0.0", extensions: {}, expected_revision: revision }, "dataset_connection_test_request"), undefined, 15_000),
  };
}

export interface DatasetConnectionDraft { id: string; revision: number; label: string; protocol: "slack" | "a2a"; enabled: boolean; options: Record<string, string>; replaceCredentials: boolean; token: string; signingSecret: string; }
export interface PendingDatasetConnection { action: "save" | "remove"; id: string; body: DatasetConnectionRemove & { config?: DatasetConnectionConfig }; needsCredentials: boolean; }
const canonical = (value: unknown) => JSON.stringify(canonicalJsonValue(value));
const protocolOptions = (draft: DatasetConnectionDraft): Record<string, unknown> => {
  const values = draft.options;
  if (draft.protocol === "slack") return { team: values["team"]?.trim() ?? "", app: values["app"]?.trim() ?? "", channel: values["channel"]?.trim() ?? "", bot: values["bot"]?.trim() ?? "", users: [...new Set((values["users"] ?? "").split(/[\s,]+/).filter(Boolean))] };
  let card: unknown; try { card = JSON.parse(values["agent_card"] || ""); } catch { throw new Error("Paste the complete reviewed agent card as JSON."); }
  if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("The agent card must be a JSON object.");
  return { endpoint: values["endpoint"]?.trim() ?? "", card_url: values["card_url"]?.trim() ?? "", remote_principal: values["remote_principal"]?.trim() ?? "", agent_card: card, tenant: values["tenant"]?.trim() || null, security_scheme: values["security_scheme"]?.trim() || "bearer" };
};
export class ProjectDatasetConnections {
  rows: DatasetConnection[] = []; canManage = false; loading = false; busy = false; error = ""; notice = "";
  draft: DatasetConnectionDraft | null = null; pending: PendingDatasetConnection | null = null; removeId: string | null = null;
  private alive = true; private readSerial = 0; private privateBody: DatasetConnectionSave | null = null;
  needsReentry = false; recoveryToken = ""; recoverySigningSecret = ""; recoveryState: "unchecked" | "pending" | "missing" = "unchecked";
  private recoveryBlocked = false; private draftBaseline = "";
  readonly key: string;
  constructor(readonly transport: DatasetConnectionTransport, public context: DatasetContext,
    private changed: () => void, private onChanged: () => void | Promise<void>,
    private storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, private uuid = () => crypto.randomUUID()) {
    this.key = `imbra:dataset-connections:${datasetConnectionScope(context)}`;
    try {
      const held = storage.getItem(this.key);
      if (held) {
        const value: unknown = JSON.parse(held);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid saved request.");
        const p = value as PendingDatasetConnection;
        if (!["save", "remove"].includes(p.action) || !/^[a-z][a-z0-9_-]{0,63}$/.test(p.id) || typeof p.needsCredentials !== "boolean" || !p.body || "credentials" in p.body || p.body.schema_version !== "1.0.0" || typeof p.body.request !== "string" || !Number.isSafeInteger(p.body.expected_revision) || p.body.expected_revision < 0) throw new Error("Invalid saved request.");
        if (p.action === "save") this.transport.prepareDatasetConnectionSave(p.body);
        this.pending = p;
      }
    } catch { this.recoveryBlocked = true; this.error = "Saved connection request data could not be read. Preserve this browser's data before starting another save."; }
  }
  update(context: DatasetContext, onChanged: () => void | Promise<void>) {
    if (`imbra:dataset-connections:${datasetConnectionScope(context)}` !== this.key) throw new Error("Connection editor scope changed.");
    this.context = context; this.onChanged = onChanged;
  }
  dispose() { this.alive = false; this.readSerial++; this.privateBody = null; this.recoveryToken = ""; this.recoverySigningSecret = ""; if (this.draft) { this.draft.token = ""; this.draft.signingSecret = ""; } }
  get active() { return this.alive; }
  get canEdit() { return this.alive && !this.busy && !this.loading && !this.pending && !this.recoveryBlocked && this.canManage && this.context.policy.can_manage && supportsDatasetConnections(this.context); }
  get canTest() { return this.canEdit && this.context.policy.can_dispatch; }
  get canRetry() { return this.alive && !this.busy && !!this.pending && this.recoveryState !== "pending" && !this.needsReentry && this.context.policy.can_manage && (!this.pending.needsCredentials || !!this.privateBody); }
  safeError(error: unknown): string {
    let message = error instanceof Error ? error.message : "The workspace request failed.";
    for (const value of [this.draft?.token, this.draft?.signingSecret, this.privateBody?.credentials?.token, this.privateBody?.credentials?.signing_secret, this.recoveryToken, this.recoverySigningSecret]) if (value) message = message.split(value).join("[redacted]");
    return message;
  }
  async load() {
    if (!this.alive || this.loading || !supportsDatasetConnections(this.context)) return;
    const serial = ++this.readSerial; this.loading = true; this.changed();
    try {
      const result = await this.transport.datasetConnections(this.context.project);
      if (!this.alive || serial !== this.readSerial) return;
      if (result.project !== this.context.project) throw new Error("The workspace returned another project's connections.");
      this.rows = result.connections; this.canManage = result.can_manage;
    } catch (error) { if (this.alive && serial === this.readSerial) this.error = this.safeError(error); }
    finally { if (this.alive && serial === this.readSerial) { this.loading = false; this.changed(); } }
  }
  edit(row?: DatasetConnection) {
    if (!this.canEdit) return;
    if (this.draft && JSON.stringify(this.draft)!==this.draftBaseline) { this.notice="Your current changes are kept. Save or cancel this edit before opening another collaborator.";this.changed();return; }
    this.draft = { id: row?.id ?? `collaborator-${this.uuid()}`, revision: row?.revision ?? 0, label: row?.config.label ?? "", protocol: row?.config.protocol ?? "slack", enabled: row?.config.enabled ?? true,
      options: Object.fromEntries(Object.entries(row?.config.options ?? {}).map(([key, value]) => [key, key === "agent_card" ? JSON.stringify(value, null, 2) : Array.isArray(value) ? value.join("\n") : value === null ? "" : String(value)])), replaceCredentials: !row, token: "", signingSecret: "" };
    this.draftBaseline = JSON.stringify(this.draft); this.removeId = null; this.error = ""; this.notice = ""; this.changed();
  }
  cancel() { if (!this.canEdit) return; this.draft = null; this.error = ""; this.notice = ""; this.changed(); }
  useCurrentRevision() { if (!this.canEdit || !this.draft) return; const row = this.rows.find(row => row.id === this.draft!.id); if (!row) return; this.draft.revision = row.revision; this.notice = "Your draft is kept. Review the current revision and save when ready."; this.changed(); }
  async save() {
    if (!this.canEdit || !this.draft) return;
    const d = this.draft;
    try {
      const config: DatasetConnectionConfig = { label: d.label.trim(), protocol: d.protocol, enabled: d.enabled, options: protocolOptions(d) };
      if (!config.label) throw new Error("Enter a name for this collaborator connection.");
      const original = this.rows.find(row => row.id === d.id);
      if (!d.replaceCredentials && (!original || original.config.protocol !== config.protocol || canonical(original.config.options) !== canonical(config.options))) throw new Error("Changing the destination requires entering its credentials again.");
      const credentials = d.replaceCredentials ? { token: d.token.trim(), ...(d.protocol === "slack" ? { signing_secret: d.signingSecret.trim() } : {}) } : undefined;
      if (credentials && (!credentials.token || (d.protocol === "slack" && !credentials.signing_secret))) throw new Error("Enter all required credentials for this destination.");
      for (const secret of Object.values(credentials ?? {})) if (secret && JSON.stringify(config).includes(secret)) throw new Error("Credentials belong only in the private credential fields.");
      const body = this.transport.prepareDatasetConnectionSave({ schema_version: "1.0.0", extensions: {}, request: `connection-save:${this.uuid()}`, expected_revision: d.revision, config, ...(credentials ? { credentials } : {}) });
      const { credentials: _credentials, ...publicBody } = body;
      const pending: PendingDatasetConnection = { action: "save", id: d.id, body: publicBody, needsCredentials: !!credentials };
      this.storage.setItem(this.key, JSON.stringify(pending)); this.pending = pending; this.privateBody = body; this.recoveryState = "unchecked";
      await this.submitPending();
    } catch (error) { this.error = this.safeError(error); this.changed(); }
  }
  async remove(row: DatasetConnection) {
    if (!this.canEdit || this.removeId !== row.id) return;
    try {
      const pending: PendingDatasetConnection = { action: "remove", id: row.id, body: { schema_version: "1.0.0", extensions: {}, request: `connection-remove:${this.uuid()}`, expected_revision: row.revision }, needsCredentials: false };
      this.storage.setItem(this.key, JSON.stringify(pending)); this.pending = pending; this.privateBody = null; this.recoveryState = "unchecked"; await this.submitPending();
    } catch (error) { this.error = this.safeError(error); this.changed(); }
  }
  private verifyMutation(result: DatasetConnectionMutation, pending: PendingDatasetConnection) {
    if (result.project !== this.context.project || result.request !== pending.body.request || result.connection.id !== pending.id || result.removed !== (pending.action === "remove") || result.connection.revision !== pending.body.expected_revision + 1 ||
      (pending.action === "save" && canonical(result.connection.config) !== canonical(pending.body.config))) throw new Error("The workspace did not confirm this exact connection save and revision.");
  }
  private async accept(result: DatasetConnectionMutation, pending: PendingDatasetConnection) {
    this.verifyMutation(result, pending); this.storage.removeItem(this.key);
    this.pending = null; this.privateBody = null; this.draft = null; this.removeId = null; this.needsReentry = false; this.recoveryToken = ""; this.recoverySigningSecret = "";
    this.notice = pending.action === "remove" ? "Collaborator connection removed. Its previous request history is kept." : "Connection saved. Test this revision before preparing a collaborator request.";
    await this.load(); if (!this.alive) return; try { await this.onChanged(); } catch { this.error = "The connection outcome is saved; refresh collaborator requests to update their destinations."; }
  }
  async submitPending() {
    const pending = this.pending;
    if (!this.alive || this.busy || !pending || this.recoveryState === "pending" || !this.context.policy.can_manage) return;
    if (pending.action === "save" && pending.needsCredentials && !this.privateBody) { this.error = "Recover the saved outcome before entering credentials or starting another request."; this.changed(); return; }
    this.busy = true; this.error = ""; this.changed();
    try {
      const result = pending.action === "save" ? await this.transport.saveDatasetConnection(this.context.project, pending.id, this.privateBody ?? pending.body as DatasetConnectionSave) : await this.transport.removeDatasetConnection(this.context.project, pending.id, pending.body);
      if (!this.alive) return; await this.accept(result, pending);
    } catch (error) {
      if (!this.alive) return;
      const message = this.safeError(error);
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
      if ([400, 401, 403, 404, 409, 422].includes(status)) {
        try { this.storage.removeItem(this.key); this.pending = null; this.privateBody = null; } catch { /* Keep uncertain identity when storage cannot confirm removal. */ }
        this.error = `${message} Your edits are kept.`; await this.load();
      } else this.error = `The outcome is not confirmed. Recover this request before making changes. ${this.safeError(error)}`;
    } finally { if (this.alive) { this.busy = false; this.changed(); } }
  }
  async recover() {
    const pending = this.pending;
    if (!this.alive || this.busy || !pending) return;
    this.busy = true; this.error = ""; this.changed();
    try {
      const result = await this.transport.datasetConnectionStatus(this.context.project, pending.id, pending.body.request);
      if (!this.alive) return;
      if (result.project !== this.context.project || result.connection_id !== pending.id || result.request !== pending.body.request) throw new Error("Recovery returned another connection request.");
      if (result.state === "saved") { if (!result.receipt) throw new Error("The saved outcome has no receipt."); await this.accept(result.receipt, pending); }
      else if (["pending", "missing"].includes(result.state) && result.receipt === null) {
        this.recoveryState = result.state as "pending" | "missing";
        this.needsReentry = result.state === "missing" && pending.needsCredentials && !this.privateBody;
        this.notice = result.state === "pending" ? "The original request is still being processed. Check its saved outcome again shortly." : this.needsReentry ? "No saved outcome exists yet. Re-enter the original credentials to retry the same request." : "No saved outcome exists yet. Retry the original request to continue.";
      } else throw new Error("The workspace did not confirm the original request's recovery status.");
    } catch (error) { if (this.alive) this.error = this.safeError(error); }
    finally { if (this.alive) { this.busy = false; this.changed(); } }
  }
  async retryWithCredentials() {
    const pending = this.pending;
    if (!pending || !this.needsReentry || pending.action !== "save" || this.busy || !this.context.policy.can_manage) return;
    try {
      const token = this.recoveryToken.trim(), signing_secret = this.recoverySigningSecret.trim();
      if (!token || (pending.body.config?.protocol === "slack" && !signing_secret)) throw new Error("Re-enter the original credentials before retrying.");
      this.privateBody = this.transport.prepareDatasetConnectionSave({ ...pending.body, credentials: { token, ...(pending.body.config?.protocol === "slack" ? { signing_secret } : {}) } });
      this.needsReentry = false; await this.submitPending();
    } catch (error) { this.error = this.safeError(error); this.changed(); }
  }
  async test(row: DatasetConnection) {
    if (!this.canTest) return; this.busy = true; this.error = ""; this.changed();
    try {
      const result = await this.transport.testDatasetConnection(this.context.project, row.id, row.revision);
      if (!this.alive) return;
      if (result.project !== this.context.project || result.connection.id !== row.id || result.connection.revision !== row.revision || result.connection.last_test?.revision !== row.revision) throw new Error("The workspace did not confirm the tested connection revision.");
      this.notice = result.connection.last_test.summary; await this.load(); if (this.alive) await this.onChanged();
    } catch (error) { if (this.alive) this.error = this.safeError(error); }
    finally { if (this.alive) { this.busy = false; this.changed(); } }
  }
}
