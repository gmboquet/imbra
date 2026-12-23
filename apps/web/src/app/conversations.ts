import { count } from "../presentation.js";
import { restoreContextHistory } from "../context-history.js";
import { PARAMETERS_KEY, readParameters } from "../request-parameters.js";
import { projectDeletionEffect, type Conversation } from "../conversations.js";
import {
  archived as withArchived,
  asJson,
  asMarkdown,
  deleted as withoutConversation,
  deletionEffect,
  exportName,
  forgotten,
  groupedIntoNewTopic,
  renamed,
  toggledTopic,
} from "../conversation-actions.js";
import { closeRowMenu, openRowMenu, type MenuSection } from "../row-menu.js";
import { renderConversationHeader, renderConversationList } from "../conversation-view.js";
import {
  EMPTY as NO_CONVERSATIONS,
  deleteProject,
  newProject,
  mergeStored,
  readStoredIfAny,
  storedKey,
  upsert,
  writeStored,
  type Stored,
} from "../conversation-store.js";
import {
  archiveKey,
  merge as mergeTranscript,
  readArchive,
  transcript,
  writeArchive,
} from "../transcript-archive.js";
import { t } from "../i18n.js";
import { encodeModelChoice, resolvePolicy } from "../chat-policy.js";
import { install } from "./core.js";
import { forget, nowRFC3339, trimLive } from "./support.js";

/*
 * The chat list and each conversation's own state: opening, filing, archiving, marking read, and
 * keeping two windows of the same workspace in step.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    renderConversations(): void;
    showChatMarks(conversations: readonly Conversation[]): void;
    bindConversations(): void;
    openConversation(id: string | null): void;
    draftTexts?: Map<string | null, string>;
    draftFiles?: Map<string | null, WorkbenchApp["attachments"]>;
    restoreConversationSelection(): void;
    saveConversationSelection(): void;
    bindConversationHeader(): void;
    openConversationMenu(id: string, at: { x: number; y: number }, from: HTMLElement | null): void;
    persistConversations(): boolean;
    pruneOrphanTranscripts(): void;
    markOpenedRead(): void;
    writeArchiveMerged(): void;
    followOtherTabs(): void;
    restoreArchivedContext(conversationId: string | null, container: HTMLElement): void;
  }
}

install({
  /** The history list, its project filter, and the search over both titles and participants. */
  renderConversations(): void {
    if (this.durableChat?.enabled()) { this.durableChat.renderList(); return; }
    const header = this.root.querySelector<HTMLElement>("#conversation-header");
    if (header) {
      renderConversationHeader(
        header,
        this.stored.conversations.find((c) => c.id === this.activeConversation),
        this.stored.projects,
      );
    }
    const container = this.root.querySelector<HTMLElement>("#conversation-list");
    if (!container) return;
    /*
     * Waiting, from the decisions the daemon is holding, at the moment of drawing.
     *
     * The list sorts anything waiting on a person to the top and says "1 waiting" on it, and nothing
     * ever set the count: a conversation whose run had stopped for an approval sat under a newer idle
     * one with no mark, while its own transcript said "This is waiting for you" and Activity counted
     * it. Derived rather than stored, because a stored count is wrong the moment the decision is made
     * somewhere else — in Activity, on another device, or by the run ending.
     */
    const approvals = this.state?.approvals ?? [];
    const shown = this.stored.conversations.map((conversation) => {
      const runs = new Set(conversation.problemIds ?? []);
      const waiting = approvals.filter((approval) => runs.has(approval.command_id)).length;
      return waiting === conversation.waiting ? conversation : { ...conversation, waiting };
    });
    renderConversationList(container, shown, {
      filter: this.conversationFilter,
      projects: this.stored.projects,
      activeId: this.activeConversation,
      // Which conversations still have something to show — from the archive, which is the only place
      // an older conversation's messages survive.
      //
      // The one being read counts as readable whatever the archive holds. The archive is written by
      // the render *after* this one, so a conversation created a second ago was marked "its messages
      // are gone" while displaying them — the list called the open conversation a loss on the same
      // screen that was showing it.
      readable: new Set(
        this.stored.conversations
          .filter((c) => (this.archive[c.id]?.length ?? 0) > 0 || c.id === this.activeConversation)
          .map((c) => c.id),
      ),
      expanded: this.expandedConversations,
      attachedProjects: this.resolveAttachedProjects(shown),
    });
    this.showChatMarks(shown);
  },

  /**
   * What is waiting in Chat, where it can be seen from anywhere.
   *
   * Unread and waiting counts were shown only on the row, so a reply to a conversation the list was
   * filtered away from — or one arriving while another view was open — left no mark on the page at all.
   * The rail's Chat tab carries how many conversations need attention, and so does the window title.
   */
  showChatMarks(conversations: readonly Conversation[]): void {
    const needing = conversations.filter((c) => c.archivedAt === undefined && (c.unread > 0 || c.waiting > 0)).length;
    const tab = this.root.querySelector<HTMLElement>("#tab-messenger");
    if (tab) {
      let badge = tab.querySelector<HTMLElement>(".nav-badge");
      if (needing > 0) {
        if (badge === null) {
          badge = document.createElement("span");
          badge.className = "nav-badge";
          tab.append(badge);
        }
        const said = String(needing);
        if (badge.textContent !== said) badge.textContent = said;
        tab.setAttribute("aria-description", (needing === 1 ? t("app.needsAttention", { count: count(needing, t("app.conversation")) }) : t("app.needAttention", { count: count(needing, t("app.conversation")) })));
      } else {
        badge?.remove();
        tab.removeAttribute("aria-description");
      }
    }
    if (typeof document !== "undefined" && typeof document.title === "string") {
      this.baseTitle ??= document.title.replace(/^\(\d+\) /, "");
      const title = needing > 0 ? `(${needing}) ${this.baseTitle}` : this.baseTitle;
      if (document.title !== title) document.title = title;
    }
  },

  bindConversations(): void {
    const list = this.root.querySelector<HTMLElement>("#conversation-list");
    const query = this.root.querySelector<HTMLInputElement>("#conversation-query");
    const fresh = this.root.querySelector<HTMLButtonElement>("#conversation-new");

    /*
     * The keyboard, on controls that already claim to be buttons.
     *
     * Every conversation row carries `role="button"` and `tabindex="0"`, so somebody moving through the
     * page with Tab lands on each one — and pressing Enter did nothing at all. A row that announces itself
     * as a button and then refuses to be pressed is worse than a plain list item: it invites the action
     * and swallows it, and the conversation list was unusable without a mouse.
     *
     * Space is included because that is the other key a button answers to, and it is prevented from
     * scrolling the page underneath, which is what it would otherwise do.
     */
    list?.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key !== "Enter" && key !== " ") return;
      const target = event.target as HTMLElement | null;
      const row = target?.closest<HTMLElement>("[data-conversation-id]");
      if (!row) return;
      event.preventDefault();
      row.click();
    });


    list?.addEventListener("click", (event) => {
      if (this.durableChat?.enabled()) return;
      const target = event.target as HTMLElement;
      /*
       * Making a project, and putting a conversation in one.
       *
       * R10's whole apparatus existed and neither of these did: `newProject` and `deleteProject` had
       * no callers, so the filter bar could only ever offer "All" and nothing could be filtered by.
       * Handled before the filter click below, because both controls sit inside the list.
       */
      const newProjectButton = target.closest<HTMLElement>("[data-new-project]");
      if (newProjectButton) {
        /*
         * An input, not a `prompt`.
         *
         * This called `window.prompt` and a Tauri webview implements no `WKUIDelegate`, so no dialog
         * ever appeared, the call returned null, and the guard below it returned — pressing "New
         * project" in the desktop shell did nothing at all and said nothing about it. The same shape
         * of bug the retire button already fixed once, in a second place.
         */
        const bounds = newProjectButton.getBoundingClientRect();
        openRowMenu(
          [
            {
              title: "New topic",
              items: [],
              entry: {
                placeholder: "Name it, then press Enter",
                label: "Name a new topic",
                run: (name) => {
                  // With the conversation being read in it (`groupedIntoNewTopic`).
                  const made = groupedIntoNewTopic(this.stored, name, this.activeConversation);
                  this.stored = made.stored;
                  this.persistConversations();
                  // Filtered to it at once, so what is started next goes in too.
                  this.conversationFilter = { ...this.conversationFilter, projectId: made.project.id };
                  this.renderConversations();
                  this.announce(made.filed
                    ? `Topic "${name}" created, with this conversation in it. Chats started while it is chosen go in too.`
                    : `Topic "${name}" created. Chats started while it is chosen go into it.`);
                  closeRowMenu();
                },
              },
            },
          ],
          { x: bounds.left, y: bounds.bottom },
          newProjectButton,
          t("app.newTopic"),
        );
        return;
      }
      if (target.closest<HTMLElement>("[data-show-archived]")) {
        const { includeArchived, ...rest } = this.conversationFilter;
        this.conversationFilter = includeArchived ? rest : { ...rest, includeArchived: true };
        this.renderConversations();
        this.announce(includeArchived ? "Archived conversations are hidden again." : "Archived conversations are shown, marked Archived.");
        return;
      }
      const removing = target.closest<HTMLElement>("[data-delete-project]");
      if (removing) {
        const id = removing.dataset["deleteProject"] ?? "";
        const topic = this.stored.projects.find((project) => project.id === id);
        if (!topic) return;
        const bounds = removing.getBoundingClientRect();
        openRowMenu(
          [
            {
              title: `Delete “${topic.name}”`,
              items: [
                {
                  label: "Delete topic",
                  kind: "danger" as const,
                  detail: projectDeletionEffect(id, this.stored.conversations),
                  run: () => {
                    this.stored = deleteProject(this.stored, id);
                    this.persistConversations();
                    const { projectId: _gone, ...rest } = this.conversationFilter;
                    this.conversationFilter = rest;
                    this.renderConversations();
                    this.announce(`Deleted the topic “${topic.name}”. The conversations in it are still in the list.`);
                    closeRowMenu();
                  },
                },
              ],
            },
          ],
          { x: bounds.left, y: bounds.bottom },
          removing,
          t("app.deleteTheTopic", { name: topic.name }),
        );
        return;
      }
      const project = target.closest<HTMLElement>("[data-project]");
      if (project) {
        const id = project.dataset["project"];
        // An empty value is the "All" button, which clears rather than filtering on the empty string.
        // Rebuilt rather than spread with undefined: under exactOptionalPropertyTypes an explicit
        // `projectId: undefined` is a different thing from an absent one, and only absent means "all".
        // Everything else the filter holds is carried, the search and whether archived ones are shown.
        const { projectId: _previous, ...rest } = this.conversationFilter;
        this.conversationFilter = { ...rest, ...(id ? { projectId: id } : {}) };
        this.renderConversations();
        return;
      }
      // Before the row, because the button sits inside one and opening the conversation is not what
      // pressing it means.
      const menu = target.closest<HTMLElement>("[data-conversation-menu]");
      if (menu) {
        const bounds = menu.getBoundingClientRect();
        this.openConversationMenu(menu.dataset["conversationMenu"] ?? "", { x: bounds.right, y: bounds.bottom }, menu);
        return;
      }
      const expand = target.closest<HTMLElement>("[data-conversation-expand]");
      if (expand) {
        const id = expand.dataset["conversationExpand"] ?? "";
        if (this.expandedConversations.has(id)) this.expandedConversations.delete(id);
        else this.expandedConversations.add(id);
        this.renderConversations();
        return;
      }
      const openFile = target.closest<HTMLElement>("[data-open-file]");
      if (openFile) {
        this.openFilePreview(openFile.dataset["openFile"] ?? "");
        return;
      }
      const openProject = target.closest<HTMLElement>("[data-open-project]");
      if (openProject) {
        const conversationId = openProject.closest<HTMLElement>("[data-conversation-id]")?.dataset["conversationId"];
        const projectId = openProject.dataset["openProject"];
        if (conversationId && projectId) this.revealPanel("project", { conversationId, projectID: projectId });
        return;
      }
      const row = target.closest<HTMLElement>("[data-conversation-id]");
      if (row) this.openConversation(row.dataset["conversationId"] ?? null);
    });

    /*
     * Right-click, which is the gesture people try first on a list of anything.
     *
     * The browser's own menu is prevented only where there is one of ours to show instead — a
     * right-click on the search field or the empty area below the list keeps the menu that lets
     * somebody paste, and taking that away to replace it with nothing is a worse list than one with
     * no context menu at all.
     */
    list?.addEventListener("contextmenu", (event) => {
      if (this.durableChat?.enabled()) return;
      const row = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-conversation-id]");
      const id = row?.dataset["conversationId"];
      if (!id) return;
      event.preventDefault();
      const pointer = event as MouseEvent;
      this.openConversationMenu(id, { x: pointer.clientX, y: pointer.clientY }, row ?? null);
    });

    query?.addEventListener("input", () => {
      if (this.durableChat?.enabled()) { this.durableChat.search(query.value); return; }
      const { query: _previous, ...rest } = this.conversationFilter;
      this.conversationFilter = { ...rest, ...(query.value ? { query: query.value } : {}) };
      this.renderConversations();
    });

    fresh?.addEventListener("click", () => {
      if (this.durableChat?.enabled()) { this.durableChat.newChat(); this.root.querySelector<HTMLElement>("#messenger-input")?.focus(); return; }
      // Through `openConversation`, not around it. Setting `activeConversation` directly skipped every
      // piece of feedback that lives in that method — the emptied pane, the "New conversation" heading,
      // the announcement — so the button kept showing the previous conversation's messages and read as
      // broken. Two ways to open a conversation is one way too many.
      //
      // Nothing is stored until something is said: an empty conversation created on a click is a row
      // somebody then has to tidy away, and the list fills with them.
      // A search is cleared first. What is about to be written cannot match a filter typed before it
      // existed, so leaving one on hides the new conversation the moment it is created — the list said
      // "Nothing matches." while the composer waited for a message to put in a conversation nobody
      // could see. The project filter is deliberately kept, because that one is a statement about
      // where new work belongs; a search is a statement about what somebody was looking for.
      const search = this.root.querySelector<HTMLInputElement>("#conversation-query");
      if (search?.value) {
        search.value = "";
        const { query: _dropped, ...rest } = this.conversationFilter;
        this.conversationFilter = rest;
      }
      this.openConversation(null);
      this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    });
  },

  // Drafts and the selected chat belong to this tab and this workspace. Never write file
  // handles, thumbnails, skill selections, or unsent text into the shared transcript store.
  saveConversationSelection(): void {
    if (this.durableChat?.enabled()) return;
    const drafts = this.draftTexts ??= new Map();
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (input && !input.readOnly) {
      if (input.value) drafts.set(this.activeConversation, input.value);
      else drafts.delete(this.activeConversation);
    }
    const listed = new Set(this.stored.conversations.map(c => c.id));
    for (const id of this.localFolders?.keys() ?? []) if (id !== null && !listed.has(id)) this.localFolders?.delete(id);
    for (const id of drafts.keys()) if (id !== null && !listed.has(id)) drafts.delete(id);
    for (const [id, files] of this.draftFiles ?? []) {
      if (id === null || listed.has(id)) continue;
      files.forEach(forget);
      this.draftFiles?.delete(id);
    }
    try {
      window.sessionStorage.setItem(storedKey(this.gateway.workspace), JSON.stringify({
        active: this.activeConversation, startingNew: this.startingNew, drafts: [...drafts],
        ...(this.activeConversation === null && !this.unsavedPolicy?.workingFolder ? {
          pendingChoice: { model: this.unsavedPolicy?.model, approvalMode: this.unsavedPolicy?.approvalMode,
            executionProfile: this.unsavedPolicy?.executionProfile, knowledge: this.unsavedPolicy?.knowledge },
        } : {}),
      }));
    } catch { /* Switching chats still works when this tab has no storage. */ }
  },

  restoreConversationSelection(): void {
    const conversations = this.stored.conversations;
    this.activeConversation = [...conversations].filter(c => !c.archivedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id ?? null;
    this.draftTexts = new Map();
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(storedKey(this.gateway.workspace)) ?? "null");
      const valid = (id: unknown) => id === null || conversations.some(c => c.id === id);
      if (saved && valid(saved.active)) {
        this.activeConversation = saved.active;
        // An unthreaded workspace run and an intentionally empty chat both
        // have no selected conversation. Only New chat hides that run.
        this.startingNew = saved.active === null && saved.startingNew === true;
        const pick = saved.pendingChoice;
        if (saved.active === null && pick && typeof pick === "object") {
          this.unsavedPolicy = {};
          if (typeof pick.model === "string" && /^[a-z0-9][a-z0-9_.:@/-]{0,127}$/i.test(pick.model)) this.unsavedPolicy.model = pick.model;
          if (pick.approvalMode === "manual" || pick.approvalMode === "auto") this.unsavedPolicy.approvalMode = pick.approvalMode;
          if (typeof pick.executionProfile === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(pick.executionProfile)) this.unsavedPolicy.executionProfile = pick.executionProfile;
          if (pick.knowledge === "none" || pick.knowledge === "all") this.unsavedPolicy.knowledge = pick.knowledge;
        }
      }
      if (Array.isArray(saved?.drafts)) {
        for (const row of saved.drafts) {
          if (Array.isArray(row) && valid(row[0]) && typeof row[1] === "string") this.draftTexts.set(row[0], row[1]);
        }
      }
    } catch { /* A missing or damaged tab record never prevents opening chat. */ }
    const draft = this.draftTexts.get(this.activeConversation);
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (draft && input && !input.readOnly && !this.durableChat?.enabled()) {
      input.value = draft;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (typeof window !== "undefined") window.addEventListener?.("pagehide", () => this.saveConversationSelection());
  },

  openConversation(id: string | null): void {
    const previous = this.activeConversation;
    const switching = previous !== id && !this.durableChat?.enabled();
    const removed = previous !== null && !this.stored.conversations.some(c => c.id === previous);
    if (switching && !removed && (this.pendingImports > 0 || this.sendWhenRead || this.skillComposer?.selection().length ||
      this.attachments?.some(file => file.state === "reading" || (this.sending && !this.runAccepted)))) {
      this.announce(t("chat.draftStillHere"), true);
      return;
    }
    if (switching) {
      this.saveConversationSelection();
      const files = this.draftFiles ??= new Map();
      if (this.attachments?.length) {
        if (removed) this.attachments.forEach(forget);
        else files.set(previous, this.attachments);
      }
      if (removed) {
        this.sendWhenRead = false;
        this.skillComposer?.accepted(this.skillComposer.selection());
      }
      this.attachments = files.get(id) ?? [];
      files.delete(id);
      this.mentionedImageModel = null;
      this.managedAgentSelection = null;
    }
    const history = this.root.querySelector<HTMLButtonElement>("#conversation-toggle");
    const wasBrowsing = history?.getAttribute("aria-expanded") === "true";
    history?.setAttribute("aria-expanded", "false");
    this.root.dataset["mobileHistory"] = "closed";
    if (this.activeConversation === null) this.localFolders?.delete(null);
    this.activeConversation = id;
    this.startingNew = id === null;
    // The typed plan grammar's own record — scoped to whichever conversation is open now (see
    // `planScope`), so switching conversations shows that one's plan exchanges and banner, not the
    // previous conversation's. `renderMessenger`, below, re-appends the reloaded posts on its own.
    this.loadPlanPosts();
    this.renderPlanBanner();
    if (id === null) {
      // Nothing is open, so nothing is shown. Leaving the previous conversation's 22 messages on screen
      // meant somebody typing a follow-up believed they were continuing the thread in front of them,
      // when they were in fact starting with no context at all.
      // Starting a new conversation changed nothing on screen — the previous thread stayed, no row was
      // selected, and there was no way to tell anything had happened until a message was committed to
      // it. Saying so is the whole feedback.
      this.announce("New conversation. Type below to start it.");
    }
    // Whatever was picked for a conversation that was never started goes with it.
    this.unsavedPolicy = {};
    /*
     * The conversation's own choices, restored with it.
     *
     * Both were app-level and global before this: opening a conversation that had been set to a named
     * model left whatever the previous conversation was using, so the line under the composer named a
     * model the reader had not chosen for the thread they were looking at. Absent on the record means
     * "follow the settings default", which is a different fact from having chosen that same value.
     */
    const policy = resolvePolicy(this.stored.conversations.find((c) => c.id === id) ?? null, this.policyDefaults());
    this.chosenModel = encodeModelChoice(policy.model);
    this.approvalMode = policy.approval;
    this.knowledgeScope = policy.knowledge;
    this.restoreExecutionEnvironment();
    if (switching) {
      const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
      if (input) {
        input.value = this.draftTexts?.get(id) ?? "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      this.renderAttachments();
      this.saveConversationSelection();
    }

    const found = this.stored.conversations.find((c) => c.id === id);
    if (found && found.unread > 0) {
      // Read on open, which is what opening means. Left to a later event it would sit unread while
      // being looked at.
      this.stored = upsert(this.stored, { ...found, unread: 0 });
      this.persistConversations();
    }
    this.renderConversations();
    // The transcript, not only the list. Selecting a conversation used to change which row was current
    // and leave the messages untouched, so clicking one looked like it did nothing.
    this.renderMessenger();
    /*
     * And the line under the box, which says what those choices are. It kept the last conversation's
     * until something was typed: a new chat opened from a comparison said "2 models · in turn" over a
     * message that went to one model (2026-10-01).
     */
    if (this.workbench) { this.renderResearch(); void this.loadResearchRun(); }
    this.showRoute();
    if (wasBrowsing) this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
  },

  /**
   * Filing the open conversation, and taking it out again.
   *
   * Bound to the header rather than to list rows: filtering to a project hides every conversation
   * that is not already in it, so a control on the rows could only ever remove things.
   */
  bindConversationHeader(): void {
    const header = this.root.querySelector<HTMLElement>("#conversation-header");
    header?.addEventListener("change", (event) => {
      const select = (event.target as HTMLElement | null)?.closest<HTMLSelectElement>("[data-file]");
      const id = select?.dataset["file"];
      if (!select || !id) return;
      const choice = select.value;
      select.value = "";
      const conversation = this.stored.conversations.find((c) => c.id === id);
      if (!conversation || choice === "") return;

      if (choice === "new") {
        /*
         * The second `window.prompt` in this file, and dead for the same reason as the first: no
         * dialog in a Tauri webview, a null return, and a "New project…" option that selected itself
         * back to blank and did nothing. An input anchored to the control it came from instead.
         */
        const bounds = select.getBoundingClientRect();
        openRowMenu(
          [
            {
              title: "New topic",
              items: [],
              entry: {
                placeholder: "Name it, then press Enter",
                label: "Name a new topic",
                run: (name) => {
                  const project = newProject(name);
                  this.stored = { ...this.stored, projects: [...this.stored.projects, project] };
                  this.stored = toggledTopic(this.stored, id, project.id);
                  this.persistConversations();
                  this.renderConversations();
                  this.announce(`Filed under a new topic, "${name}".`);
                  closeRowMenu();
                },
              },
            },
          ],
          { x: bounds.left, y: bounds.bottom },
          select,
          t("app.newTopic"),
        );
        return;
      }
      const projectId = choice;
      if (conversation.projectIds.includes(projectId)) return;
      this.stored = upsert(this.stored, {
        ...conversation,
        projectIds: [...conversation.projectIds, projectId],
      });
      this.persistConversations();
      this.renderConversations();
      const name = this.stored.projects.find((p) => p.id === projectId)?.name ?? "the project";
      this.announce(`Filed under ${name}.`);
    });
    header?.addEventListener("click", (event) => {
      const chip = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-unfile]");
      const projectId = chip?.dataset["unfile"];
      const conversation = this.stored.conversations.find((c) => c.id === this.activeConversation);
      if (!projectId || !conversation) return;
      this.stored = upsert(this.stored, {
        ...conversation,
        projectIds: conversation.projectIds.filter((p) => p !== projectId),
      });
      this.persistConversations();
      this.renderConversations();
      const name = this.stored.projects.find((p) => p.id === projectId)?.name ?? "the project";
      this.announce(`Taken out of ${name}.`);
    });
  },

  /**
   * Everything a reader can do to one conversation from the list.
   *
   * Assembled here rather than in the view because every item is an act on stored state, and the view
   * is the one part of this that must stay able to render a list it cannot change.
   *
   * Nothing in it opens a native dialog. A Tauri webview implements no `WKUIDelegate`, so `prompt`
   * and `confirm` return falsy without ever appearing. Renaming is an input in the menu and deleting
   * is a second press, which is the pattern the retire button settled on for the same reason.
   */
  openConversationMenu(id: string, at: { x: number; y: number }, from: HTMLElement | null): void {
    const conversation = this.stored.conversations.find((c) => c.id === id);
    if (!conversation) return;
    const held = this.archive[id] ?? [];

    const apply = (next: Stored, said: string): void => {
      this.stored = next;
      this.persistConversations();
      this.renderConversations();
      this.announce(said);
    };

    const save = (name: string, text: string, type: string): void => {
      const url = URL.createObjectURL(new Blob([text], { type }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.announce(`Exported “${conversation.title}” as ${name}.`);
    };

    /*
     * What is on the clipboard, since nothing here can share.
     *
     * There is no share endpoint, no link a conversation can be reached by and nobody to send one to,
     * so an item called "Share" would be a promise the runtime cannot keep. Copying the transcript is
     * the part of sharing that actually works, and it is named for what it does.
     */
    const copy = (): void => {
      const text = asMarkdown(conversation, held, this.stored.projects);
      void navigator.clipboard
        ?.writeText(text)
        .then(() => this.announce(`Copied “${conversation.title}” to the clipboard as Markdown.`))
        .catch(() => this.announce("The clipboard is not available here. Use Export instead.", true));
    };

    const sections: MenuSection[] = [
      {
        items: [
          {
            label: "Copy as Markdown",
            // Said only when it matters. A conversation older than the archive copies out as a
            // heading and nothing else, and finding that out from an empty clipboard is worse.
            ...(held.length === 0 ? { detail: "Only the heading; no messages are held" } : {}),
            run: copy,
          },
          {
            label: "Export as Markdown",
            run: () => save(exportName(conversation, "md"), asMarkdown(conversation, held, this.stored.projects), "text/markdown"),
          },
          {
            label: "Export as JSON",
            run: () => save(exportName(conversation, "json"), asJson(conversation, held, this.stored.projects), "application/json"),
          },
        ],
        entry: {
          placeholder: "Rename this conversation",
          label: "Rename this conversation",
          value: conversation.title,
          run: (title) => {
            apply(renamed(this.stored, id, title), `Renamed to “${title.trim()}”.`);
            closeRowMenu();
          },
        },
      },
      {
        title: "Topics",
        items: this.stored.projects.map((project) => ({
          label: project.name,
          kind: "checkbox" as const,
          checked: conversation.projectIds.includes(project.id),
          run: () => {
            const inIt = conversation.projectIds.includes(project.id);
            apply(
              toggledTopic(this.stored, id, project.id),
              inIt ? `Removed from “${project.name}”.` : `Filed under “${project.name}”.`,
            );
            // Reopened rather than closed, so several can be ticked in one visit — and rebuilt from
            // the new state, because the tick that was just made has to show.
            this.openConversationMenu(id, at, from);
            return false;
          },
        })),
        entry: {
          placeholder: "New topic…",
          label: "Name a new topic",
          run: (name) => {
            const project = newProject(name);
            this.stored = {
              ...toggledTopic({ ...this.stored, projects: [...this.stored.projects, project] }, id, project.id),
            };
            this.persistConversations();
            this.renderConversations();
            this.announce(`Topic “${name}” created, with this conversation in it.`);
            this.openConversationMenu(id, at, from);
          },
        },
      },
      {
        items: [
          conversation.archivedAt === undefined
            ? {
                label: "Archive",
                detail: "Hidden from the list; nothing is lost",
                run: () => apply(withArchived(this.stored, id, nowRFC3339()), `Archived “${conversation.title}”.`),
              }
            : {
                label: "Unarchive",
                run: () => apply(withArchived(this.stored, id, null), `“${conversation.title}” is back in the list.`),
              },
          {
            label: "Delete",
            kind: "danger" as const,
            detail: deletionEffect(conversation, held),
            run: () => {
              const title = conversation.title;
              /*
               * Where focus goes: the row after this one, or the one before, as the list shows them.
               *
               * The menu hands focus back to the button that opened it, which a delete removes, so focus
               * fell to the page body and the next Tab went to "Skip to workbench" at the top.
               */
              const shownRows = [...this.root.querySelectorAll<HTMLElement>("#conversation-list [data-conversation-id]")];
              const place = shownRows.findIndex((row) => row.dataset["conversationId"] === id);
              const neighbour = place === -1 ? undefined
                : (shownRows[place + 1] ?? shownRows[place - 1])?.dataset["conversationId"];
              /*
               * Out of the list before anything draws.
               *
               * Leaving the open conversation redraws the transcript, which archives the messages of
               * every conversation still in the list — this one included — so its messages were written
               * straight back after being forgotten, and were still in storage after a reload.
               */
              this.stored = withoutConversation(this.stored, id);
              this.persistConversations();
              this.archive = forgotten(this.archive, id);
              try {
                this.writeArchiveMerged();
              } catch {
                // The row goes either way. A conversation that reappears on reload because storage
                // refused the write is a worse outcome than one whose messages linger unreferenced;
                // the next start prunes them.
              }
              if (this.activeConversation === id) this.openConversation(null);
              else this.saveConversationSelection();
              apply(this.stored, `Deleted “${title}”.`);
              const next = neighbour === undefined ? null
                : [...this.root.querySelectorAll<HTMLElement>("#conversation-list [data-conversation-id]")]
                  .find((row) => row.dataset["conversationId"] === neighbour) ?? null;
              // The last conversation gone: the control that starts the next one.
              (next ?? this.root.querySelector<HTMLElement>("#conversation-new"))?.focus();
            },
          },
        ],
      },
    ];

    openRowMenu(sections, at, from, t("app.actionsFor", { title: conversation.title }));
  },

  persistConversations(): boolean {
    const key = storedKey(this.gateway.workspace);
    try {
      // Merged with what another tab may have written since this one last looked, not written over it.
      const base = this.storedBase ?? NO_CONVERSATIONS;
      const theirs = readStoredIfAny(window.localStorage, key) ?? base;
      const merged = mergeStored(base, this.stored, theirs);
      writeStored(window.localStorage, merged, key);
      this.stored = merged;
      this.storedBase = structuredClone(merged);
      return window.localStorage.getItem(key) === JSON.stringify(merged);
    } catch {
      // Storage can be full or blocked. Losing the grouping is survivable; refusing to continue the
      // conversation over it is not.
      return false;
    }
  },

  /**
   * Transcripts of conversations that are no longer in the list, removed.
   *
   * Deleting a conversation promised its messages went with it, and a render in the same moment wrote
   * them back; nothing ever removed an entry with no conversation, so they stayed in storage for good.
   */
  pruneOrphanTranscripts(): void {
    const listed = new Set(this.stored.conversations.map((c) => c.id));
    const kept = Object.fromEntries(Object.entries(this.archive).filter(([id]) => listed.has(id)));
    if (Object.keys(kept).length === Object.keys(this.archive).length) return;
    this.archive = kept;
    try {
      this.writeArchiveMerged();
    } catch {
      // Tried again at the next write, which prunes the same way.
    }
  },

  /**
   * The conversation opened at start is being read.
   *
   * A reply that arrived while the page was closed made it the newest, so it opened showing its own
   * unread badge over the messages the badge was counting.
   */
  markOpenedRead(): void {
    const opened = this.stored.conversations.find((c) => c.id === this.activeConversation);
    if (!opened || opened.unread === 0) return;
    this.stored = upsert(this.stored, { ...opened, unread: 0 });
    this.persistConversations();
  },

  /**
   * The archive as stored, with this tab's transcripts folded into it, and nothing kept for a
   * conversation the list no longer has.
   */
  writeArchiveMerged(): void {
    const key = archiveKey(this.gateway.workspace);
    /*
     * This tab's copy folded into the stored one, and not the other way round.
     *
     * Two copies of a post of equal length go to the one being merged in. Merging the stored archive
     * into this tab's made the stored copy win, so whatever this tab had just corrected about a reply
     * it had already stored was put back on the way out: a reply's "Complete response.txt" card,
     * dropped from the projection, returned on every write, and every redraw wrote the archive again.
     */
    let merged = readArchive(window.localStorage, key);
    for (const [id, posts] of Object.entries(this.archive)) merged = mergeTranscript(merged, id, posts);
    const listed = new Set(this.stored.conversations.map((c) => c.id));
    merged = Object.fromEntries(Object.entries(merged).filter(([id]) => listed.has(id)));
    writeArchive(window.localStorage, merged, key);
    this.archive = merged;
  },

  /**
   * What another tab of this app writes, taken in as it is written.
   *
   * Everything here was read once at start, so a second tab worked from a copy that went stale the
   * moment the first tab changed anything — and wrote that copy back. A spend limit set in one tab was
   * reset to "No limit" by the other changing the time limit, while the first still showed $0.25.
   */
  followOtherTabs(): void {
    if (typeof window.addEventListener !== "function") return;
    window.addEventListener("storage", (event: StorageEvent) => {
      if (event.storageArea !== undefined && event.storageArea !== null && event.storageArea !== window.localStorage) return;
      if (event.key === storedKey(this.gateway.workspace)) {
        const theirs = readStoredIfAny(window.localStorage, event.key);
        if (theirs === null) return;
        this.stored = mergeStored(this.storedBase ?? NO_CONVERSATIONS, this.stored, theirs);
        this.storedBase = structuredClone(theirs);
        if (this.activeConversation !== null && !this.stored.conversations.some((c) => c.id === this.activeConversation)) {
          this.openConversation(null);
        } else {
          this.saveConversationSelection();
          const policy = resolvePolicy(this.stored.conversations.find(c => c.id === this.activeConversation) ?? this.unsavedPolicy, this.policyDefaults());
          this.approvalMode = policy.approval;
          this.chosenModel = encodeModelChoice(policy.model);
          this.knowledgeScope = policy.knowledge;
          this.restoreExecutionEnvironment();
          this.showRoute();
        }
        this.renderConversations();
        this.renderMessenger();
      } else if (event.key === archiveKey(this.gateway.workspace)) {
        let merged = this.archive;
        for (const [id, posts] of Object.entries(readArchive(window.localStorage, event.key))) {
          if (this.stored.conversations.some((c) => c.id === id)) merged = mergeTranscript(merged, id, posts);
        }
        if (merged !== this.archive) {
          this.archive = merged;
          this.renderMessenger();
        }
      } else if (event.key === PARAMETERS_KEY) {
        this.parameters = readParameters(window.localStorage);
        this.showParameters?.();
      }
    });
  },

  /** Recover receipts lost by older clients without another model request or a transcript rewrite. */
  restoreArchivedContext(conversationId: string | null, container: HTMLElement): void {
    this.contextHistory ??= new Map();
    let status = this.root.querySelector<HTMLElement>("#conversation-context-status");
    const missing = conversationId === null ? [] : transcript(this.archive, conversationId)
      .filter(post => post.eventType === "problem.submitted" && post.subjectId &&
        (!post.completeMessage || (post.manifest && !post.contextReceipt)))
      .map(post => post.subjectId!);
    let recovery = conversationId === null ? undefined : this.contextHistory.get(conversationId);
    if (!status && (missing.length || recovery)) {
      status = document.createElement("div"); status.id = "conversation-context-status";
      status.className = "muted"; status.setAttribute("role", "status"); container.before(status);
    }
    const start = (newBudget = false): void => {
      if (conversationId === null || typeof this.gateway.replayEvents !== "function") return;
      if (!this.connected) { if (recovery) recovery.status = "failed"; return; }
      recovery ??= { runs: new Set(missing), cursor: null, pages: 0, status: "loading" };
      const job = recovery;
      if (newBudget) job.pages = 0;
      if (job.pages >= 200) { job.status = "paused"; return; }
      job.status = "loading"; this.contextHistory.set(conversationId, job);
      void restoreContextHistory(this.gateway, job.runs, {
        cursor: job.cursor, maxPages: 200 - job.pages,
        onPage: (events, cursor) => {
          job.cursor = cursor; job.pages++;
          if (!events.length) return;
          for (const event of events) this.live.set(event.event_id, event);
          // Only matching runs reach the view; each page is archived before the next is read.
          trimLive(this.live);
          this.renderMessenger();
        },
      }).then(result => {
        job.status = result.complete ? "complete" : "paused";
        if (result.reason === "yield" && job.pages < 200) {
          job.status = "loading";
          setTimeout(() => { start(); this.renderMessenger(); }, 0);
        }
      })
        .catch(() => { job.status = "failed"; })
        .finally(() => this.renderMessenger());
    };
    if (!recovery && missing.length) start();
    if (!status) return;
    status.replaceChildren();
    status.hidden = !recovery || recovery.status === "complete";
    if (status.hidden || !recovery) return;
    const label = document.createElement("span");
    label.textContent = recovery.status === "loading" ? t("app.restoringSavedContextDetails")
      : recovery.status === "paused" ? t("app.moreContextHistoryIsAvailable")
      : t("app.savedContextDetailsCouldNot");
    status.append(label);
    if (recovery.status !== "loading") {
      const retry = document.createElement("button"); retry.type = "button";
      retry.textContent = recovery.status === "paused" ? t("app.loadMore") : t("app.retry2");
      retry.disabled = !this.connected;
      retry.addEventListener("click", () => { start(true); this.renderMessenger(); });
      status.append(retry);
    }
  },
});
