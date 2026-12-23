import { renderTokenUsage } from "./token-usage-view.js";
import type { EventEnvelope } from "@imbra/client-contracts";
import { dismissProjectQuestion, projectQuestion } from "./project-inline-dialog.js";
import { numberOrNull } from "./read-number.js";
import { largestOf } from "./extent.js";
import {
  chip,
  element,
  emptyState,
  formatNumber,
  formatSeconds,
  label,
  type PanelContext,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { count } from "./presentation.js";
import { layout as programLayout } from "./decomposition.js";
import { mountGantt, type GanttHandle } from "./gantt-view.js";
import type { ScheduledTask } from "./schedule.js";
import type { Modality } from "./modalities.js";
import {
  buildTimeline,
  costSplit,
  inputSummary,
  matchInputs,
  rollUp,
  spendByRun,
  tasksAsNodes,
  unattributedSeconds,
  type BudgetLine,
  type ProjectView,
  type TeamMember,
} from "./project-model.js";
import {
  BOX_KINDS,
  announceProjectChange,
  authoredBy,
  conversationScope,
  emptyProject,
  exportProject,
  importProject,
  indexKey,
  projectID,
  projectKey,
  readIndex,
  readProject,
  openKey,
  PROJECT_CHANGED,
  PROJECT_SAVED,
  announceProjectSaved,
  readStored,
  summarise,
  writeStored,
  type Authored,
  type BoxKind,
  type MockupBox,
  type Project,
  type ProjectSummary,
  type Task,
} from "./project-store.js";
import { advanceSubmission, correlate, newMarker } from "./project-draft.js";
import {
  appendRevision,
  burndownSeries,
  historyKey,
  newRevisionID,
  previousRevision,
  readPendingGaps,
  readProjectHistory,
  writePendingGaps,
  writeProjectHistory,
  type Revision,
  type RevisionActor,
} from "./project-history.js";
import { describeMockup, mountSketch } from "./mockup-view.js";

/**
 * The project: what is being asked for, who is on it, what it may spend, what is due, and what the
 * output should look like.
 *
 * Everything the run panels read comes after the fact. This is the panel that exists before there is
 * a run to read, and it is where a specification is written rather than typed into a one-line
 * objective field and hoped over.
 *
 * **The line this panel does not cross.** The platform owns the Problem, the budget and who may spend
 * it; a client cannot authorise itself. So the budget and the admitted Problem are read, the project
 * — spec, plan, team, timeline, sketches — is the client's and is written here, and the only thing
 * that crosses is a submission, which is user intent going out through the transport that carries it.
 */

type Tab = "overview" | "spec" | "data" | "plan" | "team" | "budget" | "timeline" | "sketch" | "submit" | "history";

const TABS: Tab[] = ["overview", "spec", "data", "plan", "team", "budget", "timeline", "sketch", "submit", "history"];

export interface ProjectPanelInput {
  view: ProjectView;
  /** Which daemon this is. Projects are scoped to it, like the transcript archive. */
  workspace: string;
  /** Who is writing, for the provenance stamp on a field. */
  principalID: string;
  /** What this machine says it can read, for the input table. */
  modalities: readonly Modality[];
  /** Read fresh each time: a correlation that only ever sees the events present at mount finds nothing. */
  eventsNow?: () => readonly EventEnvelope[];
  nowISO?: () => string;
  /** The admitted Problem's own acceptance keys, so the editor extends a vocabulary that exists. */
  acceptanceKeys?: readonly string[];
  /** Seconds the current Problem is budgeted, used when the project states no intent. */
  budgetedWallSeconds?: number | null;
  /** Send an objective to the platform. Resolves with what happened; the panel never assumes. */
  submit?: (objective: string, wallSeconds: number) => Promise<{ ok: boolean; why: string }>;
  /**
   * Hand a composed sentence to whatever carries a person's own words.
   *
   * True when it was put there. A draft already in the composer is kept rather than replaced, and the
   * panel must not then say the text is waiting in it.
   */
  request?: (text: string) => boolean;
  /**
   * Attach a project id to a conversation — `app.ts` writes it onto `Conversation.attachedProjectIds`,
   * the way it owns every other field of that record. A newly created or imported project calls this so
   * it is reachable from the conversation that made it, not just from this panel while it stays open.
   */
  attachProject?: (conversationId: string, projectId: string) => void;
}

/** How often to look for an answer while anything is outstanding. Stopped when nothing is. */
const WATCH_MS = 3_000;

export const projectPanel: PanelDefinition = {
  type: "project",
  get name() { return t("panel.project"); },
  minWidth: 280,
  minHeight: 180,
  expresses: ["call"],
  mount(body, context) {
    const input = readInput(context);
    const conversationId = readConversationId(context);
    const shell = element("div", "project-panel-shell workbench");
    const rail = element("div", "project-panel-rail");
    const sidebar = element("div", "project-sidebar");
    rail.append(sidebar);
    const main = element("div", "project-panel-main");
    const head = element("div", "wb-toolbar wb-project-head project-panel-head");
    const tabs = element("div", "wb-toolbar wb-tabs");
    const stage = element("div", "wb-stage wb-project");
    const notice = element("p", "wb-note wb-project-notice");
    notice.setAttribute("role", "status");
    const question = element("div", "wb-project-question-slot");
    main.append(head, question, tabs, stage, notice);
    shell.append(rail, main);
    body.append(shell);

    if (input === null) {
      stage.append(emptyState(t("project.thisWorkspaceHasNotPublished")));
      return { subtitle: () => "no workspace" };
    }
    // Conversation projects retain their original scope. The workspace also supports local drafts
    // before a conversation exists; merely opening the editor creates no project or conversation.
    const scope = conversationId === null ? input.workspace : conversationScope(input.workspace, conversationId);

    /*
     * The dock hands this panel a fixed pixel box, not a viewport a media query can read — and this
     * same `mount` runs both full-width in the Projects tab and as one of the dock's small tiles. Below
     * a sidebar-and-chat's honest minimum, both collapse: the same "widen to edit" posture this panel
     * already took as a whole, now applied to the rail instead of the whole layout.
     */
    const DENSITY_THRESHOLD = 560;
    let sizing: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      sizing = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? shell.clientWidth;
        if (width < DENSITY_THRESHOLD) shell.dataset["density"] = "compact";
        else delete shell.dataset["density"];
      });
      sizing.observe(shell);
    }

    const now = (): string => input.nowISO?.() ?? new Date().toISOString();
    const events = (): readonly EventEnvelope[] => input.eventsNow?.() ?? [];

    let index: ProjectSummary[] = readIndex(readStored(indexKey(scope)));
    let project: Project | null = null;
    let tab: Tab = readTab(context.params["tab"]);
    let undo: (() => void) | null = null;
    let watching: ReturnType<typeof setInterval> | null = null;
    /** The persisted revision log for whichever project is open — see `project-history.ts`. */
    let history: Revision[] = [];
    /** What Redo restores. In-memory only, cleared by any new recorded change — same as any editor. */
    let redoStash: Revision | null = null;
    let planView: "gantt" | "board" | "list" = "list";
    const openTaskEditors = new Set<string>();
    const planFilter = { query: "", state: "" };
    /*
     * Mounted once and redrawn, not rebuilt from scratch on every paint — same reasoning as
     * `panel-explorer.ts`'s own Gantt caller: a fresh `<svg>` on every save or `storage` event
     * flashed the whole chart and snapped a scrolled-over reader back to day one.
     */
    const ganttCache: GanttCache = { host: null, handle: null, team: [] };

    const say = (message: string): void => {
      notice.textContent = message;
    };

    /* ------------------------------------------------------------------------------ persistence */

    const saveIndex = (): boolean => {
      const saved = writeStored(indexKey(scope), JSON.stringify(index));
      if (!saved) say(t("project.thisBrowserRefusedToSave2"));
      return saved;
    };

    /** Which editor this is, so a write it announces is not read back into itself. */
    const editor = `editor-${Math.random().toString(36).slice(2)}`;

    /**
     * A project as it is stored now.
     *
     * This editor's copy was read when it opened, and every change was applied to that copy and written
     * back whole. So a second editor — the one beside the dock, or a second browser tab, which no
     * same-document event reaches — renamed the project, this one added a task, and the rename was
     * written over. Each change now starts from what is stored at the moment it is made.
     */
    const stored = (id: string): Project | null => {
      try {
        return readProject(JSON.parse(readStored(projectKey(scope, id)) ?? "null"));
      } catch {
        return null;
      }
    };
    const current = (): Project | null => (project === null ? null : stored(project.projectID) ?? project);

    const save = (): boolean => {
      if (project === null) return false;
      const stored = writeStored(projectKey(scope, project.projectID), JSON.stringify(project));
      /*
       * Merged into the list as stored now, not into this editor's copy of it.
       *
       * Writing this editor's `index` back replaced the whole list with one read at mount, so a
       * project another editor had created since was dropped from every list — its record still in
       * storage, reachable from nowhere.
       */
      const current = readIndex(readStored(indexKey(scope)));
      const summary = summarise(project);
      const at = current.findIndex((item) => item.projectID === summary.projectID);
      index = at >= 0 ? current.map((item, n) => (n === at ? summary : item)) : [...current, summary];
      const indexed = saveIndex();
      announceProjectSaved(project.projectID, editor);
      if (!stored) say(t("project.thisBrowserRefusedToSave"));
      return stored && indexed;
    };

    /**
     * Save, and record why — the one path every history-worthy change goes through, whether typed by a
     * person, applied from the chat, or an undo/redo/restore itself (so reverting is itself reversible).
     * Not every change needs this: `changeQuietly` (the sketch canvas, mid-drag) still calls `save()`
     * directly, the same posture as today — a history entry per pixel dragged would be noise, not safety.
     */
    const commit = (next: Project, actor: RevisionActor, summary: string): void => {
      project = next;
      save();
      history = appendRevision(history, next, actor, summary, now());
      writeProjectHistory(scope, next.projectID, history);
      redoStash = null;
    };

    const open = (id: string): void => {
      const raw = readStored(projectKey(scope, id));
      /*
       * Parsed here rather than in a helper that looked like it validated and did not.
       * Storage is untrusted: a malformed string is a project that does not open, not an exception
       * that takes the panel down.
       */
      let parsed: unknown = null;
      try {
        parsed = raw === null ? null : JSON.parse(raw);
      } catch {
        parsed = null;
      }
      project = readProject(parsed);
      history = project === null ? [] : readProjectHistory(scope, project.projectID);
      redoStash = null;
      if (raw !== null && project === null) say(t("project.thatProjectCouldNotBe"));
      context.setParams({ ...context.params, projectID: project?.projectID ?? "" });
      /*
       * Announce only a change, because this panel also listens for one.
       *
       * Re-announcing the project already open sent `onChanged` straight back into `open`, which
       * announced again — a synchronous cycle that stopped only by exhausting the stack, twenty
       * `Maximum call stack size exceeded` in the console on every visit to the workspace. The event
       * means "which project is open changed"; saying it when nothing changed is both untrue and a
       * loop.
       */
      const nowOpen = project?.projectID ?? "";
      const wasOpen = readStored(openKey(scope)) ?? "";
      // The chat reads this to know which plan a typed line addresses, and is told so its banner
      // does not go on naming a project nobody is looking at.
      writeStored(openKey(scope), nowOpen);
      if (nowOpen !== wasOpen) announceProjectChange(project?.projectID ?? null);
      paint();
    };

    /* --------------------------------------------------------------------------------- watching */

    /**
     * Look for answers only while something is waiting.
     *
     * A timer that runs whether or not anything is outstanding is a timer that costs a wake-up every
     * three seconds for the life of the window, to discover nothing.
     *
     * Chat-driven drafts and tool calls are no longer this panel's own concern — the real chat composer
     * sends them (see `conversation-project.ts`, wired from `app.ts`'s existing send/poll cycle), and
     * this panel picks up the result the same way it picks up any other editor's write: `PROJECT_SAVED`/
     * `storage`, below. What this still watches for is a dispatched submission's own status, which is
     * unrelated to the chat and has no other poller.
     */
    const outstanding = (): boolean =>
      project !== null && project.submissions.some((s) => s.problemID === null || s.runID === null);

    const pump = (): void => {
      if (project === null) return;
      const answers = correlate(events());
      const submissions = project.submissions.map((s) => advanceSubmission(s, answers));
      if (JSON.stringify(submissions) === JSON.stringify(project.submissions)) return;
      project = { ...project, submissions };
      save();
      paint();
    };

    const rewatch = (): void => {
      if (outstanding() && watching === null) watching = setInterval(pump, WATCH_MS);
      else if (!outstanding() && watching !== null) {
        clearInterval(watching);
        watching = null;
      }
    };

    /* ------------------------------------------------------------------------------------ chrome */

    const projectActions = new Map<string, HTMLButtonElement>();
    const button = (text: string, run: () => void): HTMLButtonElement => {
      const node = element("button", "wb-bar-button", text);
      (node as HTMLButtonElement).type = "button";
      node.addEventListener("click", run);
      projectActions.set(text, node);
      return node;
    };

    /** Shared by the header's New button and the sidebar's own — same dialog, same outcome. */
    const openNewProjectDialog = (anchor: HTMLElement | null): void => {
      projectQuestion(question, {
        title: "New local project", label: "Project name", confirm: "Create project",
        explanation: "Create a draft in this workspace on this device. No work is dispatched.",
        accept(name) {
          project = emptyProject(name, now());
          history = [];
          redoStash = null;
          const saved = save();
          if (conversationId !== null) input.attachProject?.(conversationId, project.projectID);
          context.setParams({ ...context.params, projectID: project.projectID });
          paint();
          if (saved) say(t("project.createdAsALocalDraft", { name: project.name }));
          return null;
        },
      }, anchor);
    };

    const historyUndo = (): void => {
      const held = current();
      const target = previousRevision(history);
      if (held === null || target === null) return;
      redoStash = history[history.length - 1] ?? null;
      project = target.project;
      save();
      history = appendRevision(history, target.project, { kind: "undo", of: target.revisionID }, t("project.undo"), now());
      writeProjectHistory(scope, target.project.projectID, history);
      paint();
    };

    const historyRedo = (): void => {
      if (redoStash === null) return;
      const target = redoStash;
      redoStash = null;
      project = target.project;
      save();
      history = appendRevision(history, target.project, { kind: "redo", of: target.revisionID }, t("project.redo"), now());
      writeProjectHistory(scope, target.project.projectID, history);
      paint();
    };

    const undoButton = button("↶ " + t("project.undo"), historyUndo);
    const redoButton = button("↷ " + t("project.redo"), historyRedo);
    head.append(
      button(t("project.new"), () => openNewProjectDialog(projectActions.get("new") ?? null)),
      undoButton,
      redoButton,
      button(t("project.rename"), () => {
        if (project === null) return;
        const id = project.projectID;
        projectQuestion(question, {
          title: "Rename local project", label: "Project name", initial: project.name,
          confirm: "Save name", explanation: "Change this local draft's name. Its contents are kept.",
          accept(name) {
            if (project?.projectID !== id) return "The selected project changed. Cancel and reopen Rename for the project you want.";
            const held = current() ?? project;
            commit({ ...held, name }, { kind: "person", id: input.principalID }, t("project.renamedTo", { name }));
            paint();
            say(t("project.saved", { name }));
            return null;
          },
        }, projectActions.get("rename") ?? null);
      }),
      /*
       * Archived rather than deleted.
       *
       * A plan is the sort of thing somebody wants back a month later and a browser has no
       * wastebasket, so the row leaves the list and the record stays. Going through `commit` means
       * archiving is also in the revision log — reachable from the sidebar's Archived list *or* Undo,
       * not only the one transient `undo` closure this action used to be the sole owner of.
       */
      button(t("project.archive"), () => {
        if (project === null) return;
        const held = current() ?? project;
        commit({ ...held, archivedAt: now() }, { kind: "person", id: input.principalID }, t("project.archived", { name: held.name }));
        say(t("project.archived", { name: held.name }));
        project = null;
        context.setParams({ ...context.params, projectID: "" });
        paint();
      }),
      button(t("project.export"), () => {
        if (project === null) return;
        // Only said when it happened: with a draft in the composer, the draft is kept and nothing was put there.
        if (input.request?.(exportProject(project)) === true) say(t("project.theProjectSJsonIs"));
        else say(t("project.nothingWasPutInThe"));
      }),
      button(t("project.import"), () => {
        projectQuestion(question, {
          title: "Import local project", label: "Project JSON", multiline: true, confirm: "Import project",
          explanation: "Paste an exported project. Existing projects are kept; this does not dispatch work.",
          accept(raw) {
            const held = importProject(raw, new Set(readIndex(readStored(indexKey(scope))).map((item) => item.projectID)));
            if (held === null) return "That is not a project this workspace can read. Nothing was changed.";
            project = held.project;
            const saved = save();
            if (conversationId !== null) input.attachProject?.(conversationId, project.projectID);
            context.setParams({ ...context.params, projectID: project.projectID });
            paint();
            if (saved) say(held.renamedFrom === null ? t("project.imported", { name: project.name }) :
              t("project.importedUnderANewId", { name: project.name, renamedFrom: held.renamedFrom }));
            return null;
          },
        }, projectActions.get("import") ?? null);
      }),
    );

    const unavailable = element("p", "wb-note");
    unavailable.id = `${context.instanceID}-project-actions`;
    head.after(unavailable);
    const tabButtons = new Map<Tab, HTMLElement>();
    for (const name of TABS) {
      const node = element("button", "wb-tab", name);
      (node as HTMLButtonElement).type = "button";
      node.setAttribute("role", "tab");
      node.addEventListener("click", () => {
        tab = name;
        context.setParams({ ...context.params, tab: name });
        paint();
      });
      tabButtons.set(name, node);
      tabs.append(node);
    }

    /* ------------------------------------------------------------------------------------ render */

    /** The rail's project switcher — a list of rows, not the old cramped `<select>`. */
    const paintSidebar = (): void => {
      sidebar.replaceChildren();
      const addNew = element("button", "project-sidebar-new", `+ ${t("project.newProject")}`);
      (addNew as HTMLButtonElement).type = "button";
      addNew.addEventListener("click", () => openNewProjectDialog(addNew));
      sidebar.append(addNew);
      const git = element("button", "project-sidebar-new", t("teamrun.projects"));
      (git as HTMLButtonElement).type = "button";
      git.addEventListener("click", () => git.dispatchEvent(new CustomEvent("imbra:code-projects", { bubbles: true })));
      sidebar.append(git);

      const live = index.filter((item) => item.archivedAt === null);
      const list = element("div", "project-sidebar-list");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", t("project.whichProject"));
      for (const item of live) {
        const active = item.projectID === project?.projectID;
        const row = element("button", `project-sidebar-row${active ? " is-active" : ""}`);
        (row as HTMLButtonElement).type = "button";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(active));
        row.append(element("span", "project-sidebar-row-name", item.name));
        const held = active ? project : stored(item.projectID);
        if (held !== null) {
          const rolled = rollUp(held.tasks);
          row.append(
            element("span", "project-sidebar-row-status", t("project.tasksDoneCount", { total: rolled.total, done: rolled.byState.done })),
          );
        }
        row.addEventListener("click", () => open(item.projectID));
        list.append(row);
      }
      sidebar.append(list);
      if (live.length === 0) sidebar.append(element("p", "wb-note wb-dim", t("project.noProjectsYetPressNew")));

      const archived = index.filter((item) => item.archivedAt !== null);
      if (archived.length > 0) {
        const disclosure = document.createElement("details");
        disclosure.className = "project-sidebar-archived";
        const archivedSummary = document.createElement("summary");
        archivedSummary.textContent = `${t("project.archive")} (${archived.length})`;
        disclosure.append(archivedSummary);
        for (const item of archived) {
          const row = element("div", "project-sidebar-row");
          row.append(element("span", "project-sidebar-row-name", item.name));
          const restore = element("button", "wb-link", t("project.restore"));
          (restore as HTMLButtonElement).type = "button";
          restore.addEventListener("click", () => {
            const held = stored(item.projectID);
            if (held === null) return;
            commit(
              { ...held, archivedAt: null },
              { kind: "person", id: input.principalID },
              t("project.restoredFromArchive", { name: held.name }),
            );
            open(item.projectID);
          });
          row.append(restore);
          disclosure.append(row);
        }
        sidebar.append(disclosure);
      }
    };

    const paint = (): void => {
      const live = index.filter((item) => item.archivedAt === null);
      paintSidebar();
      undoButton.disabled = project === null || previousRevision(history) === null;
      redoButton.disabled = project === null || redoStash === null;

      for (const [name, node] of tabButtons) node.setAttribute("aria-selected", String(name === tab));
      for (const detail of stage.querySelectorAll<HTMLDetailsElement>("[data-task-editor]")) {
        const key = detail.dataset["taskEditor"]!;
        if (detail.open) openTaskEditors.add(key); else openTaskEditors.delete(key);
      }
      stage.replaceChildren();
      unavailable.textContent = project === null ? t("project.chooseOrCreateAProject") :
        input.request === undefined ? t("project.exportIsUnavailableBecauseThis") : "";
      for (const action of ["rename", "archive", "export"]) {
        const control = projectActions.get(action)!;
        control.disabled = project === null || (action === "export" && input.request === undefined);
        if (control.disabled) {
          control.setAttribute("aria-describedby", unavailable.id);
          control.title = unavailable.textContent;
        } else { control.removeAttribute("aria-describedby"); control.title = ""; }
      }

      if (project === null) {
        stage.append(
          emptyState(
            live.length === 0
              ? t("project.noProjectsYetPressNew")
              : t("project.chooseAProjectOrPress"),
          ),
        );
        if (undo !== null) {
          const back = element("button", "wb-link", t("project.undo"));
          (back as HTMLButtonElement).type = "button";
          back.addEventListener("click", () => {
            const run = undo;
            undo = null;
            run?.();
          });
          stage.append(back);
        }
        rewatch();
        return;
      }

      switch (tab) {
        case "overview":
          renderOverview(stage, project, input.view, history, {
            gaps: readPendingGaps(scope, project.projectID),
            dismissGaps: () => {
              writePendingGaps(scope, project!.projectID, []);
              paint();
            },
            proposePlan: (text) => input.request?.(text),
          });
          break;
        case "spec":
          renderSpec(stage, project, hooks);
          break;
        case "data":
          renderData(stage, project, input.modalities, hooks);
          break;
        case "plan":
          renderPlan(stage, project, input.view, hooks, planView, (next) => {
            planView = next;
            paint();
          }, ganttCache, planFilter);
          break;
        case "team":
          renderTeam(stage, input.view);
          break;
        case "budget":
          renderBudget(stage, project, input.view, context, events(), hooks);
          break;
        case "timeline":
          renderTimeline(stage, project, now(), hooks);
          break;
        case "sketch":
          renderSketch(stage, project, hooks);
          break;
        case "submit":
          renderSubmit(stage, project, input, hooks);
          break;
        case "history":
          renderHistory(stage, history, (revision) => {
            commit(revision.project, { kind: "restore", of: revision.revisionID }, t("project.restoredFrom", { at: revision.at }));
            paint();
          });
          break;
      }
      for (const detail of stage.querySelectorAll<HTMLDetailsElement>("[data-task-editor]")) detail.open = openTaskEditors.has(detail.dataset["taskEditor"]!);
      rewatch();
    };

    /** What the sections are allowed to do. Kept in one bag so no section reaches past it. */
    const hooks: Hooks = {
      now,
      principalID: input.principalID,
      acceptanceKeys: input.acceptanceKeys ?? [],
      change: (next, description) => {
        const held = current();
        if (held === null) return;
        const computed = next(held);
        if (description === undefined) {
          project = computed;
          save();
        } else {
          commit(computed, { kind: "person", id: input.principalID }, description);
        }
        paint();
      },
      changeQuietly: (next) => {
        const held = current();
        if (held === null) return;
        project = next(held);
        save();
      },
      remember: (run) => {
        undo = run;
      },
      undoable: () => undo !== null,
      runUndo: () => {
        const run = undo;
        undo = null;
        run?.();
      },
      say,
      ask: (title, initial = "") => new Promise((resolve) => {
        const id = project?.projectID;
        projectQuestion(question, {
          title, label: "Region label", initial, confirm: "Save label",
          explanation: "Label a region in this local project's sketch.",
          accept(value) {
            if (project?.projectID !== id) return "The selected project changed. Cancel and reopen this action.";
            resolve(value); return null;
          },
          cancel() { resolve(null); },
        }, document.activeElement as HTMLElement | null);
      }),
      /*
       * The real chat is the one place drafting happens: asking from a field puts the same wording the
       * old per-field dialog used to compose into the actual composer, focused and ready to send. What
       * happens on send — the tool schema, the model's reply, applying a validated call — is
       * `conversation-project.ts`'s job, wired from `app.ts`; this panel only ever sees the result,
       * through the same `PROJECT_SAVED`/`storage` sync every other editor of this record uses.
       */
      askDraft: (field, wanted) => {
        input.request?.(wanted);
      },
      project: () => project,
    };

    /*
     * Open what was remembered; failing that, open the only one there is.
     *
     * A panel whose stored project no longer exists shows the chooser rather than an error — a deleted
     * project is a reason to pick another, not a broken pane. And a chooser over a portfolio of one is
     * a click that asks somebody to confirm the only answer.
     */
    /*
     * Follow what the chat does to the same record.
     *
     * Both edit one project and each has to see the other's work, or a task added by typing sits in
     * storage while the panel shows the plan without it — two views of one thing disagreeing, which is
     * the failure the whole selection bus exists to avoid one panel away from here.
     */
    /*
     * Follow whichever project the workspace has open.
     *
     * The first version ignored a change naming a *different* project, meaning to avoid clobbering
     * what the reader was looking at. Found by using it: starting a second plan from the chat moved
     * the banner and left the panel showing the first one, so somebody typed "task: …" and watched
     * nothing happen — the edit had landed in a project that was not on screen.
     *
     * `openKey` is the one answer to "which project does a typed line address", so the panel follows
     * it rather than second-guessing.
     */
    const onChanged = (event: Event): void => {
      const changed = (event as CustomEvent<{ projectID: string | null }>).detail?.projectID ?? null;
      index = readIndex(readStored(indexKey(scope)));
      const shouldShow = readStored(openKey(scope)) ?? changed;
      if (shouldShow === null || shouldShow === "") return;
      open(shouldShow);
    };
    if (typeof window !== "undefined") window.addEventListener(PROJECT_CHANGED, onChanged);

    const onSaved = (event: Event): void => {
      const detail = (event as CustomEvent<{ projectID: string | null; from: string }>).detail;
      if (detail === undefined || detail.from === editor) return;
      index = readIndex(readStored(indexKey(scope)));
      // The same record open here: re-read it before this editor's next change can be made to an
      // older copy and written back over the other editor's.
      if (project !== null && project.projectID === detail.projectID) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(readStored(projectKey(scope, project.projectID)) ?? "null");
        } catch {
          parsed = null;
        }
        const fresh = readProject(parsed);
        if (fresh !== null) project = fresh;
      }
      paint();
    };
    if (typeof window !== "undefined") window.addEventListener(PROJECT_SAVED, onSaved);
    /*
     * And another tab's saves, which no same-document event reaches: `storage` fires in every other
     * tab of this origin when one writes. Changes already start from the stored record; this keeps
     * what is on screen from lagging behind it until the next edit.
     */
    const onStorage = (event: StorageEvent): void => {
      const touched = event.key === indexKey(scope) ||
        (project !== null && event.key === projectKey(scope, project.projectID));
      if (!touched) return;
      index = readIndex(readStored(indexKey(scope)));
      if (project !== null) project = stored(project.projectID) ?? project;
      paint();
    };
    if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

    const wanted =
      typeof context.params["projectID"] === "string" && context.params["projectID"] !== ""
        ? context.params["projectID"]
        // What the chat opened, when this panel has no preference of its own.
        : (readStored(openKey(scope)) ?? "");
    const live = index.filter((item) => item.archivedAt === null);
    if (wanted !== "" && index.some((item) => item.projectID === wanted)) open(wanted);
    else if (wanted === "" && live.length === 1) open(live[0]!.projectID);
    else paint();
    pump();

    return {
      subtitle: () => {
        if (project === null) return count(index.filter((i) => i.archivedAt === null).length, "project");
        const waiting = project.drafts.filter((d) => d.state === "asking" || d.state === "running").length;
        const rolled = rollUp(project.tasks);
        return (
          `${project.name} · ${count(rolled.total, "task")}, ${rolled.byState.done} done · ` +
          `${count(project.milestones.length, "milestone")}${waiting > 0 ? ` · ${waiting} drafting` : ""}`
        );
      },
      compact: () => (project === null ? "No project open" : `${project.name} — widen to edit`),
      destroy: () => {
        dismissProjectQuestion(question);
        if (watching !== null) clearInterval(watching);
        if (typeof window !== "undefined") window.removeEventListener(PROJECT_CHANGED, onChanged);
        if (typeof window !== "undefined") window.removeEventListener(PROJECT_SAVED, onSaved);
        if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
        sizing?.disconnect();
      },
    };
  },
};

/* ------------------------------------------------------------------------------------- the parts */

interface Hooks {
  now(): string;
  principalID: string;
  acceptanceKeys: readonly string[];
  /**
   * Change the project, always from what it is now.
   *
   * An updater rather than a value, because a handler closes over the project as it was when the
   * handler was built. Two changes without a repaint between them — a draft landing while somebody is
   * typing, a second row added before the first has painted — would otherwise have the later one
   * write a snapshot taken before the earlier one, and silently lose it.
   *
   * `description`, when given, is also the change's entry in the revision log (undo/redo/History) —
   * the same words a status line would say, once, not two different strings for two audiences. Omit it
   * for a change too frequent to be worth a log entry; `changeQuietly` below is the more common reason
   * to omit one.
   */
  change(next: (current: Project) => Project, description?: string): void;
  /**
   * Save without repainting.
   *
   * For a surface that owns its own state and redraws itself — the sketch canvas. Repainting there
   * detaches the very canvas the pointer is on: the first box committed, the tab rebuilt, and the
   * second drag went to an element no longer in the document. A canvas that cannot survive its own
   * edit is a canvas nobody can draw two boxes on.
   */
  changeQuietly(next: (current: Project) => Project): void;
  remember(run: () => void): void;
  undoable(): boolean;
  runUndo(): void;
  say(message: string): void;
  ask(question: string, initial?: string): Promise<string | null>;
  askDraft(field: string, wanted: string): void;
  project(): Project | null;
}

const readTab = (raw: unknown): Tab =>
  typeof raw === "string" && (TABS as string[]).includes(raw) ? (raw as Tab) : "overview";

function readInput(context: PanelContext): ProjectPanelInput | null {
  const raw = context.params["project"];
  if (typeof raw !== "object" || raw === null) return null;
  const input = raw as Partial<ProjectPanelInput>;
  return input.view && typeof input.workspace === "string" ? (input as ProjectPanelInput) : null;
}

/**
 * Which conversation this tile is showing — a per-instance parameter like `tab`/`projectID` below, not
 * part of `ProjectPanelInput`: `sharedParams.project` (see `workbench-view.ts`) is one workspace-wide
 * baseline shared by every project tile, and the conversation is what tells two tiles of the same type
 * apart.
 */
function readConversationId(context: PanelContext): string | null {
  const raw = context.params["conversationId"];
  return typeof raw === "string" && raw !== "" ? raw : null;
}

/** A `wb-field-block` that opens as a disclosure, `name` in the `<summary>` in place of a plain label. */
function collapsedSection(name: string): HTMLDetailsElement {
  const section = element("details", "wb-field-block");
  const summary = element("summary");
  summary.append(label(name));
  section.append(summary);
  return section;
}

/**
 * A field, its provenance, and a way to ask a model for one.
 *
 * The provenance line is not decoration. A specification half-written by a model and presented as the
 * author's own is the same failure the knowledge panel exists to expose, and the only defence is a
 * mark on the field that says who wrote what is in it.
 */
/**
 * `collapsed`: the field opens as a disclosure, its name in the `<summary>` instead of a plain label.
 *
 * A new, empty project put five of these on screen at once, each already fully open — an empty
 * textarea, an empty criteria table with its own explanatory prose, an empty settings table with
 * another — because nothing here ever asked whether a field with nothing in it needed the room. Only
 * `objective` opens by default: it is the one thing a project cannot skip.
 */
function authoredField(
  name: string,
  field: string,
  held: Authored,
  hooks: Hooks,
  wanted: string,
  onChange: (next: Authored) => void,
  rows = 3,
  collapsed = false,
): HTMLElement {
  const box: HTMLElement = collapsed ? element("details", "wb-field-block") : element("div", "wb-field-block");
  const top = element("div", "wb-field-top");
  if (collapsed) {
    const summary = element("summary");
    summary.append(label(name));
    box.append(summary);
  } else {
    top.append(label(name));
  }
  const askFor = element("button", "wb-link", t("project.askForADraft"));
  (askFor as HTMLButtonElement).type = "button";
  askFor.addEventListener("click", () => hooks.askDraft(field, wanted));
  top.append(askFor);
  box.append(top);

  const area = document.createElement("textarea");
  area.className = "wb-textarea";
  area.rows = rows;
  area.value = held.text;
  area.setAttribute("aria-label", name);
  area.addEventListener("change", () => {
    onChange(authoredBy(area.value, { kind: "person", id: hooks.principalID }, hooks.now()));
  });
  box.append(area);

  const by = element("span", "wb-provenance");
  if (held.by === null) {
    // Not "written by you": nobody recorded it, and saying otherwise would be the invention this
    // whole field exists to prevent.
    by.append(label("no author recorded"));
  } else if (held.by.kind === "model") {
    by.append(chip("MODEL WROTE THIS", "warn"), label(`${held.by.name} · ${held.at ?? ""}`));
  } else {
    by.append(label(`written by ${held.by.id}${held.at ? ` · ${held.at}` : ""}`));
  }
  box.append(by);
  return box;
}


/* --------------------------------------------------------------------------------- the overview */

interface OverviewActions {
  gaps: readonly string[];
  dismissGaps(): void;
  proposePlan(text: string): void;
}

/**
 * The dashboard: everything else in this panel, glanceable in one screen instead of assembled by
 * clicking through every tab — literally the doc's own §16 Acceptance list, laid out rather than
 * described. Every number here is read from a computation another tab already trusts; nothing new is
 * measured just for this screen, except the burndown, which costs nothing new either — see §1 of the
 * plan this shipped from: it replays the revision log already kept for undo.
 */
function renderOverview(
  stage: HTMLElement,
  project: Project,
  view: ProjectView,
  history: readonly Revision[],
  actions: OverviewActions,
): void {
  if (actions.gaps.length > 0) {
    const box = element("div", "project-overview-gaps");
    box.append(element("p", "", t("project.thisPlanAssumed")));
    const list = document.createElement("ul");
    for (const gap of actions.gaps) list.append(element("li", "", gap));
    box.append(list);
    const dismiss = element("button", "wb-link", t("project.dismiss"));
    (dismiss as HTMLButtonElement).type = "button";
    dismiss.addEventListener("click", actions.dismissGaps);
    box.append(dismiss);
    stage.append(box);
  }

  const rolled = rollUp(project.tasks);
  if (project.tasks.length === 0) {
    const propose = element("div", "project-overview-propose");
    propose.append(element("p", "", t("project.noPlanYetAskAModel")));
    const go = element("button", "wb-button", t("project.proposeAPlan"));
    (go as HTMLButtonElement).type = "button";
    go.addEventListener("click", () => actions.proposePlan(t("project.proposeAPlanForThis")));
    propose.append(go);
    stage.append(propose);
  }

  const grid = element("div", "project-overview-grid");
  const card = (heading: string, value: string, note = ""): HTMLElement => {
    const box = element("div", "project-overview-card");
    box.append(element("p", "project-overview-card-label", heading));
    box.append(element("p", "project-overview-card-value", value));
    if (note !== "") box.append(element("p", "project-overview-card-note", note));
    return box;
  };

  const tokensAllowed = view.budget.find((b) => b.key === "tokens")?.limit ?? null;
  grid.append(
    card(
      t("project.tokenBudget"),
      project.intent.tokens === null ? "—" : formatNumber(project.intent.tokens),
      tokensAllowed === null ? "" : t("project.ofAllowed", { value: formatNumber(tokensAllowed) }),
    ),
  );

  const wallAllowed = view.budget.find((b) => b.key === "wall_seconds")?.limit ?? null;
  grid.append(
    card(
      t("project.time"),
      project.intent.wallSeconds === null ? "—" : formatSeconds(project.intent.wallSeconds),
      wallAllowed === null ? "" : t("project.ofAllowed", { value: formatSeconds(wallAllowed) }),
    ),
  );

  const people = view.team.filter((m) => m.kind === "person").length;
  const agents = view.team.filter((m) => m.kind === "agent").length;
  const models = view.team.filter((m) => m.kind === "model").length;
  grid.append(
    card(t("project.team"), count(view.team.length, t("project.member"), t("project.members")),
      `${count(people, t("project.person"), t("project.people"))} · ${count(agents, t("project.agent"), t("project.agents"))} · ${count(models, t("project.model"), t("project.models"))}`),
  );

  const split = costSplit(view.team);
  grid.append(
    card(t("project.modelMix"), split.local + split.remote + split.unknown === 0 ? "—" : `${split.local} / ${split.remote}`,
      t("project.localRemote")),
  );

  const timeline = buildTimeline(project.milestones, project.tasks, project.createdAt || new Date().toISOString());
  const overdue = timeline.dated.filter((row) => row.overdueDays !== null).length;
  grid.append(
    card(
      t("project.checkpoints"),
      project.milestones.length === 0 ? "—" : count(project.milestones.length, t("project.milestone"), t("project.milestones")),
      project.milestones.length === 0
        ? ""
        : overdue > 0
          ? t("project.overdueCount", { overdue })
          : t("project.onTrack"),
    ),
  );

  grid.append(
    card(t("project.plan"), project.tasks.length === 0 ? "—" : `${rolled.byState.done}/${rolled.total}`, t("project.tasksDone")),
  );

  stage.append(grid);

  const rows = programLayout(tasksAsNodes(project.tasks));
  if (rows.length > 0) {
    // `element(..., t(...))` rather than `label(t(...))`: `label()` looks its argument up as a literal
    // English phrase in its own catalogue (see `i18n.ts`'s `labelled`), and a string already translated
    // by `t()` is not that — it would be looked up a second time, by the wrong system.
    stage.append(element("span", "wb-label", t("project.taskSequence")));
    const chain = element("p", "project-overview-card-note");
    const names = rows.slice(0, 6).map((row) => project.tasks.find((task) => task.taskID === row.node.node_id)?.title ?? row.node.node_id);
    const shown = names.join(" → ");
    const remaining = rows.length - 6;
    chain.textContent = remaining > 0 ? `${shown} → ${t("project.moreInChain", { count: remaining })}` : shown;
    stage.append(chain);
  }

  const mockup = project.mockups[0];
  if (mockup && mockup.boxes.length > 0) {
    stage.append(element("span", "wb-label", t("project.storyboard")));
    stage.append(element("p", "project-overview-card-note", describeMockup(mockup.boxes)));
  }

  const series = burndownSeries(history);
  if (series.length >= 2) {
    stage.append(element("span", "wb-label", t("project.burndown")));
    stage.append(burndownSvg(series));
  }
}

/** A small hand-rolled line chart — this app draws nothing with a charting library. */
function burndownSvg(series: readonly { at: string; total: number; remaining: number }[]): SVGSVGElement {
  const width = 600;
  const height = 90;
  const maxTotal = Math.max(1, largestOf(series.map((point) => point.total)) ?? 1);
  const x = (index: number): number => (index / Math.max(1, series.length - 1)) * width;
  const y = (remaining: number): number => height - (remaining / maxTotal) * height;
  const line = series.map((point, index) => `${index === 0 ? "M" : "L"} ${x(index)} ${y(point.remaining)}`).join(" ");
  const area = `${line} L ${width} ${height} L 0 ${height} Z`;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "project-overview-burndown");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", t("project.burndown"));
  const axis = document.createElementNS("http://www.w3.org/2000/svg", "line");
  axis.setAttribute("x1", "0");
  axis.setAttribute("x2", String(width));
  axis.setAttribute("y1", String(height - 0.5));
  axis.setAttribute("y2", String(height - 0.5));
  axis.setAttribute("class", "project-overview-burndown-axis");
  const fill = document.createElementNS("http://www.w3.org/2000/svg", "path");
  fill.setAttribute("d", area);
  fill.setAttribute("class", "project-overview-burndown-fill");
  const stroke = document.createElementNS("http://www.w3.org/2000/svg", "path");
  stroke.setAttribute("d", line);
  stroke.setAttribute("class", "project-overview-burndown-line");
  svg.append(axis, fill, stroke);
  return svg;
}

/* --------------------------------------------------------------------------------------- the spec */

function renderSpec(stage: HTMLElement, project: Project, hooks: Hooks): void {
  const spec = project.spec;
  stage.append(
    authoredField(
      t("project.objective"),
      "objective",
      spec.objective,
      hooks,
      "Write a one-paragraph objective for this piece of work.",
      (next) => hooks.change((held) => ({ ...held, spec: { ...spec, objective: next } }), t("project.wroteTheObjective")),
    ),
  );
  stage.append(
    authoredField(
      t("project.outputSchema2"),
      "outputSchema",
      spec.outputSchema,
      hooks,
      "Suggest an output schema URI for this objective.",
      (next) => hooks.change((held) => ({ ...held, spec: { ...spec, outputSchema: next } }), t("project.wroteTheOutputSchema")),
      1,
      true,
    ),
  );
  stage.append(
    infoNote(t("project.nothingThisDaemonPublishesLists") + t("project.notCheckedUntilSubmission")),
  );

  /* --------- criteria: prose, and it stays here --------- */
  const criteriaSection = collapsedSection("acceptance criteria");
  criteriaSection.append(
    infoNote(t("project.proseForThePeopleReading") + t("project.typedSettingsBelowAndNo")),
  );
  const criteria = element("div", "wb-rows-plain");
  for (const criterion of project.spec.criteria) {
    const row = element("div", "wb-tr");
    row.append(element("span", "wb-td", criterion.text.text));
    row.append(
      criterion.measurable ? chip("MEASURABLE", "good") : chip("NOT MEASURABLE", "warn"),
    );
    if (criterion.text.by?.kind === "model") row.append(chip("MODEL WROTE THIS", "warn"));
    const flip = element("button", "wb-link", t("project.flip"));
    (flip as HTMLButtonElement).type = "button";
    flip.addEventListener("click", () =>
      hooks.change(
        (held) => ({
          ...held,
          spec: {
            ...spec,
            criteria: spec.criteria.map((c) =>
              c.id === criterion.id ? { ...c, measurable: !c.measurable } : c,
            ),
          },
        }),
        t("project.flippedMeasurability"),
      ),
    );
    const remove = element("button", "wb-link", t("project.remove"));
    (remove as HTMLButtonElement).type = "button";
    remove.addEventListener("click", () => {
      const at = spec.criteria.findIndex((c) => c.id === criterion.id);
      // Undo puts this criterion back, into the project as it is by then — not a copy of the whole
      // project from before, which would also undo everything edited since, here or elsewhere.
      hooks.remember(() => hooks.change((now) => ({
        ...now,
        spec: { ...now.spec, criteria: restored(now.spec.criteria, at, criterion, (c) => c.id) },
      })));
      hooks.change(
        (held) => ({
          ...held,
          spec: { ...held.spec, criteria: held.spec.criteria.filter((c) => c.id !== criterion.id) },
        }),
        t("project.criterionRemoved"),
      );
      hooks.say("Criterion removed.");
    });
    row.append(flip, remove);
    criteria.append(row);
  }
  if (project.spec.criteria.length === 0) {
    criteria.append(emptyState(t("project.noCriteriaYetTheseAre")));
  }
  criteriaSection.append(criteria);
  criteriaSection.append(
    adder(t("project.addACriterion"), (text) =>
      hooks.change(
        (held) => ({
          ...held,
          spec: {
            ...spec,
            criteria: [
              ...spec.criteria,
              {
                id: projectID("criterion"),
                text: authoredBy(text, { kind: "person", id: hooks.principalID }, hooks.now()),
                measurable: false,
              },
            ],
          },
        }),
        t("project.addedACriterion"),
      ),
    ),
  );
  stage.append(criteriaSection);

  /* --------- acceptance pairs: these travel --------- */
  const settingsSection = collapsedSection("acceptance settings — these travel");
  const seeds = [...new Set([...hooks.acceptanceKeys, "requires_evidence", "confidence_target"])];
  settingsSection.append(
    infoNote(t("project.seededFromKeysThisDaemon", { join: seeds.join(", ") }) + t("project.acceptedHereAndSilentlyIgnored")),
  );
  const pairs = element("div", "wb-rows-plain");
  for (const pair of spec.acceptance) {
    const row = element("div", "wb-tr");
    row.append(element("code", "wb-mono", pair.key));
    row.append(element("span", "wb-td is-num", String(pair.value)));
    const remove = element("button", "wb-link", t("project.remove"));
    (remove as HTMLButtonElement).type = "button";
    remove.addEventListener("click", () =>
      hooks.change(
        (held) => ({
          ...held,
          spec: { ...spec, acceptance: spec.acceptance.filter((p) => p.key !== pair.key) },
        }),
        t("project.removedAcceptanceKey", { key: pair.key }),
      ),
    );
    row.append(remove);
    pairs.append(row);
  }
  if (spec.acceptance.length === 0) pairs.append(emptyState(t("project.noSettingsOnlyTheseReach")));
  settingsSection.append(pairs);
  settingsSection.append(
    adder(t("project.addKeyValue"), (text) => {
      const at = text.indexOf("=");
      if (at < 0) {
        hooks.say("Write it as key=value.");
        return;
      }
      const key = text.slice(0, at).trim();
      const raw = text.slice(at + 1).trim();
      const value = raw === "true" ? true : raw === "false" ? false : Number.isFinite(Number(raw)) && raw !== "" ? Number(raw) : raw;
      hooks.change(
        (held) => ({
          ...held,
          spec: { ...spec, acceptance: [...spec.acceptance.filter((p) => p.key !== key), { key, value }] },
        }),
        t("project.setAcceptanceKey", { key }),
      );
    }),
  );
  stage.append(settingsSection);

  stage.append(
    authoredField(
      t("project.nonGoals"),
      "nonGoals",
      spec.nonGoals,
      hooks,
      "List what this work should deliberately not attempt.",
      (next) => hooks.change((held) => ({ ...held, spec: { ...spec, nonGoals: next } }), t("project.wroteNonGoals")),
      3,
      true,
    ),
  );
  if (hooks.undoable()) stage.append(undoButton(hooks));
}

/**
 * `item` back where it was, unless it is already there. Near its old place when the list has changed
 * since, rather than at the end, so an undo looks like an undo.
 */
function restored<T>(list: readonly T[], at: number, item: T, idOf: (entry: T) => string): T[] {
  if (list.some((entry) => idOf(entry) === idOf(item))) return [...list];
  const position = Math.max(0, Math.min(at, list.length));
  return [...list.slice(0, position), item, ...list.slice(position)];
}

/**
 * An explanation, collapsed by default rather than always on screen.
 *
 * The honesty behaviour this covers for — "nothing checks this until submission", "these two things are
 * not the same number" — stays exactly as true and exactly as available; only the always-visible weight
 * of it changes. A first look at an empty spec should read as a form, not as the implementation notes
 * that justify it, which is the reading the panel's own status page complained about.
 */
function infoNote(text: string): HTMLElement {
  const details = document.createElement("details");
  details.className = "wb-why";
  const summary = document.createElement("summary");
  summary.textContent = t("project.why");
  details.append(summary, element("p", "wb-note", text));
  return details;
}

function undoButton(hooks: Hooks): HTMLElement {
  const back = element("button", "wb-link", t("project.undo"));
  (back as HTMLButtonElement).type = "button";
  back.addEventListener("click", () => hooks.runUndo());
  return back;
}

function adder(placeholder: string, add: (text: string) => void): HTMLElement {
  const form = element("form", "wb-milestone-form");
  const field = document.createElement("input");
  field.type = "text";
  field.className = "wb-input";
  field.placeholder = placeholder;
  field.setAttribute("aria-label", placeholder);
  const go = element("button", "wb-button", t("project.add"));
  (go as HTMLButtonElement).type = "submit";
  form.append(field, go);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = field.value.trim();
    if (text === "") return;
    field.value = "";
    add(text);
  });
  return form;
}

/* --------------------------------------------------------------------------------- the data table */

function renderData(
  stage: HTMLElement,
  project: Project,
  modalities: readonly Modality[],
  hooks: Hooks,
): void {
  const matches = matchInputs(project.inputs, modalities);
  // Only when there is something to summarise: with no inputs the empty state below already says so,
  // and saying it twice reads as a rendering fault.
  if (matches.length > 0) stage.append(element("p", "wb-note", inputSummary(matches)));
  if (modalities.length === 0) {
    stage.append(
      element(
        "p",
        "wb-note",
        t("project.thisMachineHasNotSaid"),
      ),
    );
  }

  const rows = element("div", "wb-rows-plain");
  for (const match of matches) {
    const row = element("div", "wb-tr");
    row.append(element("span", "wb-td", match.input.name));
    row.append(element("span", "wb-td wb-dim", match.input.format || match.input.modality || "—"));
    row.append(element("span", "wb-td wb-dim", match.input.where));
    if (match.readiness === "readable") row.append(chip("DECODER ADVERTISED", "plain"));
    else if (match.readiness === "partial") row.append(chip("PARTIAL SUPPORT", "warn"));
    else if (match.readiness === "unverified") row.append(chip("FORMAT SUPPORT UNSTATED", "warn"));
    else if (match.readiness === "unreadable") row.append(chip("CANNOT READ", "bad"));
    // A third state, and the one that matters: nothing said either way.
    else row.append(chip("NOT MATCHED", "warn"));
    if (match.detail !== "") row.append(element("span", "wb-td wb-dim", match.detail));
    const remove = element("button", "wb-link", t("project.remove"));
    (remove as HTMLButtonElement).type = "button";
    remove.addEventListener("click", () => {
      const at = project.inputs.findIndex((i) => i.inputID === match.input.inputID);
      hooks.remember(() => hooks.change((now) => ({
        ...now,
        inputs: restored(now.inputs, at, match.input, (i) => i.inputID),
      })));
      hooks.change(
        (held) => ({ ...held, inputs: held.inputs.filter((i) => i.inputID !== match.input.inputID) }),
        t("project.removedInput", { name: match.input.name }),
      );
      hooks.say("Input removed.");
    });
    row.append(remove);
    rows.append(row);
  }
  if (matches.length === 0) {
    rows.append(emptyState(t("project.noInputsDeclaredAddThem")));
  }
  stage.append(rows);
  stage.append(
    adder(t("project.nameFormatWhere"), (text) => {
      const [name, format = "", where = ""] = text.split("·").map((p) => p.trim());
      hooks.change(
        (held) => ({
          ...held,
          inputs: [
            ...held.inputs,
            {
              inputID: projectID("input"),
              name: name ?? text,
              modality: "",
              format,
              where,
              approximateBytes: null,
              note: null,
            },
          ],
        }),
        t("project.addedInput", { name: name ?? text }),
      );
    }),
  );
  if (hooks.undoable()) stage.append(undoButton(hooks));
}

/* -------------------------------------------------------------------------------------- the plan */

const PLAN_VIEWS = ["gantt", "board", "list"] as const;
type PlanView = (typeof PLAN_VIEWS)[number];
const planViewLabel = (mode: PlanView): string =>
  mode === "gantt" ? t("project.gantt") : mode === "board" ? t("project.board") : t("project.list");

function renderPlan(
  stage: HTMLElement,
  project: Project,
  view: ProjectView,
  hooks: Hooks,
  planView: PlanView,
  setPlanView: (next: PlanView) => void,
  ganttCache: GanttCache,
  filter: { query: string; state: string },
): void {
  const rolled = rollUp(project.tasks);
  stage.append(
    element(
      "p",
      "wb-note",
      // Tokens with their own denominator: one task estimating hours and another estimating tokens is two
      // estimated, and the token figure comes from one of them.
      t("project.doneEstimated", { count: count(rolled.total, t("project.task")), done: rolled.byState.done, estimated: rolled.estimated }) +
        t("project.withNoEstimateTokensPlanned", { value: rolled.total - rolled.estimated, formatNumber: formatNumber(rolled.tokens) }) +
        t("project.across", { count: count(rolled.estimatedTokens, "task") }) +
        t("project.thisIsTheIntendedPlan"),
    ),
  );

  if (project.tasks.length > 0) {
    const toggle = element("div", "wb-toolbar-controls");
    for (const mode of PLAN_VIEWS) {
      const active = mode === planView;
      const modeButton = element("button", "wb-bar-button", planViewLabel(mode));
      (modeButton as HTMLButtonElement).type = "button";
      modeButton.setAttribute("aria-pressed", String(active));
      if (active) modeButton.setAttribute("aria-current", "true");
      modeButton.addEventListener("click", () => setPlanView(mode));
      toggle.append(modeButton);
    }
    stage.append(toggle);
  }

  if (project.tasks.length === 0) {
    stage.append(emptyState(t("project.noTasksYetAddOne")));
  } else if (planView === "gantt") {
    renderPlanGantt(stage, project, view, ganttCache);
  } else if (planView === "board") {
    renderPlanBoard(stage, project, view, hooks);
  } else {
    renderPlanList(stage, project, view, hooks);
  }

  if (project.tasks.length && planView !== "gantt") {
    const toolbar = element("div", "plan-filter-bar"), search = element("input"); search.type = "search";
    search.placeholder = t("project.filterTasks"); search.setAttribute("aria-label", search.placeholder); search.value = filter.query;
    const state = element("select"); state.setAttribute("aria-label", t("project.allTaskStates"));
    for (const value of ["", "planned", "running", "done", "abandoned"]) { const option = element("option", "", value || t("project.allTaskStates")); option.value = value; state.append(option); }
    state.value = filter.state;
    const count = element("span", "muted"); count.setAttribute("role", "status");
    const apply = () => {
      filter.query = search.value; filter.state = state.value; let visible = 0;
      for (const row of stage.querySelectorAll<HTMLElement>("[data-plan-task]")) {
        const task = project.tasks.find(task => task.taskID === row.dataset["planTask"]);
        row.hidden = !task || (!!state.value && task.state !== state.value) || !`${task.title} ${task.assignedTo.map(a => a.nameAtAssignment).join(" ")}`.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase());
        if (!row.hidden) visible++;
      }
      count.textContent = t("project.visibleTasks", { visible, total: project.tasks.length });
    };
    search.addEventListener("input", apply); state.addEventListener("change", apply); toolbar.append(search, state, count); stage.prepend(toolbar); apply();
  }

  stage.append(
    adder(t("project.taskTitle"), (title) =>
      hooks.change(
        (held) => ({
          ...held,
          tasks: [
            ...held.tasks,
            {
              taskID: projectID("task"),
              title,
              dependsOn: [],
              assignedTo: [],
              estimate: { hours: null, tokens: null },
              milestoneID: null,
              state: "planned",
              carriedOutBy: [],
              note: null,
            },
          ],
        }),
        t("project.addedTask", { title }),
      ),
    ),
  );
  const askPlan = element("button", "wb-link", t("project.askForADraftOf"));
  (askPlan as HTMLButtonElement).type = "button";
  askPlan.addEventListener("click", () =>
    hooks.askDraft("tasks", "Break this objective into a numbered list of tasks, one per line."),
  );
  stage.append(askPlan);
  if (hooks.undoable()) stage.append(undoButton(hooks));
}

/** This editor's one persisted Gantt instance — see `renderPlanGantt`. */
interface GanttCache {
  host: HTMLElement | null;
  handle: GanttHandle | null;
  team: TeamMember[];
}

/**
 * Bars across a day axis, by assignee — `gantt-view.ts`'s existing chart, already used for the
 * daemon's own tracked tasks (`panel-explorer.ts`); this is the second caller, not a new component.
 *
 * A local project's `Task` carries no notion of a measured-vs-guessed duration the way the daemon's
 * scheduler does, so every bar is honestly hatched as "guessed" rather than claiming a precision
 * nothing here recorded — the same rule the chart enforces for its first caller.
 *
 * Mounted once and redrawn, not rebuilt fresh on every paint — same as `panel-explorer.ts`'s own
 * caller, and for the same reason: `paint()` clears `stage` on every project save, tab switch or
 * `storage` event, and a brand-new `<svg>` each time flashed the whole chart and reset a scrolled-over
 * reader to day one. `ganttCache` is this editor's one persisted instance, cleared only when the panel
 * itself is torn down.
 */
function renderPlanGantt(stage: HTMLElement, project: Project, view: ProjectView, ganttCache: GanttCache): void {
  // Read through the cache, not the closure: `mountGantt` below only runs once, so `nameOf` must see
  // this editor's *current* roster on every draw, not the one at the moment the chart was first built.
  ganttCache.team = view.team;
  if (ganttCache.host === null || ganttCache.handle === null) {
    ganttCache.host = element("div");
    ganttCache.handle = mountGantt(ganttCache.host, {
      nameOf: (id) => ganttCache.team.find((member) => member.id === id)?.name ?? id,
    });
  }
  stage.append(ganttCache.host);
  ganttCache.handle.draw(project.tasks.map((task) => taskAsScheduled(task)));
}

/** An hours estimate read as a day duration — `schedule.ts`'s bars are laid out on a day axis. */
const HOURS_PER_DAY = 8;

function taskAsScheduled(task: Task): ScheduledTask {
  return {
    id: task.taskID,
    title: task.title,
    assignee: task.assignedTo[0]?.memberID ?? null,
    dependencies: task.dependsOn,
    milestone: task.milestoneID,
    startsAfter: null,
    estimate: task.estimate.hours !== null ? { optimistic: null, likely: task.estimate.hours / HOURS_PER_DAY, pessimistic: null } : null,
    needs: [],
    confidence: "guessed",
    state: task.state,
  };
}

/** The dependency-ordered flat list — today's original view, kept as the "List" toggle. */
function renderPlanList(stage: HTMLElement, project: Project, view: ProjectView, hooks: Hooks): void {
  const list = element("ol", "wb-program");
  for (const row of programLayout(tasksAsNodes(project.tasks))) {
    const task = project.tasks.find((t) => t.taskID === row.node.node_id);
    if (!task) continue;
    const item = element("li", `wb-program-row is-${task.state}`);
    item.dataset["planTask"] = task.taskID;
    item.style.paddingLeft = `${Math.min(row.depth, 5) * 12}px`;
    item.append(element("span", "wb-program-name", task.title));
    item.append(chip(task.state.toUpperCase(), task.state === "done" ? "good" : "plain"));
    if (row.waitsFor.length > 0) {
      const names = row.waitsFor
        .map((id) => project.tasks.find((t) => t.taskID === id)?.title ?? id)
        .join(", ");
      item.append(label(`waits for ${names}`));
    }
    for (const badge of taskBadges(task, view)) item.append(badge);
    item.append(taskControls(task, project, view, hooks));
    list.append(item);
  }
  stage.append(list);
}

/**
 * Grouped by state, the default view. The same row controls as the list — an assign `<select>` and a
 * state `<select>` are already a fully keyboard-reachable way to move a card, so a board needs no drag
 * gesture to be a board; see §9's rule against anything reachable only by dragging, applied here too.
 */
function renderPlanBoard(stage: HTMLElement, project: Project, view: ProjectView, hooks: Hooks): void {
  const board = element("div", "project-board");
  const columns: Task["state"][] = ["planned", "running", "done", "abandoned"];
  for (const columnState of columns) {
    const tasksHere = project.tasks.filter((task) => task.state === columnState);
    const column = element("div", "project-board-column");
    column.append(element("p", "project-board-column-head", `${columnState} · ${tasksHere.length}`));
    for (const task of tasksHere) {
      const card = element("div", "project-board-card"); card.dataset["planTask"] = task.taskID;
      card.append(element("p", "project-board-card-title", task.title));
      const badges = taskBadges(task, view);
      if (badges.length > 0) {
        const badgeRow = element("div", "wb-field-top");
        for (const badge of badges) badgeRow.append(badge);
        card.append(badgeRow);
      }
      if (task.dependsOn.length) card.append(label(t("project.waitingFor", { join: task.dependsOn.map(id => project.tasks.find(item => item.taskID === id)?.title ?? id).join(", ") })));
      card.append(taskControls(task, project, view, hooks));
      column.append(card);
    }
    board.append(column);
  }
  stage.append(board);
}

function taskControls(task: Task, project: Project, view: ProjectView, hooks: Hooks): HTMLDetailsElement {
  const details = element("details", "project-task-editor");
  details.dataset["taskEditor"] = `${project.projectID}:${task.taskID}`;
  const summary = element("summary", "", t("project.editTask")); summary.setAttribute("aria-label", `${t("project.editTask")} · ${task.title}`);
  const controls = element("div", "project-task-controls");
  controls.append(taskAssignSelect(task, view, hooks), taskStateSelect(task, hooks), taskRemoveButton(task, project, hooks));
  details.append(summary, controls); return details;
}

function taskBadges(task: Task, view: ProjectView): HTMLElement[] {
  const nodes: HTMLElement[] = [];
  for (const assignment of task.assignedTo) {
    const reachable = view.team.some((member) => member.id === assignment.memberID);
    // An assignment to somebody no longer reachable says so, rather than reading as unassigned.
    nodes.push(
      reachable ? label(assignment.nameAtAssignment) : chip(`${assignment.nameAtAssignment} — NO LONGER REACHABLE`, "warn"),
    );
  }
  if (task.estimate.hours !== null) nodes.push(label(`${task.estimate.hours}h`));
  if (task.estimate.tokens !== null) nodes.push(label(`${formatNumber(task.estimate.tokens)} tok`));
  if (task.carriedOutBy.length > 0) nodes.push(chip(`RAN AS ${task.carriedOutBy[0]}`, "good"));
  return nodes;
}

function taskAssignSelect(task: Task, view: ProjectView, hooks: Hooks): HTMLSelectElement {
  const assign = document.createElement("select");
  assign.className = "wb-select";
  assign.setAttribute("aria-label", t("project.whoIsOn", { title: task.title }));
  const none = document.createElement("option");
  none.value = "";
  none.textContent = t("project.unassigned");
  assign.append(none);
  for (const member of view.team) {
    const option = document.createElement("option");
    option.value = member.id;
    option.textContent = member.name;
    if (task.assignedTo.some((a) => a.memberID === member.id)) option.selected = true;
    assign.append(option);
  }
  assign.addEventListener("change", () => {
    const member = view.team.find((m) => m.id === assign.value);
    hooks.change(
      (held) => ({
        ...held,
        tasks: held.tasks.map((t) =>
          t.taskID === task.taskID
            ? { ...t, assignedTo: member ? [{ memberID: member.id, nameAtAssignment: member.name, at: hooks.now() }] : [] }
            : t,
        ),
      }),
      member ? t("project.assignedTaskTo", { title: task.title, name: member.name }) : t("project.unassignedTask", { title: task.title }),
    );
  });
  return assign;
}

function taskStateSelect(task: Task, hooks: Hooks): HTMLSelectElement {
  const state = document.createElement("select");
  state.className = "wb-select";
  state.setAttribute("aria-label", t("project.stateOf2", { title: task.title }));
  for (const option of ["planned", "running", "done", "abandoned"] as Task["state"][]) {
    const node = document.createElement("option");
    node.value = option;
    node.textContent = option;
    if (option === task.state) node.selected = true;
    state.append(node);
  }
  state.addEventListener("change", () =>
    hooks.change(
      (held) => ({
        ...held,
        tasks: held.tasks.map((t) => (t.taskID === task.taskID ? { ...t, state: state.value as Task["state"] } : t)),
      }),
      t("project.markedTaskState", { title: task.title, state: state.value }),
    ),
  );
  return state;
}

function taskRemoveButton(task: Task, project: Project, hooks: Hooks): HTMLButtonElement {
  const remove = element("button", "wb-link", t("project.remove"));
  (remove as HTMLButtonElement).type = "button";
  remove.addEventListener("click", () => {
    const at = project.tasks.findIndex((t) => t.taskID === task.taskID);
    // Removing a task takes the dependencies on it with it, so undo puts those back too — on the
    // tasks that still exist by then.
    const waiting = project.tasks.filter((t) => t.dependsOn.includes(task.taskID)).map((t) => t.taskID);
    hooks.remember(() => hooks.change((now) => ({
      ...now,
      tasks: restored(now.tasks, at, task, (t) => t.taskID).map((t) =>
        waiting.includes(t.taskID) && !t.dependsOn.includes(task.taskID)
          ? { ...t, dependsOn: [...t.dependsOn, task.taskID] }
          : t,
      ),
    })));
    hooks.change(
      (held) => ({
        ...held,
        tasks: held.tasks
          .filter((t) => t.taskID !== task.taskID)
          .map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => d !== task.taskID) })),
      }),
      t("project.removedTask", { title: task.title }),
    );
    hooks.say("Task removed.");
  });
  return remove;
}

/* -------------------------------------------------------------------------------------- the team */

function renderTeam(stage: HTMLElement, view: ProjectView): void {
  if (view.team.length === 0) {
    stage.append(emptyState(t("project.nobodyAndNothingIsReachable")));
    return;
  }
  const split = costSplit(view.team);
  stage.append(
    element(
      "p",
      "wb-note",
      t("project.runOnThisMachineAnd", { local: split.local, remote: split.remote }) +
        (split.unknown > 0 ? t("project.didNotSayWhereThey", { unknown: split.unknown }) : ""),
    ),
  );
  const list = element("div", "wb-rows-plain");
  for (const member of view.team) {
    const row = element("div", `wb-tr${member.available ? "" : " is-unavailable"}`);
    row.append(element("span", "wb-td", member.name));
    row.append(chip(member.kind.toUpperCase(), member.kind === "person" ? "plain" : "warn"));
    // Where a model runs decides whether it bills. Where a person is, is not this application's
    // business and printing "unknown" for it is noise dressed as a finding.
    row.append(element("span", "wb-td wb-dim", member.kind === "person" ? "" : member.where));
    /*
     * A person has no price, and "price not stated" beside their name reads as a missing figure
     * rather than a category error. Only the things that can be given work and billed for it get a
     * cost column at all.
     */
    row.append(
      element(
        "span",
        "wb-td wb-dim",
        member.kind === "person"
          ? ""
          : (member.cost ?? (member.where === "this machine" ? t("project.free") : t("project.priceNotStated"))),
      ),
    );
    if (!member.available) row.append(chip(member.reason ?? "UNAVAILABLE", "bad"));
    list.append(row);
  }
  stage.append(list);
}

/* ------------------------------------------------------------------------------------ the budget */

function renderBudget(
  stage: HTMLElement,
  project: Project,
  view: ProjectView,
  context: PanelContext,
  events: readonly EventEnvelope[],
  hooks: Hooks,
): void {
  const rolled = rollUp(project.tasks);
  stage.append(
    element(
      "p",
      "wb-note",
      t("project.thereIsNoCurrencyIn") +
        t("project.publishesItsSizeAndCapabilities") +
        t("project.sentenceBilledLeavesThisMachine"),
    ),
  );

  stage.append(label("what this project intends"));
  const intent = element("div", "wb-rows-plain");
  for (const [key, name, units] of [
    ["tokens", "Tokens", "tokens"],
    ["wallSeconds", "Wall clock", "s"],
    ["acceleratorSeconds", "Accelerator", "s"],
  ] as const) {
    const row = element("div", "wb-tr");
    row.append(element("span", "wb-td", name));
    const field = document.createElement("input");
    field.type = "number";
    field.className = "wb-input";
    field.value = project.intent[key] === null ? "" : String(project.intent[key]);
    field.setAttribute("aria-label", t("project.intended", { name }));
    field.addEventListener("change", () =>
      hooks.change(
        (held) => ({
          ...held,
          // `numberOrNull` rather than a hand-rolled blank guard: the guard is right today and is the
          // kind of thing a later edit drops, and an intent of 0 seconds is a budget, not an absence.
          intent: { ...held.intent, [key]: numberOrNull(field.value) },
        }),
        t("project.setIntendedValue", { name, value: field.value || "unset" }),
      ),
    );
    row.append(field, label(units));
    intent.append(row);
  }
  stage.append(intent);
  stage.append(
    element(
      "p",
      "wb-note",
      t("project.plannedAcrossTasksTokensFrom", { formatNumber: formatNumber(rolled.tokens) }) +
        (rolled.total === 1 ? t("project.ofTask", { estimatedTokens: rolled.estimatedTokens, total: rolled.total }) : t("project.ofTasks", { estimatedTokens: rolled.estimatedTokens, total: rolled.total })) +
        t("project.hoursFrom", { formatNumber: formatNumber(rolled.hours), estimatedHours: rolled.estimatedHours }) +
        t("project.eachFigureIsSummedOver") +
        t("project.countedAsZero"),
    ),
  );

  stage.append(label("what the platform allows"));
  const allowed = element("div", "wb-rows-plain");
  for (const line of view.budget) allowed.append(budgetRow(line, context, hooks));
  stage.append(allowed);

  const gap = unattributedSeconds(context.run);
  if (gap !== null) {
    stage.append(
      element(
        "p",
        "wb-note",
        t("project.ofTheOpenRunS", { formatSeconds: formatSeconds(gap) }) +
          t("project.andTheVerifierToolTime"),
      ),
    );
  }

  stage.append(label(t("usage.projectTitle")));
  const spend = spendByRun(events);
  const runIDs = [...new Set(project.submissions.flatMap(s => s.runID ? [s.runID] : []))];
  const mine = runIDs.flatMap(id => { const row = spend.get(id); return row ? [row] : []; });
  if (mine.length === 0) {
    stage.append(emptyState(project.submissions.length === 0
      ? t("project.thisProjectHasSubmittedNothing") : t("project.noUsageHasBeenReported")));
  } else {
    for (const row of mine) {
      const section = element("section", "wb-rows-plain");
      section.append(element("code", "wb-mono", row.runID.slice(0, 16)));
      if (row.accounting) section.append(renderTokenUsage(row.accounting));
      else {
        section.append(element("p", "wb-note", t("usage.legacy")));
        section.append(element("p", "wb-note", t("usage.legacyTokens", {
          input: row.inputTokens === null ? t("usage.unknown") : formatNumber(row.inputTokens),
          output: row.outputTokens === null ? t("usage.unknown") : formatNumber(row.outputTokens),
        })));
      }
      if (row.models.length) section.append(element("p", "wb-note", t("usage.selected", { models: row.models.join(", ") })));
      if (row.cost !== null) section.append(element("p", "wb-note", t("usage.estimatedCost", { cost: formatNumber(row.cost) })));
      stage.append(section);
    }
  }
  if (project.intent.tokens !== null) stage.append(element("p", "wb-note", t("usage.intended", { tokens: formatNumber(project.intent.tokens) })));

  stage.append(label("external compute"));
  const external = element("div", "wb-rows-plain");
  for (const resource of project.intent.external) {
    const row = element("div", "wb-tr");
    row.append(element("span", "wb-td", resource.name));
    row.append(chip(resource.kind.toUpperCase(), "plain"));
    row.append(
      element(
        "span",
        "wb-td is-num",
        resource.allowance === null ? t("project.noAllowanceSet") : `${formatNumber(resource.allowance)} ${resource.units}`,
      ),
    );
    if (resource.used === null) row.append(element("span", "wb-td wb-dim", t("project.notMeasured")));
    else {
      row.append(element("span", "wb-td is-num", t("project.used", { formatNumber: formatNumber(resource.used) })));
      row.append(label(resource.usedFrom === "measured" ? "measured" : "entered by hand"));
    }
    const remove = element("button", "wb-link", t("project.remove"));
    (remove as HTMLButtonElement).type = "button";
    remove.addEventListener("click", () =>
      hooks.change(
        (held) => ({
          ...held,
          intent: {
            ...held.intent,
            external: held.intent.external.filter((r) => r.resourceID !== resource.resourceID),
          },
        }),
        t("project.removedExternalResource", { name: resource.name }),
      ),
    );
    row.append(remove);
    external.append(row);
  }
  if (project.intent.external.length === 0) {
    external.append(emptyState(t("project.noExternalComputeDeclaredA")));
  }
  stage.append(external);
  stage.append(
    adder(t("project.nameKindUnitsAllowance"), (text) => {
      const [name, kind = "other", units = "", allowance = ""] = text.split("·").map((p) => p.trim());
      hooks.change(
        (held) => ({
          ...held,
          intent: {
            ...held.intent,
            external: [
              ...held.intent.external,
              {
                resourceID: projectID("resource"),
                name: name ?? text,
                kind: (["cluster", "gpu", "api", "storage", "other"] as const).includes(kind as never)
                  ? (kind as "cluster")
                  : "other",
                units,
                allowance: allowance === "" ? null : Number(allowance),
                used: null,
                usedFrom: null,
                note: null,
              },
            ],
          },
        }),
        t("project.addedExternalResource", { name: name ?? text }),
      );
    }),
  );
}

function budgetRow(line: BudgetLine, context: PanelContext, hooks: Hooks): HTMLElement {
  const row = element("div", "wb-tr wb-budget-row");
  row.append(element("span", "wb-td", line.label));
  row.append(
    element("span", "wb-td is-num", line.limit === null ? t("project.unset") : `${formatNumber(line.limit)} ${line.units}`),
  );
  if (line.used === null) {
    row.append(element("span", "wb-td wb-dim", t("project.notMeasured")));
  } else {
    const meter = element("span", "wb-meter");
    const fill = element("span", "wb-meter-fill");
    const share = line.limit === null ? 0 : Math.min(1, line.used / line.limit);
    fill.style.width = `${Math.round(share * 100)}%`;
    if (share > 0.9) fill.classList.add("is-over");
    meter.append(fill);
    row.append(meter, element("span", "wb-td is-num", formatNumber(line.used)));
    if (line.measuredBy !== null) row.append(label(line.measuredBy));
  }
  return row;
}

/* ---------------------------------------------------------------------------------- the timeline */

function renderTimeline(stage: HTMLElement, project: Project, nowISO: string, hooks: Hooks): void {
  const timeline = buildTimeline(project.milestones, project.tasks, nowISO);
  stage.append(infoNote(t("project.onlyMilestonesSitOnThe") + t("project.datePlacingOneWouldDraw")));

  if (timeline.undated.length > 0) {
    stage.append(label("undated"));
    const undated = element("div", "wb-rows-plain");
    for (const row of timeline.undated) undated.append(milestoneRow(row, project, hooks, null));
    stage.append(undated);
  }

  if (timeline.dated.length === 0) {
    stage.append(emptyState(t("project.noDatedMilestonesYet")));
  } else {
    const axis = element("div", "wb-axis");
    const span = Math.max(1, timeline.toMs - timeline.fromMs);
    const today = element("div", "wb-axis-today");
    today.style.left = `${((Date.parse(nowISO) - timeline.fromMs) / span) * 100}%`;
    today.title = t("project.today");
    axis.append(today);
    stage.append(axis);
    const dated = element("div", "wb-rows-plain");
    for (const row of timeline.dated) {
      const at = ((Date.parse(row.milestone.dueISO!) - timeline.fromMs) / span) * 100;
      dated.append(milestoneRow(row, project, hooks, at));
    }
    stage.append(dated);
  }

  stage.append(
    adder(t("project.milestoneYyyyMmDd"), (text) => {
      const [name, due = ""] = text.split("·").map((p) => p.trim());
      hooks.change(
        (held) => ({
          ...held,
          milestones: [
            ...held.milestones,
            {
              milestoneID: projectID("milestone"),
              name: name ?? text,
              dueISO: due === "" ? null : due,
              state: "open",
              note: null,
            },
          ],
        }),
        t("project.addedMilestone", { name: name ?? text }),
      );
    }),
  );
  if (hooks.undoable()) stage.append(undoButton(hooks));
}

function milestoneRow(
  row: ReturnType<typeof buildTimeline>["dated"][number],
  project: Project,
  hooks: Hooks,
  atPercent: number | null,
): HTMLElement {
  const line = element("div", "wb-tr wb-milestone-row");
  if (atPercent !== null) {
    const marker = element("span", "wb-milestone-marker");
    marker.style.left = `${Math.max(0, Math.min(100, atPercent))}%`;
    line.append(marker);
  }
  line.append(element("span", "wb-td", row.milestone.name));
  line.append(element("span", "wb-td wb-dim", row.milestone.dueISO ?? t("project.noDate")));
  // A missed milestone stays missed. A timeline that quietly re-baselines has never been late.
  if (row.overdueDays !== null) line.append(chip(`OVERDUE ${row.overdueDays}d`, "bad"));
  if (row.disagreement !== null) line.append(chip(row.disagreement.toUpperCase(), "warn"));
  line.append(
    label(
      row.rollup.total === 0
        ? "no tasks"
        : `${row.rollup.byState.done} of ${row.rollup.total} done`,
    ),
  );

  const state = document.createElement("select");
  state.className = "wb-select";
  state.setAttribute("aria-label", t("project.stateOf", { name: row.milestone.name }));
  for (const option of ["open", "met", "blocked"] as const) {
    const node = document.createElement("option");
    node.value = option;
    node.textContent = option;
    if (option === row.milestone.state) node.selected = true;
    state.append(node);
  }
  state.addEventListener("change", () =>
    hooks.change(
      (held) => ({
        ...held,
        milestones: held.milestones.map((m) =>
          m.milestoneID === row.milestone.milestoneID
            ? { ...m, state: state.value as "open" | "met" | "blocked" }
            : m,
        ),
      }),
      t("project.markedMilestoneState", { name: row.milestone.name, state: state.value }),
    ),
  );
  line.append(state);

  const remove = element("button", "wb-link", t("project.remove"));
  (remove as HTMLButtonElement).type = "button";
  remove.addEventListener("click", () => {
    const at = project.milestones.findIndex((m) => m.milestoneID === row.milestone.milestoneID);
    // The tasks it held are let go on removal and taken back on undo, if nothing has claimed them since.
    const held = project.tasks.filter((t) => t.milestoneID === row.milestone.milestoneID).map((t) => t.taskID);
    hooks.remember(() => hooks.change((now) => ({
      ...now,
      milestones: restored(now.milestones, at, row.milestone, (m) => m.milestoneID),
      tasks: now.tasks.map((t) =>
        held.includes(t.taskID) && t.milestoneID === null ? { ...t, milestoneID: row.milestone.milestoneID } : t,
      ),
    })));
    hooks.change(
      (now) => ({
        ...now,
        milestones: now.milestones.filter((m) => m.milestoneID !== row.milestone.milestoneID),
        tasks: now.tasks.map((t) =>
          t.milestoneID === row.milestone.milestoneID ? { ...t, milestoneID: null } : t,
        ),
      }),
      t("project.removedMilestone", { name: row.milestone.name }),
    );
    hooks.say("Milestone removed.");
  });
  line.append(remove);
  return line;
}

/* ------------------------------------------------------------------------------------ the sketch */

function renderSketch(stage: HTMLElement, project: Project, hooks: Hooks): void {
  const mockup = project.mockups[0] ?? {
    mockupID: projectID("mockup"),
    name: "Sketch",
    boxes: [] as MockupBox[],
  };
  const head = element("div", "wb-field-top");
  const note = element("p", "wb-note", "");
  const say = (line: string): void => {
    note.textContent =
      t("project.dragToDrawDoubleClick", { line }) +
      t("project.deleteRemoves");
  };
  say(describeMockup(mockup.boxes));

  /*
   * An undo the sketch can actually offer.
   *
   * The canvas saves without repainting — a repaint would detach the canvas the pointer is on — so an
   * undo rendered by the panel would never appear after a deletion. It lives here instead, hidden
   * until something is removed, and it restores the state from *just before* that removal rather than
   * from the last repaint: several boxes may have been drawn since, and losing them would be a worse
   * accident than the one being undone.
   */
  const undo = element("button", "wb-link", t("project.undo"));
  (undo as HTMLButtonElement).type = "button";
  undo.hidden = true;
  /*
   * A removal is one commit, and that commit re-describes the sketch.
   *
   * So the offer has to survive its own change: `onDescribed` fires immediately after `onRemoved` and
   * was hiding the undo before anybody could see it. It stays through that one commit and goes on the
   * next, because by then the state it would restore is several edits stale and putting it back would
   * be a bigger accident than the one it was undoing.
   */
  let justRemoved = false;
  head.append(note, undo);
  stage.append(head);

  mountSketch(stage, mockup.boxes, {
    kinds: BOX_KINDS as readonly BoxKind[],
    onChange: (boxes) =>
      hooks.changeQuietly((held) => ({
        ...held,
        mockups: [{ ...mockup, boxes }, ...held.mockups.slice(1)],
      })),
    onDescribed: (line) => {
      say(line);
      if (justRemoved) justRemoved = false;
      else undo.hidden = true;
    },
    onRemoved: () => {
      // The live project, not the one this render closed over.
      const before = hooks.project();
      if (before === null) return;
      justRemoved = true;
      undo.hidden = false;
      undo.onclick = () => {
        hooks.change(() => before);
        hooks.say("Region put back.");
      };
      hooks.say("Region removed.");
    },
    ask: hooks.ask,
  });
}

/* ------------------------------------------------------------------------------------ the submit */

function renderSubmit(
  stage: HTMLElement,
  project: Project,
  input: ProjectPanelInput,
  hooks: Hooks,
): void {
  const spec = project.spec;
  /*
   * A zero from the platform is unset, not a budget of nothing.
   *
   * `budgetLines` already takes this position about every line it shows. With nothing set anywhere the
   * task runs with no limit — the submission sends none — rather than the ten minutes this used to
   * invent for it.
   */
  const budgeted = input.budgetedWallSeconds !== null && input.budgetedWallSeconds !== undefined && input.budgetedWallSeconds > 0
    ? input.budgetedWallSeconds
    : null;
  const wallSeconds = project.intent.wallSeconds ?? budgeted ?? 0;
  const acceptance: Record<string, unknown> = {
    requires_evidence: spec.evidenceRequired,
    ...(spec.confidenceTarget === null ? {} : { confidence_target: spec.confidenceTarget }),
  };
  for (const pair of spec.acceptance) acceptance[pair.key] = pair.value;

  stage.append(label("what travels"));
  const travels = element("div", "wb-rows-plain");
  const pair = (key: string, value: string): void => {
    const row = element("div", "wb-tr");
    row.append(element("code", "wb-mono", key));
    row.append(element("span", "wb-td", value));
    travels.append(row);
  };
  pair(t("project.objective"), spec.objective.text || t("project.emptyNothingWillBeAsked"));
  pair("output_schema" /* i18n-exempt: an identifier, the same in every language */, spec.outputSchema.text || t("project.empty"));
  pair(t("project.acceptance"), JSON.stringify(acceptance));
  pair(
    t("project.wallSeconds"),
    project.intent.wallSeconds !== null
      ? String(wallSeconds)
      : budgeted !== null
        ? t("project.fromTheCurrentProblemS", { wallSeconds })
        : t("project.aDefaultBecauseNeitherThis", { wallSeconds }),
  );
  stage.append(travels);

  /*
   * And what does not, as prominently.
   *
   * A person who believes they submitted a work plan the runtime never received will spend a day
   * wondering why it was ignored.
   */
  stage.append(label("what does not travel"));
  stage.append(
    element(
      "p",
      "wb-note",
      t("project.theTasksAndTheirAssignments", { length: project.tasks.length, length2: project.milestones.length }) +
        t("project.milestonesTheDeclaredInputsThe", { length: project.inputs.length }) +
        t("project.sketchRegionsTheIntendedSpend", { value: project.mockups[0]?.boxes.length ?? 0 }) +
        t("project.proseCriteriaAndTheNon", { length: spec.criteria.length }) +
        t("project.thePlatformWillNotSee"),
    ),
  );

  const go = element("button", "wb-button", t("project.submitThisProject"));
  (go as HTMLButtonElement).type = "button";
  const ready = spec.objective.text.trim() !== "" && input.submit !== undefined;
  (go as HTMLButtonElement).disabled = !ready;
  go.addEventListener("click", () => {
    if (!input.submit) return;
    const marker = newMarker();
    const objective = `${spec.objective.text.trim()}\n\n${marker}`;
    const submission = {
      problemID: null,
      runID: null,
      submittedAt: hooks.now(),
      marker,
      objective,
    };
    hooks.change((held) => ({ ...held, submissions: [submission, ...held.submissions] }), t("project.submittedTheProject"));
    void input.submit(objective, wallSeconds).then((result) => {
      hooks.say(
        result.ok
          ? "Submitted. The run it became appears below once an event names it."
          : `Not submitted: ${result.why}`,
      );
    });
  });
  stage.append(go);
  if (!ready) {
    stage.append(
      element(
        "p",
        "wb-note",
        input.submit === undefined
          ? t("project.thisGatewayCannotSubmit")
          : t("project.anObjectiveIsRequiredBefore"),
      ),
    );
  }

  stage.append(label("submissions"));
  if (project.submissions.length === 0) {
    stage.append(emptyState(t("project.nothingSubmittedYet")));
    return;
  }
  const rows = element("div", "wb-rows-plain");
  for (const submission of project.submissions) {
    const row = element("div", "wb-tr");
    row.append(element("span", "wb-td wb-dim", submission.submittedAt));
    if (submission.problemID === null) {
      // Not a failure. The receipt carries no problem id and the daemon leaves causation_id null, so
      // a submission is uncorrelated until an event carrying its marker arrives.
      row.append(chip("NOT YET CORRELATED", "warn"));
      row.append(element("code", "wb-mono", submission.marker));
    } else {
      row.append(element("code", "wb-mono", submission.problemID.slice(0, 20)));
      if (submission.runID !== null) row.append(label(submission.runID.slice(0, 16)));
    }
    rows.append(row);
  }
  stage.append(rows);
}

/* -------------------------------------------------------------------------------------- the history */

/**
 * Every recorded revision, newest first, each restorable — the browsable half of undo/redo. Restoring
 * is itself just another commit (see `panel-project.ts`'s `commit`), so restoring an old revision is,
 * in turn, undoable: nothing here is a one-way door.
 */
function renderHistory(stage: HTMLElement, history: readonly Revision[], onRestore: (revision: Revision) => void): void {
  if (history.length === 0) {
    stage.append(emptyState(t("project.noHistoryYetEveryChange")));
    return;
  }
  stage.append(element("p", "wb-note", t("project.everyChangeToThisProject")));
  const list = element("div", "project-history-list");
  for (const revision of [...history].reverse()) {
    const row = element("div", "project-history-row");
    row.append(element("span", "project-history-when", revision.at.slice(0, 19).replace("T", " ")));
    row.append(element("span", "project-history-summary", revision.summary || actorLabel(revision.actor)));
    const restore = element("button", "wb-link", t("project.restore"));
    (restore as HTMLButtonElement).type = "button";
    restore.addEventListener("click", () => onRestore(revision));
    row.append(restore);
    list.append(row);
  }
  stage.append(list);
}

function actorLabel(actor: RevisionActor): string {
  switch (actor.kind) {
    case "person":
      return t("project.editedByYou");
    case "chat-command":
      return t("project.chatCommand", { text: actor.text });
    case "chat-draft":
      return t("project.chatDraftOf", { field: actor.field });
    case "undo":
    case "redo":
    case "restore":
      return actor.kind;
  }
}
