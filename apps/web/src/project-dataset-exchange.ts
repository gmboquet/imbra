import { canonicalJsonValue, type ArtifactRef } from "@imbra/client-contracts";
import { sha256 } from "./artifact-transfer.js";
import type { DatasetDecoder } from "./project-dataset-gateway.js";
import type { DatasetContext, DatasetDetail, DatasetMutation } from "./project-datasets.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";

export type ExchangeAction = "prepare" | "send" | "reconcile";
export type ExchangeDestination = {
  id: string; label: string; integration: string; remote_principal: string;
  mode: "synthetic" | "live"; can_send: boolean; can_reconcile: boolean; limitation: string;
};
export type ExchangeRequestDocument = {
  schema: "urn:imbra:dataset-request:1"; operation: string;
  binding: { project: string; plan_revision: number; plan_digest: string; task: string; collection: string; content_revision: number };
  instruction: string; requirement_ids: string[]; native_refs: ArtifactRef[];
};
export type ExchangeDelivery = {
  project: string; collection: string; id: string; operation: string; integration: string; remote_principal: string;
  plan_revision: number; plan_digest: string; task: string; digest: string; artifact: ArtifactRef;
  state: "prepared" | "sending" | "sent" | "uncertain" | "failed" | "cancelled";
  message: string | null; remote_task: string | null; conversation: string | null; error: string | null;
};
export type ExchangeReadback = {
  schema_version: "1.0.0"; collection: DatasetDetail; delivery: ExchangeDelivery;
  destination: ExchangeDestination; request_document: ExchangeRequestDocument;
};
export type ExchangeObservation = { outcome: string; remote_state: string | null; contributions_admitted: number; error: string | null };
export type ExchangeResult = {
  schema_version: "1.0.0"; collection: DatasetDetail; delivery: ExchangeDelivery; observation: ExchangeObservation;
  action: "send" | "reconcile"; request: string; request_body: Record<string, unknown>; request_digest: string;
  request_document: ExchangeRequestDocument;
};
export type ExchangeSubmission = {
  schema_version: "1.0.0"; extensions: Record<string, unknown>; collection: string;
  action: ExchangeAction; request: string; body: Record<string, unknown>;
};
type ExchangeIdentity = {
  schema_version: "1.0.0"; account: string; project: string; collection: string;
  action: ExchangeAction; request: string; request_body: Record<string, unknown>; request_digest: string;
};
export type ExchangeReceipt = ExchangeIdentity & {
  outcome: "accepted" | "rejected"; accepted: DatasetMutation | ExchangeResult | null;
  rejection: { code: string; detail: string; current_revision: number | null } | null;
};
export type ExchangeStatus = ExchangeIdentity & {
  state: "missing" | "pending" | "accepted" | "rejected"; receipt: ExchangeReceipt | null;
};
export interface ProjectDatasetExchangeTransport {
  prepareDatasetExchangeRequest(value: unknown): ExchangeSubmission;
  datasetExchangeDestinations(project: string): Promise<{ schema_version: "1.0.0"; project: string; destinations: ExchangeDestination[] }>;
  datasetExchangeRead(project: string, collection: string, delivery: string): Promise<ExchangeReadback>;
  datasetExchangeSubmit(project: string, request: ExchangeSubmission): Promise<ExchangeReceipt>;
  datasetExchangeStatus(project: string, request: ExchangeSubmission): Promise<ExchangeStatus>;
}
export function createProjectDatasetExchangeTransport(gateway: WorkspaceGateway, decode: DatasetDecoder): ProjectDatasetExchangeTransport {
  const path = (project: string, action: string) => `v1/projects/${encodeURIComponent(project)}/datasets/exchange/${action}`;
  return {
    prepareDatasetExchangeRequest: value => decode(value, "dataset_exchange_submission_request"),
    datasetExchangeDestinations: project => gateway.serviceRequest(path(project, "destinations"), value => decode(value, "dataset_exchange_destinations")),
    datasetExchangeRead: (project, collection, delivery) => gateway.serviceRequest(path(project, "read"), value => decode(value, "dataset_exchange_read_result"), decode({ schema_version: "1.0.0", extensions: {}, collection, delivery }, "dataset_exchange_read_request")),
    datasetExchangeSubmit: (project, request) => gateway.serviceRequest(path(project, "submit"), value => decode(value, "dataset_exchange_submission_receipt"), decode(request, "dataset_exchange_submission_request")),
    datasetExchangeStatus: (project, request) => gateway.serviceRequest(path(project, "status"), value => decode(value, "dataset_exchange_status_result"), decode(request, "dataset_exchange_status_request")),
  };
}
export function exchangeTransport(value: unknown): ProjectDatasetExchangeTransport | null {
  const candidate = value as Record<string, unknown> | null;
  return candidate && ["prepareDatasetExchangeRequest", "datasetExchangeDestinations", "datasetExchangeRead", "datasetExchangeSubmit", "datasetExchangeStatus"].every(key => typeof candidate[key] === "function") ? candidate as unknown as ProjectDatasetExchangeTransport : null;
}
export const DATASET_EXCHANGE_CAPABILITY = "project-dataset-exchange-v1";
export const supportsDatasetExchange = (context: DatasetContext) => {
  const values = context.policy.extensions["imbra.workspace:capabilities"];
  return Array.isArray(values) && values.includes(DATASET_EXCHANGE_CAPABILITY);
};
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export type ExchangeDraft = { destination: string; instruction: string; requirement_ids: string[]; native_refs: ArtifactRef[] };
const failure = (error: unknown) => error instanceof Error && "code" in error && error.code === "resource_exhausted"
  ? "This project or account has insufficient storage allowance. Free storage or ask its owner to increase the allowance."
  : error instanceof Error ? error.message : "The workspace request failed.";
const encoder = new TextEncoder();
function canonical(value: unknown): string {
  const normalized = canonicalJsonValue(value);
  const encode = (item: unknown): string => {
    if (typeof item === "number" && !Number.isSafeInteger(item)) throw new Error("This client cannot preserve fractional metadata in an exchange request.");
    if (Array.isArray(item)) return `[${item.map(encode).join(",")}]`;
    if (item && typeof item === "object") {
      const order = (a: string, b: string) => {
        const left = encoder.encode(a), right = encoder.encode(b);
        for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
        return left.length - right.length;
      };
      return `{${Object.keys(item).sort(order).map(key => `${JSON.stringify(key)}:${encode((item as Record<string, unknown>)[key])}`).join(",")}}`;
    }
    return JSON.stringify(item);
  };
  return encode(normalized);
}
export async function exchangeRequestDigest(account: string, project: string, request: ExchangeSubmission) {
  return sha256(encoder.encode(canonical({ account, project, collection: request.collection, action: request.action, request: request.request, body: request.body })));
}
export function exchangeScope(context: DatasetContext, collection: string) {
  return JSON.stringify([context.endpoint, context.policy.account.account, context.policy.principal, context.project, collection]);
}

/** UI intent and exact recovery only; server receipts own transport and evidence state. */
export class ProjectDatasetExchange {
  destinations: ExchangeDestination[] = [];
  selected: ExchangeReadback | null = null;
  observation: ExchangeObservation | null = null;
  draft: ExchangeDraft = { destination: "", instruction: "", requirement_ids: [], native_refs: [] };
  pending: ExchangeSubmission | null = null;
  preparedIntent: ExchangeSubmission | null = null;
  selectedDelivery = "";
  busy = false; loading = false; error = ""; notice = ""; recoveryBlocked = false;
  readonly key: string;
  private generation = 0;
  private readSerial = 0;
  private disposed = false;
  private readConfirmed = false;
  constructor(readonly transport: ProjectDatasetExchangeTransport, public context: DatasetContext, public detail: DatasetDetail,
    private readonly changed: () => void, private onChanged: () => void | Promise<void>, private readonly storage: Storage,
    private readonly uuid = () => crypto.randomUUID()) {
    this.key = `imbra:project-dataset-exchange:${exchangeScope(context, detail.collection)}`;
    this.verifyDetail(detail);
    try {
      const raw = storage.getItem(this.key);
      if (raw) {
        const saved = JSON.parse(raw) as { pending: unknown; preparedIntent?: unknown; draft: ExchangeDraft; selectedDelivery: string };
        if (!saved || typeof saved !== "object" || typeof saved.selectedDelivery !== "string" || !saved.draft || typeof saved.draft.destination !== "string" || typeof saved.draft.instruction !== "string" || !Array.isArray(saved.draft.requirement_ids) || !Array.isArray(saved.draft.native_refs)) throw new Error("Invalid saved exchange.");
        this.draft = saved.draft;
        this.selectedDelivery = saved.selectedDelivery;
        if (saved.preparedIntent) {
          this.preparedIntent = transport.prepareDatasetExchangeRequest(saved.preparedIntent);
          if (this.preparedIntent.action !== "prepare" || this.preparedIntent.collection !== detail.collection) throw new Error("Invalid prepared request identity.");
        }
        if (saved.pending) {
          this.pending = transport.prepareDatasetExchangeRequest(saved.pending);
          if (this.pending.collection !== detail.collection) throw new Error("Saved request belongs to another collection.");
        }
      }
    } catch { this.recoveryBlocked = true; this.error = "Saved collaborator request data could not be read. Preserve this browser data before submitting another request."; }
  }
  update(context: DatasetContext, detail: DatasetDetail, onChanged: () => void | Promise<void>) {
    if (`imbra:project-dataset-exchange:${exchangeScope(context, detail.collection)}` !== this.key) throw new Error("Exchange context changed account or collection.");
    this.verifyDetail(detail); this.context = context; this.onChanged = onChanged;
    if (detail.revision >= this.detail.revision) this.detail = detail;
  }
  dispose() { this.disposed = true; this.generation++; this.readSerial++; }
  get active() { return !this.disposed; }
  get idle() { return !this.disposed && !this.busy && !this.loading && !this.recoveryBlocked; }
  get canRecover() { return this.idle && supportsDatasetExchange(this.context); }
  get current() { return !this.context.dirty && this.detail.current_plan && this.detail.plan_revision === this.context.plan.revision && this.detail.plan_digest === this.context.plan.digest; }
  get canPrepare() { return this.idle && !this.pending && supportsDatasetExchange(this.context) && this.context.policy.can_manage && this.detail.can_contribute && this.current; }
  get canSend() { return this.canPrepare && this.readConfirmed && this.selected?.delivery.state === "prepared" && this.selected.destination.can_send; }
  get canReconcile() {
    return this.idle && this.readConfirmed && !this.pending && supportsDatasetExchange(this.context) && this.context.policy.can_manage && !!this.selected?.destination.can_reconcile && ["sending", "sent", "uncertain"].includes(this.selected.delivery.state);
  }
  saveDraft() {
    try { this.persist(); }
    catch (error) { this.error = `The request draft could not be saved: ${failure(error)}`; this.changed(); }
  }
  private persist() {
    this.storage.setItem(this.key, JSON.stringify({ pending: this.pending, preparedIntent: this.preparedIntent, draft: this.draft, selectedDelivery: this.selectedDelivery }));
  }
  private verifyDetail(detail: DatasetDetail) {
    if (detail.project !== this.context.project || detail.collection !== this.detail.collection) throw new Error("The workspace returned a different collection.");
  }
  private verifyReadback(value: ExchangeReadback, delivery: string) {
    this.verifyDetail(value.collection);
    const record = value.delivery, document = value.request_document, binding = document.binding;
    if (record.project !== this.context.project || record.collection !== this.detail.collection || record.id !== delivery || binding.project !== this.context.project || binding.collection !== this.detail.collection || binding.plan_digest !== record.plan_digest || binding.plan_revision !== record.plan_revision || binding.task !== record.task || document.operation !== record.operation || value.destination.integration !== record.integration || value.destination.remote_principal !== record.remote_principal) throw new Error("The prepared request does not match this collection, recipient and operation.");
    if (binding.plan_digest !== value.collection.plan_digest || binding.plan_revision !== value.collection.plan_revision || binding.task !== value.collection.task) throw new Error("The request belongs to a different saved project plan.");
    if (this.preparedIntent) {
      const body = this.preparedIntent.body;
      if (body["destination"] !== value.destination.id || body["operation"] !== document.operation || body["instruction"] !== document.instruction || body["expected_revision"] !== binding.content_revision || canonical(body["requirement_ids"]) !== canonical(document.requirement_ids) || canonical(body["native_refs"]) !== canonical(document.native_refs)) throw new Error("The immutable request readback differs from the prepared intent.");
    }
  }
  async load() {
    if (this.busy || this.disposed || !supportsDatasetExchange(this.context)) return;
    const generation = this.generation, serial = ++this.readSerial;
    this.loading = true; this.readConfirmed = false; this.changed();
    try {
      const values = await this.transport.datasetExchangeDestinations(this.context.project);
      if (generation !== this.generation || serial !== this.readSerial) return;
      if (values.project !== this.context.project) throw new Error("The workspace returned another project's destinations.");
      this.destinations = values.destinations;
      if (this.selectedDelivery) {
        const selected = await this.transport.datasetExchangeRead(this.context.project, this.detail.collection, this.selectedDelivery);
        if (generation !== this.generation || serial !== this.readSerial) return;
        if (selected.collection.revision < this.detail.revision) throw new Error("The workspace returned an older collection revision. Refresh to load its current delivery state.");
        this.verifyReadback(selected, this.selectedDelivery); this.selected = selected; this.readConfirmed = true;
        if (selected.collection.revision >= this.detail.revision) this.detail = selected.collection;
      }
    } catch (error) { if (generation === this.generation && serial === this.readSerial) this.error = failure(error); }
    finally { if (generation === this.generation && serial === this.readSerial) { this.loading = false; this.changed(); } }
  }
  async open(delivery: string) {
    if (!this.idle || this.pending) return;
    const previous = this.selectedDelivery;
    const previousIntent = this.preparedIntent;
    try { this.selectedDelivery = delivery; this.preparedIntent = null; this.persist(); }
    catch (error) { this.selectedDelivery = previous; this.preparedIntent = previousIntent; this.error = failure(error); this.changed(); return; }
    this.selected = null; this.observation = null; await this.load();
  }
  async prepare() {
    if (!this.canPrepare) return false;
    const destination = this.destinations.find(item => item.id === this.draft.destination);
    if (!destination?.can_send || !this.draft.instruction.trim() || !this.draft.requirement_ids.length || !this.draft.requirement_ids.every(id => this.detail.spec.requirements.some(item => item.id === id))) {
      this.error = "Choose an available destination, at least one collection requirement, and an instruction."; this.changed(); return false;
    }
    const criteria = this.draft.requirement_ids.map(id => {
      const requirement = this.detail.spec.requirements.find(item => item.id === id)!;
      return `Requirement ${requirement.id}: ${requirement.statement}\nAcceptance: ${requirement.acceptance || "Not specified"}\nExpected fidelity: ${requirement.expected_fidelity}`;
    }).join("\n\n");
    const instruction = `${this.draft.instruction}\n\nSelected collection requirements:\n\n${criteria}`;
    if (instruction.length > 4000) {
      this.error = "The instruction and selected requirement context exceed 4,000 characters. Shorten the instruction or split the request. Nothing was sent; your draft is preserved.";
      this.changed(); return false;
    }
    return this.begin("prepare", { expected_revision: this.detail.revision, destination: destination.id, operation: `dataset-exchange:${this.uuid()}`, requirement_ids: [...this.draft.requirement_ids], instruction, native_refs: structuredClone(this.draft.native_refs) });
  }
  async send() {
    if (!this.canSend || !this.selected) return false;
    return this.begin("send", { expected_revision: this.detail.revision, delivery: this.selected.delivery.id });
  }
  async reconcile() {
    if (!this.canReconcile || !this.selected) return false;
    return this.begin("reconcile", { expected_revision: this.detail.revision, delivery: this.selected.delivery.id });
  }
  private async begin(action: ExchangeAction, body: Record<string, unknown>) {
    if (!this.idle || this.pending) return false;
    const generation = this.generation;
    this.busy = true; this.changed();
    try {
      const value = this.transport.prepareDatasetExchangeRequest({ schema_version: "1.0.0", extensions: {}, collection: this.detail.collection, action, request: `exchange-request:${this.uuid()}`, body });
      await exchangeRequestDigest(this.context.policy.account.account, this.context.project, value);
      if (generation !== this.generation) return false;
      this.pending = value;
      try { this.persist(); } catch (error) { this.pending = null; throw error; }
    } catch (error) { this.error = `Nothing was sent. ${failure(error)}`; return false; }
    finally { if (generation === this.generation) { this.busy = false; this.changed(); } }
    return this.submit(false);
  }
  async recover() {
    if (!this.canRecover || !this.pending) return false;
    return this.submit(true);
  }
  private async verifyIdentity(value: ExchangeIdentity, pending: ExchangeSubmission) {
    if (value.schema_version !== "1.0.0" || value.account !== this.context.policy.account.account || value.project !== this.context.project || value.collection !== pending.collection || value.action !== pending.action || value.request !== pending.request || canonical(value.request_body) !== canonical(pending.body) || value.request_digest !== await exchangeRequestDigest(this.context.policy.account.account, this.context.project, pending)) throw new Error("The response does not confirm the exact saved collaborator request.");
  }
  private async submit(recover: boolean) {
    const pending = this.pending;
    if (!pending) return false;
    const generation = this.generation;
    this.busy = true; this.error = ""; this.notice = ""; this.changed();
    let accepted = false;
    try {
      let receipt: ExchangeReceipt | null = null;
      if (recover) {
        const status = await this.transport.datasetExchangeStatus(this.context.project, pending);
        if (generation !== this.generation) return false;
        await this.verifyIdentity(status, pending);
        if (["accepted", "rejected"].includes(status.state)) {
          if (!status.receipt || status.receipt.outcome !== status.state) throw new Error("The recovery status lacks its terminal receipt.");
          receipt = status.receipt;
        } else if (!["missing", "pending"].includes(status.state) || status.receipt !== null) throw new Error("Unsupported recovery status.");
      }
      // The coordinator resumes this same durable identity; it fences sends
      // before transport. Recovery never creates another operation or request.
      receipt ??= await this.transport.datasetExchangeSubmit(this.context.project, pending);
      if (generation !== this.generation) return false;
      await this.verifyIdentity(receipt, pending);
      if (generation !== this.generation) return false;
      if (receipt.outcome === "rejected") {
        if (!receipt.rejection || receipt.accepted !== null) throw new Error("Invalid definitive rejection receipt.");
        this.notice = `${receipt.rejection.detail} Your request draft is ready to edit.`;
      } else {
        if (receipt.outcome !== "accepted" || !receipt.accepted || receipt.rejection !== null) throw new Error("Invalid accepted collaborator receipt.");
        if (pending.action === "prepare") {
          const result = receipt.accepted as DatasetMutation;
          if (result.project !== this.context.project || result.collection !== pending.collection || result.action !== "delivery" || typeof result.record["id"] !== "string" || result.record["operation"] !== pending.body["operation"]) throw new Error("The prepared delivery differs from the saved request.");
          this.selectedDelivery = result.record["id"];
          this.preparedIntent = pending;
          this.selected = null; this.observation = null;
        } else {
          const result = receipt.accepted as ExchangeResult;
          this.verifyDetail(result.collection);
          if (result.action !== pending.action || result.request !== pending.request || result.request_digest !== receipt.request_digest || result.delivery.id !== pending.body["delivery"] || result.delivery.project !== this.context.project || result.delivery.collection !== pending.collection || canonical(result.request_body) !== canonical(pending.body)) throw new Error("The collaborator result belongs to a different request.");
          if (this.selected) this.verifyReadback({ ...this.selected, collection: result.collection, delivery: result.delivery, request_document: result.request_document }, this.selectedDelivery);
          if (result.collection.revision >= this.detail.revision) this.detail = result.collection;
          this.observation = result.observation;
          if (this.selected) this.selected = { ...this.selected, collection: result.collection, delivery: result.delivery, request_document: result.request_document };
        }
        accepted = true;
      }
      this.pending = null;
      try { this.persist(); } catch (error) { this.pending = pending; throw error; }
      // A terminal rejection can carry a newer revision. Refresh its parent
      // collection before enabling an edited retry, without discarding drafts.
      try { await this.onChanged(); }
      catch (error) { if (generation === this.generation) this.error = `The request outcome is saved, but collection refresh failed. ${failure(error)}`; }
    } catch (error) {
      if (generation === this.generation) this.error = `The outcome is not confirmed. Recover the saved request before creating another. ${failure(error)}`;
      accepted = false;
    } finally {
      if (generation === this.generation) { this.busy = false; this.changed(); }
    }
    if (accepted && generation === this.generation) await this.load();
    return accepted;
  }
}
