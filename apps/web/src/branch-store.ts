/**
 * Alternatives as this client reads them. The daemon owns them.
 *
 * A branch is another *explanation* — a second interpretation of the same reflection, a different
 * prior, another preprocessing route. It is not a retry: running a tool again is a further attempt at
 * the same question, and recording that as a branch would let a run that merely failed and was rerun
 * read, later, as a considered alternative somebody weighed.
 *
 * This file used to keep the records in browser storage. It does not any more, and the reason is the
 * one fact a branch is for: a branch pins a knowledge snapshot, and saying whether that pin is still
 * current needs to know what the workspace is on *now*. Only the daemon knows that. A list kept here
 * could show alternatives and could never say which of them had gone stale underneath the reader —
 * so `standing` arrives from `/v1/branches` and is never computed here.
 *
 * What is still here is reading and comparing: turning an untrusted payload into records, and saying
 * whether two of them can be put side by side at all.
 */

export interface BranchSnapshot {
  /** The knowledge snapshot the branch was pinned to, or null when the workspace recorded none. */
  readonly snapshotId: string | null;
  /** The newest evidence in that snapshot, which is what dates the pin rather than naming it. */
  readonly at: string | null;
}

/** Where a branch stands against the snapshot the workspace is on now, as the daemon reported it. */
export interface BranchStanding {
  readonly standing: "current" | "behind" | "unknown";
  readonly now: BranchSnapshot;
  readonly because: string;
}

export interface Branch {
  readonly branchID: string;
  readonly label: string;
  readonly parentID: string | null;
  readonly problemID: string | null;
  readonly snapshot: BranchSnapshot;
  readonly changes: readonly string[];
  readonly createdAt: string;
  /** Absent when the payload carried none, which is a reply this client does not invent one for. */
  readonly standing: BranchStanding | null;
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function readSnapshot(raw: unknown): BranchSnapshot {
  const row = object(raw);
  return { snapshotId: strOrNull(row["snapshotId"]), at: strOrNull(row["at"]) };
}

function readStanding(raw: unknown): BranchStanding | null {
  const row = object(raw);
  const standing = str(row["standing"]);
  if (standing !== "current" && standing !== "behind" && standing !== "unknown") return null;
  return { standing, now: readSnapshot(row["now"]), because: str(row["because"]) };
}

/** One record from the daemon, or null when it is not one. Unreadable is dropped, never repaired. */
export function readBranch(raw: unknown): Branch | null {
  const row = object(raw);
  const branchID = str(row["branchId"]);
  const label = str(row["label"]);
  if (branchID === "" || label === "") return null;
  return {
    branchID,
    label,
    parentID: strOrNull(row["parentId"]),
    problemID: strOrNull(row["problemId"]),
    snapshot: readSnapshot(row["snapshot"]),
    changes: Array.isArray(row["changes"]) ? row["changes"].map(str).filter((text) => text !== "") : [],
    createdAt: str(row["createdAt"]),
    standing: readStanding(row["standing"]),
  };
}

export function readBranches(raw: unknown): Branch[] {
  const list = object(raw)["branches"];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const branch = readBranch(entry);
    return branch === null ? [] : [branch];
  });
}

/**
 * What differs between two branches, as recorded — never as inferred.
 *
 * `matched` is the question a comparison has to answer before any other: two branches read from
 * different evidence are not a controlled comparison, and presenting them side by side without saying
 * so is how a local improvement gets read as a regional one. Nothing here decides whether the
 * comparison is *worth* making; it reports what the records say so a reader can.
 */
export interface BranchComparison {
  readonly left: Branch;
  readonly right: Branch;
  readonly sameProblem: boolean;
  readonly sameSnapshot: boolean;
  /** True only when both pin a snapshot and the two agree. An unstated pin never counts as agreeing. */
  readonly matched: boolean;
  readonly onlyLeft: readonly string[];
  readonly onlyRight: readonly string[];
}

export function compareBranches(left: Branch, right: Branch): BranchComparison {
  const sameProblem = left.problemID === right.problemID;
  const pinned = left.snapshot.snapshotId !== null && right.snapshot.snapshotId !== null;
  const sameSnapshot = pinned && left.snapshot.snapshotId === right.snapshot.snapshotId;
  const rightChanges = new Set(right.changes);
  const leftChanges = new Set(left.changes);
  return {
    left,
    right,
    sameProblem,
    sameSnapshot,
    matched: sameProblem && sameSnapshot,
    onlyLeft: left.changes.filter((change) => !rightChanges.has(change)),
    onlyRight: right.changes.filter((change) => !leftChanges.has(change)),
  };
}
