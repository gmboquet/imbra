/** Search providers and the per-model search policy supplied by the runtime. */

export interface SearchKind {
  protocol: string;
  /** The service's own name, the same in every language: what a new engine of this kind is called. */
  name: string;
  /** The daemon's description of the kind, used where this client has no name of its own for it. */
  label: string;
  /** Whether it needs an API key. */
  key: boolean;
  /** Settings beyond the key: Google's search engine id (`cx`). */
  options: string[];
  /** Where its service answers, when that is fixed. */
  endpoint: string | null;
  /** Who a query sent to it reaches, when that is a company. */
  company: string | null;
}

export interface SearchEngine {
  id: string;
  revision: number;
  label: string;
  protocol: string;
  endpoint: string;
  local: boolean;
  enabled: boolean;
  credential: "not_required" | "missing" | "configured";
  /** Where its queries go and who receives them, in the daemon's words. */
  sendsTo: string;
  /** The last test of this revision, if there was one. */
  check: { ok: boolean; summary: string } | null;
}

export interface ModelSetting {
  search: boolean;
  /** Engine ids; null for every engine. */
  engines: string[] | null;
}

export interface SearchPolicy {
  revision: number;
  order: string[];
  default: ModelSetting;
  models: Record<string, ModelSetting>;
}

export interface SearchModel {
  /** `provider:model`, as a session names the model it runs. */
  key: string;
  model: string;
  /** The configured provider's id, or a saved connection's label. */
  provider: string;
  local: boolean;
  /** A saved model connection, which may name the same model the local runtime lists. */
  connection: boolean;
}

export interface WebSearchSettings {
  kinds: SearchKind[];
  /** In the order they are tried. */
  engines: SearchEngine[];
  policy: SearchPolicy;
  models: SearchModel[];
  /** What the daemon said about settings it could not read, if anything. */
  notice: string | null;
}

const record = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid web search settings.");
  return value as Record<string, unknown>;
};
const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Error("Invalid web search settings.");
  return value;
};
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function setting(value: unknown): ModelSetting {
  const row = record(value);
  if (row["search"] !== true) return { search: false, engines: null };
  return { search: true, engines: Array.isArray(row["engines"]) ? strings(row["engines"]) : null };
}

/** The published section, checked; an incompatible daemon is refused rather than half drawn. */
export function readWebSearch(value: unknown): WebSearchSettings {
  const raw = record(value);
  if (raw["schema_version"] !== "1.0.0" || !Array.isArray(raw["engines"]) || !Array.isArray(raw["kinds"])) {
    throw new Error("Web search settings need a compatible daemon.");
  }
  const policy = record(raw["policy"]);
  const revision = policy["revision"];
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid web search settings.");
  return {
    kinds: raw["kinds"].map((value) => {
      const kind = record(value);
      return { protocol: text(kind["protocol"]), name: typeof kind["name"] === "string" ? kind["name"] : text(kind["label"]), label: text(kind["label"]), key: kind["key"] === true, options: strings(kind["option_fields"]),
        endpoint: typeof kind["endpoint"] === "string" ? kind["endpoint"] : null, company: typeof kind["company"] === "string" ? kind["company"] : null };
    }),
    engines: raw["engines"].map((value) => {
      const row = record(value);
      // A private credential in a public row is a daemon fault; it is refused, never drawn.
      if ("credentials" in row) throw new Error("The web search settings included private credentials.");
      const engineRevision = row["revision"];
      if (typeof engineRevision !== "number" || !Number.isSafeInteger(engineRevision) || engineRevision < 1) throw new Error("Invalid web search settings.");
      const check = row["last_check"] === null || row["last_check"] === undefined ? null : record(row["last_check"]);
      const credential = row["credential_status"];
      return {
        id: text(row["connection_id"]), revision: engineRevision, label: text(row["label"]), protocol: text(row["protocol"]), endpoint: text(row["endpoint"]),
        local: row["local"] === true, enabled: row["enabled"] !== false,
        credential: credential === "configured" || credential === "missing" ? credential : "not_required",
        sendsTo: typeof row["sends_to"] === "string" ? row["sends_to"] : text(row["endpoint"]),
        // A check of an earlier revision says nothing about this one.
        check: check && check["connection_revision"] === engineRevision ? { ok: check["status"] === "ok", summary: typeof check["summary"] === "string" ? check["summary"] : "" } : null,
      };
    }),
    policy: {
      revision,
      order: strings(policy["order"]),
      default: setting(policy["default"] ?? { search: true, engines: null }),
      models: Object.fromEntries(Object.entries(record(policy["models"] ?? {})).map(([key, held]) => [key, setting(held)])),
    },
    models: (Array.isArray(raw["models"]) ? raw["models"] : []).flatMap((value) => {
      const row = record(value);
      if (typeof row["key"] !== "string" || typeof row["model"] !== "string") return [];
      return [{ key: row["key"], model: row["model"], provider: typeof row["provider"] === "string" ? row["provider"] : "", local: row["local"] === true, connection: row["connection"] === true }];
    }),
    notice: typeof raw["notice"] === "string" ? raw["notice"] : null,
  };
}

/** A model row's choice: the setting for every model, every engine, only some, or none. */
export type SearchChoice = "inherit" | "every" | "some" | "off";

export function choiceOf(held: ModelSetting | undefined): SearchChoice {
  if (!held) return "inherit";
  if (!held.search) return "off";
  return held.engines === null ? "every" : "some";
}

/**
 * The policy with one row changed: `key` null is the row for every model, and a null setting takes a
 * model's own setting away, so it follows that row again.
 */
export function withSetting(policy: SearchPolicy, key: string | null, next: ModelSetting | null): SearchPolicy {
  if (key === null) return { ...policy, default: next ?? { search: true, engines: null } };
  const models = { ...policy.models };
  if (next === null) delete models[key];
  else models[key] = next;
  return { ...policy, models };
}

/** The setting a choice stands for; `some` starts from the engines the row could already use. */
export function settingFor(choice: Exclude<SearchChoice, "inherit">, engines: readonly SearchEngine[], from: ModelSetting): ModelSetting {
  if (choice === "off") return { search: false, engines: null };
  if (choice === "every") return { search: true, engines: null };
  return { search: true, engines: from.search && from.engines !== null ? [...from.engines] : engines.map((engine) => engine.id) };
}

/** The whole order with one engine moved a place up (-1) or down (1). */
export function moved(engines: readonly SearchEngine[], id: string, by: -1 | 1): string[] {
  const order = engines.map((engine) => engine.id);
  const at = order.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return order;
  [order[at], order[to]] = [order[to]!, order[at]!];
  return order;
}

/** What `PUT /v1/web-search` takes. */
export function policyBody(policy: SearchPolicy): { expected_revision: number; order: string[]; default: ModelSetting; models: Record<string, ModelSetting> } {
  return { expected_revision: policy.revision, order: [...policy.order], default: policy.default, models: policy.models };
}

/** The browser engines' own addresses, the only ones the daemon takes for that kind. */
export const BROWSER_SITES = ["https://duckduckgo.com", "https://www.google.com", "https://www.bing.com"] as const;

const loopback = (address: string): boolean => {
  try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(address).hostname); } catch { return false; }
};

/**
 * What a new engine is called: its service's name, and for a browser engine the site it opens. It is
 * also the name a model is given for it, so it stays the service's own rather than a translation.
 */
export function engineLabel(kind: SearchKind, address: string): string {
  if (kind.protocol !== "browser") return kind.name;
  try { return `${kind.name} (${new URL(address).hostname.replace(/^www\./, "")})`; } catch { return kind.name; }
}

/**
 * A new engine, as `PUT /v1/connections/{id}` takes it, or what is missing from the form.
 *
 * `problem` is a message key, so the view says it in the reader's language. A keyed kind's address is
 * its service's own; only a SearXNG server, Wikipedia (for another language's wiki) and the browser
 * engines take one from the person.
 */
export function engineSave(kind: SearchKind, fields: { key?: string; address?: string; cx?: string }):
  { body: Record<string, unknown> | null; problem: "websearch.needsKey" | "websearch.needsAddress" | "websearch.needsEngineId" | null } {
  const address = (kind.key ? kind.endpoint : fields.address?.trim() || kind.endpoint) ?? "";
  let valid = false;
  try { valid = ["http:", "https:"].includes(new URL(address).protocol); } catch { valid = false; }
  if (!valid) return { body: null, problem: "websearch.needsAddress" };
  const key = fields.key?.trim() ?? "";
  if (kind.key && key === "") return { body: null, problem: "websearch.needsKey" };
  const cx = fields.cx?.trim() ?? "";
  if (kind.options.includes("cx") && cx === "") return { body: null, problem: "websearch.needsEngineId" };
  return {
    problem: null,
    body: {
      expected_revision: 0, label: engineLabel(kind, address), category: "search", protocol: kind.protocol, endpoint: address.replace(/\/$/, ""),
      local: loopback(address), enabled: true, auth_type: kind.key ? "api_key" : "none", model: null, capabilities: null,
      options: kind.options.includes("cx") ? { cx } : {},
      ...(kind.key ? { credentials: { api_key: key } } : {}),
    },
  };
}

/** A new engine's id: the kind's name and a few random letters, as the connection ids here are made. */
export function engineId(protocol: string): string {
  return `search-${protocol.replace(/[^a-z0-9]+/g, "-")}-${crypto.randomUUID().slice(0, 8)}`;
}
