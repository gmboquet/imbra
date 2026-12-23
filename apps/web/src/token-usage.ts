import type { EventEnvelope } from "@imbra/client-contracts";

/** Optional gateway extension. Cumulative ledger snapshots are never additive. */
export interface TokenReceipt {
  schema: "imbra.token-accounting/1";
  ledgerId: string; revision: number; requestId: string;
  phase: "reserved" | "settled";
  provider: string; model: string; servedModel?: string; modelVersion?: string;
  responseObserved: boolean; dispatched?: boolean;
  promptEstimate: number; outputReservation: number;
  reported: { inputTokens?: number; outputTokens?: number };
  completeness: "pending" | "complete" | "partial" | "missing";
  chargedTokens: number; reportedTokens: number; conservativeTokens: number;
  debitedTokens: number; reservedTokens: number; remainingTokens: number;
  limit: number; overshootTokens: number; missingUsageCalls: number;
  context: { basis: string; windowTokens?: number; inputLimit: number;
    estimatedBefore: number; estimatedAfter: number; droppedMessages: number };
}
export interface TokenUsage {
  ledgers: TokenReceipt[];
  requests: TokenReceipt[];
  limited: boolean;
  unavailable: boolean;
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const name = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 1024;
export const tokenCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const counters = ["revision", "promptEstimate", "outputReservation", "chargedTokens", "reportedTokens", "conservativeTokens",
  "debitedTokens", "reservedTokens", "remainingTokens", "limit", "overshootTokens", "missingUsageCalls"] as const;

export function tokenReceipt(value: unknown): TokenReceipt | null {
  if (!object(value) || value["schema"] !== "imbra.token-accounting/1" ||
      !["ledgerId", "requestId", "provider", "model"].every(k => name(value[k])) ||
      !counters.every(k => tokenCount(value[k])) || typeof value["responseObserved"] !== "boolean" ||
      !["reserved", "settled"].includes(String(value["phase"])) ||
      !["pending", "complete", "partial", "missing"].includes(String(value["completeness"]))) return null;
  if (value["dispatched"] !== undefined && typeof value["dispatched"] !== "boolean") return null;
  const reported = value["reported"], context = value["context"];
  if (!object(reported) || !object(context) || context["basis"] !== "utf8_bytes_div_3_plus_framing" ||
      !["inputLimit", "estimatedBefore", "estimatedAfter", "droppedMessages"].every(k => tokenCount(context[k]))) return null;
  for (const key of ["inputTokens", "outputTokens"]) if (reported[key] !== undefined && !tokenCount(reported[key])) return null;
  if (context["windowTokens"] !== undefined && !tokenCount(context["windowTokens"])) return null;
  for (const key of ["servedModel", "modelVersion"]) if (value[key] !== undefined && !name(value[key])) return null;
  const present = Number(reported["inputTokens"] !== undefined) + Number(reported["outputTokens"] !== undefined);
  if ((value["phase"] === "reserved") !== (value["completeness"] === "pending") ||
      (value["completeness"] === "complete" && present !== 2) ||
      (value["completeness"] === "partial" && present !== 1) ||
      (["pending", "missing"].includes(String(value["completeness"])) && present !== 0)) return null;
  // Copy only public receipt fields; do not retain arbitrary provider payloads in the chat archive.
  return {
    schema: "imbra.token-accounting/1", ledgerId: String(value["ledgerId"]), requestId: String(value["requestId"]),
    phase: value["phase"] as TokenReceipt["phase"], provider: String(value["provider"]), model: String(value["model"]),
    ...(value["dispatched"] === undefined ? {} : { dispatched: value["dispatched"] as boolean }),
    responseObserved: value["responseObserved"], completeness: value["completeness"] as TokenReceipt["completeness"],
    ...Object.fromEntries(counters.map(k => [k, value[k]])) as Pick<TokenReceipt, typeof counters[number]>,
    ...(value["servedModel"] === undefined ? {} : { servedModel: String(value["servedModel"]) }),
    ...(value["modelVersion"] === undefined ? {} : { modelVersion: String(value["modelVersion"]) }),
    reported: { ...(reported["inputTokens"] === undefined ? {} : { inputTokens: reported["inputTokens"] as number }),
      ...(reported["outputTokens"] === undefined ? {} : { outputTokens: reported["outputTokens"] as number }) },
    context: { basis: String(context["basis"]), inputLimit: context["inputLimit"] as number,
      estimatedBefore: context["estimatedBefore"] as number, estimatedAfter: context["estimatedAfter"] as number,
      droppedMessages: context["droppedMessages"] as number,
      ...(context["windowTokens"] === undefined ? {} : { windowTokens: context["windowTokens"] as number }) },
  };
}

/** Delegates keep their enclosing run identity and share its ledger. */
export function accountingPayload(event: Pick<EventEnvelope, "event_type" | "payload">): unknown | undefined {
  let type = event.event_type, payload: unknown = event.payload;
  for (let depth = 0; depth < 16 && object(payload); depth++) {
    if (type === "usage_accounting") return payload["accounting"] ?? null;
    if (type !== "delegation_event" || !object(payload["event"])) return undefined;
    payload = payload["event"];
    type = String((payload as Record<string, unknown>)["type"]);
  }
  return undefined;
}

/** Merge replay windows by receipt identity/revision, preserving the shared snapshot. */
export function mergeTokenUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a && !b) return undefined;
  const ledgers = new Map<string, TokenReceipt>(), requests = new Map<string, TokenReceipt>();
  let unavailable = !!(a?.unavailable || b?.unavailable);
  const newer = (map: Map<string, TokenReceipt>, key: string, receipt: TokenReceipt): void => {
    const held = map.get(key);
    if (!held || held.revision < receipt.revision) map.set(key, receipt);
    else if (held.revision === receipt.revision && JSON.stringify(held) !== JSON.stringify(receipt)) unavailable = true;
  };
  for (const summary of [a, b]) {
    if (!summary) continue;
    for (const raw of [...(Array.isArray(summary.ledgers) ? summary.ledgers : []), ...(Array.isArray(summary.requests) ? summary.requests : [])]) {
      const receipt = tokenReceipt(raw);
      if (!receipt) { unavailable = true; continue; }
      newer(ledgers, receipt.ledgerId, receipt);
    }
    for (const raw of Array.isArray(summary.requests) ? summary.requests : []) {
      const receipt = tokenReceipt(raw);
      if (receipt) newer(requests, JSON.stringify([receipt.ledgerId, receipt.requestId]), receipt);
    }
  }
  const details = [...requests.values()].sort((x, y) => y.revision - x.revision || x.ledgerId.localeCompare(y.ledgerId));
  return { ledgers: [...ledgers.values()], requests: details.slice(0, 200),
    limited: !!(a?.limited || b?.limited || details.length > 200), unavailable };
}

export function tokenUsageByRun(events: readonly EventEnvelope[]): Map<string, TokenUsage> {
  const result = new Map<string, TokenUsage>();
  for (const event of events) {
    const raw = accountingPayload(event);
    if (raw === undefined) continue;
    const receipt = tokenReceipt(raw);
    result.set(event.subject_id, mergeTokenUsage(result.get(event.subject_id), {
      ledgers: receipt ? [receipt] : [], requests: receipt ? [receipt] : [], limited: false, unavailable: !receipt,
    })!);
  }
  return result;
}
