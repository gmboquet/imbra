import { count } from "../presentation.js";
import type { Conversation } from "../conversations.js";
import { upsert } from "../conversation-store.js";
import { PLAN_HELP, applyPlanEdit, parsePlanLine, startProject } from "../plan-chat.js";
import { planFromReply } from "../plan-from-reply.js";
import {
  announceProjectChange,
  authoredBy,
  conversationScope,
  indexKey,
  openKey,
  projectID as newProjectID,
  projectKey,
  readIndex,
  readProject,
  readStored as readProjectStore,
  summarise,
  writeStored as writeProjectStore,
  type Project,
} from "../project-store.js";
import { t } from "../i18n.js";
import { install } from "./core.js";
import { PLAN_POSTS, planPostsKey, element, nowRFC3339 } from "./support.js";

/*
 * Plans and projects edited from the chat: the plan a conversation can change, its posts, and the
 * projects a conversation carries.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    planScope(): string;
    openProject(): Project | null;
    saveProject(project: Project): void;
    continueFromComposer(text: string): void;
    trackPlanFromReply(runId: string, objective: string, text: string): void;
    handlePlanLine(text: string): boolean;
    sayInChat(said: string, answered: string): void;
    renderPlanPosts(): void;
    showPlan(): void;
    loadPlanPosts(): void;
    renderPlanBanner(): void;
    resolveAttachedProjects(conversations: readonly Conversation[]): ReadonlyMap<string, readonly { id: string; name: string }[]>;
    attachProjectToConversation(conversationId: string, projectId: string): void;
  }
}

install({
  /* ------------------------------------------------------------------------ the plan, from chat */

  /**
   * Where the typed grammar's project lives — the open conversation's own scope, the same one
   * `conversation-project.ts` and the Dock's project panel read and write, so "task: fetch the DEM" and
   * a chat-driven tool call land on the one record either way. Falls back to the bare workspace only
   * when nothing is open yet (a fresh page, before any conversation exists) — the one case that predates
   * conversation scoping entirely and has nowhere else to go.
   */
  planScope(): string {
    return this.activeConversation ? conversationScope(this.gateway.workspace, this.activeConversation) : this.gateway.workspace;
  },

  /** The project this conversation has open, or `null`. Read fresh: the panel changes it too. */
  openProject(): Project | null {
    const scope = this.planScope();
    const id = readProjectStore(openKey(scope));
    if (id === null || id === "") return null;
    const raw = readProjectStore(projectKey(scope, id));
    if (raw === null) return null;
    try {
      return readProject(JSON.parse(raw));
    } catch {
      return null;
    }
  },

  saveProject(project: Project): void {
    const scope = this.planScope();
    writeProjectStore(projectKey(scope, project.projectID), JSON.stringify(project));
    const index = readIndex(readProjectStore(indexKey(scope)));
    const at = index.findIndex((item) => item.projectID === project.projectID);
    if (at >= 0) index[at] = summarise(project);
    else index.push(summarise(project));
    writeProjectStore(indexKey(scope), JSON.stringify(index));
    // Same document, so an event rather than a storage listener — `storage` fires in other tabs and
    // not in the one that wrote, which is exactly backwards for a panel beside a composer.
    announceProjectChange(project.projectID);
  },

  /**
   * A run cut by its time limit, picked up with a message sent through the composer.
   *
   * Through the composer rather than straight to the daemon, so the same checks run as for anything
   * typed: a run in flight, files still being read, the conversation the message belongs to.
   */
  continueFromComposer(text: string): void {
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (!input) return;
    input.value = text;
    this.submitComposer?.();
  },

  /**
   * The steps of a reply's research plan, opened as a tracked plan beside the chat.
   *
   * The reply stays where it is; this copies its steps into a new plan named after the question, with
   * each step's own estimate as the task's hours, and opens it the way `plan: …` in the composer does.
   * The person edits from there — in the panel, or with "task: …" here.
   */
  trackPlanFromReply(runId: string, objective: string, text: string): void {
    const plan = planFromReply(text);
    if (plan === null) return;
    void runId;
    const now = nowRFC3339();
    const name = objective.replace(/\s+/g, " ").trim().slice(0, 60) || t("chat.trackThisPlan");
    const project = startProject(name, now);
    if (objective.trim() !== "") {
      project.spec.objective = authoredBy(objective.trim(), { kind: "person", id: this.state.session.principal_id || "you" }, now);
    }
    project.tasks = plan.steps.map((step) => ({
      taskID: newProjectID("task"),
      title: step.title,
      dependsOn: [],
      assignedTo: [],
      estimate: { hours: step.hours, tokens: null },
      milestoneID: null,
      state: "planned",
      carriedOutBy: [],
      note: null,
    }));
    this.saveProject(project);
    writeProjectStore(openKey(this.planScope()), project.projectID);
    if (this.activeConversation) this.attachProjectToConversation(this.activeConversation, project.projectID);
    this.showPlan();
    this.announce(t("chat.planTracked", { name, count: project.tasks.length }));
  },

  /**
   * Take a message that addresses the plan, or decline it.
   *
   * Returns true when the message was an edit and has been dealt with, so the caller does not also
   * submit it as a question. Declining is the common case and must stay cheap: with no project open,
   * only `plan:` means anything and every other line falls straight through.
   */
  handlePlanLine(text: string): boolean {
    const scope = this.planScope();
    const open = this.openProject();
    const edit = parsePlanLine(text, open !== null);
    if (edit === null) return false;

    if (edit.kind === "start") {
      const project = startProject(edit.name, nowRFC3339());
      this.saveProject(project);
      writeProjectStore(openKey(scope), project.projectID);
      // Discoverable the same way a project started from the panel is — attached to this conversation,
      // reachable from its sidebar row and revealed the same way when it's opened again.
      if (this.activeConversation) this.attachProjectToConversation(this.activeConversation, project.projectID);
      this.sayInChat(text, `${edit.name} is open. ${PLAN_HELP}`);
      this.showPlan();
      return true;
    }
    if (edit.kind === "close") {
      writeProjectStore(openKey(scope), "");
      announceProjectChange(null);
      this.sayInChat(text, `Closed. ${open?.name ?? "The plan"} is still in the workbench beside this.`);
      this.renderPlanBanner();
      return true;
    }
    if (open === null) return false;

    const result = applyPlanEdit(open, edit, {
      now: nowRFC3339(),
      principalID: this.state.session.principal_id || "you",
      team: this.addressable.map((candidate) => ({ id: candidate.id, name: candidate.displayName })),
    });
    if ("error" in result) {
      // Not applied and not sent as a question either: the person addressed the plan and deserves to
      // be told why nothing happened, rather than having their line quietly become a run.
      this.sayInChat(text, `Nothing changed — ${result.error}.`);
      return true;
    }
    this.saveProject(result.project);
    this.sayInChat(text, result.said);
    this.renderPlanBanner();
    return true;
  },

  /**
   * Put an exchange in the transcript without going near the platform.
   *
   * A plan edit is not a Problem and must never become one — asking a model to add a task would spend
   * a run on a string operation. But it did happen, and a transcript that omits it is a record of half
   * the conversation.
   */
  sayInChat(said: string, answered: string): void {
    this.planPosts = [...this.planPosts, { at: nowRFC3339(), said, answered, conversation: this.activeConversation ?? null }].slice(-PLAN_POSTS);
    writeProjectStore(planPostsKey(this.planScope()), JSON.stringify(this.planPosts));
    this.renderPlanPosts();
    const stream = this.root.querySelector<HTMLElement>("#messenger-stream");
    if (stream && this.streamFollower?.stream === stream) this.streamFollower.follower.follow();
    else if (stream) stream.scrollTop = stream.scrollHeight;
  },

  /**
   * The plan exchanges, drawn after the run transcript.
   *
   * They are not events. A plan edit never reaches the daemon — that is the point of it — so it has no
   * sequence to interleave on and cannot be rebuilt from the event page like everything else in the
   * stream. Held here instead, and re-appended whenever the transcript is redrawn, or the first thing
   * a heartbeat did was erase the record of what somebody had just typed.
   *
   * They sit at the end rather than in time order among the events, because there is no shared clock
   * to order them on and a guessed position would be a claim about sequence nobody made.
   */
  renderPlanPosts(): void {
    const stream = this.root.querySelector<HTMLElement>("#messenger-stream");
    if (!stream) return;
    for (const stale of [...stream.querySelectorAll(".is-plan")]) stale.remove();
    // Only this conversation's: a plan opened in one chat used to answer under the first message of
    // every chat started afterwards. A post recorded before conversations were noted shows nowhere.
    for (const post of this.planPosts.filter((p) => p.conversation !== undefined && p.conversation === (this.activeConversation ?? null))) {
      for (const [author, body, kind] of [
        ["you", post.said, "said"],
        ["plan", post.answered, "answered"],
      ] as const) {
        const line = element("article", undefined, `messenger-post is-${kind} is-plan`);
        line.append(element("span", author, "post-author"));
        line.append(element("p", body, "post-body"));
        stream.append(line);
      }
    }
  },

  /**
   * Put the workbench on the project, which is now beside the conversation rather than behind a tab.
   *
   * No view change: a plan started by typing used to throw the reader onto another screen, away from
   * the composer they had just typed the plan into and would type the next edit into. Opening the
   * column is enough, and it leaves the typing where it was.
   */
  showPlan(): void {
    this.showView("messenger", false);
    const projectID = readProjectStore(openKey(this.planScope()));
    if (this.activeConversation && projectID) {
      // Same path a fresh attach uses (see `revealPanel`) — unhides the column in Expert view and
      // switches into panels mode wherever the subtree currently lives.
      this.revealPanel("project", { conversationId: this.activeConversation, projectID });
    } else {
      this.showWorkbench(true);
    }
    void this.loadResearchRun();
    this.renderPlanBanner();
    // The workbench mounts lazily; the panel reads which project is open when it does.
    announceProjectChange(projectID);
  },

  /**
   * The line above the composer saying a plan is open.
   *
   * Without it the grammar is invisible and the mode-that-is-not-a-mode is unreadable: a person has no
   * way to know that "task: …" will do something here and does nothing elsewhere.
   */
  /** Read the plan exchanges back, so a reload does not lose the record of a planning session. */
  loadPlanPosts(): void {
    const raw = readProjectStore(planPostsKey(this.planScope()));
    if (raw === null) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      this.planPosts = Array.isArray(parsed)
        ? parsed.flatMap((entry) => {
            if (typeof entry !== "object" || entry === null) return [];
            const held = entry as Record<string, unknown>;
            return typeof held["said"] === "string" && typeof held["answered"] === "string"
              ? [{ at: String(held["at"] ?? ""), said: held["said"], answered: held["answered"] }]
              : [];
          })
        : [];
    } catch {
      // Storage is not a trusted input, and a record that cannot be read costs the record.
      this.planPosts = [];
    }
  },

  renderPlanBanner(): void {
    const banner = this.root.querySelector<HTMLElement>("#plan-banner");
    if (!banner) return;
    const open = this.openProject();
    banner.replaceChildren();
    banner.hidden = open === null;
    if (open === null) return;
    banner.append(element("strong", open.name));
    banner.append(
      element(
        "span",
        `${count(open.tasks.length, "task")} · ${count(open.milestones.length, "milestone")} · say "add a task to …" or "task: …"`,
        "plan-banner-detail",
      ),
    );
    const show = element("button", "open the panel", "plan-banner-open");
    show.addEventListener("click", () => this.showPlan());
    const close = element("button", "close plan", "plan-banner-close");
    close.addEventListener("click", () => {
      writeProjectStore(openKey(this.planScope()), "");
      announceProjectChange(null);
      this.renderPlanBanner();
    });
    banner.append(show, close);
  },

  /**
   * The space: the front door, rendered from the same events the typed views read.
   *
   * Built on `postsFrom`/`threadsFrom`, which project `InteractionEntry` — already sanitised so no
   * provider transcript reaches the surface. The space inherits that boundary rather than reaching
   * around it for something richer.
   */
  /**
   * The messenger: the same events as Space, laid out as a conversation.
   *
   * Projected through the same `postsFrom`/`threadsFrom` as Space, so neither view can show what the
   * other cannot and there is no second account of what was said.
   */
  /**
   * A conversation's attached project ids, resolved to a name, for every conversation carrying at least
   * one — the sidebar disclosure's own concern, not `conversation-view.ts`'s: the records live in
   * `project-store.ts`'s conversation-scoped storage, not on the `Conversation` itself.
   */
  resolveAttachedProjects(conversations: readonly Conversation[]): ReadonlyMap<string, readonly { id: string; name: string }[]> {
    const map = new Map<string, readonly { id: string; name: string }[]>();
    for (const conversation of conversations) {
      const ids = conversation.attachedProjectIds ?? [];
      if (ids.length === 0) continue;
      const index = readIndex(readProjectStore(indexKey(conversationScope(this.gateway.workspace, conversation.id))));
      const named = ids
        .map((id) => index.find((item) => item.projectID === id))
        .filter((item): item is NonNullable<typeof item> => item !== undefined)
        .map((item) => ({ id: item.projectID, name: item.name }));
      if (named.length > 0) map.set(conversation.id, named);
    }
    return map;
  },

  /**
   * Attach a local project file to a conversation — see `Conversation.attachedProjectIds`.
   *
   * Idempotent, the same posture as `addToProject` for topics: attaching one already there is not an
   * error, it is the gesture doing nothing because there is nothing left to do.
   */
  attachProjectToConversation(conversationId: string, projectId: string): void {
    const conversation = this.stored.conversations.find((c) => c.id === conversationId);
    if (!conversation || (conversation.attachedProjectIds ?? []).includes(projectId)) return;
    this.stored = upsert(this.stored, {
      ...conversation,
      attachedProjectIds: [...(conversation.attachedProjectIds ?? []), projectId],
    });
    this.persistConversations();
    this.renderConversations();
    // Bring the panel forward rather than leaving the attachment to be found later — the point of
    // attaching one right now is to look at it right now.
    this.revealPanel("project", { conversationId, projectID: projectId });
  },
});
