export class AbsenceError extends Error {}

export const ABSENCE_KINDS = [
  "not_searched",
  "not_found_in_scope",
  "not_collected",
  "unavailable",
  "restricted",
  "confirmed_absent",
] as const;

export type AbsenceKind = (typeof ABSENCE_KINDS)[number];

export interface AbsenceMeaning {
  kind: AbsenceKind;

  says: string;

  aboutTheWorld: boolean;

  existsAnyway: boolean | null;

  resolvedBy: string;
}

const MEANINGS: Record<AbsenceKind, AbsenceMeaning> = {
  not_searched: {
    kind: "not_searched",
    says: "Nobody looked for this.",
    aboutTheWorld: false,
    existsAnyway: null,
    resolvedBy: "Searching. This is the only gap that costs nothing but effort to close.",
  },
  not_found_in_scope: {
    kind: "not_found_in_scope",
    says: "The sources that were searched do not contain it. Sources outside that scope were not consulted.",
    aboutTheWorld: false,
    existsAnyway: null,
    resolvedBy: "Widening the scope, which first requires the scope to have been recorded.",
  },
  not_collected: {
    kind: "not_collected",
    says: "A decision was taken not to collect this.",
    aboutTheWorld: false,
    existsAnyway: null,
    resolvedBy: "Revisiting the decision, and naming who took it and why.",
  },
  unavailable: {
    kind: "unavailable",
    says: "It exists and could not be obtained — lost, destroyed, an unreachable archive, a dead link.",
    aboutTheWorld: false,

    existsAnyway: true,
    resolvedBy: "Recovering the source, which may not be possible.",
  },
  restricted: {
    kind: "restricted",
    says: "It exists and is withheld — confidential, licensed, embargoed or under an agreement.",
    aboutTheWorld: false,
    existsAnyway: true,
    resolvedBy: "Permission. Nothing about the search changes this.",
  },
  confirmed_absent: {
    kind: "confirmed_absent",
    says: "It was established that no such thing exists.",

    aboutTheWorld: true,
    existsAnyway: false,
    resolvedBy: "Nothing. This is an answer, not a gap to close.",
  },
};

export function meaningOf(kind: AbsenceKind): AbsenceMeaning {
  return MEANINGS[kind];
}

export function isAbsenceKind(value: unknown): value is AbsenceKind {
  return typeof value === "string" && (ABSENCE_KINDS as readonly string[]).includes(value);
}

export interface MissingEvidence {

  what: string;
  kind: AbsenceKind;

  sources: readonly string[];

  at: string | null;

  by: string | null;

  note: string | null;
}

export function readMissing(raw: unknown): MissingEvidence | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const what = typeof row["what"] === "string" ? row["what"].trim() : "";
  if (what === "") return null;
  const declared = row["kind"];
  return {
    what,
    kind: isAbsenceKind(declared) ? declared : "not_searched",
    sources: Array.isArray(row["sources"]) ? row["sources"].filter((s): s is string => typeof s === "string") : [],
    at: typeof row["at"] === "string" ? row["at"] : null,
    by: typeof row["by"] === "string" ? row["by"] : null,
    note: typeof row["note"] === "string" ? row["note"] : null,
  };
}

export interface CoverageReading {
  total: number;
  byKind: Record<AbsenceKind, number>;

  findings: number;

  withheld: number;

  unexamined: number;
  says: string;
}

export function readCoverage(missing: readonly MissingEvidence[]): CoverageReading {
  const byKind = Object.fromEntries(ABSENCE_KINDS.map((k) => [k, 0])) as Record<AbsenceKind, number>;
  for (const row of missing) byKind[row.kind] += 1;

  const findings = byKind.confirmed_absent;
  const withheld = byKind.restricted + byKind.unavailable;
  const unexamined = byKind.not_searched;
  const parts: string[] = [];
  if (missing.length === 0) return { total: 0, byKind, findings: 0, withheld: 0, unexamined: 0, says: "Nothing is recorded as missing." };

  if (unexamined > 0) parts.push(`${unexamined} nobody has looked for`);
  if (byKind.not_found_in_scope > 0) parts.push(`${byKind.not_found_in_scope} not in the sources searched`);
  if (byKind.not_collected > 0) parts.push(`${byKind.not_collected} deliberately not collected`);
  if (withheld > 0) {
    parts.push(`${withheld} known to exist and not obtainable here`);
  }
  if (findings > 0) parts.push(`${findings} established not to exist, which is a finding rather than a gap`);

  return {
    total: missing.length,
    byKind,
    findings,
    withheld,
    unexamined,
    says: `${missing.length} recorded absences: ${parts.join("; ")}.`,
  };
}

export function supportsAbsence(kind: AbsenceKind): { yes: boolean; because: string } {
  const meaning = MEANINGS[kind];
  if (meaning.aboutTheWorld) return { yes: true, because: meaning.says };
  if (meaning.existsAnyway === true) {
    return {
      yes: false,
      because: `${meaning.says} Reasoning from this as though the thing did not exist turns a question of ${kind === "restricted" ? "permission" : "access"} into a claim about the world.`,
    };
  }
  return { yes: false, because: `${meaning.says} It says nothing about whether the thing exists.` };
}
