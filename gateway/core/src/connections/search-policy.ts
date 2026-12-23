import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sameLocalModel } from "../agent/model-roster.js";
import { withDirectoryLock } from "../gateway/directory-lock.js";
import { SEARCH_KINDS, SEARCH_PROTOCOLS, searchRecipient } from "./search-engines.js";
import { ConnectionStore } from "./store.js";
import { ConnectionError, type ConnectionCredentials, type ConnectionRecord, type PublicConnection } from "./types.js";

export interface ModelSearchSetting {

  search: boolean;

  engines: string[] | null;
}

export interface WebSearchPolicy {
  version: 1;

  revision: number;
  updated_at: string | null;

  order: string[];

  default: ModelSearchSetting;

  models: Record<string, ModelSearchSetting>;
}

export function defaultPolicy(): WebSearchPolicy {
  return { version: 1, revision: 0, updated_at: null, order: [], default: { search: true, engines: null }, models: {} };
}

export const sessionModelKey = (provider: string, model: string): string => `${provider}:${model}`;

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const bad = (message: string): never => { throw new ConnectionError(422, "invalid_web_search", message); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function engineIds(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length > 100 || value.some((id) => typeof id !== "string" || !ID.test(id))) return bad(`${name} must list engine ids.`);
  return [...new Set(value as string[])];
}

function setting(value: unknown, name: string): ModelSearchSetting {
  if (!object(value) || Object.keys(value).some((key) => key !== "search" && key !== "engines") || typeof value["search"] !== "boolean") {
    return bad(`${name} must say whether search is on, and with which engines.`);
  }
  if (!value["search"]) return { search: false, engines: null };
  return { search: true, engines: value["engines"] === null || value["engines"] === undefined ? null : engineIds(value["engines"], `${name}'s engines`) };
}

function modelKey(key: string): string {

  if (key.length < 3 || key.length > 300 || key.indexOf(":") < 1 || /[\u0000-\u001f\u007f]/.test(key)) return bad(`"${key.slice(0, 60)}" does not name a model as provider:model.`);
  return key;
}

export function readPolicy(value: unknown): Omit<WebSearchPolicy, "version" | "revision" | "updated_at"> {
  if (!object(value)) return bad("Web search settings must be an object.");
  const models = value["models"] ?? {};
  if (!object(models) || Object.keys(models).length > 500) return bad("models must map provider:model to a setting.");
  return {
    order: engineIds(value["order"] ?? [], "order"),
    default: setting(value["default"] ?? { search: true, engines: null }, "default"),
    models: Object.fromEntries(Object.entries(models).map(([key, held]) => [modelKey(key), setting(held, key)])),
  };
}

export class WebSearchPolicyStore {
  readonly path: string;
  constructor(readonly cwd: string) { this.path = join(cwd, ".imbra-gateway", "daemon", "web-search.json"); }

  async read(): Promise<WebSearchPolicy> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultPolicy();
      throw new ConnectionError(503, "web_search_unavailable", "The saved web search settings cannot be read.");
    }
    try {
      const held = JSON.parse(text) as Record<string, unknown>;
      const revision = held["revision"];
      if (held["version"] !== 1 || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) throw new Error("not a policy");
      return { version: 1, revision, updated_at: typeof held["updated_at"] === "string" ? held["updated_at"] : null, ...readPolicy(held) };
    } catch {
      throw new ConnectionError(503, "web_search_unavailable", "The saved web search settings are damaged and must be saved again.");
    }
  }

  async put(input: unknown, engines: ReadonlySet<string>): Promise<WebSearchPolicy> {
    if (!object(input)) return bad("Web search settings must be an object.");
    const { expected_revision: expected, ...fields } = input;
    if (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0) return bad("expected_revision must be a non-negative integer.");
    if (Object.keys(fields).some((key) => !["order", "default", "models"].includes(key))) return bad("Send only order, default and models.");
    const checked = readPolicy(fields);
    const known = (ids: string[] | null) => ids === null ? null : ids.filter((id) => engines.has(id));
    const keep = (value: ModelSearchSetting): ModelSearchSetting => value.search ? { search: true, engines: known(value.engines) } : value;
    await mkdir(dirname(this.path), { recursive: true });
    return withDirectoryLock(`${this.path}.lock`, async () => {
      const held = await this.read().catch((error) => {

        if (error instanceof ConnectionError && error.code === "web_search_unavailable") return { ...defaultPolicy(), revision: expected };
        throw error;
      });
      if (held.revision !== expected) throw new ConnectionError(409, "stale_web_search", "The web search settings changed. Refresh and choose again.");
      const saved: WebSearchPolicy = {
        version: 1, revision: held.revision + 1, updated_at: new Date().toISOString(),
        order: checked.order.filter((id) => engines.has(id)),
        default: keep(checked.default),
        models: Object.fromEntries(Object.entries(checked.models).map(([key, value]) => [key, keep(value)])),
      };
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      try {
        const file = await open(temporary, "wx", 0o600);
        try { await file.writeFile(JSON.stringify(saved, null, 2)); await file.sync(); } finally { await file.close(); }
        await rename(temporary, this.path);
      } finally {
        await rm(temporary, { force: true });
      }
      return saved;
    });
  }
}

export function settingFor(policy: WebSearchPolicy, session: { provider: string; model: string; local?: boolean }): { setting: ModelSearchSetting; own: boolean } {
  const exact = policy.models[sessionModelKey(session.provider, session.model)];
  if (exact) return { setting: exact, own: true };
  if (session.local) {
    for (const [key, held] of Object.entries(policy.models)) {
      const cut = key.indexOf(":");
      if (key.slice(0, cut) === session.provider && sameLocalModel(key.slice(cut + 1), session.model)) return { setting: held, own: true };
    }
  }
  return { setting: policy.default, own: false };
}

export function inSearchOrder<T extends { record: Pick<ConnectionRecord, "connection_id" | "created_at"> }>(engines: readonly T[], order: readonly string[]): T[] {
  const place = (id: string) => { const at = order.indexOf(id); return at < 0 ? order.length : at; };
  return [...engines].sort((a, b) => place(a.record.connection_id) - place(b.record.connection_id) || a.record.created_at.localeCompare(b.record.created_at));
}

export interface SearchResolution {

  key: string;

  engines: Array<{ record: ConnectionRecord; credentials: ConnectionCredentials }>;

  because?: string;
}

export async function searchEnginesFor(
  cwd: string,
  session: { provider: string; model: string; local?: boolean },
  stores: { connections?: Pick<ConnectionStore, "enabledOf">; policy?: Pick<WebSearchPolicyStore, "read"> } = {},
): Promise<SearchResolution> {
  const key = sessionModelKey(session.provider, session.model);
  let policy: WebSearchPolicy;
  try {
    policy = await (stores.policy ?? new WebSearchPolicyStore(cwd)).read();
  } catch {
    return { key, engines: [], because: "the web search settings could not be read" };
  }
  const { setting, own } = settingFor(policy, session);
  if (!setting.search) return { key, engines: [], because: own ? "search is off for this model" : "search is off for every model" };
  let enabled: Array<{ record: ConnectionRecord; credentials: ConnectionCredentials }>;
  try {
    enabled = await (stores.connections ?? new ConnectionStore(cwd)).enabledOf("search");
  } catch {
    return { key, engines: [], because: "the search engines could not be read" };
  }
  const allowed = setting.engines === null ? enabled : enabled.filter((engine) => setting.engines!.includes(engine.record.connection_id));
  return { key, engines: inSearchOrder(allowed, policy.order), ...(allowed.length === 0 ? { because: enabled.length === 0 ? "no search engine has been added" : "none of the engines added is allowed for this model" } : {}) };
}

export interface SessionModel {
  key: string;

  provider: string;
  model: string;
  local: boolean;
  label: string;

  connection?: true;
}

export interface WebSearchSettingsDocument {
  schema_version: "1.0.0";

  kinds: Array<{ protocol: string; name: string; label: string; key: boolean; option_fields: string[]; endpoint: string | null; company: string | null }>;

  engines: Array<PublicConnection & { sends_to: string }>;
  policy: WebSearchPolicy;
  models: SessionModel[];

  notice?: string;
}

export async function webSearchSettings(input: { cwd: string; connections: Pick<ConnectionStore, "list">; models: readonly SessionModel[]; policy?: WebSearchPolicyStore }): Promise<WebSearchSettingsDocument> {
  let notice: string | undefined;
  const policy = await (input.policy ?? new WebSearchPolicyStore(input.cwd)).read().catch((error: unknown) => {
    if (!(error instanceof ConnectionError) || error.code !== "web_search_unavailable") throw error;

    notice = `${error.message} Until then no model searches the web.`;
    return defaultPolicy();
  });
  const engines = (await input.connections.list()).filter((row) => row.category === "search");
  const ids = new Set(engines.map((row) => row.connection_id));
  const known = (value: ModelSearchSetting): ModelSearchSetting => value.search && value.engines ? { search: true, engines: value.engines.filter((id) => ids.has(id)) } : value;
  return {
    schema_version: "1.0.0",
    kinds: SEARCH_PROTOCOLS.map((definition) => {
      const kind = SEARCH_KINDS[definition.protocol]!;
      return { protocol: definition.protocol, name: kind.name, label: definition.label, key: kind.key, option_fields: [...definition.option_fields], endpoint: kind.endpoint, company: kind.company };
    }),
    engines: inSearchOrder(engines.map((row) => ({ row, record: row })), policy.order).map(({ row }) => ({ ...row, sends_to: searchRecipient(row) })),
    policy: { ...policy, order: policy.order.filter((id) => ids.has(id)), default: known(policy.default),
      models: Object.fromEntries(Object.entries(policy.models).map(([key, value]) => [key, known(value)])) },
    models: [...input.models],
    ...(notice ? { notice } : {}),
  };
}

export async function saveWebSearchSettings(input: { cwd: string; connections: Pick<ConnectionStore, "list">; models: readonly SessionModel[]; body: unknown }): Promise<WebSearchSettingsDocument> {
  const engines = new Set((await input.connections.list()).filter((row) => row.category === "search").map((row) => row.connection_id));
  const store = new WebSearchPolicyStore(input.cwd);
  await store.put(input.body, engines);
  return webSearchSettings({ ...input, policy: store });
}
