import type { AbsenceKind, MissingEvidence } from "./absence.js";

export type SourceKind = "folder" | "file" | "database" | "service" | "stream";

export interface Pass {

  source: string;
  kind: SourceKind;
  at: string;

  accepted: readonly string[];

  declined: readonly { path: string; because: string }[];

  admitted: number;

  defeated: readonly { path: string; because: string }[];

  deferred: readonly { path: string; because: string }[];
  by: string | null;
}

export interface Coverage {
  source: string;
  kind: SourceKind;

  lastSeen: string;
  passes: number;
  admitted: number;
  declined: number;
  defeated: number;
  deferred: number;
  says: string;
}

export interface Entitlement {
  kind: AbsenceKind;

  sources: string[];
  because: string;
}

const norm = (path: string): string => path.replace(/\/+$/, "").toLowerCase();

function covers(pass: Pass, path: string): boolean {
  if (pass.kind !== "folder" && pass.kind !== "file") return norm(pass.source) === norm(path);
  const root = norm(pass.source);
  const target = norm(path);
  return target === root || target.startsWith(`${root}/`);
}

export function coverageOf(passes: readonly Pass[]): Coverage[] {
  const bySource = new Map<string, Pass[]>();
  for (const pass of passes) {
    bySource.set(pass.source, [...(bySource.get(pass.source) ?? []), pass]);
  }
  return [...bySource.entries()].map(([source, all]) => {
    const sorted = [...all].sort((a, b) => a.at.localeCompare(b.at));
    const latest = sorted[sorted.length - 1]!;
    const admitted = latest.admitted;
    const declined = latest.declined.length;
    const defeated = latest.defeated.length;
    const deferred = latest.deferred.length;
    return {
      source, kind: latest.kind, lastSeen: latest.at, passes: sorted.length,
      admitted, declined, defeated, deferred,
      says:
        `${source} was last read ${latest.at}: ${admitted} taken in` +
        `${declined > 0 ? `, ${declined} declined` : ""}` +
        `${defeated > 0 ? `, ${defeated} tried and unreadable` : ""}` +
        `${deferred > 0 ? `, ${deferred} waiting on something this machine does not have` : ""}.` +
        (admitted === 0 && declined === 0 && defeated === 0 && deferred === 0
          ? " Nothing was there, which is a finding about this source and about nowhere else."
          : ""),
    };
  }).sort((a, b) => a.source.localeCompare(b.source));
}

export function entitledTo(
  passes: readonly Pass[],
  what: string,
  where: string | null = null,
): Entitlement {
  const relevant = where === null ? [...passes] : passes.filter((pass) => covers(pass, where));
  if (relevant.length === 0) {
    return {
      kind: "not_searched",
      sources: [],
      because: where === null
        ? `Nothing in this workspace has recorded a pass over anything, so the absence of ${what} says nothing about ${what}.`
        : `No recorded pass covers ${where}, so the absence of ${what} there is a fact about this workspace's reading, not about ${where}.`,
    };
  }
  const sources = [...new Set(relevant.map((p) => p.source))].sort();
  const defeated = relevant.flatMap((p) => p.defeated);
  const deferred = relevant.flatMap((p) => p.deferred);
  const admitted = relevant.reduce((sum, p) => sum + p.admitted, 0);

  if (defeated.length > 0) {
    return {
      kind: "unavailable",
      sources,
      because: `${defeated.length} file${defeated.length === 1 ? " was" : "s were"} found and could not be read ` +
        `(${defeated[0]!.because}), so ${what} may be in ${defeated.length === 1 ? "it" : "them"}.`,
    };
  }
  if (deferred.length > 0) {
    return {
      kind: "not_collected",
      sources,
      because: `${deferred.length} file${deferred.length === 1 ? " is" : "s are"} recognised and unread because ` +
        `this machine lacks what would read ${deferred.length === 1 ? "it" : "them"} (${deferred[0]!.because}). ` +
        `Whether ${what} is in ${deferred.length === 1 ? "it" : "them"} is uncollected, not absent.`,
    };
  }
  return {
    kind: "not_found_in_scope",
    sources,
    because: `${sources.length} recorded pass${sources.length === 1 ? "" : "es"} over ` +
      `${where ?? "this workspace"} took in ${admitted} item${admitted === 1 ? "" : "s"} and none is ${what}. ` +
      "That is a statement about what was read, not about what exists.",
  };
}

export function missingFrom(
  passes: readonly Pass[],
  what: string,
  where: string | null = null,
  by: string | null = "agent://runtime:inventory",
): MissingEvidence {
  const entitlement = entitledTo(passes, what, where);
  const latest = passes
    .filter((p) => where === null || covers(p, where))
    .map((p) => p.at)
    .sort()
    .at(-1) ?? null;
  return {
    what, kind: entitlement.kind, sources: entitlement.sources,
    at: latest, by, note: entitlement.because,
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const reasons = (v: unknown): { path: string; because: string }[] =>
  Array.isArray(v)
    ? v.flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const r = item as Record<string, unknown>;
        const path = str(r["path"]);
        return path === null ? [] : [{ path, because: str(r["because"]) ?? "no reason recorded" }];
      })
    : [];

export function readPass(raw: unknown): Pass | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const source = str(r["source"]);
  const at = str(r["at"]);
  if (source === null || at === null) return null;
  const kind = str(r["kind"]);
  return {
    source,
    kind: kind === "file" || kind === "database" || kind === "service" || kind === "stream" ? kind : "folder",
    at,
    accepted: Array.isArray(r["accepted"]) ? r["accepted"].filter((a): a is string => typeof a === "string") : [],
    declined: reasons(r["declined"]),
    admitted: typeof r["admitted"] === "number" && Number.isFinite(r["admitted"]) ? r["admitted"] : 0,
    defeated: reasons(r["defeated"]),
    deferred: reasons(r["deferred"]),
    by: str(r["by"]),
  };
}
