import { FREE, type ModelPricing } from "./agent/pricing.js";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  DEFAULT_MAX_DELEGATION_DEPTH,
  DEFAULT_TIER_BUDGETS,
  MODEL_CLASSES,
  parseModelSpec,
  TIER_LADDER,
  type AgentTier,
  type ModelClass,
  type ModelClassBinding,
} from "./agent/tiers.js";
import { globalConfigPath } from "./global-config-path.js";
import type { McpServerSpec } from "./mcp/client.js";
import { agentSServers } from "./integrations/agent-s.js";



export interface ProviderConfig {

  id: string;

  kind: "anthropic" | "openai";
  apiKey?: string;

  apiKeyEnv?: string;

  local?: boolean;

  baseURL?: string;
  defaultModel: string;

  contextWindow?: number;

  strictRedirects?: boolean;

  omitAuthorization?: boolean;

  pricing?: Record<string, ModelPricing>;

  inputs?: Record<string, ModelInput[]>;

  inferred?: "local_runtime";
}

export const MODEL_INPUTS = ["text", "image", "audio", "video"] as const;
export type ModelInput = (typeof MODEL_INPUTS)[number];

export interface AgentConfig {
  providers: ProviderConfig[];
  defaultProvider: string;

  maxSteps: number;

  tier0?: { baseURL: string; name: string; apiKeyEnv?: string; timeoutMs?: number };

  skillDirs: string[];

  mcpServers: Record<string, McpServerSpec>;

  modelClasses: Record<ModelClass, ModelClassBinding>;

  tierBudgets: Record<AgentTier, number>;

  maxDelegationDepth: number;

  recoverNarratedCallsFor: ModelClass[];

  contextLimits: Partial<Record<ModelClass, number>>;

  readers: { picture: string | null };

  routingTrials: string | null;
}

interface FileConfig {
  defaultProvider?: string;
  maxSteps?: number;
  skillDirs?: string[];
  providers?: Partial<ProviderConfig>[];
  mcpServers?: Record<string, McpServerSpec>;

  modelClasses?: Partial<Record<ModelClass, string | ModelClassBinding>>;
  tierBudgets?: Partial<Record<AgentTier, number>>;
  maxDelegationDepth?: number;
  recoverNarratedCallsFor?: ModelClass[];

  contextLimits?: Partial<Record<ModelClass, number>>;

  readers?: { picture?: unknown };

  routingTrials?: unknown;

  tier0?: AgentConfig["tier0"];

  knowledgeStore?: string;
}

export function writeModelClasses(classes: Record<ModelClass, string>, home: string = homedir()): string {
  const path = globalConfigPath(home);
  const current = (readJsonIfExists(path) ?? {}) as Record<string, unknown>;
  const next = { ...current, modelClasses: { ...classes } };
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(staging, path);
  return path;
}

export function writeReaders(readers: { picture: string | null }, home: string = homedir()): string {
  const path = globalConfigPath(home);
  const current = (readJsonIfExists(path) ?? {}) as Record<string, unknown>;
  const held = current["readers"] !== null && typeof current["readers"] === "object" && !Array.isArray(current["readers"])
    ? { ...(current["readers"] as Record<string, unknown>) }
    : {};
  if (readers.picture === null) delete held["picture"];
  else held["picture"] = readers.picture;
  const next: Record<string, unknown> = { ...current };
  if (Object.keys(held).length === 0) delete next["readers"];
  else next["readers"] = held;
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(staging, path);
  return path;
}

export function writeRoutingTrials(trials: "off" | "on", home: string = homedir()): string {
  const path = globalConfigPath(home);
  const current = (readJsonIfExists(path) ?? {}) as Record<string, unknown>;
  const next = { ...current, routingTrials: trials };
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(staging, path);
  return path;
}

export function writeProvider(
  provider: { id: string; baseURL: string; model: string; apiKeyEnv: string },
  home: string = homedir(),
): string {
  const path = globalConfigPath(home);
  const current = (readJsonIfExists(path) ?? {}) as Record<string, unknown>;
  const providers = Array.isArray(current["providers"]) ? [...(current["providers"] as unknown[])] : [];
  if (providers.some((entry) => entry !== null && typeof entry === "object" && (entry as { id?: unknown }).id === provider.id)) {
    throw new Error(`a provider called ${provider.id} is already configured`);
  }
  providers.push({ id: provider.id, kind: "openai", baseURL: provider.baseURL, defaultModel: provider.model, apiKeyEnv: provider.apiKeyEnv });
  const next = { ...current, providers };
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(staging, path);
  return path;
}

export function removeProvider(id: string, home: string = homedir()): { path: string; cleared: string[] } | null {
  const path = globalConfigPath(home);
  const current = (readJsonIfExists(path) ?? {}) as Record<string, unknown>;
  const providers = Array.isArray(current["providers"]) ? (current["providers"] as unknown[]) : [];
  const named = (entry: unknown): boolean => entry !== null && typeof entry === "object" && (entry as { id?: unknown }).id === id;
  if (!providers.some(named)) return null;
  const next: Record<string, unknown> = { ...current, providers: providers.filter((entry) => !named(entry)) };
  const cleared: string[] = [];
  if (next["defaultProvider"] === id) {
    delete next["defaultProvider"];
    cleared.push("defaultProvider");
  }
  const classes = next["modelClasses"];
  if (classes !== null && typeof classes === "object" && !Array.isArray(classes)) {
    const held = { ...(classes as Record<string, unknown>) };
    for (const [cls, binding] of Object.entries(held)) {
      const provider = typeof binding === "string" ? parseModelSpec(binding).provider
        : binding !== null && typeof binding === "object" ? (binding as { provider?: unknown }).provider : undefined;
      if (provider === id) {
        delete held[cls];
        cleared.push(`modelClasses.${cls}`);
      }
    }
    if (Object.keys(held).length === 0) delete next["modelClasses"];
    else next["modelClasses"] = held;
  }
  const readers = next["readers"];
  if (readers !== null && typeof readers === "object" && !Array.isArray(readers)) {
    const held = { ...(readers as Record<string, unknown>) };
    if (typeof held["picture"] === "string" && (held["picture"] as string).startsWith(`${id}:`)) {
      delete held["picture"];
      cleared.push("readers.picture");
    }
    if (Object.keys(held).length === 0) delete next["readers"];
    else next["readers"] = held;
  }
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(staging, path);
  return { path, cleared };
}

export function globalProviderIds(home: string = homedir()): string[] {
  const providers = (readJsonIfExists(globalConfigPath(home)) ?? {}).providers;
  return Array.isArray(providers)
    ? providers.flatMap((entry) => (entry !== null && typeof entry === "object" && typeof entry.id === "string" ? [entry.id] : []))
    : [];
}

function readJsonIfExists(path: string): FileConfig | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as FileConfig;
  } catch {
    return undefined;
  }
}

function isLoopback(baseURL?: string): boolean {
  if (!baseURL) return false;
  try {
    const h = new URL(baseURL).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function localRuntimeBase(): string {
  const named = (process.env.OLLAMA_HOST ?? "").trim() || "http://127.0.0.1:11434";
  return (/^https?:\/\//i.test(named) ? named : `http://${named}`).replace(/\/+$/, "");
}

export function localRuntimeProvider(): ProviderConfig {
  const host = localRuntimeBase();
  let local = false;
  try {
    const hostname = new URL(host).hostname;
    local = isLoopback(host) || hostname === "0.0.0.0";
  } catch {

  }
  return { id: "ollama", kind: "openai", local, baseURL: `${host}/v1`, defaultModel: (process.env.OLLAMA_MODEL ?? "").trim(), inferred: "local_runtime" };
}

function providersFromEnv(): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  if (process.env.IMBRA_GATEWAY_ENV_PROVIDERS !== "1") return out;
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL) {
    out.push({
      id: "anthropic",
      kind: "anthropic",
      apiKey: process.env.ANTHROPIC_API_KEY,
      local: false,
      defaultModel: process.env.ANTHROPIC_MODEL,
    });
  }

  const mixleBase = process.env.MIXLE_BASE_URL ?? "http://localhost:8000/v1";
  if (process.env.MIXLE_BASE_URL) {
    out.push({
      id: "mixle",
      kind: "openai",
      apiKey: process.env.MIXLE_API_KEY ?? "mixle-local",
      local: isLoopback(mixleBase),
      baseURL: mixleBase,
      defaultModel: process.env.MIXLE_MODEL ?? "mixle-default",
    });
  }
  if (process.env.OPENAI_API_KEY) {
    out.push({
      id: "openai",
      kind: "openai",
      apiKey: process.env.OPENAI_API_KEY,
      local: isLoopback(process.env.OPENAI_BASE_URL),
      baseURL: process.env.OPENAI_BASE_URL,
      defaultModel: process.env.OPENAI_MODEL ?? "gpt-4o",
    });
  }
  return out;
}

function modelClassFromEnv(cls: ModelClass): ModelClassBinding | undefined {
  const raw = process.env[`IMBRA_GATEWAY_MODEL_${cls.toUpperCase()}`];
  return raw ? parseModelSpec(raw) : undefined;
}

function resolveModelClasses(file: FileConfig): Record<ModelClass, ModelClassBinding> {
  const out = {} as Record<ModelClass, ModelClassBinding>;
  for (const cls of MODEL_CLASSES) {
    const declared = file.modelClasses?.[cls];
    const fromFile =
      typeof declared === "string" ? parseModelSpec(declared) : (declared ?? {});
    out[cls] = modelClassFromEnv(cls) ?? fromFile;
  }
  return out;
}

function resolveTierBudgets(file: FileConfig): Record<AgentTier, number> {
  const out = {} as Record<AgentTier, number>;
  for (const tier of TIER_LADDER) {
    const declared = file.tierBudgets?.[tier];
    out[tier] =
      typeof declared === "number" && Number.isInteger(declared) && declared > 0
        ? declared
        : DEFAULT_TIER_BUDGETS[tier];
  }
  return out;
}

function resolveRecoverNarrated(file: FileConfig): ModelClass[] {
  const raw = process.env.IMBRA_GATEWAY_RECOVER_NARRATED;
  const list = raw != null ? raw.split(",").map((s) => s.trim()) : (file.recoverNarratedCallsFor ?? []);
  return list.filter((c): c is ModelClass => (MODEL_CLASSES as readonly string[]).includes(c));
}

function resolveContextLimits(file: FileConfig): Partial<Record<ModelClass, number>> {
  const out: Partial<Record<ModelClass, number>> = {};
  for (const cls of MODEL_CLASSES) {
    const raw = process.env[`IMBRA_GATEWAY_CONTEXT_${cls.toUpperCase()}`];
    const value = raw != null ? Number(raw) : file.contextLimits?.[cls];
    if (typeof value === "number" && Number.isInteger(value) && value > 0) out[cls] = value;
  }
  return out;
}

function resolveMaxDepth(file: FileConfig): number {
  const raw = process.env["IMBRA_GATEWAY_MAX_DELEGATION_DEPTH"];
  const candidates = [raw != null ? Number(raw) : undefined, file.maxDelegationDepth];
  for (const c of candidates) {
    if (c != null && Number.isInteger(c) && c >= 0) return c;
  }
  return DEFAULT_MAX_DELEGATION_DEPTH;
}

function mergeProviders(
  base: ReadonlyArray<Record<string, unknown>>,
  over: ReadonlyArray<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>();
  for (const p of base) if (typeof p["id"] === "string") byId.set(p["id"], p);
  for (const p of over) {
    if (typeof p["id"] !== "string") continue;
    const held = byId.get(p["id"]);
    byId.set(p["id"], held ? { ...held, ...p } : p);
  }
  return [...byId.values()];
}

export function loadConfig(cwd: string = process.cwd()): AgentConfig {

  const globalConfig = readJsonIfExists(join(homedir(), ".config", "imbra-gateway", "config.json")) ?? {};
  const workspaceConfig = readJsonIfExists(join(cwd, ".imbra-gateway.json")) ?? {};
  const fileConfig: typeof globalConfig = {
    ...globalConfig,
    ...workspaceConfig,

    ...(globalConfig.providers || workspaceConfig.providers
      ? { providers: mergeProviders(globalConfig.providers ?? [], workspaceConfig.providers ?? []) }
      : {}),
  };

  const byId = new Map<string, ProviderConfig>();
  for (const p of providersFromEnv()) byId.set(p.id, p);
  for (const p of fileConfig.providers ?? []) {
    if (!p.id) continue;
    const existing = byId.get(p.id);

    const fromEnv = p.apiKeyEnv ? (process.env[p.apiKeyEnv] ?? "").trim() : "";
    byId.set(p.id, {
      id: p.id,
      kind: p.kind ?? existing?.kind ?? "openai",
      ...(p.apiKeyEnv ? { apiKeyEnv: p.apiKeyEnv } : {}),
      local: p.local ?? existing?.local ?? isLoopback(p.baseURL ?? existing?.baseURL),
      apiKey: fromEnv || p.apiKey || existing?.apiKey,
      baseURL: p.baseURL ?? existing?.baseURL,
      defaultModel: p.defaultModel ?? existing?.defaultModel ?? "default",
      pricing: p.pricing ?? existing?.pricing,
      ...(typeof (p.contextWindow ?? existing?.contextWindow) === "number" ? { contextWindow: p.contextWindow ?? existing?.contextWindow } : {}),
      ...(readInputs(p.inputs ?? existing?.inputs) ? { inputs: readInputs(p.inputs ?? existing?.inputs)! } : {}),
    });
  }

  if (byId.size === 0 || process.env.IMBRA_GATEWAY_PROVIDER === "ollama" || process.env.OLLAMA_MODEL) {
    const runtime = localRuntimeProvider();
    byId.set(runtime.id, runtime);
  }
  const providers = [...byId.values()];
  const preferenceOrder = ["ollama", "anthropic", "mixle", "openai"];
  const rank = (id: string) => {
    const i = preferenceOrder.indexOf(id);
    return i === -1 ? Number.POSITIVE_INFINITY : i;
  };

  const reachable = (p: ProviderConfig) => p.local === true || !p.apiKeyEnv || (p.apiKey ?? "").trim() !== "";
  const byPreference = providers.slice().sort((a, b) => rank(a.id) - rank(b.id));

  const firstAvailable = (byPreference.find(reachable) ?? byPreference[0])?.id ?? "anthropic";

  return {
    providers,
    defaultProvider:
      process.env.IMBRA_GATEWAY_PROVIDER ?? fileConfig.defaultProvider ?? firstAvailable,
    maxSteps: fileConfig.maxSteps ?? 50,
    skillDirs: fileConfig.skillDirs ?? [],
    ...(fileConfig.tier0 ? { tier0: fileConfig.tier0 } : {}),
    mcpServers: { ...agentSServers(), ...fileConfig.mcpServers },
    modelClasses: resolveModelClasses(fileConfig),
    tierBudgets: resolveTierBudgets(fileConfig),
    maxDelegationDepth: resolveMaxDepth(fileConfig),
    recoverNarratedCallsFor: resolveRecoverNarrated(fileConfig),
    contextLimits: resolveContextLimits(fileConfig),
    readers: { picture: typeof fileConfig.readers?.picture === "string" && fileConfig.readers.picture.trim() !== "" ? fileConfig.readers.picture.trim() : null },
    routingTrials: typeof fileConfig.routingTrials === "string" && fileConfig.routingTrials.trim() !== "" ? fileConfig.routingTrials.trim()
      : typeof fileConfig.routingTrials === "number" && Number.isFinite(fileConfig.routingTrials) ? String(fileConfig.routingTrials) : null,
  };
}

export function resolveProviderConfig(config: AgentConfig, id?: string): ProviderConfig {
  const wanted = id ?? config.defaultProvider;
  const found = config.providers.find((p) => p.id === wanted);
  if (!found) {
    const available = config.providers.map((p) => p.id).join(", ") || "(none configured)";
    throw new Error(
      `Provider "${wanted}" is not configured. Available: ${available}. ` +
        `Set the relevant API key / base URL (see .env.example).`,
    );
  }

  if (found.apiKeyEnv && !found.apiKey) {
    throw new Error(
      `Provider "${found.id}" takes its API key from ${found.apiKeyEnv}, which is unset or empty. ` +
        `Export ${found.apiKeyEnv}, then start the gateway again.`,
    );
  }
  return found;
}

export { globalConfigPath };

export const STORE_DIR = ".imbra-gateway";

export interface StoreLocation {

  root: string;

  store: string;

  because: string;

  source: "environment" | "setting" | "home";

  alsoFound: string[];
}

export function workspaceHere(
  from: string = process.env["INIT_CWD"] ?? process.cwd(),
  home: string = process.env["HOME"] || homedir(),
): StoreLocation {
  const nearby: string[] = [];
  let at = resolve(from);

  for (let step = 0; step < 64; step += 1) {
    if (existsSync(join(at, STORE_DIR))) nearby.push(at);
    if (existsSync(join(at, ".git")) || at === home) break;
    const parent = dirname(at);
    if (parent === at) break;
    at = parent;
  }

  const located = (root: string, source: StoreLocation["source"], because: string): StoreLocation => ({
    root: resolve(root),
    store: join(resolve(root), STORE_DIR),
    because,
    source,
    alsoFound: nearby.filter((other) => other !== resolve(root)),
  });

  const fromEnv = (process.env["IMBRA_GATEWAY_HOME"] ?? "").trim();
  if (fromEnv !== "") {
    return located(fromEnv, "environment", "IMBRA_GATEWAY_HOME names this directory.");
  }

  const configured = readJsonIfExists(globalConfigPath(home))?.knowledgeStore;
  if (typeof configured === "string" && configured.trim() !== "") {

    const expanded = configured.trim().replace(/^~(?=\/|$)/, home);
    return located(expanded, "setting", "The knowledge store setting names this directory.");
  }

  return located(join(home, "Imbra-Experiments", "Gateway"), "home", "The default gateway workspace.");
}

export function pricingFor(provider: ProviderConfig, model: string): ModelPricing | undefined {
  const declared = provider.pricing?.[model];
  if (declared) return declared;
  return provider.local ? FREE : undefined;
}

export function inputsFor(provider: Pick<ProviderConfig, "inputs"> | undefined, model: string): readonly ModelInput[] | undefined {
  return provider?.inputs?.[model];
}

function readInputs(raw: unknown): Record<string, ModelInput[]> | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const known = new Set<string>(MODEL_INPUTS);
  const out: Record<string, ModelInput[]> = {};
  for (const [model, list] of Object.entries(raw as Record<string, unknown>)) {
    if (model.trim() === "" || !Array.isArray(list)) continue;
    const kept = [...new Set(list.filter((value): value is ModelInput => typeof value === "string" && known.has(value)))];
    if (kept.length > 0) out[model] = kept;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
