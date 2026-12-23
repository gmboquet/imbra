import { terms } from "./recall.js";
import {
  episodesOf,
  evaluateToolPolicy,
  valueOf,
  type ToolPolicy,
} from "./tool-policy.js";
import type { ToolCallExample } from "./tool-trace.js";

export interface LicensedPolicy {
  policy: ToolPolicy;

  because: string;
}

export function licensedPolicy(calls: readonly ToolCallExample[]): LicensedPolicy | null {
  const episodes = episodesOf(calls);
  if (episodes.length === 0) return null;
  const evaluation = evaluateToolPolicy(episodes);
  if (!evaluation.verdict.ok) return null;

  const { policy } = evaluateToolPolicy(episodes, { holdOut: 0 });
  return { policy, because: evaluation.verdict.because };
}

export interface Preference {

  order: string[];

  ranked: string[];

  changed: boolean;
}

export function preferTools(policy: ToolPolicy, task: string, offered: readonly string[]): Preference {
  const known = new Set(policy.tools);
  const features = [...terms(task)];
  const ranked = valueOf(policy, features)
    .map((v) => v.tool)
    .filter((tool) => offered.includes(tool));
  const rest = offered.filter((tool) => !known.has(tool));
  const order = [...ranked, ...rest];
  return {
    order,
    ranked,
    changed: order.length === offered.length && order.some((tool, index) => tool !== offered[index]),
  };
}

export function applyPreference<T extends { name: string }>(specs: readonly T[], order: readonly string[]): T[] {
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const out: T[] = [];
  const taken = new Set<string>();
  for (const name of order) {
    const spec = byName.get(name);
    if (!spec || taken.has(name)) continue;
    taken.add(name);
    out.push(spec);
  }
  for (const spec of specs) if (!taken.has(spec.name)) out.push(spec);
  return out;
}
