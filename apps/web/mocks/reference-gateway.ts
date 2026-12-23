import { ClientGateway, GatewayError } from "../src/gateway.js";
import type {
  ApprovalDecision,
  ArtifactUpload,
  ArtifactRef,
  CommandEnvelope,
  EventPage,
} from "@imbra/client-contracts";
import type {
  ApprovalReceipt,
  ArtifactChunkReceipt,
  CommandReceipt,
  WorkbenchDocument,
} from "../src/workbench-models.js";

const clone = <T>(value: T): T => structuredClone(value);

/** What this host cannot do, said to the person rather than to a developer reading a stack trace. */
const NO_DAEMON =
  "This is the reference demo, which has no daemon on the other end, so files cannot be read here. " +
  "Open the local host instead, with the daemon running.";

export class ReferenceGateway extends ClientGateway {
  private readonly document: WorkbenchDocument;
  /** Where the run fixture lives, when this gateway was given one. */
  private researchRunURL: string | null = null;
  private readonly commandsByKey = new Map<string, CommandReceipt>();
  private readonly uploadOffsets = new Map<string, number>();

  constructor(document: WorkbenchDocument) {
    super();
    this.document = clone(document);
    this.commandsByKey = new Map();
  }

  /**
   * Reading a file needs a daemon, and this gateway is a set of fixtures.
   *
   * Refused in words rather than left to the base class, whose "indexFolder is not implemented" is a
   * method name shown to somebody who dropped a photograph. Nothing is faked in its place: a demo that
   * answered with an invented summary would claim to have read a file it has never seen, and the whole
   * point of this host is that it only shows its bundled sample data.
   */
  override async indexFolder(): Promise<never> {
    throw new Error(NO_DAEMON);
  }

  override async indexArtifact(): Promise<never> {
    throw new Error(NO_DAEMON);
  }

  static async fromURL(url: string | URL, researchRunURL?: string | URL): Promise<ReferenceGateway> {
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) {
      throw new GatewayError(`Reference fixture returned ${response.status}.`, {
        status: response.status,
        code: "fixture_error",
      });
    }
    const gateway = new ReferenceGateway((await response.json()) as WorkbenchDocument);
    if (researchRunURL !== undefined) gateway.researchRunURL = String(researchRunURL);
    return gateway;
  }

  async getWorkbench(): Promise<WorkbenchDocument> {
    return clone(this.document);
  }

  async submitProblem(command: CommandEnvelope): Promise<CommandReceipt> {
    if (!command?.idempotency_key) {
      throw new GatewayError("Problem submission requires an idempotency key.", {
        status: 400,
        code: "invalid_command",
      });
    }
    if (this.commandsByKey.has(command.idempotency_key)) {
      return clone(this.commandsByKey.get(command.idempotency_key)!);
    }
    const objectiveValue = command.payload.objective;
    const objective = typeof objectiveValue === "string" ? objectiveValue.trim() : "";
    if (!objective) {
      throw new GatewayError("Objective is required.", {
        status: 422,
        code: "invalid_problem",
      });
    }
    this.document.problem.objective = objective;
    const acceptance = command.payload.acceptance;
    const wallSeconds = command.payload.wall_seconds;
    if (
      typeof acceptance !== "object" ||
      acceptance === null ||
      Array.isArray(acceptance) ||
      typeof wallSeconds !== "number"
    ) {
      throw new GatewayError("Problem acceptance and wall-time budget are required.", {
        status: 422,
        code: "invalid_problem",
      });
    }
    this.document.problem.acceptance = acceptance;
    this.document.problem.budget.wall_seconds = wallSeconds;
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "accepted",
      revision: this.document.program.revision,
    };
    this.commandsByKey.set(command.idempotency_key, receipt);
    return clone(receipt);
  }

  async submitCommand(command: CommandEnvelope): Promise<CommandReceipt> {
    if (command.command_type === "problem.submit") return this.submitProblem(command);
    const existing = this.commandsByKey.get(command.idempotency_key);
    if (existing) return clone(existing);
    const receipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "accepted",
      revision: command.expected_revision ?? this.document.execution.revision,
    };
    this.commandsByKey.set(command.idempotency_key, receipt);
    return clone(receipt);
  }

  async decideApproval(decision: ApprovalDecision): Promise<ApprovalReceipt> {
    const index = this.document.approvals.findIndex(
      (item) => item.approval_id === decision.approval_id,
    );
    if (index < 0) {
      throw new GatewayError("Approval is no longer pending.", {
        status: 409,
        code: "stale_approval",
      });
    }
    this.document.approvals.splice(index, 1);
    return {
      decision_id: decision.decision_id,
      approval_id: decision.approval_id,
      state: decision.state,
      revision: this.document.execution.revision + 1,
    };
  }

  async replayEvents(cursor: string | null): Promise<EventPage> {
    const page = clone(this.document.event_page);
    if (cursor === page.next_cursor) {
      page.events = [];
      page.has_more = false;
    }
    return page;
  }

  /**
   * The reference run, from a fixture beside the workbench one.
   *
   * Fetched rather than bundled, and only when a panel asks: it is a few hundred kilobytes of decoded
   * measurements, and the demo should not pay for it before somebody opens the workbench. A fixture
   * that cannot be fetched is reported as a gateway error, which is what the panels' error state
   * exists to show — the failing request, named.
   */
  async getResearchRun(_runId: string): Promise<unknown> {
    if (this.researchRunURL === null) {
      throw new GatewayError("This gateway carries no research run fixture.", {
        status: 404,
        code: "fixture_missing",
      });
    }
    const response = await fetch(this.researchRunURL, { credentials: "same-origin" });
    if (!response.ok) {
      throw new GatewayError(`Research run fixture returned ${response.status}.`, {
        status: response.status,
        code: "fixture_error",
      });
    }
    const document = (await response.json()) as Record<string, unknown>;
    // Only add panel data. Keep the run's identifier and provenance intact.
    const wells = await this.fetchWells();
    if (!wells) return document;
    const { matrices, images, sections, gaps } = wells;
    return { ...document, wells: wells.wells, matrices, images, sections, gaps };
  }

  /** The synthetic well fixture, or nothing. A demo without it shows the panel's empty state. */
  private async fetchWells(): Promise<Record<string, unknown> | null> {
    if (this.researchRunURL === null) return null;
    try {
      const url = this.researchRunURL.replace(/research-run\.reference\.json$/, "well-logs.reference.json");
      if (url === this.researchRunURL) return null;
      const response = await fetch(url, { credentials: "same-origin" });
      if (!response.ok) return null;
      return (await response.json()) as Record<string, unknown>;
    } catch {
      // A missing well fixture costs the well panel and nothing else; the run still renders.
      return null;
    }
  }

  /**
   * No bytes, and saying so rather than throwing.
   *
   * This gateway serves a document, not a store: it knows an artifact's identity, size and digest and
   * has nothing to hand over. An empty URL is what the base class already means by "this gateway
   * serves none", and `renderArtifacts` reads it that way. Throwing instead took the whole render down
   * and left the demo host marked as disconnected from a daemon it never had.
   */
  artifactUrl(_artifactId: string): string {
    return "";
  }

  async getArtifact(artifactId: string): Promise<ArtifactRef> {
    const artifact = this.document.artifacts.find((item) => item.artifact_id === artifactId);
    if (!artifact) {
      throw new GatewayError("Artifact not found.", {
        status: 404,
        code: "artifact_not_found",
      });
    }
    return clone(artifact);
  }

  async uploadArtifactChunk(
    upload: ArtifactUpload,
    content: Uint8Array,
  ): Promise<ArtifactChunkReceipt> {
    const current = this.uploadOffsets.get(upload.upload_id) ?? 0;
    if (upload.offset !== current || content.byteLength !== upload.length) {
      throw new GatewayError("Artifact upload offset is stale.", {
        status: 409,
        code: "stale_upload_offset",
      });
    }
    const next = current + content.byteLength;
    this.uploadOffsets.set(upload.upload_id, next);
    return {
      upload_id: upload.upload_id,
      artifact_id: upload.artifact.artifact_id,
      accepted_offset: current,
      next_offset: next,
      complete: next === upload.total_length,
    };
  }
}
