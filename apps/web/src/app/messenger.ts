import { unthreadedRunID } from "../research-context.js";
import { readWorkers, type Worker } from "../worker-view.js";
import { RecordedActivityCache } from "../recorded-activity.js";
import { codingActivityByRun, mergeCodingActivity } from "../coding-work.js";
import { teamReceiptsByRun } from "../team-execution-receipt.js";
import { tokenUsageByRun } from "../token-usage.js";
import { postsForConversation } from "../conversation-events.js";
import { modelConnectionReceipt } from "../model-connection-receipt.js";
import { conversationFiles, renderConversationFiles } from "../conversation-files.js";
import { configurationReceipt } from "../team-skills.js";
import { projectInteraction, standingTool } from "../interaction-model.js";
import { activityFrom, hasToolActivity, type Activity } from "../activity.js";
import { postsFrom, threadsFrom, type Post } from "../space-model.js";
import { addToProject, derivedTitle, type Conversation } from "../conversations.js";
import { renderContextChange, renderManifestPayload } from "../manifest-view.js";
import { sourceFilesOf, withSourceFiles } from "../source-files.js";
import { newConversation, upsert } from "../conversation-store.js";
import { renderMessengerView, worthShowing, RUN_ENDED } from "../messenger-view.js";
import { merge as mergeTranscript, transcript } from "../transcript-archive.js";
import { readLearning } from "../learning.js";
import { bindComparisonPosts, comparisonPosts } from "../model-comparison.js";
import { noteDeliveries } from "../run-control.js";
import { t } from "../i18n.js";
import { localResearchStarter } from "../task-starters.js";
import { followStream } from "../stream-follow.js";
import { install } from "./core.js";
import { STREAM_REDRAW_MS, FOLLOWING_WITHIN, effectsInWords } from "./support.js";
import { withAskedQuestions } from "../asked-questions.js";
import { waitingOnYou } from "../attention.js";
import type { RunTurn } from "../run-turn.js";

/** Questions asked of the daemon for replies whose own left the window (`withAskedQuestions`), once each. */
const askedTurns = new Map<string, RunTurn | null>();
const askingTurns = new Set<string>();
const recordedTools = new WeakMap<object, RecordedActivityCache>();

/*
 * The transcript: what was sent, what arrived, and drawing the conversation.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    noteSent(text: string, problemId?: string): string;
    noteArrivals(previous: Readonly<Record<string, readonly { postId: string }[]>>): void;
    scheduleMessengerRender(): void;
    renderMessenger(): void;
    bindAgentTraffic(): void;
  }
}

install({
  /**
   * Record that something was said, creating the conversation if this is the first thing in it.
   *
   * Titled from the first message, because that is what a person remembers it by, and only then —
   * naming it earlier would mean naming it before there is anything to name it after.
   */
  noteSent(text: string, problemId?: string): string {
    const existing = this.stored.conversations.find((c) => c.id === this.activeConversation);
    const participants = this.roster().map((p) => ({
      kind: "agent" as const,
      id: p.agentId,
      displayName: p.displayName,
      source: "agent" as const,
    }));
    let base: Conversation;
    if (existing) {
      /*
       * Sending into an archived conversation brings it back. Archiving the open conversation leaves it
       * on screen, and a message typed there went into a conversation the list was hiding — it looked
       * sent and then could not be found.
       */
      const { archivedAt: _unarchived, ...live } = existing;
      base = { ...live, updatedAt: new Date().toISOString() };
    } else {
      base = { ...newConversation({ title: derivedTitle(text, participants), participants }), ...this.unsavedPolicy };
      this.unsavedPolicy = {};
    }
    // The problem this message became, so the transcript can be scoped to this conversation later.
    const conversation: Conversation = problemId
      ? { ...base, problemIds: [...new Set([...(base.problemIds ?? []), problemId])] }
      : base;
    this.draftTexts?.delete(this.activeConversation);
    this.activeConversation = conversation.id;
    this.stored = upsert(this.stored, conversation);
    if (this.conversationFilter.projectId) {
      // Started while a project is filtered, so it belongs to that project — otherwise it vanishes
      // from the list the moment it is created, which reads as the send having failed.
      this.stored = upsert(this.stored, addToProject(conversation, this.conversationFilter.projectId));
    }
    this.persistConversations();
    this.saveConversationSelection();
    this.renderConversations();
    return conversation.id;
  },

  /**
   * Count what arrived for the conversations nobody is reading.
   *
   * The list has an unread badge, opening a conversation clears it, and nothing ever raised it — so an
   * answer landing in one conversation while somebody was in another left no mark anywhere they could
   * see. Counted from the transcript archive rather than from events, because the archive is where a
   * message becomes one: a streamed reply is one post however many chunks it arrived in, and a
   * re-read of the same window adds nothing. Their own messages are not news to them.
   */
  noteArrivals(previous: Readonly<Record<string, readonly { postId: string }[]>>): void {
    let stored = this.stored;
    for (const conversation of this.stored.conversations) {
      if (conversation.id === this.activeConversation) continue;
      const seen = new Set((previous[conversation.id] ?? []).map((post) => post.postId));
      const arrived = (this.archive[conversation.id] ?? []).filter((post) => !seen.has(post.postId) && post.author !== "you");
      if (arrived.length === 0) continue;
      const latest = arrived.reduce((at, post) => (post.occurredAt > at ? post.occurredAt : at), conversation.updatedAt);
      stored = upsert(stored, { ...conversation, unread: conversation.unread + arrived.length, updatedAt: latest });
    }
    if (stored === this.stored) return;
    this.stored = stored;
    this.persistConversations();
    this.renderConversations();
  },

  /** See STREAM_REDRAW_MS: one redraw for however many events arrived within the beat. */
  scheduleMessengerRender(): void {
    this.wakeAnswerPoll?.();
    if (this.streamRedraw !== null) return;
    this.streamRedraw = window.setTimeout(() => {
      this.streamRedraw = null;
      this.renderMessenger();
    }, STREAM_REDRAW_MS);
  },

  renderMessenger(): void {
    if (this.durableChat?.enabled()) { this.durableChat.renderMessages(); return; }
    const container = this.root.querySelector<HTMLElement>("#messenger-stream");
    if (!container) return; // a shell without the panel is a valid deployment, not an error
    /*
     * Where the reader is, taken before anything is redrawn.
     *
     * A margin rather than an exact match: a fractional scroll position, a sub-pixel line height and
     * a browser's own rounding all put an "at the bottom" reader a pixel or two off it, and an exact
     * test would decide they had scrolled away and stop following on the first line of the answer.
     */
    if (this.streamFollower?.stream !== container) this.streamFollower = { stream: container, follower: followStream(container, FOLLOWING_WITHIN) };
    const follower = this.streamFollower.follower;
    const held = follower.hold();
    /*
     * The goal, shown where the work happens.
     *
     * It steers every run, and until it was on screen the person who set it had no way to see that it
     * still was, or what it said. A standing instruction nobody can see is how a workspace starts
     * behaving oddly for reasons nobody can name.
     */
    const goal = this.goalNow();
    let goalLine = this.root.querySelector<HTMLElement>("#chat-goal");
    if (goal === null) goalLine?.remove();
    else {
      if (!goalLine) {
        goalLine = document.createElement("p");
        goalLine.id = "chat-goal";
        goalLine.className = "chat-goal muted";
        container.before(goalLine);
      }
      const said = t("app.goalNow", { text: goal });
      if (goalLine.textContent !== said) goalLine.textContent = said;
    }
    let files = this.root.querySelector<HTMLElement>("#conversation-sources");
    if (!files) { files = document.createElement("div"); files.id = "conversation-sources"; container.before(files); }
    const conversation = this.stored.conversations.find(c => c.id === this.activeConversation);
    renderConversationFiles(files, conversationFiles(conversation?.attachmentPaths), path => {
      if (!conversation) return;
      this.stored = upsert(this.stored, { ...conversation, attachmentPaths: conversationFiles(conversation.attachmentPaths).filter(p => p !== path) });
      this.persistConversations(); this.renderMessenger();
    }, path => this.openPath(path));

    // Name the conversation on screen. The heading said "Chat" whatever was open, so there was nothing
    // anywhere to tell a reader which of seven conversations they were looking at.
    const heading = this.root.querySelector<HTMLElement>('.messenger-header h2');
    const openTitle = this.stored.conversations.find(
      (c) => c.id === this.activeConversation,
    )?.title;
    if (heading) heading.textContent = openTitle ?? (this.experienceMode === "simple" ? "Imbra" : t("app.chat"));
    // Read defensively, because this surface is the one that must work without the daemon. `this.state`
    // is only assigned from a successful workbench read, so on an offline start it is `undefined` and
    // every access here threw — the transcript came up blank while two conversations and their messages
    // sat in local storage, which is the exact situation the archive exists for.
    /*
     * The polled page and whatever the live stream has heard since, merged by id.
     *
     * The page is the authority and is listed first; live events add the ones it has not caught up to
     * yet. Deduplicated by event id, because the same event arrives on both routes within a second or
     * two of each other and a transcript that showed it twice would be worse than one that showed it
     * late.
     */
    const polled = this.state?.event_page?.events ?? [];
    const seen = new Set(polled.map((e) => e.event_id));
    const events = [...polled, ...[...this.live.values()].filter((e) => !seen.has(e.event_id))].sort(
      (a, b) => a.sequence - b.sequence,
    );
    this.attributeProblemToConversation();
    // Seen on every redraw, so a message that arrived is known to have arrived even after its event has
    // scrolled out of the window this page keeps; see `noteDeliveries`.
    this.steers = noteDeliveries(this.steers ?? [], events);
    this.renderRunControls();
    const entries = events.map(projectInteraction);
    /*
     * What the agent did, grouped by the run that did it.
     *
     * Live events carry full tool output. Completed runs also restore the gateway's saved excerpts
     * below, without putting large tool results in the browser's transcript storage.
     */
    const workers = new Map<string, readonly Worker[]>();
    const publishedWorkers = this.state?.session?.extensions?.["imbra.app:workers"];
    if (publishedWorkers && typeof publishedWorkers === "object" && !Array.isArray(publishedWorkers) && typeof publishedWorkers["run_id"] === "string") {
      const run = publishedWorkers["run_id"];
      workers.set(run, readWorkers(publishedWorkers, run));
    }
    const activity = new Map<string, Activity[]>();
    // A run counts as having done something if anyone did, including a delegate. See hasToolActivity.
    for (const run of new Set(
      events
        .filter(hasToolActivity)
        .map((e) => e.subject_id)
        .filter((id): id is string => typeof id === "string" && id !== ""),
    )) {
      const forRun = activityFrom(
        events
          .filter((e) => e.subject_id === run)
          .map((e) => ({
            eventType: e.event_type,
            payload: (e.payload ?? {}) as Record<string, unknown>,
            occurredAt: e.occurred_at,
          })),
      );
      if (forRun.length > 0) activity.set(run, forRun);
    }
    // A conversation is bound to supplied run/problem subjects or an unambiguous command cause.
    const causalRuns = new Map<string, Set<string>>();
    const eventById = new Map(events.map(event => [event.event_id, event]));
    for (const event of events) {
      if (!event.causation_id || !event.subject_id?.startsWith("run-")) continue;
      const runs = causalRuns.get(event.causation_id) ?? new Set<string>();
      runs.add(event.subject_id);
      causalRuns.set(event.causation_id, runs);
    }
    const conversationOf = (subjectId: string | null, eventId: string): string | null => {
      if (subjectId !== null && /^(run|problem)-.+/.test(subjectId)) return subjectId;
      // Approval events can have their own subject. Link them only through their supplied cause,
      // never through whichever unrelated problem happens to be on the workbench now.
      const cause = eventById.get(eventId)?.causation_id;
      const runs = cause ? causalRuns.get(cause) : undefined;
      return runs?.size === 1 ? [...runs][0]! : null;
    };
    let posts = postsFrom(entries, (entry) => ({
      problemId: conversationOf(entry.subjectId ?? null, entry.eventID),
      parentProblemId: entry.subjectId === this.state?.execution?.run_id
        ? this.state?.problem?.parent_problem_id ?? null : null,
    })).map(post => {
      const commandId = eventById.get(post.postId)?.causation_id;
      return commandId ? { ...post, commandId } : post;
    });

    // Selection controls what is shown, never which conversation owns an incoming event.
    const open = this.stored.conversations.find((c) => c.id === this.activeConversation);
    // Manifests arrive as their own events. Attached to the message they describe rather than shown
    // as messages themselves, because "what was this given" is a question about a message.
    //
    // Matched by run. Attaching only the newest to the newest message made "the context at *this*
    // point in the conversation" mean "the context right now" — the one position a reader can already
    // see — and every earlier message in the transcript had nothing to open.
    //
    // The *change* is preferred over the packet. A conversation's packets are mostly the same packet,
    // and "what is different since the last message" is the question somebody actually has — a
    // snapshot answers it only by comparison with the one before it. The daemon records the change
    // and keeps no snapshot, so this reads what it recorded rather than re-deriving it.
    const byRun = new Map<string, string>();
    const modelByRun = new Map<string, import("../model-connection-receipt.js").ModelConnectionReceipt>();
    const configurationByRun = new Map<string, import("../team-skills.js").ConfigurationReceipt>();
    const contextByRun = new Map<string, import("../context-view.js").ContextReceipt>();
    const filesByRun = new Map<string, Record<string, string>>();
    for (const event of events) {
      const run = event.subject_id;
      if (typeof run !== "string" || run === "") continue;
      if (event.event_type === "problem.submitted") {
        const receipt = configurationReceipt((event.payload as Record<string, unknown>)["team_skills"], run);
        if (receipt) configurationByRun.set(run, receipt);
        const model = modelConnectionReceipt((event.payload as Record<string, unknown>)["model_connection"], run, { id: event.event_id, streamId: event.stream_id, sequence: event.sequence });
        if (model) modelByRun.set(run, model);
      }
      if (event.event_type === "context_change") {
        if (contextByRun.get(run)?.type !== "snapshot") contextByRun.set(run, { type: "change", payload: event.payload as Record<string, unknown>, recordedEvent: { id: event.event_id, streamId: event.stream_id, sequence: event.sequence } });
        // Rendered from the change rather than read off it. The daemon no longer stores a prose copy
        // of what the structured fields already say -- `summary` is only present on events recorded
        // before that, and is preferred for those so old runs still read the way they were written.
        const payload = event.payload as Record<string, unknown>;
        const summary = String(payload["summary"] ?? "") || renderContextChange(payload);
        if (summary !== "") byRun.set(run, summary);
      } else if (event.event_type === "context_manifest" && !byRun.has(run)) {
        const packet = renderManifestPayload(event.payload as Record<string, unknown>);
        if (packet !== "") byRun.set(run, packet);
      }
      if (event.event_type === "context_manifest") {
        contextByRun.set(run, { type: "snapshot", payload: event.payload as Record<string, unknown>, recordedEvent: { id: event.event_id, streamId: event.stream_id, sequence: event.sequence } });
        const files = sourceFilesOf(event.payload);
        if (files) filesByRun.set(run, files);
      }
    }
    const usageByRun = tokenUsageByRun(events);
    const codingByRun = codingActivityByRun(events);
    const teamsByRun = teamReceiptsByRun(events, this.state?.session?.extensions?.["imbra.app:team_execution"]);
    const annotateContext = (post: Post): Post => {
      if (post.eventType === "assistant_text") {
        const files = post.subjectId ? filesByRun.get(post.subjectId) : undefined;
        return files ? { ...post, sourceFiles: files } : post;
      }
      if (post.eventType !== "problem.submitted") return post;
      const activity = post.subjectId ? codingByRun.get(post.subjectId) : undefined;
      if (activity && (post.codingActivity || activity.result || activity.jobs.length || activity.jobsUnavailable)) post = { ...post, codingActivity: mergeCodingActivity(post.codingActivity, activity)! };
      const tokenUsage = post.subjectId ? usageByRun.get(post.subjectId) : undefined;
      if (tokenUsage) post = { ...post, tokenUsage };
      const teamReceipt = post.subjectId ? teamsByRun.get(post.subjectId) : undefined;
      if (teamReceipt) post = { ...post, teamReceipt };
      const manifest = post.subjectId ? byRun.get(post.subjectId) : undefined;
      const contextReceipt = post.subjectId ? contextByRun.get(post.subjectId) : undefined;
      const configurationReceipt = post.subjectId ? configurationByRun.get(post.subjectId) : undefined;
      const modelConnectionReceipt = post.subjectId ? modelByRun.get(post.subjectId) : undefined;
      return manifest || contextReceipt || configurationReceipt || modelConnectionReceipt ? { ...post, ...(manifest ? { manifest } : {}), ...(contextReceipt ? { contextReceipt } : {}), ...(configurationReceipt ? { configurationReceipt } : {}), ...(modelConnectionReceipt ? { modelConnectionReceipt } : {}) } : post;
    };
    posts = [...posts.filter(post => !["model_group.updated", "model_group.finished", "model_target.started", "model_target.finished"].includes(post.eventType)),
      ...comparisonPosts(events, this.state?.session?.extensions?.["imbra.app:model_responses"])].map(annotateContext);

    const comparisonBindings = bindComparisonPosts(this.stored, posts);
    if (comparisonBindings !== this.stored) { this.stored = comparisonBindings; this.persistConversations(); }
    // Capture every known conversation before selecting the visible one. Navigating to another chat
    // or starting a new one must not discard an answer that is still arriving in the background.
    /*
     * A run's ending is kept even when it is not shown.
     *
     * The transcript of an open conversation is read from this archive, and the renderer decides
     * whether a run has closed — which is where "Did this answer you?" and "Track this plan" go — by
     * finding the run's ending among the posts it is given. A satisfied run ends with a bare
     * `run.finished`, which `worthShowing` rightly keeps off the screen; kept off the archive too, it
     * left every clean run unjudged and every plan untracked, while a run that was stopped or ran out
     * of time got both rows, because its ending had words.
     */
    const worthKeeping = posts.filter((post) => worthShowing(post) || RUN_ENDED.has(post.eventType));
    const previousArchive = this.archive;
    for (const conversation of this.stored.conversations) {
      // A context event can arrive after its submitted message left the rolling window.
      // Attach it to the archived message with the same run identity as well as current posts.
      const enriched = transcript(this.archive, conversation.id).flatMap(post => {
        const annotated = annotateContext(post);
        return annotated === post ? [] : [annotated];
      });
      this.archive = mergeTranscript(this.archive, conversation.id, [...enriched, ...postsForConversation(conversation, worthKeeping)]);
    }
    if (this.archive !== previousArchive) {
      this.noteArrivals(previousArchive);
      try {
        this.writeArchiveMerged();
      } catch {
        this.announce("Chat history could not be saved on this device. Keep this page open to retain the visible messages.", true);
      }
    }
    // Reopening a chat must not erase its evidence trail when live events have rolled away.
    // Only this conversation's completed runs are requested, never the current unrelated run.
    const workspaceRun = unthreadedRunID(this.state, this.stored.conversations, this.activeConversation, this.startingNew);
    if ((open || workspaceRun) && typeof this.gateway.getResearchRun === "function") {
      let history = recordedTools.get(this);
      if (!history) { history = new RecordedActivityCache(run => this.gateway.getResearchRun(run)); recordedTools.set(this, history); }
      const completed = new Set((open ? transcript(this.archive, open.id) : posts)
        .filter(post => RUN_ENDED.has(post.eventType) && post.subjectId && (open || post.subjectId === workspaceRun))
        .map(post => post.subjectId!));
      const stillVisible = () => open ? this.activeConversation === open.id :
        unthreadedRunID(this.state, this.stored.conversations, this.activeConversation, this.startingNew) === workspaceRun;
      for (const run of completed) {
        const saved = history.get(run);
        if (saved !== undefined) {
          const merged = new Map(saved.map(item => [item.id, item]));
          for (const item of activity.get(run) ?? []) {
            if (item.outcome !== "running" || !merged.has(item.id)) merged.set(item.id, item);
          }
          activity.set(run, [...merged.values()]);
          workers.set(run, history.workersFor(run));
        } else if (this.connected) {
          const cache = history;
          void history.restore(run).then(() => {
            if (cache.get(run) !== undefined && stillVisible()) this.scheduleMessengerRender();
          }).catch(() => { if (stillVisible()) this.announce("Saved tool history could not be loaded. Reconnect to retry.", true); });
        }
      }
    }
    this.restoreArchivedContext(open?.id ?? null, container);
    if (this.startingNew && !open) {
      renderMessengerView(container, [], this.roster(), {
        experience: this.experienceMode,
      detail: this.chatDetail,
        startTask: starter => this.startTask(starter),
        localResearch: this.teamExecution?.enabled() ? undefined : localResearchStarter(this.state?.session?.extensions ?? {}, this.addressable ?? []),
        me: "you",
        showAgentTraffic: this.showAgentTraffic,
        delegationDepth: this.delegationDepth(),
        scoped: false,
        pendingApprovals: [],
        waitingOn: [],
        artifactUrl: (id) => this.gateway.artifactUrl(id),
      });
      if (heading) heading.textContent = t("app.newConversation");
      return;
    }
    // Scoped whenever a conversation is open, including when it has no recorded subjects. Those are the
    // ones created before subjects were tracked; letting them fall through to the unfiltered transcript
    // meant seven differently-titled conversations all rendered one identical blob containing none of
    // their titles. A conversation that cannot show its own messages says so.
    if (open) {
      // Strict. Falling back to the unfiltered transcript when narrowing found nothing meant every
      // conversation whose subjects had scrolled out of the event window rendered the *same* global
      // blob — six differently-titled rows showing one identical transcript containing none of their
      // titles. A conversation that cannot show its own messages must say so, not show somebody else's.
      posts = withSourceFiles(transcript(this.archive, open.id));
      // Reconcile using the submitted request identity. Repeated text or nearby timestamps are not
      // evidence that two messages are the same request.
      const alreadyThere =
        this.pending?.commandId !== undefined &&
        posts.some(
          (post) =>
            post.author === "you" &&
            post.commandId === this.pending!.commandId,
        );
      if (this.pending && this.pending.conversationId === open.id && !alreadyThere) {
        posts = [
          ...posts,
          {
            postId: "pending",
            author: "you",
            kind: "utterance",
            eventType: "problem.submitted",
            summary: this.pending.text,
            occurredAt: this.pending.at,
            problemId: null,
            parentProblemId: null,
            addressedTo: null,
            status: "sending",
          },
        ];
      }
      // What was added to the run and has not reached the model yet, at the foot of the conversation
      // until it does; then it is shown where it arrived, from the run's own record.
      for (const steer of this.steers ?? []) {
        if (steer.delivered || steer.conversationId !== open.id) continue;
        posts = [...posts, {
          postId: `steer:${steer.id}`,
          author: "you",
          kind: "utterance",
          eventType: "steered",
          summary: steer.text,
          occurredAt: steer.at,
          problemId: null,
          parentProblemId: null,
          addressedTo: null,
          status: "waiting",
        }];
      }
    }
    // The transcript is a recent window over the event log, so it can begin part-way through a
    // streamed reply — the first message then opens mid-sentence, sometimes on a bare `**`. That
    // fragment is dropped and counted instead: half a sentence reads as the app having mangled it,
    // while a stated count reads as what it is.
    let omittedBefore = 0;
    const firstEvent = events[0];
    if (!open && firstEvent?.event_type === "assistant_text") {
      const cut = posts.findIndex((p) => p.eventType !== "assistant_text");
      // Only a *leading* fragment is dropped. When the whole window happens to be replies — which is
      // ordinary once a conversation runs long — `cut === -1`, and treating that as "all of it is a
      // fragment" emptied the transcript completely: every answer the agent had given, gone, with the
      // panel reporting that nothing had been said.
      if (cut > 0) {
        omittedBefore = cut;
        posts = posts.slice(cut);
      }
    }
    if (!open) {
      const found = withAskedQuestions(posts, askedTurns);
      posts = found.posts;
      for (const run of found.missing) {
        if (askingTurns.has(run)) continue;
        askingTurns.add(run);
        void Promise.resolve().then(() => this.gateway.runTurn(run)).then(
          (turn) => { askedTurns.set(run, turn); this.renderMessenger(); },
          // Not asked again: a daemon that cannot say which question this answered will not say later.
          () => { askedTurns.set(run, null); },
        ).finally(() => askingTurns.delete(run));
      }
    }
    const scope = new Set(open?.problemIds ?? []);
    // Every approval, whichever conversation is open: the Dock says what waits anywhere.
    waitingOnYou(this.state?.approvals ?? []);
    const approvals = (this.state?.approvals ?? []).filter(approval => !open || scope.has(approval.command_id));
    // This gateway always runs without tools. The full trace still includes its budget diagnostics.
    if (this.root.dataset?.["localText"] && this.chatDetail !== "full") {
      posts = posts.filter(post => post.eventType !== "session.toolless");
    }
    renderMessengerView(container, threadsFrom(posts), this.roster(), {
      experience: this.experienceMode,
      detail: this.chatDetail,
      startTask: starter => this.startTask(starter),
      localResearch: this.teamExecution?.enabled() ? undefined : localResearchStarter(this.state?.session?.extensions ?? {}, this.addressable ?? []),
      draftEvidenceReview: text => {
        const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
        if (!input) return;
        if (input.value.trim()) { this.announce("Your draft is still here. Send or clear it before drafting review questions."); return; }
        input.value = text; input.dispatchEvent(new Event("input", { bubbles: true })); input.focus();
      },
      // What `authorOf` calls the reader. Matching on the principal id would never fire: posts are
      // projected from events, which carry an event type rather than a principal.
      me: "you",
      showAgentTraffic: this.showAgentTraffic,
      delegationDepth: this.delegationDepth(),
      // What the agent did, under the message that asked for it — the twenty-five seconds that used
      // to be a spinner.
      activity, workers,
      liveRun: this.liveRunHere()?.runId ?? null,
      scoped: open !== undefined,
      judgeReply: (runId, delivered) => this.sendVerdict(runId, delivered, "reply_row"),
      trackPlan: (runId, objective, text) => this.trackPlanFromReply(runId, objective, text),
      continueRun: (text) => this.continueFromComposer(text),
      // The question back in the box, where the model can be changed before it is sent again.
      askAgain: (text) => { this.offerToComposer(text, t("journey.askAgainReady")); },
      // The files each message carried, drawn under it; formats nothing reads offer to be taught.
      fileSource: (path) => this.chatFileSource(path),
      teachFormat: (path) => void this.teachFormat(path),
      decideFormat: (proposalId, use) => void this.adminCommand(use ? "format.approve" : "format.discard", { proposal_id: proposalId },
        { done: t(use ? "chat.readerInstalled" : "chat.readerDiscarded"), failed: t("chat.readerDecisionFailed") }),
      openProposals: this.openFormatProposals(),
      unconfirmed: open !== undefined && (open.commandIds ?? []).length > 0 && (open.problemIds ?? []).length === 0,
      pendingApprovals: approvals.map((a) => a.approval_id),
      // What the daemon is actually blocked on. Shown in the conversation because that is where the
      // person who asked the question is looking while it says "Sending…".
      /*
       * Everything the Activity card is given, because it is the same decision.
       *
       * The chat card offered "Deny" and "Allow once" and said nothing about what was being granted,
       * when it lapses, or that it cannot be undone -- while the same approval in Activity said all
       * three and offered two more ways to answer. The chat is the default view, so the reduced
       * version is the one most people decide from, and the sentence it dropped is the safety one.
       */
      waitingOn: approvals.map((a) => ({
        id: a.approval_id,
        action: a.action,
        reason: a.reason,
        expires: a.expires_at ?? null,
        effects: effectsInWords(a.requested_authority.allowed_effects),
        // Said where there is something that could need undoing: an approval for nothing outside the run
        // was told it had "no recorded way to undo it", which made a harmless step read as a risk -- and so
        // was one only to read files, such as handing a picture to a specialist to look at.
        ...(typeof a.rollback === "string" ? { rollback: a.rollback }
          : a.requested_authority.allowed_effects.every((effect) => effect === "pure" || effect === "read") ? {} : { rollback: t("chat.noRecordedUndo") }),
        standing: standingTool(a.requested_authority.allowed_effects),
      })),
      // Your own record of refusing this exact thing, shown beside the decision rather than only in a
      // panel under Settings nobody opens mid-run. Read from the same document the approvals came in,
      // so it cannot disagree with what the Settings panel says.
      refusedBefore: readLearning(
        this.state?.session?.extensions?.["imbra.app:learning"],
      ).conclusions,
      omittedBefore,
      // The daemon's own artifact route. The client knows where the gateway is; the view does not, and
      // should not have to guess.
      artifactUrl: (id) => this.gateway.artifactUrl(id),
    });
    /*
     * Follow the bottom, but only for a reader who is already there.
     *
     * Anchoring unconditionally is right for a transcript that changes when a message lands and wrong
     * for one that changes as an answer is written: with the live stream in place this re-renders many
     * times a second, so scrolling up to re-read something during a run was undone before the eye
     * arrived. Every messenger resolves this the same way, and so does this one — a reader at the
     * bottom is following, and a reader who has scrolled away is reading.
     *
     * Measured before the render, because the render is what changes the height.
     */
    // Re-appended after every redraw. The transcript is rebuilt from the event page, and a plan edit
    // is not an event — so without this the first heartbeat erased the record of what was just typed.
    this.renderPlanPosts();
    follower.settle(held);
  },

  /**
   * Wire the "add a folder" control.
   *
   * Two ways in, because there are two kinds of user. Typing a path always works. Dropping a folder is
   * what people actually do — and in the desktop shell a dropped item carries a real filesystem path,
   * which a browser will not give up. Where the path is unavailable the drop is refused *with the
   * reason*, rather than appearing to work and silently doing nothing.
   */
  /**
   * The control for agent-to-agent traffic.
   *
   * A checkbox rather than a hidden setting: the transcript already states how many messages are
   * withheld, and a count somebody cannot act on is an irritation rather than an explanation.
   */
  bindAgentTraffic(): void {
    const toggle = this.root.querySelector<HTMLInputElement>("#show-agent-traffic");
    if (!toggle) return;
    toggle.checked = this.showAgentTraffic;
    toggle.addEventListener("change", () => {
      this.showAgentTraffic = toggle.checked;
      try {
        window.localStorage?.setItem("imbra.show_agent_traffic", String(toggle.checked));
      } catch {
        // A browser refusing storage is not a reason to refuse the toggle; it just will not be
        // remembered next time.
      }
      this.renderMessenger();
      // Said, because the change happens somewhere the person may not be looking. Every other control
      // on this screen announces what it did; this one silently rewrote the transcript, so the last
      // thing a screen reader had heard was whatever the *previous* control announced — which read as
      // this checkbox having done that instead.
      this.announce(
        toggle.checked
          ? "Showing what the agents said to each other."
          : "Hiding what the agents said to each other.",
      );
    });
  },
});
