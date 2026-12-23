import { createHash } from "node:crypto";

export const ACTION_SCHEMA_VERSION = "1.0.0" as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export function canonicalJson(value: unknown): string {
  const normalize = (item: unknown): JsonValue => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(normalize);
    if (typeof item === "object") {
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError("Value is not a plain canonical JSON object");
      }
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>)
          .filter(([, child]) => child !== undefined)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, child]) => [key, normalize(child)]),
      );
    }
    throw new TypeError(`Value is not canonical JSON: ${typeof item}`);
  };
  return JSON.stringify(normalize(value));
}

export function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export interface CapabilityDescriptor {
  id: string;
  title: string;
  description: string;
  ownerProject: string;
  schemaUris: string[];
  actionIds: string[];
  maturity: "experimental" | "development" | "supported";
  costClass: "free" | "bounded" | "variable";
  authorityScopes: string[];
  examples: Array<Record<string, JsonValue>>;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export interface ActionEffect {
  sideEffect: "none" | "filesystem" | "process" | "network" | "credential" | "external";
  paths?: string[];
  networkHosts?: string[];
  credentialNames?: string[];
  estimatedCostUsd?: number;
  summary: string;
}

export interface ActionContext {
  sessionId: string;
  actionId: string;
  principalId: string;
  signal: AbortSignal;
}

export interface ActionDefinition {
  id: string;
  capabilityId: string;
  title: string;
  description: string;
  inputSchema: Record<string, JsonValue>;
  outputSchema: Record<string, JsonValue>;

  maximumDurationMs?: number;
  inspect(input: Record<string, JsonValue>): ActionEffect;
  execute(input: Record<string, JsonValue>, context: ActionContext): Promise<JsonValue>;
}

export interface AuthorityGrant {
  id: string;
  principalId: string;
  actionIds: string[];
  capabilityIds: string[];
  workspaceRoots: string[];
  networkHosts: string[];
  credentialNames: string[];
  maximumCostUsd: number;
  expiresAt: string;
  issuedAt: string;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export interface ApprovalGrant {
  id: string;
  authorityId: string;
  requestDigest: string;
  expiresAt: string;
  issuedAt: string;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export interface ActionRequest {
  id: string;
  sessionId: string;
  actionId: string;
  principalId: string;
  input: Record<string, JsonValue>;
  idempotencyKey: string;
  dryRun?: boolean;
  approval?: ApprovalGrant;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export type ActionState =
  | "proposed"
  | "denied"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "interrupted";

export interface AuthorityDecision {
  allowed: boolean;
  reasons: string[];
  effect: ActionEffect;
  authorityDigest: string;
}

export interface ActionReceipt {
  id: string;
  requestId: string;
  sessionId: string;
  actionId: string;
  idempotencyKey: string;
  state: ActionState;
  requestDigest: string;
  inputDigest: string;
  resultDigest?: string;
  authorityDecision: AuthorityDecision;
  approvalId?: string;
  startedAt: string;
  completedAt: string;
  previousReceiptDigest?: string;
  receiptDigest: string;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export interface ActionResult {
  state: ActionState;
  output?: JsonValue;
  error?: { code: string; message: string };
  receipt: ActionReceipt;
  replayed: boolean;
}

export interface ActionEvent {
  sessionId: string;
  sequence: number;
  type: string;
  occurredAt: string;
  payload: Record<string, JsonValue>;
  previousEventDigest?: string;
  eventDigest: string;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export interface ActionStoreState {
  events: ActionEvent[];
  results: Record<string, ActionResult>;
  usedApprovalIds: string[];
  receiptHead?: string;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}
