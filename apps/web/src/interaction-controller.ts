import type {
  Authority,
  ClientSession,
  CommandEnvelope,
  JsonObject,
} from "@imbra/client-contracts";
import type { ClientGateway } from "./gateway.js";
import { EventProjection, replayAvailableEvents } from "./event-replay.js";
import { projectInteraction, type InteractionEntry } from "./interaction-model.js";

const timestamp = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const id = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

export class InteractionController {
  private readonly gateway: ClientGateway;
  private session: ClientSession;
  private readonly projection: EventProjection;

  constructor(gateway: ClientGateway, session: ClientSession) {
    this.gateway = gateway;
    this.session = structuredClone(session);
    this.projection = new EventProjection(session.event_cursor);
  }

  async submit(
    commandType: string,
    targetID: string,
    payload: JsonObject,
    {
      scope,
      expectedRevision = null,
      authority = this.session.authority,
      deadlineMilliseconds = 60_000,
    }: {
      scope: string;
      expectedRevision?: number | null;
      authority?: Authority;
      deadlineMilliseconds?: number;
    },
  ) {
    if (!commandType.trim() || !targetID.trim() || !scope.trim()) {
      throw new TypeError("command type, target, and scope are required");
    }
    if (!this.session.authority.writable_scopes.includes(scope)) {
      throw new PermissionError(`Session cannot write scope ${scope}.`);
    }
    if (
      !Number.isSafeInteger(deadlineMilliseconds) ||
      deadlineMilliseconds <= 0 ||
      deadlineMilliseconds > 86_400_000
    ) {
      throw new RangeError("command deadline must be between 1 ms and 24 hours");
    }
    if (
      expectedRevision !== null &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    ) {
      throw new RangeError("expected revision must be a non-negative safe integer");
    }
    if (!authorityIsSubset(authority, this.session.authority)) {
      throw new PermissionError("Command authority cannot exceed the active session.");
    }
    const issuedAt = timestamp();
    const commandID = id("command");
    const envelope: CommandEnvelope = {
      schema_version: "1.0.0",
      command_id: commandID,
      client_request_id: id("client"),
      idempotency_key: `${commandType}:${commandID}`,
      command_type: commandType,
      target_id: targetID,
      scope,
      payload,
      authority,
      issued_at: issuedAt,
      deadline: new Date(Date.now() + deadlineMilliseconds).toISOString().replace(/\.\d{3}Z$/, "Z"),
      expected_revision: expectedRevision,
      extensions: { "imbra.app:surface": "web" },
    };
    return this.gateway.submitCommand(envelope);
  }

  cancel(targetID: string, scope: string, expectedRevision: number | null = null) {
    return this.submit(
      "work.cancel",
      targetID,
      { reason: "user_requested" },
      { scope, expectedRevision },
    );
  }

  async resume(): Promise<InteractionEntry[]> {
    const before = this.projection.snapshot().events.length;
    const snapshot = await replayAvailableEvents(this.gateway, this.projection);
    this.session = { ...this.session, event_cursor: snapshot.cursor };
    return snapshot.events.slice(before).map(projectInteraction);
  }
}

export class PermissionError extends Error {}

const authorityIsSubset = (candidate: Authority, session: Authority): boolean => {
  const subset = (values: readonly string[], allowed: readonly string[]) => {
    const allowlist = new Set(allowed);
    return values.every((value) => allowlist.has(value));
  };
  return (
    subset(candidate.principals, session.principals) &&
    subset(candidate.readable_scopes, session.readable_scopes) &&
    subset(candidate.writable_scopes, session.writable_scopes) &&
    subset(candidate.allowed_effects, session.allowed_effects) &&
    subset(candidate.approvals, session.approvals)
  );
};
