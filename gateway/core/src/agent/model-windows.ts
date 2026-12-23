import type { AgentConfig } from "../config.js";
import type { ModelClass } from "./tiers.js";

const KNOWN: Array<{ matches: RegExp; window: number }> = [

  { matches: /^kimi-k2(?:[.-]|$)/i, window: 262_144 },

  { matches: /^moonshot-v1-(\d+)k$/i, window: 0 },

  { matches: /^deepseek-(?:chat|reasoner)$/i, window: 131_072 },
];

export function knownContextWindow(model: string | undefined): number | null {
  if (!model) return null;
  for (const entry of KNOWN) {
    const found = entry.matches.exec(model);
    if (!found) continue;
    if (entry.window > 0) return entry.window;
    const stated = Number(found[1]);
    return Number.isFinite(stated) && stated > 0 ? stated * 1024 : null;
  }
  return null;
}

export type WindowBasis = "provider" | "runtime" | "known_model";

export function providerContextWindow(
  config: AgentConfig,
  provider: string | undefined,
  model: string | undefined,
  observed?: (model: string) => number | undefined,
): { window: number; basis: WindowBasis } | null {
  const declared = config.providers.find((p) => p.id === provider)?.contextWindow;
  if (typeof declared === "number" && Number.isFinite(declared) && declared > 0) {
    return { window: Math.floor(declared), basis: "provider" };
  }
  const local = config.providers.find((p) => p.id === provider)?.local === true;
  const reported = local && model && observed ? observed(model) : undefined;
  if (typeof reported === "number" && Number.isFinite(reported) && reported > 0) {
    return { window: Math.floor(reported), basis: "runtime" };
  }
  const known = knownContextWindow(model);
  return known === null ? null : { window: known, basis: "known_model" };
}

export function connectionContextWindow(
  connection: { declared: number | null | undefined; local: boolean; model: string },
  config: Pick<AgentConfig, "contextLimits">,
  held: ModelClass | undefined,
  observed?: (model: string) => number | undefined,
): { window: number; basis: "connection" | "runtime" | "known_model" | "class" } | null {
  const whole = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  const declared = whole(connection.declared);
  if (declared !== null) return { window: declared, basis: "connection" };
  const reported = connection.local && observed ? whole(observed(connection.model)) : null;
  if (reported !== null) return { window: reported, basis: "runtime" };
  const known = knownContextWindow(connection.model);
  if (known !== null) return { window: known, basis: "known_model" };
  const limit = held ? whole(config.contextLimits[held]) : null;
  return limit === null ? null : { window: limit, basis: "class" };
}
