import { chip, element, emptyState, errorState, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { t } from "./i18n.js";

/**
 * The program as a tree, and what has actually run of it.
 *
 * **`pending` means two different things and the note says which.** A node waiting its turn and a
 * node the run may never reach are both pending, because the readers' vocabulary has no word for
 * "may never run" — so the distinction lives in the note, and this renders the note beside every
 * pending row rather than tucking it behind a hover. A tree of grey rows that all say "pending"
 * describes a plan; this describes a run.
 *
 * **Cycles are shown, not cut.** A dependency cycle is a defect in the program and the outline
 * reports it rather than breaking the loop at an arbitrary edge to make a tree. Silently cutting one
 * produces a tidy outline that is a lie about what depends on what, and the node that lost its edge
 * looks ready to run.
 *
 * **An empty outline is a statement about the workspace.** This one holds a single terminal node
 * nothing has reached, which is what a workspace with no run looks like — not a failure to load.
 */

export interface Branch {
  branchID: string;
  label: string;
  status: string;
  note?: string;
  evidenceIDs?: string[];
  branches?: Branch[];
}

export interface Job {
  jobID: string;
  label: string;
  state: string;
}

export interface Outline {
  branches: Branch[];
  cycles: string[];
  jobs: Job[];
  says: string;
}

export interface TasksOptions {
  outline?(): Promise<Outline>;
}

const TONE: Record<string, "plain" | "warn" | "bad" | "good"> = {
  done: "good",
  running: "warn",
  failed: "bad",
  pending: "plain",
  succeeded: "good",
  completed: "good",
};

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function readBranches(raw: unknown): Branch[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): Branch[] => {
    if (!object(item)) return [];
    const id = typeof item["branchID"] === "string" ? item["branchID"] : "";
    if (id === "") return [];
    return [{
      branchID: id,
      label: typeof item["label"] === "string" ? item["label"] : id,
      /*
       * No status, no invented one.
       *
       * Defaulting to "pending" made the panel state a fact the record never carried — and then
       * explain it, with "nothing is recorded about why this is pending" printed over a node that
       * never said it was. `task-outline.ts` refuses a branch with no status for the same reason and
       * counts the refusal instead.
       */
      status: typeof item["status"] === "string" ? item["status"] : "unstated",
      ...(typeof item["note"] === "string" ? { note: item["note"] } : {}),
      // Absent and empty mean different things here as everywhere: nobody recorded evidence, versus
      // somebody looked and there was none.
      ...(Array.isArray(item["evidenceIDs"])
        ? { evidenceIDs: item["evidenceIDs"].filter((v): v is string => typeof v === "string") }
        : {}),
      ...(Array.isArray(item["branches"]) ? { branches: readBranches(item["branches"]) } : {}),
    }];
  });
}

/** How many nodes are still waiting, counted from the tree rather than assumed from the job list. */
function countPending(branches: readonly Branch[]): number {
  return branches.reduce((total, branch) =>
    total + (branch.status === "pending" ? 1 : 0) + countPending(branch.branches ?? []), 0);
}

function rowsFor(branches: readonly Branch[], depth: number, into: HTMLElement): void {
  for (const branch of branches) {
    const line = element("div", "task-row");
    line.style.paddingLeft = `${depth * 0.875}rem`;
    const head = element("div", "task-head");
    head.append(element("span", "task-label", branch.label));
    head.append(chip(branch.status.toUpperCase(), TONE[branch.status] ?? "plain"));
    line.append(head);
    /*
     * The note where there is one, and the reason there is not where there is none.
     *
     * The daemon always sends the key and sends `""` when it has nothing to say, so `!== undefined`
     * appended an empty paragraph — a pending row with no note, which is the exact case the comment
     * here used to promise could never happen.
     */
    if (branch.note !== undefined && branch.note.trim() !== "") {
      line.append(element("p", "task-why", branch.note));
    } else if (branch.status === "pending" || branch.status === "unstated") {
      line.append(element("p", "task-why", branch.status === "unstated"
        ? t("projectData.thisNodeRecordsNoStatus")
          + t("projectData.canSayWhichIsDifferent")
        : t("projectData.nothingIsRecordedAboutWhy")
          + t("projectData.neverBeReachedIsNot")));
    }
    if (branch.evidenceIDs !== undefined) {
      line.append(element("p", "task-why", branch.evidenceIDs.length === 0
        ? t("projectData.evidenceWasLookedForHere")
        : (branch.evidenceIDs.length === 1 ? t("projectData.pieceOfEvidenceRecorded", { length: branch.evidenceIDs.length }) : t("projectData.piecesOfEvidenceRecorded", { length: branch.evidenceIDs.length }))));
    }
    into.append(line);
    if (branch.branches !== undefined) rowsFor(branch.branches, depth + 1, into);
  }
}

export function mountTasks(
  body: HTMLElement,
  options: TasksOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage tasks");
  body.append(stage);
  let subtitle = "no program";

  if (options.outline === undefined) {
    stage.append(emptyState(
      t("projectData.thisGatewayHoldsNoProgram") +
      t("projectData.programWithNothingInIt")));
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  void options.outline()
    .then((reply) => {
      stage.replaceChildren();
      /*
       * Every field read through a reader, not only `branches`.
       *
       * `cycles` and `jobs` were used raw, so a reply missing either threw out of here and into the
       * catch — which reports "The outline could not be read" for an outline that was read perfectly
       * well and merely omitted a key. A gateway is entitled to omit one.
       */
      const branches = readBranches(reply.branches);
      const cycles: string[] = Array.isArray(reply.cycles)
        ? reply.cycles.filter((c): c is string => typeof c === "string")
        : [];
      const jobs: Job[] = Array.isArray(reply.jobs)
        ? (reply.jobs as unknown[]).flatMap((raw): Job[] => {
            if (typeof raw !== "object" || raw === null) return [];
            const j = raw as Record<string, unknown>;
            if (typeof j["jobID"] !== "string") return [];
            return [{
              jobID: j["jobID"],
              label: typeof j["label"] === "string" ? j["label"] : j["jobID"],
              /*
               * The same refusal the branches got, which this reader was written without.
               *
               * `?? "pending"` presented a run in which a job had failed as a run waiting to start.
               * The daemon's job records vary in the key — `execution-drawer.ts` reads `state` and
               * falls back to `status` — so both are read, and neither present means unstated.
               */
              state: typeof j["state"] === "string" ? j["state"]
                : typeof j["status"] === "string" ? j["status"]
                : "unstated",
            }];
          })
        : [];
      stage.append(element("p", "task-says", typeof reply.says === "string" ? reply.says : ""));

      /*
       * Cycles first, because a cycle is a defect in the program rather than a state of the run.
       *
       * The outline refuses to break one to make a tree, so without this the affected nodes simply
       * do not appear under anything and read as roots — which is the most misleading thing a
       * dependency view can show.
       */
      if (cycles.length > 0) {
        stage.append(chip(`${cycles.length} IN A CYCLE`, "bad"));
        stage.append(element("p", "task-why",
          t("projectData.dependOnEachOtherIn", { join: cycles.join(", ") }) +
          t("projectData.thanCuttingAnEdgeTo")));
      }

      if (branches.length === 0) {
        stage.append(emptyState(t("projectData.noNodesAreRecordedIn")));
      } else {
        const tree = element("div", "task-tree");
        rowsFor(branches, 0, tree);
        stage.append(tree);
      }

      const done = jobs.filter((j) => j.state === "succeeded" || j.state === "completed" || j.state === "done").length;
      const failed = jobs.filter((j) => j.state === "failed");
      if (jobs.length > 0) {
        stage.append(element("p", "task-heading",
          (jobs.length === 1 ? t("projectData.jobFinishedFailed", { length: jobs.length, done, length2: failed.length }) : t("projectData.jobsFinishedFailed", { length: jobs.length, done, length2: failed.length }))));
        // Said when it truncates, as the spatial panel does. A list that stops at forty without
        // saying so is a list somebody reads as complete.
        for (const job of jobs.slice(0, 40)) {
          const line = element("div", "task-job");
          line.append(element("span", "task-label", job.label));
          line.append(chip(job.state.toUpperCase(), TONE[job.state] ?? "plain"));
          /*
           * A failed job says so and nothing else, and that absence is stated.
           *
           * This branch used to read a `failure` field with a comment calling it "the one thing worth
           * reading in a job list". Nothing ever sent one: a work item carries an id, a node, a
           * status, a progress and a worker, and no reason anywhere. The branch was dead and the
           * comment was a claim about a capability that did not exist — which is worse than the gap,
           * because the next reader believes the reason would appear if there were one.
           */
          if (job.state === "failed") {
            line.append(element("p", "task-why",
              t("projectData.noReasonIsRecordedA") +
              t("projectData.wrongHereIsInThe")));
          }
          stage.append(line);
        }
        if (jobs.length > 40) {
          stage.append(element("p", "task-why", t("projectData.moreNotListed", { value: jobs.length - 40 })));
        }
      } else {
        /*
         * What is true of the jobs, without a claim about the tree.
         *
         * This said "which is why every node above is pending" beside a tree that could contain a
         * node marked done — the outline and the job list come from different fields and a job list
         * being empty says nothing about what the branches record.
         */
        const pending = countPending(branches);
        stage.append(element("p", "task-why",
          t("projectData.noJobsAreRecordedSo") +
          (pending === 0
            ? ""
            : (pending === 1 ? t("projectData.nodeIsStillPending", { pending }) : t("projectData.nodesAreStillPending", { pending })))));
      }
      subtitle = `${branches.length} root${branches.length === 1 ? "" : "s"}, ${jobs.length} job${jobs.length === 1 ? "" : "s"}`;
    })
    .catch(() => {
      stage.replaceChildren(errorState(t("projectData.theOutlineCouldNotBe"), t("projectData.getV1Tasks")));
      subtitle = "could not be read";
    });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const tasksPanel: PanelDefinition = {
  type: "tasks",
  get name() {
    return "Task outline";
  },
  minWidth: 280,
  minHeight: 220,
  expresses: [],
  mount(body, context) {
    const options = (context.params["tasks"] ?? {}) as TasksOptions;
    return mountTasks(body, options, context);
  },
};
