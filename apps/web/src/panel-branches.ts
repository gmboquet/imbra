/**
 * The alternatives this investigation is holding open, and whether two of them can be compared.
 *
 * Research branches: another interpretation of the same reflection, a different prior, a second
 * preprocessing route. This panel keeps those side by side without letting them quietly become a
 * controlled comparison they are not — the failure it is built against is two readings of *different*
 * evidence shown together, where a local improvement reads as a regional one because nothing on
 * screen said the two were pinned to different snapshots.
 *
 * The records come from the daemon and the pin is taken there. This panel never sends a snapshot and
 * never computes one: a client holding a stale case record would pin a revision the workspace had
 * already moved past, and the branch would then claim to have been read against evidence it never
 * saw. For the same reason `standing` — current, behind, or unknown — is displayed as received and
 * never derived here. Only the daemon knows what the workspace is on now.
 *
 * A gateway with no branch route gets a sentence saying the workspace cannot record alternatives,
 * which is a different statement from "none have been taken" and must not be shown as an empty list.
 */

import { compareBranches, readBranches, type Branch } from "./branch-store.js";
import { element, emptyState, type PanelContext, type PanelDefinition, type PanelHandle } from "./panel-frame.js";
import { sourceOf, type Selection } from "./selection.js";
import { t } from "./i18n.js";

interface BranchRoutes {
  list?(): Promise<{ branches: unknown[]; because: string }>;
  take?(input: { label: string; parentId: string | null; problemId: string | null; changes: string[] }): Promise<{ branch: unknown }>;
}

/** The pin line for one branch: which snapshot it departed from, or that it has none. */
function pinLine(branch: Branch): HTMLElement {
  const id = branch.snapshot.snapshotId;
  return element(
    "span",
    id === null ? "wb-dim branch-snapshot is-unpinned" : "branch-snapshot",
    id === null ? t("branches.noPin") : t("branches.pinnedAt", { snapshot: id }),
  );
}

/**
 * Standing, worded for a strip and never softened.
 *
 * "behind" is reported as the evidence having moved, not as the branch being wrong: the daemon says
 * the ground moved, and what that did to any conclusion drawn on it is a recomputation nobody ran.
 */
function standingLine(branch: Branch): HTMLElement | null {
  if (branch.standing === null) return null;
  const word = branch.standing.standing === "current"
    ? t("branches.standingCurrent")
    : branch.standing.standing === "behind"
      ? t("branches.standingBehind")
      : t("branches.standingUnknown");
  const line = element("span", `branch-standing is-${branch.standing.standing}`, word);
  line.title = branch.standing.because;
  return line;
}

export function mountBranches(body: HTMLElement, context: PanelContext): PanelHandle {
  const routes = (context.params["branches"] ?? {}) as BranchRoutes;
  const problemID = typeof context.params["problemID"] === "string" ? context.params["problemID"] : null;
  let selection: Selection = context.bus.selection;
  let branches: Branch[] = [];
  let state: "no-route" | "loading" | "ready" | "failed" = routes.list === undefined ? "no-route" : "loading";
  let why = "";
  let left: string | null = null;
  let right: string | null = null;

  const load = (): void => {
    if (routes.list === undefined) return;
    state = "loading";
    draw();
    void routes.list()
      .then((reply) => { branches = readBranches(reply); state = "ready"; draw(); })
      .catch((error: unknown) => { why = error instanceof Error ? error.message : String(error); state = "failed"; draw(); });
  };

  const draw = (): void => {
    body.replaceChildren();
    const root = element("div", "branch-panel");

    if (state === "no-route") {
      root.append(emptyState(t("branches.noRoute")));
      body.append(root);
      return;
    }

    /* ------------------------------------------------------------------- taking one */

    const take = element("div", "branch-take");
    const input = element("input", "wb-input") as HTMLInputElement;
    input.type = "text";
    input.setAttribute("aria-label", t("branches.label"));
    input.placeholder = t("branches.label");
    const button = element("button", "wb-button", t("branches.takeFromSelection")) as HTMLButtonElement;
    button.type = "button";

    /*
     * Two refusals, kept apart.
     *
     * "Nothing is selected" and "what is selected does not say where it came from" are different
     * things for a reader to do something about — the second is a selection published by a panel
     * that never recorded its own provenance, and telling that reader to select something first
     * would send them to redo what they have already done.
     */
    const source = sourceOf(selection);
    const refusal = routes.take === undefined
      ? t("branches.noRoute")
      : selection === null
        ? t("branches.needsASelection")
        : source === null
          ? t("branches.needsASource")
          : null;
    button.disabled = refusal !== null;
    input.disabled = refusal !== null;
    if (refusal !== null) button.title = refusal;
    button.addEventListener("click", () => {
      const label = input.value.trim();
      if (label === "" || routes.take === undefined) { input.focus(); return; }
      button.disabled = true;
      // No snapshot travels with this. The daemon pins it from what the workspace is on now.
      void routes.take({ label, parentId: left, problemId: problemID, changes: [] })
        .then(() => load())
        .catch((error: unknown) => { why = error instanceof Error ? error.message : String(error); state = "failed"; draw(); });
    });
    take.append(input, button);
    if (refusal !== null) take.append(element("p", "wb-dim branch-why", refusal));
    root.append(take);

    if (state === "loading") { root.append(emptyState(t("branches.loading"))); body.append(root); return; }
    if (state === "failed") { root.append(emptyState(t("branches.failed", { why }))); body.append(root); return; }

    /* ------------------------------------------------------------------- the list */

    if (branches.length === 0) {
      root.append(emptyState(t("branches.nothingYet")));
      body.append(root);
      return;
    }

    const list = element("ul", "branch-list");
    for (const branch of branches) {
      const row = element("li", "branch-row");
      row.dataset["branchId"] = branch.branchID;
      const head = element("div", "branch-head");
      head.append(element("span", "branch-label", branch.label));
      head.append(pinLine(branch));
      const standing = standingLine(branch);
      if (standing !== null) head.append(standing);
      row.append(head);

      const parent = branches.find((other) => other.branchID === branch.parentID);
      row.append(element("span", "wb-dim branch-parent",
        t("branches.departedFrom", { label: parent === undefined ? t("branches.trunk") : parent.label })));

      row.append(element("span", branch.changes.length === 0 ? "wb-dim branch-changes" : "branch-changes",
        branch.changes.length === 0 ? t("branches.changesNotStated") : branch.changes.join(" · ")));

      const chosen = branch.branchID === left || branch.branchID === right;
      const pick = element("button", "wb-link branch-pick", t("branches.compare")) as HTMLButtonElement;
      pick.type = "button";
      pick.setAttribute("aria-pressed", chosen ? "true" : "false");
      if (chosen) row.classList.add("is-comparing");
      pick.addEventListener("click", () => {
        // Two slots, filled left then right, so a third press starts the next pair rather than
        // silently replacing one and changing what the reader thought they were comparing.
        if (left === branch.branchID) left = null;
        else if (right === branch.branchID) right = null;
        else if (left === null) left = branch.branchID;
        else if (right === null) right = branch.branchID;
        else { left = branch.branchID; right = null; }
        draw();
      });
      row.append(pick);
      list.append(row);
    }
    root.append(list);

    /* ------------------------------------------------------------------- the comparison */

    const one = branches.find((branch) => branch.branchID === left);
    const two = branches.find((branch) => branch.branchID === right);
    if (one !== undefined && two !== undefined) {
      const comparison = compareBranches(one, two);
      const box = element("div", "branch-comparison");
      box.append(element("p", "branch-comparing", t("branches.comparing", { left: one.label, right: two.label })));
      /*
       * Three refusals rather than one. "Different cases", "different snapshots" and "at least one
       * was never pinned" are three distinct things for a reader to act on, and collapsing them into
       * a single "not comparable" leaves them unable to tell which.
       */
      const verdict = comparison.matched
        ? { tone: "is-matched", text: t("branches.matchedSnapshot") }
        : !comparison.sameProblem
          ? { tone: "is-unmatched", text: t("branches.notMatchedProblem") }
          : one.snapshot.snapshotId === null || two.snapshot.snapshotId === null
            ? { tone: "is-unstated", text: t("branches.notMatchedNoPin") }
            : { tone: "is-unmatched", text: t("branches.notMatchedSnapshot") };
      box.classList.add(verdict.tone);
      box.append(element("p", "branch-verdict", verdict.text));
      if (comparison.onlyLeft.length > 0) {
        box.append(element("p", "branch-only", t("branches.onlyHere", { label: one.label, changes: comparison.onlyLeft.join(" · ") })));
      }
      if (comparison.onlyRight.length > 0) {
        box.append(element("p", "branch-only", t("branches.onlyHere", { label: two.label, changes: comparison.onlyRight.join(" · ") })));
      }
      root.append(box);
    }

    body.append(root);
  };

  draw();
  load();

  return {
    subtitle: () => state === "loading" ? t("branches.loading")
      : state === "failed" ? t("branches.failed", { why })
      : state === "no-route" ? t("branches.noRoute")
      : t("branches.countAndSnapshots", {
      count: branches.length,
      snapshots: new Set(branches.map((branch) => branch.snapshot.snapshotId ?? "?")).size,
    }),
    react: (next) => {
      /*
       * Redrawn, against this file's usual rule, because what the selection *is* decides whether the
       * one action here is available — and a button whose disabled state lies about the current
       * selection is worse than a redraw. Nothing here holds a scroll position or a brush, and the
       * text field keeps its value because it is read from the element rather than stored.
       */
      const before = sourceOf(selection);
      selection = next;
      const after = sourceOf(next);
      if (before?.artifactID !== after?.artifactID || before?.revision !== after?.revision) draw();
    },
  };
}

export const branchesPanel: PanelDefinition = {
  type: "branches",
  get name() {
    return t("branches.name");
  },
  minWidth: 280,
  minHeight: 200,
  /*
   * Every kind, because an alternative can be taken from anything that states where it came from —
   * and a panel that dimmed on a selection it could still record a branch from would be saying it
   * has nothing to offer at the moment it has the most.
   */
  expresses: ["call", "claim", "kbItem", "region", "timeRange"],
  mount: mountBranches,
};
