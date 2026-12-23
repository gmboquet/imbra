import type { AgentConfig } from "../config.js";
import type { Persona } from "./personas.js";

export type AgentTier = "lead" | "specialist" | "worker";

export const TIER_LADDER: readonly AgentTier[] = ["lead", "specialist", "worker"] as const;

export function tierRank(tier: AgentTier): number {
  return TIER_LADDER.indexOf(tier);
}

export function canDelegate(from: AgentTier, to: AgentTier): boolean {
  return tierRank(to) > tierRank(from);
}

export type ModelClass = "frontier" | "mid" | "small";

export const MODEL_CLASSES: readonly ModelClass[] = ["frontier", "mid", "small"] as const;

export interface ModelClassBinding {
  provider?: string;
  model?: string;
}

export function parseModelSpec(spec: string): ModelClassBinding {
  const trimmed = spec.trim();
  if (!trimmed) return {};
  const cut = trimmed.indexOf(":");
  if (cut <= 0) return { model: trimmed };
  const provider = trimmed.slice(0, cut).trim();
  const model = trimmed.slice(cut + 1).trim();
  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
  };
}

export const DEFAULT_TIER_BUDGETS: Record<AgentTier, number> = {
  lead: 50,
  specialist: 25,
  worker: 12,
};

export const DEFAULT_MAX_DELEGATION_DEPTH = 2;

export interface TierResolution {
  tier: AgentTier;
  modelClass: ModelClass;
  provider?: string;
  model?: string;
  maxSteps: number;
}

export interface TierOverride {
  provider?: string;
  model?: string;
  maxSteps?: number;
}

export function classOf(
  config: AgentConfig,
  provider: string | undefined,
  model: string | undefined,
): ModelClass | undefined {
  if (!provider || !model) return undefined;
  const cheapestFirst: ModelClass[] = ["small", "mid", "frontier"];
  return cheapestFirst.find((c) => {
    const binding = config.modelClasses[c];
    return binding?.provider === provider && binding?.model === model;
  });
}

export function classHeld(
  config: AgentConfig,
  provider: string | undefined,
  model: string | undefined,
): ModelClass | undefined {
  if (!model) return undefined;
  const cheapestFirst: ModelClass[] = ["small", "mid", "frontier"];
  return classOf(config, provider, model) ?? cheapestFirst.find((c) => config.modelClasses[c]?.model === model);
}

export function namesItsModel(opts: { modelConnection?: unknown; frozenProvider?: unknown; provider?: string; model?: string }): boolean {
  return opts.modelConnection !== undefined || opts.frozenProvider !== undefined || opts.provider !== undefined || opts.model !== undefined;
}

export function resolveTier(
  config: AgentConfig,
  persona?: Persona,
  override: TierOverride = {},
): TierResolution {
  const tier = persona?.tier ?? "lead";
  const declared = persona?.modelClass ?? "frontier";
  const binding = config.modelClasses[declared] ?? {};
  const provider = override.provider ?? binding.provider;
  const model = override.model ?? binding.model;

  const modelClass = classOf(config, provider, model) ?? declared;
  const budget = persona?.maxSteps ?? config.tierBudgets[tier] ?? DEFAULT_TIER_BUDGETS[tier];
  return {
    tier,
    modelClass,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),

    maxSteps: override.maxSteps ?? (persona ? budget : config.maxSteps),
  };
}
