import { chip, element, emptyState, label, type PanelContext } from "./panel-frame.js";
import { count } from "./presentation.js";
import { sameSelection, type Selection } from "./selection.js";
import { t } from "./i18n.js";

/**
 * The decision, broken into branches, with what is known about each one — and, crucially, with the
 * two kinds of not-known kept apart.
 *
 * A branch in this outline is in one of four conditions, and the whole value of the view is that the
 * middle two are never drawn the same way:
 *
 * | | means |
 * |---|---|
 * | `evidence` | somebody looked and attached what they found |
 * | `gap` | somebody looked and there is a hole here |
 * | `modelled` | carried by a model, not by an observation |
 * | `unexamined` | nobody has looked here yet |
 *
 * `gap` and `unexamined` are the pair that decide what a reader does next, and they are the pair a
 * display is most tempted to merge, because both of them render as "no evidence". They are opposite
 * findings. A gap is work that has been done and produced a negative result — it belongs in the
 * write-up, it may be the answer, and going and looking again is usually wasted effort. An unexamined
 * branch is work nobody has started, and it is exactly where the next hour should go. Merging them
 * either sends somebody to re-derive a known negative or lets an untouched branch pass as settled.
 *
 * **It is an outline, not a wizard.** Every branch is reachable at every moment, at any depth,
 * regardless of what is above it or what state anything else is in. Nothing here is disabled by
 * position, nothing is locked behind a previous step, and the view says so in its own first line. A
 * wizard asserts that the order it enforces is the order the work happens in, and in this domain that
 * assertion is simply false: an assessment is re-entered dozens of times, out of order, as evidence
 * arrives.
 */

/* -------------------------------------------------------------------------------- the vocabulary */

export type BranchStatus = "evidence" | "gap" | "modelled" | "unexamined";

const STATUSES: readonly BranchStatus[] = ["evidence", "gap", "modelled", "unexamined"];

export const BRANCH_STATUS_LABEL: Record<BranchStatus, string> = {
  evidence: "evidence",
  gap: "gap",
  modelled: "modelled",
  unexamined: "unexamined",
};

/** Said in full next to every branch, because the one-word chip is the part that gets misread. */
export const BRANCH_STATUS_MEANING: Record<BranchStatus, string> = {
  evidence: t("projectData.somebodyLookedAndAttachedWhat"),
  gap: t("projectData.somebodyLookedAndThereIs"),
  modelled: t("projectData.carriedByAModelNot"),
  unexamined: t("projectData.nobodyHasLookedHereYet"),
};

const STATUS_TONE: Record<BranchStatus, "plain" | "warn" | "bad" | "good"> = {
  evidence: "good",
  gap: "warn",
  modelled: "plain",
  unexamined: "plain",
};

export interface DecisionBranch {
  branchID: string;
  label: string;
  status: BranchStatus;
  /**
   * What this branch points at in the rest of the workspace, or null when it names nothing.
   *
   * A branch is not itself a selection kind, so it can only move the other panels by naming something
   * they already understand: a call, a claim, a store item, a region or a time range. Branches that
   * name none of those still navigate the outline — they simply say, on the row, that nothing else
   * will move when they are opened.
   */
  selects: Selection;
  /**
   * Evidence ids attached to this branch.
   *
   * `null` and `[]` are different answers and both occur: `null` is a record with no evidence field —
   * nobody said whether there is any — and `[]` is a record that has the field and nothing in it,
   * which is somebody having looked. A branch claiming `evidence` while carrying either is a
   * contradiction, and `branchDefects` names it.
   */
  evidenceIDs: readonly string[] | null;
  /** The record's own sentence about this branch, when it wrote one. */
  note: string | null;
  children: readonly DecisionBranch[];
  /** How many declared children this reader refused. Shown, never silently swallowed. */
  refusedChildren: number;
}

/**
 * Where a branch contradicts itself.
 *
 * The same idea as a gap report's `completeness`: the status is a claim, and the claim is checked
 * against what the branch actually carries rather than taken on trust. A branch marked `evidence`
 * that names none is the failure this exists for — it renders as a settled branch, and nothing on
 * screen would otherwise say that the settlement rests on nothing.
 */
export function branchDefects(branch: DecisionBranch): string[] {
  const defects: string[] = [];
  const attached = branch.evidenceIDs === null ? 0 : branch.evidenceIDs.length;
  if (branch.status === "evidence" && attached === 0) {
    defects.push(
      branch.evidenceIDs === null
        ? "says evidence, and the record has no evidence field at all"
        : "says evidence, and its evidence list is empty",
    );
  }
  if (branch.status === "unexamined" && attached > 0) {
    defects.push(`says unexamined, and names ${count(attached, "piece")} of evidence`);
  }
  if (branch.status === "gap" && branch.note === null) {
    // A gap that does not say what is missing cannot be acted on and cannot be written up.
    defects.push("says gap, and does not say what is missing");
  }
  if (branch.status === "modelled" && branch.note === null) {
    defects.push("says modelled, and does not name the model");
  }
  return defects;
}

/** How many branches are in each condition, counting every level. The outline's one-line honesty. */
export function tally(branches: readonly DecisionBranch[]): Record<BranchStatus, number> {
  const counts: Record<BranchStatus, number> = { evidence: 0, gap: 0, modelled: 0, unexamined: 0 };
  const visit = (list: readonly DecisionBranch[]): void => {
    for (const branch of list) {
      counts[branch.status] += 1;
      visit(branch.children);
    }
  };
  visit(branches);
  return counts;
}

/* ----------------------------------------------------------------------------------- the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

/**
 * What the branch points at, validated rather than trusted.
 *
 * A region with an extent and no CRS is four numbers, so it does not become a region selection — the
 * map would place it somewhere, and somewhere is not where it is. A time range needs both ends for
 * the same reason.
 */
function readSelects(raw: Record<string, unknown>): Selection {
  const callID = str(raw["callID"]);
  if (callID !== null) return { kind: "call", callID };
  const claimID = str(raw["claimID"]);
  if (claimID !== null) return { kind: "claim", claimID };
  const itemID = str(raw["kbItemID"]) ?? str(raw["itemID"]);
  if (itemID !== null) return { kind: "kbItem", itemID };

  const region = raw["region"];
  if (object(region)) {
    const box = region["bbox"];
    const crs = str(region["crs"]);
  /*
   * Latitude first, per the selection bus — and unconverted, because nothing produces this field.
   *
   * The daemon's one `bbox` is the study area, in OGC order, converted in `case-bar.ts`. If a
   * producer is ever wired for this record it will almost certainly emit OGC too, and passing it
   * through would publish a transposed box: swapping a rectangle's axes gives another valid
   * rectangle in the wrong hemisphere, which nothing downstream refuses. Convert here when that
   * producer appears; the four names below are deliberate, so the order cannot be read as decided.
   */
    if (Array.isArray(box) && box.length === 4 && box.every(finite) && crs !== null) {
      const [south, west, north, east] = box as number[];
      return { kind: "region", bbox: [south!, west!, north!, east!], crs };
    }
  }

  const range = raw["timeRange"];
  if (object(range)) {
    const startISO = str(range["startISO"]);
    const endISO = str(range["endISO"]);
    if (startISO !== null && endISO !== null) return { kind: "timeRange", startISO, endISO };
  }
  return null;
}

/**
 * Eight levels. A decision tree deeper than this is either a mistake or a cycle in the record, and a
 * reader cannot see a ninth indent anyway; what is refused is counted onto its parent and said.
 */
const MAX_DEPTH = 8;

function readBranch(raw: unknown, depth: number): DecisionBranch | null {
  if (!object(raw)) return null;
  const name = str(raw["label"]) ?? str(raw["name"]);
  if (name === null) return null;
  /*
   * No status, no branch.
   *
   * The tempting default is `unexamined`, and it is the one thing that must not happen here:
   * "unexamined" is a finding — it says somebody checked and nobody had looked — and inventing it for
   * a record that simply forgot to say would put a made-up negative in front of a reader. A branch
   * that cannot be read is refused and counted on its parent instead, where it stays visible.
   */
  const status = STATUSES.find((item) => item === str(raw["status"]));
  if (status === undefined) return null;

  const declared = Array.isArray(raw["children"]) ? raw["children"] : [];
  const children =
    depth >= MAX_DEPTH
      ? []
      : declared.flatMap((item) => {
          const child = readBranch(item, depth + 1);
          return child === null ? [] : [child];
        });

  return {
    branchID: str(raw["branchID"]) ?? str(raw["id"]) ?? name,
    label: name,
    status,
    selects: readSelects(raw),
    // Absent and null are the same answer — nobody recorded an evidence field — and both must arrive
    // as null so the row can say that instead of saying the list was checked and found empty.
    evidenceIDs: Array.isArray(raw["evidenceIDs"])
      ? raw["evidenceIDs"].flatMap((item) => { const s = str(item); return s === null ? [] : [s]; })
      : null,
    note: str(raw["note"]) ?? str(raw["why"]),
    children,
    refusedChildren: declared.length - children.length,
  };
}

/**
 * Read an outline. Accepts `{ branches: [...] }` or the array on its own, because both shapes reach
 * this from the record and from a caller that already unwrapped it.
 */
export function readBranches(raw: unknown): DecisionBranch[] {
  const list = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["branches"]) ? raw["branches"] : [];
  return list.flatMap((item) => {
    const branch = readBranch(item, 0);
    return branch === null ? [] : [branch];
  });
}

/** How many top-level entries the record declared and this reader would not read. */
export function refusedBranches(raw: unknown, branches: readonly DecisionBranch[]): number {
  const list = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["branches"]) ? raw["branches"] : [];
  return list.length - branches.length;
}

/* --------------------------------------------------------------------------------- the rendering */

export interface TaskOutlineHandle {
  update(next: readonly DecisionBranch[], refused?: number): void;
  /**
   * Follow the workspace selection.
   *
   * Not wired to the bus from in here: the host owns the subscription for every other panel and a
   * second, hidden one would be a listener nobody can see in the arrangement it belongs to. Marking
   * only — the outline is never rebuilt on a selection, because rebuilding would collapse whatever
   * the reader had expanded.
   */
  react(selection: Selection): void;
  destroy(): void;
}

export interface TaskOutlineOptions {
  /** How many top-level branches `readBranches` refused; from `refusedBranches`. */
  refused?: number;
}

/**
 * Mount the outline.
 *
 * `refused` is how many top-level branches the record declared and `readBranches` would not read; the
 * host has it from `refusedBranches`. It defaults to zero because a caller that never checked should
 * not be made to claim there were none.
 */
export function mountTaskOutline(
  host: HTMLElement,
  branches: readonly DecisionBranch[],
  context: PanelContext,
  options: TaskOutlineOptions = {},
): TaskOutlineHandle {
  const root = element("div", "task-outline");
  host.append(root);
  let shown: readonly DecisionBranch[] = branches;

  const select = (branch: DecisionBranch, row: HTMLElement): void => {
    for (const other of root.querySelectorAll<HTMLElement>(".task-outline-row")) {
      other.classList.toggle("is-selected", other === row);
    }
    // A branch that names nothing publishes nothing. Publishing null would clear the workspace
    // selection, which asserts that nothing is selected anywhere — a claim this click cannot make.
    if (branch.selects !== null) context.bus.publish(branch.selects, context.instanceID);
  };

  const render = (next: readonly DecisionBranch[], refusedNow: number): void => {
    shown = next;
    root.replaceChildren();

    if (next.length === 0) {
      root.append(
        emptyState(
          context.run === null
            ? t("projectData.noRunIsLoadedSo")
            : t("projectData.thisRunDeclaredNoDecision"),
        ),
      );
      if (refusedNow > 0) root.append(refusalLine(refusedNow));
      return;
    }

    const counts = tally(next);
    const head = element("div", "task-outline-head");
    head.append(
      element(
        "p",
        "task-outline-summary",
        t("projectData.withEvidence", { count: count(countOf(next), t("projectData.branch"), t("projectData.branches")), evidence: counts.evidence, gap: counts.gap }) +
          (counts.gap === 1 ? t("projectData.gapModelled", { modelled: counts.modelled }) : t("projectData.gapsModelled", { modelled: counts.modelled })) +
          t("projectData.unexamined", { unexamined: counts.unexamined }),
      ),
    );
    /*
     * Said on the screen, not only in this comment. A reader who has met a wizard before will assume
     * the top branch must be finished first unless something tells them otherwise, and will work in
     * an order the evidence does not support.
     */
    head.append(
      element(
        "p",
        "task-outline-preamble",
        t("projectData.anyBranchCanBeOpened"),
      ),
    );
    root.append(head);
    if (refusedNow > 0) root.append(refusalLine(refusedNow));
    root.append(listOf(next, select));
  };

  render(branches, options.refused ?? 0);

  return {
    update: (next, refusedNext = 0) => render(next, refusedNext),
    react: (selection) => {
      const byID = new Map<string, DecisionBranch>();
      const visit = (list: readonly DecisionBranch[]): void => {
        for (const branch of list) {
          byID.set(branch.branchID, branch);
          visit(branch.children);
        }
      };
      visit(shown);
      for (const row of root.querySelectorAll<HTMLElement>(".task-outline-row")) {
        const branch = byID.get(row.dataset["branchId"] ?? "");
        row.classList.toggle(
          "is-linked",
          branch !== undefined && branch.selects !== null && sameSelection(branch.selects, selection),
        );
      }
    },
    destroy: () => root.remove(),
  };
}

const countOf = (branches: readonly DecisionBranch[]): number =>
  branches.reduce((total, branch) => total + 1 + countOf(branch.children), 0);

function refusalLine(refused: number): HTMLElement {
  const line = element("p", "task-outline-refused");
  line.append(chip(`${refused} REFUSED`, "bad"));
  line.append(
    element(
      "span",
      "task-outline-why",
      t("projectData.couldNotBeReadA", { count: count(refused, t("projectData.declaredBranch"), t("projectData.declaredBranches")) }) +
        t("projectData.noLabelOrWithNo"),
    ),
  );
  return line;
}

function listOf(
  branches: readonly DecisionBranch[],
  select: (branch: DecisionBranch, row: HTMLElement) => void,
): HTMLElement {
  const list = element("ul", "task-outline-list");
  for (const branch of branches) list.append(branchItem(branch, select));
  return list;
}

function branchItem(
  branch: DecisionBranch,
  select: (branch: DecisionBranch, row: HTMLElement) => void,
): HTMLElement {
  const item = element("li", "task-outline-branch");
  item.dataset["branchId"] = branch.branchID;
  item.dataset["status"] = branch.status;
  const defects = branchDefects(branch);

  /*
   * A button, always enabled, at every depth. This is the not-a-wizard requirement in one line: there
   * is no condition anywhere in this function under which a branch becomes unreachable.
   */
  const row = element("button", `task-outline-row task-outline-row-${branch.status}`);
  row.type = "button";
  row.dataset["branchId"] = branch.branchID;
  row.append(element("span", "task-outline-label", branch.label));

  const mark = chip(
    BRANCH_STATUS_LABEL[branch.status].toUpperCase(),
    // Never green over a contradiction: a branch that says evidence and names none must not carry the
    // same mark as one that says evidence and has it.
    defects.length === 0 ? STATUS_TONE[branch.status] : "warn",
  );
  mark.classList.add("task-outline-status", `task-outline-status-${branch.status}`);
  mark.setAttribute("title", BRANCH_STATUS_MEANING[branch.status]);
  row.append(mark);
  row.addEventListener("click", () => select(branch, row));
  item.append(row);

  // The one-word chip is what gets misread, so the sentence goes next to it — this is the whole
  // reason `gap` and `unexamined` cannot be mistaken for each other here.
  item.append(element("p", "task-outline-meaning", BRANCH_STATUS_MEANING[branch.status]));
  if (branch.note !== null) item.append(element("p", "task-outline-note", branch.note));

  for (const defect of defects) {
    const line = element("p", "task-outline-defect");
    line.append(chip("CONTRADICTS ITSELF", "bad"));
    line.append(element("span", "task-outline-why", t("projectData.thisBranch", { defect })));
    item.append(line);
  }

  item.append(evidenceLine(branch));

  if (branch.selects === null) {
    const line = element("p", "task-outline-inert");
    line.append(chip("NOTHING TO OPEN", "plain"));
    line.append(
      element(
        "span",
        "task-outline-why",
        t("projectData.thisBranchNamesNoCall") +
          t("projectData.nothingElseInTheWorkspace"),
      ),
    );
    item.append(line);
  }

  if (branch.refusedChildren > 0) item.append(refusalLine(branch.refusedChildren));
  if (branch.children.length > 0) item.append(listOf(branch.children, select));
  return item;
}

/**
 * What is attached, in the three conditions it can be in.
 *
 * The ids are rendered as text rather than as links. They are evidence ids, and treating them as call
 * ids in order to make them clickable would assert something about them the record never said.
 */
function evidenceLine(branch: DecisionBranch): HTMLElement {
  const line = element("p", "task-outline-evidence");
  line.append(label("evidence"));
  if (branch.evidenceIDs === null) {
    line.append(chip("NOT RECORDED", "plain"));
    line.append(
      element(
        "span",
        "task-outline-why",
        t("projectData.theBranchHasNoEvidence"),
      ),
    );
    return line;
  }
  if (branch.evidenceIDs.length === 0) {
    line.append(chip("NONE ATTACHED", "plain"));
    line.append(
      element("span", "task-outline-why", t("projectData.theBranchHasAnEvidence")),
    );
    return line;
  }
  for (const evidenceID of branch.evidenceIDs) {
    line.append(element("code", "task-outline-evidence-id", evidenceID));
  }
  return line;
}
