import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  type PanelContext,
  type PanelDefinition,
  type PanelHandle,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { t } from "./i18n.js";

/**
 * What the new evidence did, including where it did nothing.
 *
 * D1 arrives inside the case, real jobs run, and the question the room actually asks is not "what is
 * the new number" but "which of yesterday's conclusions still stand". The plan is explicit that the
 * answer has four shapes and that they are not interchangeable:
 *
 * | | means |
 * |---|---|
 * | `changed` | it was recomputed on the new evidence and came out different |
 * | `unchanged` | it was recomputed on the new evidence and came out the same |
 * | `stale` | something it rests on moved, and nothing has recomputed it yet |
 * | `invalidated` | a correction removed its support; the earlier snapshot is kept, not deleted |
 *
 * **`unchanged` is a result.** A conclusion that survived new evidence is the strongest thing on this
 * screen, and the plan says so in as many words: if the preferred action does not change, show the
 * stability and the reason for it. A panel that renders "changed" loudly and "unchanged" as blank
 * space has thrown away the finding that the case is robust — and has made a stale conclusion, whose
 * numbers are identical precisely *because* nothing recomputed them, look exactly like a survivor.
 * That single confusion is why staleness is decided before values are compared here, never after.
 *
 * Two more states exist because collapsing them into `changed` would be the same error one level
 * down: a conclusion that did not exist before has not changed, and one that left the snapshot has not
 * been refuted.
 *
 * Reach is the other half. Every conclusion is marked as downstream of the release or untouched by it,
 * derived from the dependency graph rather than asserted, because "the new tie did not move this"
 * means one thing when the tie reaches it and nothing at all when it does not.
 */

/* ------------------------------------------------------------------------------------- the shape */

export interface ReleaseItem {
  itemID: string;
  label: string;
  /** What arrived. A tie and a core report are not interchangeable inputs. */
  kind: "measurement" | "tie" | "interval" | "report" | "correction" | "unstated";
  /** Evidence ids this item introduced, so reach can be traced without naming the item everywhere. */
  evidenceIDs: string[];
}

export interface EvidenceRelease {
  releaseID: string;
  label: string;
  /** When it arrived, or null when the record did not say. Never backfilled with "now". */
  arrivedISO: string | null;
  /** `[]` means the release declared no contents, which is a finding about the release. */
  items: ReleaseItem[];
  /**
   * The jobs its arrival actually ran.
   *
   * `[]` is the case the acceptance criterion is aimed at: a release that triggered no execution has
   * changed nothing, whatever the snapshots say, and a prerecorded difference is not a recomputation.
   */
  jobIDs: string[];
}

export interface Conclusion {
  conclusionID: string;
  statement: string;
  /** The number and its unit, or null when the conclusion is not a quantity. Never a bare number. */
  value: { amount: number; unit: string } | null;
  /** A credible interval, or null when nothing computed one. Null is not a zero-width interval. */
  interval: readonly [number, number] | null;
  /** The action it recommends, when it is a decision. */
  action: string | null;
  /** Release items, evidence ids and other conclusions this rests on. Reach is derived from it. */
  dependsOn: string[];
  evidenceIDs: string[];
  /**
   * The knowledge revision this was last computed at, or null when the record does not say.
   *
   * Null is not "current". A conclusion with no computation stamp cannot be shown to have been
   * recomputed, and this panel treats it as stale and says that the treatment is what it is.
   */
  computedAtRevision: number | null;
  /** What removed this conclusion's support, when something did. */
  invalidatedBy: string | null;
  /** Why it did not move, in the record's own words. Never invented when it is absent. */
  stability: string | null;
}

export interface Snapshot {
  snapshotID: string;
  label: string;
  /** The knowledge revision. Required: staleness is measured against it and cannot be guessed. */
  revision: number;
  takenISO: string | null;
  /** `[]` is legal — a snapshot taken before anything was concluded. */
  conclusions: Conclusion[];
}

export interface RevisionPair {
  pairID: string;
  release: EvidenceRelease;
  before: Snapshot;
  after: Snapshot;
}

/* ------------------------------------------------------------------------------- what happened */

export type ChangeStatus =
  | "changed"
  | "unchanged"
  | "stale"
  | "invalidated"
  | "added"
  | "withdrawn";

export const CHANGE_STATES: readonly ChangeStatus[] = [
  "changed",
  "unchanged",
  "stale",
  "invalidated",
  "added",
  "withdrawn",
];

/** Each state in words, for the legend and for the chip's title. */
export const CHANGE_LABEL: Record<ChangeStatus, string> = {
  /*
   * "Different", not "recomputed". A row is `changed` because a value moved between the snapshots,
   * and that is all its status knows: the legend said "recomputed on the new evidence" above rows
   * whose revision had not moved, under this panel's own note that nothing could be shown recomputed.
   * Whether it was recomputed is the row's reason to say, and the reason says it.
   */
  changed: t("evidence.differentFromTheEarlierSnapshot"),
  /*
   * Not "recomputed", because half the rows wearing this label were not.
   *
   * `unchanged` covers two different situations and the row's own reason already separates them: the
   * release reached this conclusion and did not move it, or the release does not reach it at all and
   * it was never expected to move. Calling both "recomputed on the new evidence" claimed work that
   * was never done for the second, which is the more reassuring of the two readings and the wrong one.
   */
  unchanged: t("evidence.theSameAsBeforeThe"),
  stale: t("evidence.somethingItRestsOnMoved"),
  invalidated: t("evidence.aCorrectionRemovedItsSupport"),
  added: t("evidence.didNotExistBeforeThis"),
  withdrawn: t("evidence.wasInTheEarlierSnapshot"),
};

const CHANGE_TONE: Record<ChangeStatus, "plain" | "warn" | "bad" | "good"> = {
  changed: "warn",
  // Green, and deliberately so. A conclusion that survived new evidence is a result, not a non-event.
  unchanged: "good",
  stale: "bad",
  invalidated: "bad",
  added: "plain",
  withdrawn: "plain",
};

export interface ConclusionChange {
  conclusionID: string;
  statement: string;
  status: ChangeStatus;
  /** Why it has this status, in a sentence a reader can check. Never blank. */
  reason: string;
  /** What moved, itemised. Empty when nothing moved. */
  deltas: string[];
  /** Evidence ids gained and lost. Kept out of `deltas`: new support is not a changed conclusion. */
  evidenceAdded: string[];
  evidenceRemoved: string[];
  before: Conclusion | null;
  after: Conclusion | null;
  /** Whether the release reaches it through the dependency graph. Derived, never asserted. */
  downstream: boolean;
  /** The release items that reach it. */
  touchedBy: string[];
}

/**
 * Which conclusions the release actually reaches, by walking the dependency graph to a fixed point.
 *
 * Derived rather than read, because "this is downstream of the new tie" is precisely the claim a
 * reader is being asked to accept when a number moves, and a flag in the record could assert it
 * without it being true. Transitive: a resource estimate that depends on a tie that depends on the
 * new checkshot is reached by the new checkshot.
 */
export function downstreamOf(pair: RevisionPair): Map<string, string[]> {
  const seeds = new Map<string, string>();
  for (const item of pair.release.items) {
    seeds.set(item.itemID, item.itemID);
    for (const id of item.evidenceIDs) seeds.set(id, item.itemID);
  }
  const all = [...pair.after.conclusions];
  for (const earlier of pair.before.conclusions) {
    // Withdrawn conclusions are walked too, so a release that removed one can be shown to have done it.
    if (!all.some((item) => item.conclusionID === earlier.conclusionID)) all.push(earlier);
  }
  const reach = new Map<string, Set<string>>();
  for (const item of all) reach.set(item.conclusionID, new Set<string>());
  let grew = true;
  while (grew) {
    grew = false;
    for (const conclusion of all) {
      const own = reach.get(conclusion.conclusionID)!;
      const before = own.size;
      for (const dependency of [...conclusion.dependsOn, ...conclusion.evidenceIDs]) {
        const item = seeds.get(dependency);
        if (item !== undefined) own.add(item);
        for (const id of reach.get(dependency) ?? []) own.add(id);
      }
      if (own.size > before) grew = true;
    }
  }
  return new Map([...reach].map(([id, items]) => [id, [...items].sort()]));
}

const sameValue = (left: Conclusion["value"], right: Conclusion["value"]): boolean =>
  left === null || right === null
    ? left === right
    : left.amount === right.amount && left.unit === right.unit;

const sameInterval = (left: Conclusion["interval"], right: Conclusion["interval"]): boolean =>
  left === null || right === null ? left === right : left[0] === right[0] && left[1] === right[1];

function describeValue(conclusion: Conclusion): string {
  if (conclusion.value === null) return "no number";
  return `${formatNumber(conclusion.value.amount)} ${conclusion.value.unit}`;
}

/**
 * The two snapshots, compared.
 *
 * The order of the tests is the whole correctness of this file. Staleness is decided **before** the
 * values are compared, because a stale conclusion's numbers are identical to the old ones — nothing
 * recomputed them — and a comparison that ran first would file it as `unchanged`, which is the exact
 * opposite claim: "we checked it against the new evidence and it held".
 */
export function compareRevisions(pair: RevisionPair): ConclusionChange[] {
  const reach = downstreamOf(pair);
  const earlier = new Map(pair.before.conclusions.map((item) => [item.conclusionID, item]));
  const later = new Map(pair.after.conclusions.map((item) => [item.conclusionID, item]));
  const ids = [...later.keys(), ...[...earlier.keys()].filter((id) => !later.has(id))];

  return ids.map((conclusionID): ConclusionChange => {
    const before = earlier.get(conclusionID) ?? null;
    const after = later.get(conclusionID) ?? null;
    const touchedBy = reach.get(conclusionID) ?? [];
    const downstream = touchedBy.length > 0;
    const reachedBy = touchedBy.join(", ");
    const base = {
      conclusionID,
      statement: after?.statement ?? before?.statement ?? conclusionID,
      before,
      after,
      downstream,
      touchedBy,
      evidenceAdded: [] as string[],
      evidenceRemoved: [] as string[],
      deltas: [] as string[],
    };

    if (after === null) {
      return {
        ...base,
        status: "withdrawn",
        reason:
          `Present at revision ${pair.before.revision} and absent at ${pair.after.revision}, with no ` +
          "invalidation recorded. A conclusion that left the snapshot has not been refuted.",
      };
    }
    if (before === null) {
      return {
        ...base,
        status: "added",
        evidenceAdded: [...after.evidenceIDs],
        reason:
          `Not in the ${pair.before.label} snapshot. A conclusion that did not exist cannot be said to ` +
          `have changed${downstream ? `; ${reachedBy} produced it` : ""}.`,
      };
    }

    const evidenceAdded = after.evidenceIDs.filter((id) => !before.evidenceIDs.includes(id));
    const evidenceRemoved = before.evidenceIDs.filter((id) => !after.evidenceIDs.includes(id));
    const deltas: string[] = [];
    if (before.statement !== after.statement) deltas.push("the statement was rewritten");
    if (!sameValue(before.value, after.value)) {
      deltas.push(`${describeValue(before)} → ${describeValue(after)}`);
    }
    if (!sameInterval(before.interval, after.interval)) {
      deltas.push(`interval ${describeInterval(before)} → ${describeInterval(after)}`);
    }
    if (before.action !== after.action) {
      deltas.push(`action ${before.action ?? "none recorded"} → ${after.action ?? "none recorded"}`);
    }
    const carried = { ...base, evidenceAdded, evidenceRemoved, deltas };

    if (after.invalidatedBy !== null) {
      return {
        ...carried,
        status: "invalidated",
        reason:
          `${after.invalidatedBy} removed its support. The ${pair.before.label} snapshot still holds it; ` +
          "nothing here deletes what was concluded before.",
      };
    }

    /*
     * A revision that did not move cannot have recomputed anything.
     *
     * `>=` made a resource stamped at the *same* revision as the snapshot count as recomputed, so it
     * skipped `stale` and landed in `unchanged` — a green "d1-tie reaches it and did not move it"
     * directly under this panel's own limits note saying no conclusion here can be shown to have been
     * recomputed since the release. The header calls that the exact opposite claim.
     */
    const moved = pair.after.revision > pair.before.revision;
    const recomputed =
      moved && after.computedAtRevision !== null && after.computedAtRevision >= pair.after.revision;
    if (downstream && !recomputed && deltas.length === 0) {
      return {
        ...carried,
        status: "stale",
        reason:
          after.computedAtRevision === null
            ? `The record does not say when this was computed, so nothing shows it was recomputed after ` +
              `${pair.release.releaseID}, which reaches it through ${reachedBy}. It is treated as stale ` +
              "rather than assumed current."
            : after.computedAtRevision === pair.after.revision && !moved
              // "Computed at revision 3; the case is at 3" reads as current and then called the numbers
              // old. The stamp matches because the revision never moved since the release, which is
              // exactly why nothing can show it was recomputed for it.
              ? `Computed at revision ${after.computedAtRevision}, which is where both snapshots still are: ` +
                `the revision has not moved since ${pair.release.releaseID}, so nothing shows this was ` +
                `recomputed for it, and ${reachedBy} reaches it.`
              : `Computed at revision ${after.computedAtRevision}; the case is at ${pair.after.revision}. ` +
                `${reachedBy} reaches it and nothing has recomputed it, so its numbers are the old ones.`,
      };
    }

    if (deltas.length > 0) {
      // A record that reports a moved value on an un-bumped computation stamp is contradicting
      // itself, and that is worth saying rather than quietly trusting whichever field was read last.
      if (downstream && !recomputed) {
        deltas.push(
          "the record shows a moved value on an unbumped computation stamp, which is inconsistent",
        );
      }
      return {
        ...carried,
        status: "changed",
        reason:
          (downstream
            ? `${reachedBy} reaches it. `
            : `${pair.release.releaseID} does not reach this conclusion, and it moved anyway. `) +
          (before.action !== null && before.action === after.action
            ? "The number moved; the preferred action did not."
            : deltas.join("; ")),
      };
    }

    return {
      ...carried,
      status: "unchanged",
      reason:
        (downstream
          ? `${reachedBy} reaches it and did not move it. `
          : `${pair.release.releaseID} does not reach this conclusion, so it was not expected to move. `) +
        (after.stability ??
          "No reason for the stability is recorded, so this says the numbers match and not why they held."),
    };
  });
}

function describeInterval(conclusion: Conclusion): string {
  // Never "0 to 0" and never a bar of zero width: nothing computed is not a narrow interval.
  return conclusion.interval === null
    ? "none computed"
    : `${formatNumber(conclusion.interval[0])} to ${formatNumber(conclusion.interval[1])}`;
}

export interface RevisionTally {
  byStatus: Record<ChangeStatus, number>;
  downstream: number;
  untouched: number;
  total: number;
}

export function revisionTally(changes: readonly ConclusionChange[]): RevisionTally {
  const byStatus: Record<ChangeStatus, number> = {
    changed: 0,
    unchanged: 0,
    stale: 0,
    invalidated: 0,
    added: 0,
    withdrawn: 0,
  };
  let downstream = 0;
  for (const change of changes) {
    byStatus[change.status] += 1;
    if (change.downstream) downstream += 1;
  }
  return { byStatus, downstream, untouched: changes.length - downstream, total: changes.length };
}

/**
 * What this pair cannot support, said out loud rather than left in the arithmetic.
 *
 * The first one is the acceptance criterion itself: real jobs must execute. A release with no recorded
 * jobs beside a snapshot full of differences is a comparison of two documents, not evidence that
 * anything was recomputed, and the panel would otherwise render it identically to a real one.
 */
export function revisionLimits(pair: RevisionPair): string[] {
  const limits: string[] = [];
  if (pair.release.jobIDs.length === 0) {
    limits.push(
      `${pair.release.releaseID} records no jobs, so nothing below can be attributed to a computation ` +
        "this record can point at.",
    );
  }
  if (pair.after.revision <= pair.before.revision) {
    // Both revisions, because they are not always the same number: with after=3 and before=4 this
    // printed `after` twice and reported the pair as carrying one revision it does not carry.
    limits.push(
      pair.after.revision === pair.before.revision
        ? `Both snapshots carry knowledge revision ${pair.after.revision}, so no conclusion here can ` +
          "be shown to have been recomputed since the release."
        : `The later snapshot carries knowledge revision ${pair.after.revision} and the earlier one ` +
          `${pair.before.revision}, so the record ran backwards and nothing here can be shown to ` +
          "have been recomputed since the release.",
    );
  }
  if (pair.release.items.length === 0) {
    limits.push(
      `${pair.release.releaseID} declares no contents, so nothing can be traced to what arrived and ` +
        "every conclusion below reads as untouched by it.",
    );
  }
  const unstamped = pair.after.conclusions.filter(
    (conclusion) => conclusion.computedAtRevision === null,
  ).length;
  if (unstamped > 0) {
    limits.push(
      `${count(unstamped, "conclusion")} carries no computation stamp; staleness for ${
        unstamped === 1 ? "it" : "those"
      } is a treatment of missing information, not an observation.`,
    );
  }
  return limits;
}

/* ---------------------------------------------------------------------------------- the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const ITEM_KINDS: ReleaseItem["kind"][] = [
  "measurement",
  "tie",
  "interval",
  "report",
  "correction",
];

function readConclusion(raw: unknown): Conclusion | null {
  if (!object(raw)) return null;
  const statement = str(raw["statement"]);
  if (statement === null) return null;
  const value = object(raw["value"]) ? raw["value"] : null;
  const amount = value === null ? null : value["amount"];
  const unit = value === null ? null : str(value["unit"]);
  const interval = raw["interval"];
  const bounds =
    Array.isArray(interval) && interval.length === 2 && interval.every(finite)
      ? ([interval[0], interval[1]] as [number, number])
      : null;
  return {
    conclusionID: str(raw["conclusionID"]) ?? statement.slice(0, 40),
    statement,
    // A number with no unit is not a value. Rendering one would put an unlabelled figure in a
    // comparison table, which is where an unlabelled figure does the most damage.
    value: finite(amount) && unit !== null ? { amount, unit } : null,
    interval: bounds !== null && bounds[0] <= bounds[1] ? bounds : null,
    action: str(raw["action"]),
    dependsOn: strings(raw["dependsOn"]),
    evidenceIDs: strings(raw["evidenceIDs"]),
    computedAtRevision: Number.isInteger(raw["computedAtRevision"])
      ? (raw["computedAtRevision"] as number)
      : null,
    invalidatedBy: str(raw["invalidatedBy"]),
    stability: str(raw["stability"]),
  };
}

/**
 * A snapshot, or nothing.
 *
 * The revision is the frame here, in the sense the coordinate frame is the frame of a scene: every
 * staleness judgement below is measured against it, so a snapshot without one takes the whole pair
 * with it rather than being rendered with a guessed number.
 */
function readSnapshot(raw: unknown, fallbackLabel: string): Snapshot | null {
  if (!object(raw)) return null;
  if (!Number.isInteger(raw["revision"])) return null;
  const snapshotLabel = str(raw["label"]) ?? fallbackLabel;
  return {
    snapshotID: str(raw["snapshotID"]) ?? snapshotLabel,
    label: snapshotLabel,
    revision: raw["revision"] as number,
    takenISO: str(raw["takenISO"]),
    conclusions: (Array.isArray(raw["conclusions"]) ? raw["conclusions"] : []).flatMap((item) => {
      const conclusion = readConclusion(item);
      return conclusion === null ? [] : [conclusion];
    }),
  };
}

function readRelease(raw: unknown): EvidenceRelease | null {
  if (!object(raw)) return null;
  const releaseID = str(raw["releaseID"]);
  const releaseLabel = str(raw["label"]);
  if (releaseID === null && releaseLabel === null) return null;
  return {
    releaseID: releaseID ?? releaseLabel!,
    label: releaseLabel ?? releaseID!,
    arrivedISO: str(raw["arrivedISO"]),
    items: (Array.isArray(raw["items"]) ? raw["items"] : []).flatMap((item): ReleaseItem[] => {
      if (!object(item)) return [];
      const itemLabel = str(item["label"]);
      if (itemLabel === null) return [];
      return [
        {
          itemID: str(item["itemID"]) ?? itemLabel,
          label: itemLabel,
          kind: ITEM_KINDS.find((kind) => kind === str(item["kind"])) ?? "unstated",
          evidenceIDs: strings(item["evidenceIDs"]),
        },
      ];
    }),
    jobIDs: strings(raw["jobIDs"]),
  };
}

export function readEvidenceRevisions(raw: unknown): RevisionPair | null {
  if (!object(raw)) return null;
  const entry = object(raw["revisions"]) ? raw["revisions"] : raw;
  const release = readRelease(entry["release"]);
  const before = readSnapshot(entry["before"], "before");
  const after = readSnapshot(entry["after"], "after");
  if (release === null || before === null || after === null) return null;
  return { pairID: str(entry["pairID"]) ?? release.releaseID, release, before, after };
}

/* -------------------------------------------------------------------------------------- the panel */

/** Which rows a filter shows. `all`, one status, `downstream` or `untouched`. */
export function changesFor(
  changes: readonly ConclusionChange[],
  filter: string,
): ConclusionChange[] {
  if (filter === "downstream") return changes.filter((change) => change.downstream);
  if (filter === "untouched") return changes.filter((change) => !change.downstream);
  const status = CHANGE_STATES.find((item) => item === filter);
  return status === undefined ? [...changes] : changes.filter((change) => change.status === status);
}

export function mountEvidenceUpdate(
  body: HTMLElement,
  pair: RevisionPair,
  context: PanelContext,
): PanelHandle {
  const changes = compareRevisions(pair);
  const toolbar = element("div", "wb-toolbar revision-toolbar");
  const stage = element("div", "wb-stage revision");
  body.append(toolbar, stage);

  let filter = typeof context.params["show"] === "string" ? context.params["show"] : "all";
  const options: Array<[string, string]> = [
    ["all", "every conclusion"],
    ["downstream", `reached by ${pair.release.releaseID}`],
    ["untouched", `untouched by ${pair.release.releaseID}`],
    ...CHANGE_STATES.map((status): [string, string] => [status, status]),
  ];
  if (!options.some(([value]) => value === filter)) filter = "all";

  const picker = document.createElement("select");
  picker.className = "wb-select revision-picker";
  picker.setAttribute("aria-label", t("evidence.whichConclusions"));
  for (const [value, text] of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    picker.append(option);
  }
  picker.value = filter;
  toolbar.append(label("show"), picker);

  const counts = element("div", "revision-counts");
  toolbar.append(counts);

  const releaseBox = element("div", "revision-release");
  const snapshotBox = element("div", "revision-snapshots");
  const limitBox = element("div", "revision-limits");
  const scroll = element("div", "revision-scroll");
  const legendBox = element("div", "revision-legend");
  const filterNote = element("p", "revision-filter-note");
  stage.append(releaseBox, snapshotBox, limitBox, filterNote, scroll, legendBox);

  const selectCall = (callID: string): void =>
    context.bus.publish({ kind: "call", callID }, context.instanceID);
  const selectClaim = (claimID: string): void =>
    context.bus.publish({ kind: "claim", claimID }, context.instanceID);

  paintCounts(counts, revisionTally(changes));
  paintRelease(releaseBox, pair);
  paintSnapshots(snapshotBox, pair);
  paintLimits(limitBox, pair);
  paintLegend(legendBox, revisionTally(changes));

  /*
   * The counts describe the release; the table describes the filter. Said, rather than left to be
   * inferred from two numbers that disagree.
   *
   * `paintCounts` runs once, outside this, and that is right — "4 changed" is a fact about the
   * release and re-tallying it per filter would turn it into "4 changed among the ones you happen to
   * be looking at". What was missing is the sentence telling a reader which of the two they are
   * reading, so a filtered table sat under unfiltered chips with nothing to connect them.
   */
  const paint = (): void => {
    const shown = changesFor(changes, filter);
    paintTable(scroll, pair, shown, selectCall, selectClaim);
    filterNote.textContent = filter === "all"
      ? ""
      : t("evidence.showingOfTheCountsAbove", { length: shown.length, length2: changes.length }) +
        t("evidence.notForThisFilter");
  };
  picker.addEventListener("change", () => {
    filter = picker.value === "" ? "all" : picker.value;
    context.setParams({ ...context.params, show: filter });
    paint();
  });
  paint();

  const tally = revisionTally(changes);
  return {
    subtitle: () =>
      `${pair.release.releaseID} · ${tally.byStatus.changed} changed · ` +
      `${tally.byStatus.unchanged} unchanged · ${tally.byStatus.stale} stale · ` +
      `${tally.byStatus.invalidated} invalidated · ${tally.downstream} of ${tally.total} reached`,
    compact: () =>
      `${pair.release.releaseID} reaches ${tally.downstream} of ${count(tally.total, "conclusion")}. ` +
      `${tally.byStatus.changed} changed, ${tally.byStatus.unchanged} held with a reason, ` +
      `${tally.byStatus.stale} are stale and ${tally.byStatus.invalidated} were invalidated — the ` +
      "last two are not the same as either of the first two.",
    react: (selection) => {
      for (const entry of scroll.querySelectorAll<HTMLElement>(".revision-entry")) {
        entry.classList.toggle(
          "is-selected",
          (selection?.kind === "claim" && entry.dataset["claimId"] === selection.claimID) ||
            (selection?.kind === "call" &&
              (entry.dataset["callIds"] ?? "").split(" ").includes(selection.callID)),
        );
      }
    },
  };
}

export const evidenceUpdatePanel: PanelDefinition = {
  type: "evidence-update",
  get name() {
    return "Evidence update";
  },
  minWidth: 320,
  minHeight: 240,
  expresses: ["claim", "call"],
  mount(body, context) {
    const pair = readEvidenceRevisions(context.run) ?? readEvidenceRevisions(context.params);
    if (pair === null) {
      const stage = element("div", "wb-stage revision");
      body.append(stage);
      stage.append(
        emptyState(
          context.run?.absences["evidence-update"] ??
            (context.run === null
              ? t("evidence.noRunIsLoadedSo2")
              : t("evidence.thisRunCarriesNoBefore") +
                t("evidence.theConclusionsAreStableIt")),
        ),
      );
      return { subtitle: () => "no snapshot pair" };
    }
    return mountEvidenceUpdate(body, pair, context);
  },
};

/* ------------------------------------------------------------------------------------- the paints */

function paintCounts(box: HTMLElement, tally: RevisionTally): void {
  box.replaceChildren();
  /*
   * All six, including the zeroes. A hidden zero is how "nothing was invalidated" and "we did not
   * check for invalidation" come to look the same.
   */
  for (const status of CHANGE_STATES) {
    box.append(chip(`${tally.byStatus[status]} ${status.toUpperCase()}`, CHANGE_TONE[status]));
  }
  box.append(chip(`${tally.downstream} REACHED`, "plain"));
  box.append(chip(`${tally.untouched} UNTOUCHED`, "plain"));
}

function paintRelease(box: HTMLElement, pair: RevisionPair): void {
  box.replaceChildren();
  const head = element("div", "revision-release-head");
  head.append(chip(pair.release.releaseID, "plain"));
  head.append(element("span", "revision-release-label", pair.release.label));
  head.append(
    element(
      "span",
      "revision-release-when",
      pair.release.arrivedISO === null ? t("evidence.arrivalTimeNotRecorded") : t("evidence.arrived", { arrivedISO: pair.release.arrivedISO }),
    ),
  );
  head.append(
    pair.release.jobIDs.length === 0
      ? chip("NO JOBS RECORDED", "bad")
      : chip(`${count(pair.release.jobIDs.length, "job")} ran`, "good"),
  );
  box.append(head);

  const list = element("ul", "revision-items");
  if (pair.release.items.length === 0) {
    list.append(
      element("li", "revision-item is-empty", t("evidence.thisReleaseDeclaresNoContents")),
    );
  }
  for (const item of pair.release.items) {
    const line = element("li", `revision-item is-${item.kind}`);
    line.append(element("span", "revision-item-label", item.label));
    line.append(chip(item.kind.toUpperCase(), item.kind === "unstated" ? "warn" : "plain"));
    line.append(
      element(
        "span",
        "revision-item-evidence",
        item.evidenceIDs.length === 0
          ? t("evidence.introducesNoEvidenceIdsSo")
          : item.evidenceIDs.join(" "),
      ),
    );
    list.append(line);
  }
  box.append(list);
}

function paintSnapshots(box: HTMLElement, pair: RevisionPair): void {
  box.replaceChildren();
  for (const [side, snapshot] of [
    ["before", pair.before],
    ["after", pair.after],
  ] as const) {
    const card = element("div", `revision-snapshot is-${side}`);
    card.append(label(side));
    card.append(element("span", "revision-snapshot-label", snapshot.label));
    card.append(element("span", "revision-snapshot-revision", t("evidence.revision", { revision: snapshot.revision })));
    card.append(
      element(
        "span",
        "revision-snapshot-when",
        snapshot.takenISO === null ? t("evidence.takenNotRecorded") : t("evidence.taken", { takenISO: snapshot.takenISO }),
      ),
    );
    card.append(
      element("span", "revision-snapshot-count", count(snapshot.conclusions.length, t("evidence.conclusion"))),
    );
    box.append(card);
  }
  // Said rather than implied by the two cards sitting side by side: the earlier snapshot is kept.
  box.append(
    element(
      "p",
      "revision-kept",
      t("evidence.theSnapshotIsRetainedAt", { label: pair.before.label, revision: pair.before.revision }) +
        t("evidence.deletesWhatWasConcludedBefore"),
    ),
  );
}

function paintLimits(box: HTMLElement, pair: RevisionPair): void {
  box.replaceChildren();
  for (const line of revisionLimits(pair)) box.append(element("p", "revision-limit", line));
}

/**
 * The comparison, inside its own horizontal scroller.
 *
 * Four columns of statements and numbers outgrow a docked pane quickly, and a panel that widens its
 * own pane takes the status filter off the right-hand edge with it — after which the only way back is
 * to scroll a control the reader cannot see.
 */
function paintTable(
  box: HTMLElement,
  pair: RevisionPair,
  changes: readonly ConclusionChange[],
  selectCall: (callID: string) => void,
  selectClaim: (claimID: string) => void,
): void {
  box.replaceChildren();
  const table = element("div", "revision-table");
  const head = element("div", "revision-row revision-head");
  head.append(element("span", "revision-cell", t("evidence.conclusion")));
  head.append(element("span", "revision-cell", pair.before.label));
  head.append(element("span", "revision-cell", pair.after.label));
  head.append(element("span", "revision-cell", t("evidence.whatHappened")));
  table.append(head);
  box.append(table);

  if (changes.length === 0) {
    box.append(
      element("p", "revision-none", t("evidence.noConclusionInThisComparison")),
    );
    return;
  }

  for (const [reached, heading] of [
    [true, `reached by ${pair.release.releaseID}`],
    [false, `untouched by ${pair.release.releaseID}`],
  ] as const) {
    const group = changes.filter((change) => change.downstream === reached);
    if (group.length === 0) continue;
    const groupHead = element("div", `revision-group-head is-${reached ? "reached" : "untouched"}`);
    groupHead.append(label(heading));
    groupHead.append(
      element(
        "span",
        "revision-group-note",
        reached
          ? t("evidence.theReleaseReachesTheseThrough")
          : t("evidence.nothingThatArrivedReachesThese"),
      ),
    );
    groupHead.append(element("span", "revision-group-count", count(group.length, t("evidence.conclusion"))));
    table.append(groupHead);
    for (const change of group) table.append(entryNode(change, selectCall, selectClaim));
  }
}

function entryNode(
  change: ConclusionChange,
  selectCall: (callID: string) => void,
  selectClaim: (claimID: string) => void,
): HTMLElement {
  const entry = element("article", `revision-entry is-${change.status}`);
  entry.dataset["claimId"] = change.conclusionID;
  const callIDs = [...new Set([...(change.after?.evidenceIDs ?? []), ...(change.before?.evidenceIDs ?? [])])];
  entry.dataset["callIds"] = callIDs.join(" ");

  const row = element("div", "revision-row");
  const name = element("button", "revision-cell revision-statement");
  name.type = "button";
  name.textContent = change.statement;
  name.addEventListener("click", () => selectClaim(change.conclusionID));
  row.append(name);
  row.append(sideNode(change.before, "before"));
  row.append(sideNode(change.after, "after"));

  const status = element("div", "revision-cell revision-status");
  status.append(chip(change.status.toUpperCase(), CHANGE_TONE[change.status]));
  const statusChip = chip(change.downstream ? "REACHED" : "UNTOUCHED", "plain");
  statusChip.title = change.downstream
    ? t("evidence.reachedBy", { join: change.touchedBy.join(", ") })
    : t("evidence.theReleaseDoesNotReach");
  status.append(statusChip);
  status.title = CHANGE_LABEL[change.status];
  row.append(status);
  entry.append(row);

  // The reason, always. An `unchanged` without one is an assertion, and it is the assertion this
  // panel is most often asked to defend.
  entry.append(element("p", "revision-why", change.reason));

  if (change.deltas.length > 0) {
    const deltas = element("ul", "revision-deltas");
    for (const delta of change.deltas) deltas.append(element("li", "revision-delta", delta));
    entry.append(deltas);
  }

  if (change.evidenceAdded.length > 0 || change.evidenceRemoved.length > 0 || callIDs.length > 0) {
    const evidence = element("div", "revision-evidence");
    evidence.append(label("evidence"));
    for (const id of callIDs) {
      const link = element("button", "wb-link revision-evidence-link");
      link.type = "button";
      link.textContent = id;
      if (change.evidenceAdded.includes(id)) {
        link.classList.add("is-new");
        link.title = t("evidence.introducedByThisRelease");
      } else if (change.evidenceRemoved.includes(id)) {
        link.classList.add("is-dropped");
        link.title = t("evidence.thisConclusionNoLongerRests");
      }
      link.addEventListener("click", () => selectCall(id));
      evidence.append(link);
    }
    if (change.evidenceAdded.length > 0) {
      // Gained support with no change of value is a result in its own right, and it is not "changed".
      evidence.append(
        element(
          "span",
          "revision-evidence-note",
          t("evidence.ofEvidenceNewSupportIs", { count: count(change.evidenceAdded.length, t("evidence.newPiece"), t("evidence.newPieces")) }) +
            t("evidence.notByItselfAChanged"),
        ),
      );
    }
    entry.append(evidence);
  }
  return entry;
}

function sideNode(conclusion: Conclusion | null, side: "before" | "after"): HTMLElement {
  const cell = element("div", `revision-cell revision-side is-${side}`);
  if (conclusion === null) {
    cell.append(chip("NOT PRESENT", "plain"));
    return cell;
  }
  cell.append(
    element(
      "span",
      "revision-value",
      conclusion.value === null
        ? t("evidence.noNumberRecorded")
        : `${formatNumber(conclusion.value.amount)} ${conclusion.value.unit}`,
    ),
  );
  cell.append(
    conclusion.interval === null
      ? // Not a narrow bar and not a dash: nothing computed an interval, and that is different from
        // an interval that came out tight.
        element("span", "revision-interval is-absent", t("evidence.noIntervalComputed"))
      : element(
          "span",
          "revision-interval",
          t("evidence.to", { formatNumber: formatNumber(conclusion.interval[0]), formatNumber2: formatNumber(conclusion.interval[1]) }),
        ),
  );
  cell.append(
    element(
      "span",
      "revision-action",
      conclusion.action === null ? t("evidence.noActionRecorded") : t("evidence.action", { action: conclusion.action }),
    ),
  );
  cell.append(
    element(
      "span",
      "revision-computed",
      conclusion.computedAtRevision === null
        ? t("evidence.computedAtNotRecorded")
        : t("evidence.computedAtRevision", { computedAtRevision: conclusion.computedAtRevision }),
    ),
  );
  return cell;
}

function paintLegend(box: HTMLElement, tally: RevisionTally): void {
  box.replaceChildren();
  const head = element("div", "revision-legend-head");
  head.append(label("what the marks mean"));
  head.append(
    element(
      "span",
      "revision-legend-note",
      t("evidence.unchangedIsAResultIt") +
        t("evidence.staleMeansNothingHasLooked"),
    ),
  );
  box.append(head);
  for (const status of CHANGE_STATES) {
    const item = element("div", `revision-legend-item is-${status}`);
    item.append(chip(status.toUpperCase(), CHANGE_TONE[status]));
    item.append(element("span", "revision-legend-label", CHANGE_LABEL[status]));
    item.append(element("span", "revision-legend-count", `${tally.byStatus[status]}`));
    box.append(item);
  }
}
