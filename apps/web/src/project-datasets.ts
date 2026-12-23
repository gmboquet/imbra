import { readNavigation, writeNavigation } from "./workspace-navigation.js";
import { datasetRequestDigest, datasetSubmissionBody } from "./project-dataset-gateway.js";
import { canonicalJsonValue } from "@imbra/client-contracts";
import type { ArtifactRef, LibraryItemPage, ProjectPlanSnapshot, WorkspacePolicy } from "@imbra/client-contracts";

/** UI projections of the proposed project-dataset contract. The gateway owns wire decoding. */
export type DatasetRequirement = { id: string; statement: string; acceptance: string; expected_fidelity: "native" | "lossless" | "declared-loss" | "unspecified" };
export type DatasetSpec = { title: string; purpose: string; requirements: DatasetRequirement[]; downstream_tasks: string[]; sources: ArtifactRef[] };
export type DatasetCorrelation = { integration: string; operation: string; remote_principal: string; conversation: string | null; message: string | null; task: string | null };
export type DatasetContributionInput = {
  id: string; native: ArtifactRef; source_kind: "observed" | "derived" | "simulated" | "model-generated";
  source_owner: string; source_locator: string; requirement_ids: string[]; fidelity: "native" | "lossless" | "lossy" | "unknown";
  units: Record<string, string>; coverage: string | null; metadata: ArtifactRef[]; quality: ArtifactRef[]; loss: ArtifactRef[];
  calibration: ArtifactRef[]; sensor: ArtifactRef[]; simulation: ArtifactRef[]; limitations: string[];
  correlation: DatasetCorrelation | null; native_payload: Record<string, unknown> | null;
};
export type DatasetReview = {
  id: string; digest: string; reviewer: string; contribution_id: string; contribution_digest: string;
  requirement_ids: string[]; disposition: "include" | "exclude" | "needs-work"; reason: string; evidence: ArtifactRef[]; created_at: string;
};
export type DatasetContribution = DatasetContributionInput & {
  digest: string; revision: number; contributor: string; created_at: string; latest_review?: DatasetReview | null;
  latest_reviews?: DatasetReview[];
};
export type DatasetVersion = {
  id: string; kind: "reviewed-collection"; spec_digest: string; sources: ArtifactRef[];
  uncovered_requirements: string[]; unresolved_requirements: string[]; limitations: string[]; created_at: string;
  [key: string]: unknown;
};
export type DatasetDelivery = {
  integration: string; operation: string; remote_principal: string; state: "prepared" | "sending" | "sent" | "uncertain" | "failed" | "cancelled";
  conversation: string | null; message: string | null; remote_task: string | null; [key: string]: unknown;
};
export type DatasetEvent = { sequence: number; kind: string; actor: string; created_at: string; action: DatasetAction | "exchange-reconcile"; record_id: string; record_digest: string; [key: string]: unknown };
export type DatasetDetail = {
  schema_version: "1.0.0"; project: string; collection: string; revision: number; plan_revision: number; plan_digest: string; task: string;
  spec: DatasetSpec; spec_digest: string; current_plan: boolean; stale_reason: string | null; counts: Record<string, number>; can_contribute: boolean; can_review: boolean;
};
export type DatasetPage<T> = { schema_version: "1.0.0"; project: string; collection?: string; items: T[]; next: number | null };
export type DatasetMutation = { schema_version: "1.0.0"; project: string; collection: string; revision: number; record: Record<string, unknown>; event_sequence: number | null; request: string; action: DatasetAction };
export type DatasetSubmissionReceipt = {
  schema_version: "1.0.0"; account: string; project: string; collection: string; action: DatasetAction; request: string; request_digest: string;
  request_body: Record<string, unknown>; outcome: "accepted" | "rejected"; accepted: DatasetMutation | null; rejection: { code: string; detail: string; current_revision: number | null } | null;
};
export type DatasetAction = "create" | "contribute" | "review" | "freeze" | "delivery";
export type DatasetRecordKind = "contributions" | "reviews" | "versions" | "deliveries";
export interface ProjectDatasetTransport {
  /** Strict pinned request decoder; called before a recovery receipt is saved. */
  prepareDatasetRequest(action: DatasetAction, body: Record<string, unknown>): Record<string, unknown>;
  datasetList(project: string, after?: number): Promise<DatasetPage<DatasetDetail>>;
  datasetRead(project: string, collection: string): Promise<DatasetDetail>;
  datasetRecords(project: string, collection: string, kind: DatasetRecordKind, after?: number): Promise<DatasetPage<unknown>>;
  datasetEvents(project: string, collection: string, after?: number): Promise<DatasetPage<DatasetEvent>>;
  datasetMutate(project: string, collection: string, action: DatasetAction, body: Record<string, unknown>): Promise<DatasetSubmissionReceipt>;
  libraryItems(query?: string, after?: number, signal?: AbortSignal): Promise<LibraryItemPage>;
}
export interface DatasetContext {
  endpoint: string; project: string; policy: WorkspacePolicy; plan: ProjectPlanSnapshot; dirty: boolean;
}
export const DATASET_CAPABILITY = "project-dataset-gathering-v1";
export const supportsProjectDatasets = (policy: WorkspacePolicy) => {
  const features = policy.extensions["imbra.workspace:capabilities"];
  return Array.isArray(features) && features.includes(DATASET_CAPABILITY);
};
export function datasetTransport(value: unknown): ProjectDatasetTransport | null {
  const candidate = value as Partial<ProjectDatasetTransport> | null;
  return candidate && ["prepareDatasetRequest", "datasetList", "datasetRead", "datasetRecords", "datasetEvents", "datasetMutate", "libraryItems"].every(name => typeof (candidate as Record<string, unknown>)[name] === "function") ? candidate as ProjectDatasetTransport : null;
}
const failure = (value: unknown) => value instanceof Error && "code" in value && value.code === "resource_exhausted"
  ? "This project or account has insufficient storage allowance. Free storage or ask its owner to increase the allowance."
  : value instanceof Error ? value.message : "The workspace request failed.";
type PendingAction = { action: DatasetAction; collection: string; body: Record<string, unknown> };
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export class ProjectDatasets {
  collections: DatasetDetail[] = []; collectionsNext: number | null = null; collectionsAfter = 0;
  detail: DatasetDetail | null = null; contributions: DatasetContribution[] = []; versions: DatasetVersion[] = []; deliveries: DatasetDelivery[] = []; history: DatasetEvent[] = [];
  next: Partial<Record<DatasetRecordKind | "events", number | null>> = {};
  after: Partial<Record<DatasetRecordKind | "events", number>> = {};
  busy = false; loading = false; error = ""; pending: PendingAction | null = null; rejectedDraft: PendingAction | null = null; recoveryBlocked = false;
  readonly drafts = new Map<string, unknown>();
  private disposed = false; private generation = 0; private selection = 0; private loadSerial = 0;
  readonly key: string;
  constructor(readonly transport: ProjectDatasetTransport, readonly context: DatasetContext, readonly changed: () => void,
    private readonly storage: Storage, private readonly uuid = () => crypto.randomUUID()) {
    this.key = `imbra:project-dataset-action:${JSON.stringify([context.endpoint, context.policy.account.account, context.policy.principal, context.project])}`;
    try {
      const draft = storage.getItem(`${this.key}:draft`);
      if (draft) {
        const saved = JSON.parse(draft) as PendingAction;
        if (["create", "contribute", "review", "freeze", "delivery"].includes(saved.action) && typeof saved.collection === "string") this.rejectedDraft = { ...saved, body: transport.prepareDatasetRequest(saved.action, saved.body) };
      }
      const raw = storage.getItem(this.key);
      if (raw) {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid saved action.");
        const receipt = value as PendingAction;
        if (!["create", "contribute", "review", "freeze", "delivery"].includes(receipt.action) || typeof receipt.collection !== "string" || !receipt.body || typeof receipt.body !== "object" || Array.isArray(receipt.body)) throw new Error("Invalid saved action.");
        this.pending = { ...receipt, body: transport.prepareDatasetRequest(receipt.action, receipt.body) };
      }
    } catch { this.recoveryBlocked = true; this.error = "A saved dataset action could not be read. Keep this browser data and contact the workspace owner before submitting it again."; }
  }
  get canRecover() { return !this.disposed && supportsProjectDatasets(this.context.policy) && this.context.policy.can_manage && !this.loading && !this.busy && !this.recoveryBlocked; }
  get canWrite() { return this.canRecover && !this.context.dirty && !!this.context.plan.plan; }
  get canChangeSelection() { return !this.busy && !this.pending; }
  get current() { return this.detail?.current_plan === true && this.detail.plan_revision === this.context.plan.revision && this.detail.plan_digest === this.context.plan.digest; }
  dispose() { this.disposed = true; this.generation++; this.selection++; }
  get lastCollection() { return readNavigation(this.storage, `${this.key}:navigation`).collection; }
  close() { writeNavigation(this.storage, `${this.key}:navigation`, {}); this.selection++; this.loadSerial++; this.detail = null; this.loading = false; this.emit(); }
  private emit() { this.changed(); }
  private verifyDetail(detail: DatasetDetail, collection: string) {
    if (detail.project !== this.context.project || detail.collection !== collection) throw new Error("The workspace returned a different project's dataset.");
  }
  async list(after = 0) {
    if (this.busy || this.disposed) return;
    const generation = this.generation, serial = ++this.loadSerial; this.loading = true; this.emit();
    try {
      const page = await this.transport.datasetList(this.context.project, after);
      if (generation !== this.generation || serial !== this.loadSerial) return;
      if (page.project !== this.context.project) throw new Error("The workspace returned another project’s datasets.");
      for (const row of page.items) this.verifyDetail(row, row.collection);
      this.collections = page.items; this.collectionsNext = page.next; this.collectionsAfter = after; this.error = "";
    } catch (e) { if (generation === this.generation && serial === this.loadSerial) this.error = failure(e); }
    finally { if (generation === this.generation && serial === this.loadSerial) { this.loading = false; this.emit(); } }
  }
  async open(collection: string) {
    if (this.busy || this.disposed) return;
    const generation = this.generation, selection = ++this.selection; ++this.loadSerial; this.loading = true; this.error = ""; this.detail = null;
    this.contributions = []; this.versions = []; this.deliveries = []; this.history = []; this.next = {}; this.after = {}; this.emit();
    try {
      const detail = await this.transport.datasetRead(this.context.project, collection);
      this.verifyDetail(detail, collection);
      if (generation !== this.generation || selection !== this.selection) return;
      this.detail = detail;
      writeNavigation(this.storage, `${this.key}:navigation`, {collection});
      const results = await Promise.allSettled([
        this.transport.datasetRecords(this.context.project, collection, "contributions"),
        this.transport.datasetRecords(this.context.project, collection, "versions"),
        this.transport.datasetRecords(this.context.project, collection, "deliveries"),
        this.transport.datasetEvents(this.context.project, collection),
      ]);
      if (generation !== this.generation || selection !== this.selection) return;
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") { this.error = "Some dataset records could not be loaded. Reload to recover the missing pages."; continue; }
        const page = result.value;
        if (page.project !== this.context.project || page.collection !== collection) { this.error = "The workspace returned a different dataset page."; continue; }
        if (index === 0) { this.contributions = page.items as DatasetContribution[]; this.next.contributions = page.next; }
        else if (index === 1) { this.versions = page.items as DatasetVersion[]; this.next.versions = page.next; }
        else if (index === 2) { this.deliveries = page.items as DatasetDelivery[]; this.next.deliveries = page.next; }
        else { this.history = page.items as DatasetEvent[]; this.next.events = page.next; }
      }
    } catch (e) { if (generation === this.generation && selection === this.selection) this.error = failure(e); }
    finally { if (generation === this.generation && selection === this.selection) { this.loading = false; this.emit(); } }
  }
  async page(kind: "contributions" | "versions" | "deliveries" | "events", after = this.next[kind]) {
    if (this.disposed || !this.detail || this.busy || this.loading || after == null) return;
    const collection = this.detail.collection, generation = this.generation, selection = this.selection; this.loading = true; this.emit();
    try {
      const page = kind === "events" ? await this.transport.datasetEvents(this.context.project, collection, after) : await this.transport.datasetRecords(this.context.project, collection, kind, after);
      if (generation !== this.generation || selection !== this.selection) return;
      if (page.project !== this.context.project || page.collection !== collection) throw new Error("The workspace returned a different dataset page.");
      if (kind === "contributions") this.contributions = page.items as DatasetContribution[];
      else if (kind === "versions") this.versions = page.items as DatasetVersion[];
      else if (kind === "deliveries") this.deliveries = page.items as DatasetDelivery[];
      else this.history = page.items as DatasetEvent[];
      this.next[kind] = page.next; this.after[kind] = after; this.error = "";
    } catch (e) { if (generation === this.generation && selection === this.selection) this.error = failure(e); }
    finally { if (generation === this.generation && selection === this.selection) { this.loading = false; this.emit(); } }
  }
  async act(action: DatasetAction, values: Record<string, unknown>) {
    if (!this.canWrite || this.pending) { this.error = this.pending ? "Recover the saved action before making another change." : "Save the project plan and use a connection that can manage this project."; this.emit(); return false; }
    if (action !== "create" && !this.current) { this.error = "This dataset belongs to an earlier plan. Review the current project requirements before changing it."; this.emit(); return false; }
    if ((action === "contribute" && !this.detail?.can_contribute) || (["review", "freeze"].includes(action) && !this.detail?.can_review)) { this.error = "This connection cannot perform that dataset action."; this.emit(); return false; }
    const collection = action === "create" ? (this.rejectedDraft?.action === "create" ? this.rejectedDraft.collection : `dataset-${this.uuid()}`) : this.detail!.collection;
    try {
      const body = this.transport.prepareDatasetRequest(action, {
        ...values, schema_version: "1.0.0", extensions: {}, collection, request: `dataset-action-${this.uuid()}`,
        ...(action === "create" ? { plan_revision: this.context.plan.revision, plan_digest: this.context.plan.digest } : { expected_revision: this.detail!.revision }),
      });
      const pending = { action, collection, body };
      this.storage.setItem(this.key, JSON.stringify(pending)); this.pending = pending;
    } catch (e) { this.error = `The action could not be prepared or saved on this device. Nothing was sent. ${failure(e)}`; this.emit(); return false; }
    return this.recover();
  }
  async recover() {
    if (!this.pending || !this.canRecover) return false;
    const generation = this.generation, pending = this.pending; this.busy = true; this.error = ""; this.emit();
    try {
      const digest = await datasetRequestDigest(this.context.policy.account.account, this.context.project, pending.collection, pending.action, pending.body);
      const receipt = await this.transport.datasetMutate(this.context.project, pending.collection, pending.action, pending.body);
      if (generation !== this.generation) return false;
      if (receipt.account !== this.context.policy.account.account || receipt.project !== this.context.project || receipt.collection !== pending.collection || receipt.request !== pending.body["request"] || receipt.action !== pending.action || receipt.request_digest !== digest || JSON.stringify(canonicalJsonValue(receipt.request_body)) !== JSON.stringify(canonicalJsonValue(datasetSubmissionBody(pending.body)))) throw new Error("The receipt does not match the saved dataset action.");
      if (receipt.outcome === "rejected" && receipt.accepted === null && receipt.rejection) {
        this.storage.setItem(`${this.key}:draft`, JSON.stringify(pending)); this.rejectedDraft = pending;
        this.storage.removeItem(this.key); this.pending = null;
        const rejectedMessage = `${receipt.rejection.detail} This dataset change was not accepted. Your draft is ready to edit.`;
        if (pending.action !== "create") { this.busy = false; await this.open(pending.collection); }
        this.error = rejectedMessage; return false;
      }
      const result = receipt.accepted;
      if (receipt.outcome !== "accepted" || receipt.rejection !== null || !result) throw new Error("The dataset submission receipt is incomplete.");
      if (result.project !== this.context.project || result.collection !== pending.collection || result.request !== pending.body["request"] || result.action !== pending.action) throw new Error("The saved response belongs to a different dataset.");
      const rejected = this.rejectedDraft;
      const sameReview = pending.action !== "review" || (rejected?.body["contribution_id"] === pending.body["contribution_id"] && rejected?.body["contribution_digest"] === pending.body["contribution_digest"]);
      if (rejected?.collection === pending.collection && rejected.action === pending.action && sameReview) { this.storage.removeItem(`${this.key}:draft`); this.rejectedDraft = null; }
      this.storage.removeItem(this.key); this.pending = null; this.drafts.delete(`action:${pending.action}`);
      this.busy = false; await this.list(); await this.open(pending.collection); return true;
    } catch (e) { if (generation === this.generation) this.error = `${failure(e)} The action is not confirmed. Recover it using the same request identity.`; return false; }
    finally { if (generation === this.generation) { this.busy = false; this.emit(); } }
  }
}

/** Only saved tasks transitively dependent on the collection can consume it. */
export function datasetDownstreamTasks(plan: ProjectPlanSnapshot, collectionTask: string) {
  const tasks = plan.plan?.tasks ?? [];
  const reachable = new Set([collectionTask]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of tasks) if (!reachable.has(task.id) && task.dependencies.some(id => reachable.has(id))) { reachable.add(task.id); changed = true; }
  }
  return tasks.filter(task => task.id !== collectionTask && reachable.has(task.id));
}
