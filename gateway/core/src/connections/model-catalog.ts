import { createHash } from "node:crypto";
import { inputsFor, type ProviderConfig } from "../config.js";
import { configuredModels } from "./service.js";
import type { PublicConnection } from "./types.js";
import type { RegisteredModelInventory } from "./registered-models.js";

export type ModelCatalogOrigin = "managed_connection" | "configured_provider" | "local_runtime" | "model_roster" | "registered_artifact";
export interface ModelCatalogSource {
  kind: ModelCatalogOrigin;
  state: "ok" | "missing" | "unavailable" | "not_yet_observed" | "partial";
  count: number;
  summary: string;
}
export interface ModelCatalogEntry {
  catalog_id: string;
  label: string;
  model: string;
  origin: ModelCatalogOrigin;
  source: { kind: ModelCatalogOrigin; id: string; revision: string | number | null; path: string | null };
  protocol: string | null;
  local: boolean | null;
  roles: string[];
  capabilities: { input_modalities: string[]; output_modalities: string[]; tools: boolean | null; embeddings: boolean | null; context_window: number | null; basis: "declared" | "runtime_reported" | "role" | "unknown" };
  readiness: { state: "available" | "unavailable" | "unknown"; basis: string; summary: string };
  available_actions: Array<{ operation: "chat" | "image_generation" | "embedding"; selection: Record<string, string | number> }>;
  editable_connection: { connection_id: string; revision: number } | null;
  related_catalog_ids: string[];
}
export interface ModelCatalogDocument { schema_version: "1.0.0"; models: ModelCatalogEntry[]; sources: ModelCatalogSource[] }
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | null => typeof value === "string" && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(v => string(v) === null ? [] : [v as string]) : [];
export const modelCatalogId = (origin: ModelCatalogOrigin, id: string): string => `model-${createHash("sha256").update(JSON.stringify([origin, id])).digest("hex").slice(0, 32)}`;
const unknownCapabilities = (): ModelCatalogEntry["capabilities"] => ({ input_modalities: [], output_modalities: [], tools: null, embeddings: null, context_window: null, basis: "unknown" });

function workbenchRuntime(url: string | undefined, runtimeBase = "http://127.0.0.1:11434"): boolean {
  try {
    const endpoint = new URL(url ?? ""), runtime = new URL(runtimeBase);
    const loopback = ["localhost", "127.0.0.1", "[::1]"];
    return endpoint.protocol === "http:" && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
      loopback.includes(endpoint.hostname) && loopback.includes(runtime.hostname) &&
      (endpoint.port || "80") === (runtime.port || "80") && endpoint.pathname.replace(/\/$/, "") === "/v1";
  } catch { return false; }
}
function entry(origin: ModelCatalogOrigin, id: string, model: string): ModelCatalogEntry {
  return { catalog_id: modelCatalogId(origin, id), label: model, model, origin,
    source: { kind: origin, id, revision: null, path: null }, protocol: null, local: null, roles: [],
    capabilities: unknownCapabilities(), readiness: { state: "unknown", basis: "declaration", summary: "Execution readiness has not been checked." },
    available_actions: [], editable_connection: null, related_catalog_ids: [] };
}
function declaredRoles(c: ModelCatalogEntry["capabilities"]): string[] {
  return [...(c.input_modalities.includes("text") && c.output_modalities.includes("text") ? ["text"] : []),
    ...(c.input_modalities.includes("image") ? ["vision"] : []), ...(c.embeddings ? ["embedding"] : []),
    ...(c.output_modalities.includes("image") ? ["image_generation"] : []),
    ...(c.input_modalities.includes("audio") ? ["speech"] : []), ...(c.input_modalities.includes("video") ? ["video"] : [])];
}

export function projectModelCatalog(input: {
  connections?: readonly PublicConnection[];
  connectionsUnavailable?: boolean;
  providers: readonly ProviderConfig[];
  localModels?: unknown;
  roster?: unknown;
  rosterRuntimeMatchesLocal?: boolean;
  registered: RegisteredModelInventory;

  providerFailures?: Readonly<Record<string, { at: string; reason: string }>>;

  lastAnswered?: Readonly<Record<string, string>>;

  providerModels?: Readonly<Record<string, { at: string; models: readonly string[] }>>;

  modelChecks?: Readonly<Record<string, { at: string; ok: boolean; reason?: string }>>;

  runtimeBase?: string;
}): ModelCatalogDocument {
  const models: ModelCatalogEntry[] = [], sources: ModelCatalogSource[] = [];
  const secrets = input.providers.flatMap(p => p.apiKey ? [p.apiKey] : []);
  const privateValue = (value: string) => secrets.some(secret => value.includes(secret));
  const providers = input.providers;
  const localRows = Array.isArray(input.localModels) ? input.localModels : [];
  const duplicateNames = new Set(providers.filter((p, i) => providers.some((q, j) => j !== i && q.defaultModel === p.defaultModel)).map(p => p.defaultModel));
  const roster = object(input.roster), rosterPath = string(roster.path), rosterRows = Array.isArray(roster.entries) ? roster.entries : [];
  const pictureNames = new Set(rosterRows.map(object).filter(row => row.role === "image_generation").flatMap(row => string(row.model) ? [row.model as string] : []));
  const bindingAvailable = (name: string): boolean => {
    if (duplicateNames.has(name) || pictureNames.has(name)) return false;
    const exact = providers.find(p => p.defaultModel === name);
    const locals = providers.filter(p => p.local);
    const provider = exact ?? (locals.length === 1 ? locals[0] : undefined);
    if (!provider?.local || provider.kind !== "openai") return false;
    return workbenchRuntime(provider.baseURL, input.runtimeBase);
  };
  const managed = (input.connections ?? []).filter(c => c.category === "model");
  const onRuntime: ModelCatalogEntry[] = [];
  for (const c of managed) {
    const row = entry("managed_connection", c.connection_id, c.model!);
    if (c.local && c.protocol === "openai" && workbenchRuntime(c.endpoint, input.runtimeBase)) onRuntime.push(row);
    row.label = c.label; row.source.revision = c.revision; row.protocol = c.protocol; row.local = c.local;
    row.editable_connection = { connection_id: c.connection_id, revision: c.revision };
    if (c.capabilities) row.capabilities = { ...structuredClone(c.capabilities), basis: "declared" };
    row.roles = declaredRoles(row.capabilities);
    const usable = c.enabled && c.credential_status !== "missing";
    row.readiness = { state: usable ? "unknown" : "unavailable", basis: "configuration", summary: !c.enabled ? "This connection is disabled." : c.credential_status === "missing" ? "Required credentials are missing." : "Configured connection. Declared capabilities require an actual request to verify." };

    const check = c.last_check && c.last_check.connection_revision === c.revision ? c.last_check : null;
    const answered = c.model ? input.lastAnswered?.[`connection-${c.connection_id}:${c.model}`] : undefined;
    const refused = (c.model ? input.providerFailures?.[`connection-${c.connection_id}:${c.model}`] : undefined) ?? input.providerFailures?.[`connection-${c.connection_id}`];
    const latest = [answered, check?.checked_at, refused?.at].filter((at): at is string => at !== undefined).sort().at(-1);
    if (usable && refused !== undefined && refused.at === latest) {
      row.readiness = { state: "unavailable", basis: "last_request", summary: `The last request to it failed at ${refused.at}: ${refused.reason} It stays selectable; a request that succeeds clears this.` };
    } else if (usable && answered !== undefined && (check === null || answered >= check.checked_at)) {
      row.readiness = { state: "available", basis: "last_request", summary: `Answered a run here at ${answered}. A request that fails marks it otherwise.` };
    } else if (usable && check !== null) {
      row.readiness = check.status === "ok"
        ? { state: "available", basis: "check", summary: `Answered a check at ${check.checked_at}: ${check.summary}` }
        : { state: "unavailable", basis: "check", summary: `Did not answer a check at ${check.checked_at}: ${check.summary} It stays selectable; check it again once the server is running.` };
    }
    if (usable && row.roles.includes("text")) row.available_actions.push({ operation: "chat", selection: { model_connection_id: c.connection_id, model_connection_revision: c.revision } });
    if (usable && c.protocol === "openai" && c.capabilities?.embeddings && c.capabilities.input_modalities.includes("text")) row.available_actions.push({ operation: "embedding", selection: { embedding_connection_id: c.connection_id, embedding_connection_revision: c.revision } });
    models.push(row);
  }
  sources.push({ kind: "managed_connection", state: input.connectionsUnavailable ? "unavailable" : "ok", count: managed.length, summary: input.connectionsUnavailable ? "Saved connections could not be read. Other model sources remain visible." : `${managed.length} saved model connections.` });

  const configured = configuredModels(providers);
  for (const p of configured) {
    const original = providers.find(provider => provider.id === p.source_provider_id || `configured-${createHash("sha256").update(provider.id).digest("hex")}` === p.source_provider_id);
    const sourceId = `configured-${createHash("sha256").update(original?.id ?? p.source_provider_id).digest("hex")}`;
    const row = entry("configured_provider", sourceId, p.model);
    row.protocol = p.protocol; row.local = p.local;
    const ambiguous = duplicateNames.has(p.model) || pictureNames.has(p.model), missing = p.credential_status === "missing";
    const observedCapabilities = p.local ? strings(object(localRows.find(value => object(value).name === p.model)).capabilities) : [];
    const nonCompletion = observedCapabilities.length > 0 && !observedCapabilities.includes("completion");
    row.roles = ["text"];

    const declaredInputs = inputsFor(original, p.model);
    if (declaredInputs) {
      row.capabilities = { ...unknownCapabilities(), input_modalities: [...declaredInputs], output_modalities: ["text"], basis: "declared" };
      if (declaredInputs.includes("image")) row.roles.push("vision");
    }
    if (nonCompletion) row.roles = observedCapabilities.includes("embedding") ? ["embedding"] : [];
    const refused = original ? input.providerFailures?.[`${original.id}:${p.model}`] ?? input.providerFailures?.[original.id] : undefined;
    const answered = original && !missing && !ambiguous && !nonCompletion ? input.lastAnswered?.[`${original.id}:${p.model}`] : undefined;

    const check = original && !p.local && !missing && !ambiguous ? input.modelChecks?.[`${original.id}:${p.model}`] : undefined;
    row.readiness = refused

      ? { state: "unavailable", basis: "last_request", summary: `The last request to this provider failed at ${refused.at}: ${refused.reason} It stays selectable; a request that succeeds clears this.` }
      : answered !== undefined
        ? { state: "available", basis: "last_request", summary: `Answered a run here at ${answered}. A request that fails marks it otherwise.` }
      : check?.ok === true
        ? { state: "available", basis: "check", summary: `Configured provider; answered a check at ${check.at}.` }
      : check

        ? { state: "unavailable", basis: "check", summary: `Configured provider, but did not answer a check at ${check.at}: ${check.reason ?? "no answer"}. It is checked again after a day.` }
      : { state: missing ? "unavailable" : "unknown", basis: "configuration", summary: ambiguous ? "This model name has more than one execution source. Create an explicit managed connection to select this provider." : missing ? "This provider configuration is missing its credential." : nonCompletion ? "The observed local model does not report text completion. It remains visible for its other roles." : "Configured provider. Model capabilities and inference readiness have not been verified by this directory." };
    if (!missing && !ambiguous && !nonCompletion) row.available_actions.push({ operation: "chat", selection: { model: p.model } });
    models.push(row);
  }

  let listedCount = 0;
  for (const provider of providers) {
    const listed = input.providerModels?.[provider.id];
    if (!listed || provider.local === true || provider.kind !== "openai" || privateValue(provider.id)) continue;
    const sourceId = `configured-${createHash("sha256").update(provider.id).digest("hex")}`;
    const missing = Boolean(provider.apiKeyEnv) && !(provider.apiKey ?? "").trim();
    for (const model of listed.models) {
      if (model === provider.defaultModel || privateValue(model)) continue;

      const row = entry("configured_provider", `${sourceId}/${model}`, model);
      row.protocol = "openai"; row.local = false; row.roles = ["text"];
      const declaredInputs = inputsFor(provider, model);
      if (declaredInputs) {
        row.capabilities = { ...unknownCapabilities(), input_modalities: [...declaredInputs], output_modalities: ["text"], basis: "declared" };
        if (declaredInputs.includes("image")) row.roles.push("vision");
      }
      const refused = input.providerFailures?.[`${provider.id}:${model}`] ?? input.providerFailures?.[provider.id];
      const answered = input.lastAnswered?.[`${provider.id}:${model}`];
      const check = input.modelChecks?.[`${provider.id}:${model}`];
      row.readiness = missing
        ? { state: "unavailable", basis: "configuration", summary: "This provider configuration is missing its credential." }
        : refused
          ? { state: "unavailable", basis: "last_request", summary: `The last request to it failed at ${refused.at}: ${refused.reason} It stays selectable; a request that succeeds clears this.` }
          : answered !== undefined
            ? { state: "available", basis: "last_request", summary: `Answered a run here at ${answered}. A request that fails marks it otherwise.` }
            : check?.ok === true
              ? { state: "available", basis: "check", summary: `Listed by ${provider.id} and answered a check at ${check.at}.` }
              : check
                ? { state: "unavailable", basis: "check", summary: `Listed by ${provider.id}, but did not answer a check at ${check.at}: ${check.reason ?? "no answer"}. It is checked again after a day.` }
                : { state: "unknown", basis: "provider_list", summary: `Listed by ${provider.id}'s own model list at ${listed.at}; not yet checked.` };

      if (!missing && !(check?.ok === false && answered === undefined)) row.available_actions.push({ operation: "chat", selection: { model: `${provider.id}:${model}` } });
      models.push(row);
      listedCount += 1;
    }
  }
  sources.push({ kind: "configured_provider", state: "ok", count: configured.length + listedCount, summary: `${configured.length} safe configured provider bindings${listedCount > 0 ? `, and ${listedCount} more models their providers list` : ""}. Settings remain in their existing environment or configuration file.` });

  const localByName = new Map<string, ModelCatalogEntry>();
  for (const value of localRows) {
    const m = object(value), name = string(m.name); if (!name) continue;
    const row = entry("local_runtime", name, name), reported = strings(m.capabilities);
    row.protocol = "openai"; row.local = true;
    row.capabilities = { ...unknownCapabilities(), input_modalities: [...(reported.includes("completion") ? ["text"] : []), ...(reported.includes("vision") ? ["image"] : [])], output_modalities: reported.includes("completion") ? ["text"] : [], tools: reported.length ? reported.includes("tools") : null, embeddings: reported.length ? reported.includes("embedding") : null, basis: "runtime_reported" };
    row.roles = declaredRoles(row.capabilities);
    row.readiness = { state: "available", basis: "runtime_discovery", summary: "Listed by the local runtime in the last workbench observation. Capabilities are runtime reports, not an inference test." };

    if ((reported.includes("completion") || (!reported.length && m.can_answer === true)) && bindingAvailable(name)) row.available_actions.push({ operation: "chat", selection: { model: name } });
    else if (reported.includes("completion")) row.readiness.summary += " No unambiguous configured provider binding is available for this name.";
    localByName.set(name, row); models.push(row);
  }

  for (const row of onRuntime) {
    const runtime = localByName.get(row.model);
    if (runtime) { row.related_catalog_ids.push(runtime.catalog_id); runtime.related_catalog_ids.push(row.catalog_id); }
  }
  sources.push({ kind: "local_runtime", state: localRows.length ? "ok" : "not_yet_observed", count: localByName.size,
    summary: localRows.length ? "Uses the last workbench runtime observation; this read performs no discovery." : "No runtime models are in the current workbench observation. The existing discovery projection does not distinguish an empty runtime from a failed or pending probe." });

  let rosterCount = 0;
  for (const value of rosterRows) {
    const m = object(value), name = string(m.model), role = string(m.role); if (!name || !role) continue;
    const sourceId = JSON.stringify([rosterPath, role, name, string(m.path)]), row = entry("model_roster", sourceId, name);
    row.source.id = `roster-${createHash("sha256").update(sourceId).digest("hex")}`;
    row.source.path = rosterPath; row.source.revision = string(m.revision); row.roles = [role];
    row.protocol = m.served_by === "ollama" ? "openai" : string(m.served_by); row.local = m.served_by === "remote" ? false : true;
    row.capabilities.basis = "role";
    if (role === "text") { row.capabilities.input_modalities = ["text"]; row.capabilities.output_modalities = ["text"]; }
    if (role === "vision") { row.capabilities.input_modalities = ["image"]; row.capabilities.output_modalities = ["text"]; }
    if (role === "embedding") row.capabilities.embeddings = true;
    if (role === "image_generation") { row.capabilities.input_modalities = ["text"]; row.capabilities.output_modalities = ["image"]; }
    const runtime = m.served_by === "ollama" && input.rosterRuntimeMatchesLocal !== false ? localByName.get(name) : undefined;
    const pictureAmbiguous = role === "image_generation" && rosterRows.map(object).filter(r => r.role === "image_generation" && r.model === name).length > 1;
    const imageReady = role === "image_generation" && m.available === true && !pictureAmbiguous;
    const available = m.available === true && (m.served_by === "ollama" || imageReady);
    row.readiness = { state: m.available === false ? "unavailable" : available ? "available" : "unknown", basis: imageReady ? "weights_and_runtime" : m.served_by === "ollama" ? "runtime_discovery" : "weights_or_declaration", summary: string(m.because) ?? "Roster declaration has no execution-readiness observation." };
    if (m.served_by === "remote") row.readiness.summary = "Remote provider is declared in the roster; its endpoint was not checked.";
    else if (pictureAmbiguous) row.readiness.summary = "Multiple image-generation sources share this model name. Give them unique roster names before choosing which weights to run.";
    else if (!available && m.available === true) row.readiness.summary += " Presence alone does not establish an invocation binding.";
    if (imageReady) row.available_actions.push({ operation: "image_generation", selection: { model: name, model_operation: "image_generation" } });
    else if (runtime?.available_actions.some(a => a.operation === "chat")) row.available_actions.push({ operation: "chat", selection: { model: name } });

    if (m.connected === false) {
      row.readiness = { state: "unavailable", basis: "not_connected", summary: string(m.because) ?? "Nothing in this runtime runs a model declared this way." };
      row.available_actions = [];
    }
    if (runtime) { row.related_catalog_ids.push(runtime.catalog_id); runtime.related_catalog_ids.push(row.catalog_id); }
    models.push(row); rosterCount++;
  }
  sources.push({ kind: "model_roster", state: !input.roster ? "not_yet_observed" : !rosterPath ? "unavailable" : rosterCount ? "ok" : "missing", count: rosterCount,
    summary: !input.roster ? "Roster has not been observed by this workbench yet." : !rosterPath ? "The roster source could not be read." : rosterCount ? "Uses the existing verified roster observation; no weight loading or runtime probe occurs here." : "The roster observation contains no declared models." });

  for (const m of input.registered.models) {
    const row = entry("registered_artifact", m.artifact_id, m.model);
    row.label = m.label; row.source.path = m.path; row.source.revision = m.revision;
    row.local = true; row.roles = m.roles; row.capabilities.basis = "role";
    row.readiness = { state: "unknown", basis: "registered_metadata", summary: m.summary };
    row.related_catalog_ids = m.related_artifact_ids.map(id => modelCatalogId("registered_artifact", id)); models.push(row);
  }
  sources.push({ kind: "registered_artifact", state: input.registered.state, count: input.registered.models.length, summary: input.registered.summary });

  const safe = [...new Map(models.filter(row => !privateValue(row.model) && !privateValue(row.label)).map(row => [row.catalog_id, row])).values()];
  const ids = new Set(safe.map(row => row.catalog_id));
  for (const row of safe) row.related_catalog_ids = [...new Set(row.related_catalog_ids)].filter(id => ids.has(id));
  for (const source of sources) source.count = safe.filter(row => row.origin === source.kind).length;
  const scrub = (value: unknown): unknown => typeof value === "string" ? secrets.reduce((out, key) => out.split(key).join("[redacted]"), value)
    : Array.isArray(value) ? value.map(scrub) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, scrub(v)])) : value;
  return scrub({ schema_version: "1.0.0", models: safe, sources }) as ModelCatalogDocument;
}
