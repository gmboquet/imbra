import { createHash } from "node:crypto";
import type { Authority } from "../contracts/models.js";

export interface AgentIdentity {
  agentId: string;

  persona: string;

  derivedFrom: string[];

  skills: string[];

  adapters: string[];

  home: string;
  authority: Authority;
  createdAt: string;
}

export interface Lease {
  workId: string;
  agentId: string;

  expiresAt: string;
}

const shortHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);

export function fork(parent: AgentIdentity, opts: { home?: string; at: Date; authority?: Authority }): AgentIdentity {
  return {
    agentId: `${parent.persona}:${shortHash(`${parent.agentId}:${opts.at.toISOString()}`)}`,
    persona: parent.persona,
    derivedFrom: [parent.agentId],
    skills: [...parent.skills],
    adapters: [...parent.adapters],
    home: opts.home ?? parent.home,

    authority: opts.authority ?? { ...parent.authority, allowed_effects: ["pure", "read"] },
    createdAt: opts.at.toISOString(),
  };
}

export interface SkillEvidence {
  skillId: string;

  verified: number;
}

export interface MergeResult {
  agent: AgentIdentity;

  resolutions: Array<{ skillId: string; from: string; because: string }>;

  adapterCandidates: string[];
}

export function merge(
  a: AgentIdentity,
  b: AgentIdentity,
  evidence: SkillEvidence[],
  opts: { at: Date; home?: string; leases?: Lease[] },
): MergeResult {
  const held = (opts.leases ?? []).filter((l) => l.agentId === a.agentId || l.agentId === b.agentId);
  if (held.length > 0) {
    throw new Error(
      `cannot merge while work is in flight: ${held.map((l) => l.workId).join(", ")}. ` +
        `Let both parents finish or release their leases first — a merge cannot decide which of two ` +
        `half-executed effects the child inherits.`,
    );
  }
  if (a.persona !== b.persona) {
    throw new Error(`cannot merge ${a.persona} with ${b.persona}: a merged agent has to play one role`);
  }

  const verifiedOf = new Map(evidence.map((e) => [e.skillId, e.verified]));
  const resolutions: MergeResult["resolutions"] = [];
  const skills = new Set<string>();

  for (const [side, own, other] of [
    [a.agentId, a.skills, b.skills],
    [b.agentId, b.skills, a.skills],
  ] as const) {
    for (const s of own) {
      if (skills.has(s)) continue;
      skills.add(s);
      if (!other.includes(s)) {
        resolutions.push({ skillId: s, from: side, because: "only this side had it" });
      } else if (!resolutions.some((r) => r.skillId === s)) {
        const mine = verifiedOf.get(s) ?? 0;
        resolutions.push({
          skillId: s,
          from: side,
          because: `both sides had it; kept with ${mine} verified use(s)`,
        });
      }
    }
  }

  return {
    agent: {
      agentId: `${a.persona}:${shortHash(`${a.agentId}+${b.agentId}:${opts.at.toISOString()}`)}`,
      persona: a.persona,
      derivedFrom: [a.agentId, b.agentId],
      skills: [...skills],

      adapters: [...new Set([...a.adapters, ...b.adapters])],
      home: opts.home ?? a.home,
      authority: { ...a.authority, allowed_effects: ["pure", "read"] },
      createdAt: opts.at.toISOString(),
    },
    resolutions,
    adapterCandidates: [...new Set([...a.adapters, ...b.adapters])],
  };
}

export type TransferPhase = "prepare" | "quiesce" | "commit" | "settled" | "aborted";

export interface Transfer {
  agentId: string;
  from: string;
  to: string;
  phase: TransferPhase;

  acknowledgedAt?: string;
}

export class TransferError extends Error {}

export function prepare(t: Transfer, targetCanHost: boolean): Transfer {
  if (t.phase !== "prepare") throw new TransferError(`transfer is already ${t.phase}`);

  if (!targetCanHost) return { ...t, phase: "aborted" };
  return { ...t, phase: "quiesce" };
}

export function quiesce(t: Transfer, leases: Lease[]): Transfer {
  if (t.phase !== "quiesce") throw new TransferError(`cannot quiesce from ${t.phase}`);
  const held = leases.filter((l) => l.agentId === t.agentId);
  if (held.length > 0) {
    throw new TransferError(
      `${held.length} lease(s) still held (${held.map((l) => l.workId).join(", ")}); ` +
        `finish or release them before moving — an agent must not travel mid-effect`,
    );
  }
  return { ...t, phase: "commit" };
}

export function commit(t: Transfer, acknowledged: boolean, at: Date): Transfer {
  if (t.phase !== "commit") throw new TransferError(`cannot commit from ${t.phase}`);
  if (!acknowledged) return { ...t, phase: "aborted" };
  return { ...t, phase: "settled", acknowledgedAt: at.toISOString() };
}

export function homeOf(agent: AgentIdentity, t?: Transfer): string {
  if (!t || t.phase !== "settled") return agent.home;
  return t.to;
}
