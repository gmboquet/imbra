import { navigationKey, writeNavigation } from "../workspace-navigation.js";
import { readStored as readProjectStore } from "../project-store.js";
import {
  LOCALES,
  locale,
  localeInfo,
  resolveLanguage,
  SYSTEM_LANGUAGE,
  systemLocale,
  t,
  translate,
  type MessageKey,
} from "../i18n.js";
import { unavailableBecause, viewAvailable } from "../unavailable-views.js";
import { browserPreferences, saveChatDetail, saveExperienceMode } from "../experience.js";
import { install } from "./core.js";
import { $ } from "./support.js";

/*
 * Moving between views, and the chrome that is the same on all of them: the rail, the language,
 * the experience mode and the low-bandwidth display.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    bindNavigation(): void;
    placeResearch(viewName: string): void;
    showView(viewName: string, moveFocus?: boolean): void;
    renderLocalisedChrome(): void;
    bindLanguage(): void;
    bindLowBandwidth(): void;
    bindExperience(): void;
    updateLibraryMode(): void;
  }
}

install({
  bindNavigation(): void {
    /*
     * A view that is not ready stays in the side panel, greyed out and out of reach, rather than
     * disappearing: people who used it can see where it went, and it is one line to bring back.
     */
    for (const tab of this.root.querySelectorAll<HTMLButtonElement>("[data-view-target]")) {
      const because = unavailableBecause(tab.dataset["viewTarget"] ?? "");
      if (because === null) continue;
      tab.disabled = true;
      tab.setAttribute("aria-disabled", "true");
      tab.title = because;
    }
    const rail = this.root.querySelector<HTMLElement>(".sidebar")?.querySelector("nav");
    if (rail && typeof matchMedia !== "undefined") {
      const narrow = matchMedia("(max-width:760px)");
      const orient = () => rail.setAttribute("aria-orientation", narrow.matches ? "horizontal" : "vertical");
      orient();
      narrow.addEventListener("change", orient);
    }
    const tabs = [...this.root.querySelectorAll<HTMLElement>("[data-view-target]")]
      .filter((tab) => !tab.hidden && viewAvailable(tab.dataset["viewTarget"] ?? ""));
    tabs.forEach((button) => {
      button.addEventListener("click", () => {
        const target = button.dataset.viewTarget;
        if (target) this.showView(target);
      });
    });

    /*
     * Arrow keys, because these declare themselves a tab list.
     *
     * The markup already says `role="tablist"` and `role="tab"`, which tells a screen reader that the
     * arrow keys move between them — and they did nothing. Announcing a pattern and not implementing it
     * is worse than plain buttons would have been: somebody is told how to navigate and then finds that
     * the instruction is false.
     *
     * Home and End go to the ends, and the list wraps, which is what the pattern says a tab list does.
     */
    for (const [index, button] of tabs.entries()) {
      button.addEventListener("keydown", (event) => {
        const key = (event as KeyboardEvent).key;
        const step =
          key === "ArrowDown" || key === "ArrowRight"
            ? 1
            : key === "ArrowUp" || key === "ArrowLeft"
              ? -1
              : 0;
        let next: HTMLElement | undefined;
        if (step !== 0) next = tabs[(index + step + tabs.length) % tabs.length];
        else if (key === "Home") next = tabs[0];
        else if (key === "End") next = tabs[tabs.length - 1];
        if (!next) return;
        event.preventDefault();
        next.focus();
        // Moved *and* shown, which is how a tab list behaves: the panel follows the focus rather than
        // waiting for a second keypress nobody is told about.
        const target = next.dataset.viewTarget;
        // Focus stays on the tab list so the next arrow press has somewhere to go from.
        if (target) this.showView(target, false);
      });
    }
  },

  /**
   * Show a view.
   *
   * `moveFocus` is false when the reader is arrowing along the tab list. The panel's heading takes
   * focus on an ordinary click, which is right — it puts a screen reader at the top of what just
   * appeared. But doing it on an arrow key takes focus *off the tab list*, so a second arrow press goes
   * nowhere: somebody could move one tab and then found themselves stuck, which is a worse trap than
   * the arrows never having worked at all.
   */
  placeResearch(viewName: string): void {
    const host = this.root.querySelector<HTMLElement>("#research-workbench");
    /*
     * By view, not by experience mode.
     *
     * Simple mode used to send this to the Research tab unconditionally, which is right for the
     * guided-journey/research content `viewName === "research"` already covers, and wrong for a project
     * or file panel revealed while the reader is looking at Chat: `revealPanel` puts the reader on the
     * "messenger" view first, expecting the subtree it is about to reveal a panel in to land beside that
     * chat — the same column Expert mode already uses. `workspaceLayout?.splitResearch` is a separate,
     * opt-in "also show research here" setting and keeps its own vote regardless of mode.
     */
    const destination = this.root.querySelector<HTMLElement>(this.workspaceLayout?.splitResearch || viewName === "research" ? "#research-workspace" : "#workbench-column");
    if (host && destination && host.parentElement !== destination) destination.append(host);
    if (host) host.hidden = (this.researchRecordLoader?.hasRecord() || this.researchRecordLoader?.showingHome?.() === true) && destination?.id === "research-workspace";
    /*
     * Beside the chat, the transcript already asks for the verdict under every reply, so the card's
     * own row would be the same question twice on one screen; the stylesheet hides it while this is
     * set. On the Research tab the chat is off screen and the card's row is the only one, so it stays.
     */
    if (host) {
      if (viewName === "messenger") host.dataset["besideChat"] = "true";
      else delete host.dataset["besideChat"];
    }
  },

  showView(viewName: string, moveFocus = true): void {
    // Legacy project links open the actual project editor, never an empty shell route.
    if (viewName === "projects") {
      this.revealPanel("project", { conversationId: this.activeConversation ?? null, projectID: null });
      return;
    }
    // Every route into a withheld view ends here: a remembered view, a palette command, a link on
    // another page. The reader stays where they are and is told why.
    if (this.root?.dataset["localText"] && !["messenger", "research", "admin"].includes(viewName)) {
      this.announce(t("shell.localText"));
      return;
    }
    const withheld = unavailableBecause(viewName);
    if (withheld !== null) { this.announce(withheld); return; }
    writeNavigation(window.localStorage, navigationKey("view", [this.gateway.workspace]), {view:viewName});
    this.durableChat?.setVisible(viewName === "messenger");
    this.placeResearch(viewName);
    // Leaving the screen cancels a primed destructive control.
    this.armedRetire = null;
    if (viewName === "admin") this.projectWorkspace?.refresh();
    if (viewName === "knowledge") this.libraryWorkspace?.refresh();
    // A download the chat started since the page last looked is listed at once, not at the next idle read.
    // And what each model last did: a saved connection that has since failed a run, or answered one, read
    // as it was when the list was last fetched (2026-09-30).
    if (viewName === "resources") { void this.modelSources?.refresh(); void this.modelDirectory?.refresh(); }
    // What names each person is counted as the list is drawn, and the store's facts arrive after its first
    // drawing: opened later, the rows said nothing of the notes that named Dana (2026-09-30).
    if (viewName === "team") this.teamPeople?.refresh();
    // Drawn only while seen: the graph animates as it settles, and nobody is watching a hidden one.
    this.info?.visible(viewName === "info");
    /*
     * Asked for when the workbench is on screen, which is now whenever the chat is.
     *
     * The run's decoded data is a few hundred kilobytes of measurements, so it is still fetched on
     * demand rather than at start — but the demand is arriving at the screen the workbench lives on,
     * not pressing a tab. Guarded inside `loadResearchRun`, which fetches once per run. A project panel
     * lives inside the chat's own dock now, not a separate view, so "messenger" already covers it.
     */
    if (viewName === "messenger" || viewName === "research") void this.loadResearchRun();
    this.root.querySelectorAll("[data-view]").forEach((view) => {
      const panel = view as HTMLElement;
      panel.hidden = panel.dataset.view !== viewName;
      // Hidden is the single visibility authority. Do not leave a stale aria-hidden/inert ancestor.
      panel.removeAttribute("aria-hidden"); panel.removeAttribute("inert");
      panel.tabIndex = panel.hidden ? -1 : 0;
    });
    this.root.querySelectorAll("[data-view-target]").forEach((button) => {
      const selected = (button as HTMLElement).dataset.viewTarget === viewName;
      button.setAttribute("aria-selected", String(selected));
      (button as HTMLElement).tabIndex = selected ? 0 : -1;
    });
    this.workspaceLayout?.setView(viewName);
    this.root.dataset["activeView"] = viewName;
    if (this.workbenchRead) this.render();
    // Back to the top of the new view. Keeping the previous scroll position dropped a reader into the
    // middle of a screen they had never seen, with its heading sliced through by the header.
    const pane = this.root.querySelector<HTMLElement>("#main-content");
    if (pane) pane.scrollTop = 0;
    if (moveFocus) {
      $<HTMLElement>(
        this.root,
        `[data-view="${CSS.escape(viewName)}"] h2`,
      ).focus({ preventScroll: true });
    }
  },

  /* ------------------------------------------------------------------------------ the language */

  /**
   * The words that depend on which experience is showing, filled from resources.
   *
   * The static document is filled by `localizeDocument` before the application starts; these few change
   * with the experience mode (the Library is "Knowledge" in the expert view), so they are set here too.
   */
  renderLocalisedChrome(): void {
    const say = (selector: string, key: MessageKey): void => {
      const node = this.root.querySelector<HTMLElement>(selector);
      if (node === null) return;
      // Only the label, never the badge beside it: the approval count is a number, not a word.
      const label = node.querySelector<HTMLElement>(".nav-label");
      if (label) { label.textContent = translate(key); return; }
      const badge = node.querySelector("#approval-count");
      node.textContent = translate(key);
      if (badge) node.append(" ", badge);
    };
    // "Knowledge" named the Library in expert mode while the knowledge lived in it. It lives in Info
    // now, so the Library is the Library in both modes and the knowledge has a name of its own.
    say('[data-view-target="messenger"]', "nav.chat");
    say('[data-view-target="activity"]', "nav.activity");
    say('[data-view-target="knowledge"]', "nav.library");
    say('#panel-knowledge > h2, #panel-knowledge > .view-header > h2', "nav.library");
    say('[data-view-target="info"]', "nav.info");
    say('#panel-info > h2, #panel-info > .view-header > h2', "nav.info");
    say('[data-view-target="research"]', "nav.research");
    say('#panel-research > h2, #panel-research > .view-header > h2', "nav.research");
    say('[data-view-target="admin"]', "nav.settings");
    say('[data-view-target="team"]', "nav.team");
    say('#panel-team > h2, #panel-team > .view-header > h2', "nav.team");
    say('[data-view-target="resources"]', "nav.resources");
    say('#panel-resources > h2, #panel-resources > .view-header > h2', "nav.resources");

    const title = this.root.querySelector<HTMLElement>(".workbench-column-title");
    if (title) title.textContent = t("workbench.title");
    const toggle = this.root.querySelector<HTMLButtonElement>("#workbench-toggle");
    if (toggle) {
      toggle.textContent = t(toggle.getAttribute("aria-expanded") === "true" ? "workbench.hide" : "workbench.show");
    }
    // The frame — header, palette, appearance settings — reads the rail's names, so it goes after them.
    this.workspaceLayout?.relabel();
  },

  /**
   * The language picker: follow the system, or choose.
   *
   * The language itself was resolved and loaded before the application was imported, so nothing here
   * translates anything. Choosing saves the preference and reloads, which is how every view, menu and
   * announcement changes together instead of whatever happened to be on screen.
   *
   * Each language is shown as it names itself and as the current language names it, from `Intl` rather
   * than from a list of English names, so a Chinese reader sees 德语 beside Deutsch.
   */
  bindLanguage(): void {
    const picker = this.root.querySelector<HTMLSelectElement>("#language-pick");
    const note = this.root.querySelector<HTMLElement>("#language-note");
    if (picker === null) return;

    const names = (() => {
      try { return new Intl.DisplayNames([locale()], { type: "language" }); } catch { return null; }
    })();
    const system = localeInfo(systemLocale());
    const follow = document.createElement("option");
    follow.value = SYSTEM_LANGUAGE;
    follow.textContent = t("settings.languageSystem", { language: system.endonym });
    picker.replaceChildren(follow);
    for (const info of LOCALES) {
      const option = document.createElement("option");
      option.value = info.code;
      option.lang = info.code;
      const here = names?.of(info.code);
      option.textContent = here && here !== info.endonym ? `${info.endonym} — ${here}` : info.endonym;
      picker.append(option);
    }
    const stored = this.preferences.load().language;
    picker.value = LOCALES.some((info) => info.code === stored) ? stored : SYSTEM_LANGUAGE;

    const describe = (): void => {
      if (note === null) return;
      const showing = localeInfo(locale());
      note.textContent =
        (picker.value === SYSTEM_LANGUAGE
          ? t("settings.languageFollowsSystem", { language: showing.endonym })
          : t("settings.languageChosen", { language: showing.endonym })) +
        // Said here rather than found out later: the text direction is right and the layout is not.
        (showing.dir === "rtl" ? ` ${t("settings.rightToLeft")}` : "");
    };

    picker.addEventListener("change", () => {
      const previous = this.preferences.load();
      try {
        this.preferences.save({ ...previous, language: picker.value });
      } catch {
        picker.value = LOCALES.some((info) => info.code === previous.language) ? previous.language : SYSTEM_LANGUAGE;
        if (note) note.textContent = t("app.thatSettingCouldNotBe");
        return;
      }
      if (resolveLanguage(picker.value) === locale()) { describe(); return; }
      if (note) note.textContent = t("settings.languageReloading");
      window.location.reload();
    });
    describe();
  },

  bindLowBandwidth(): void {
    $<HTMLInputElement>(this.root, "#low-bandwidth").addEventListener("change", (event) => {
      const input = event.currentTarget as HTMLInputElement;
      this.root.classList.toggle("low-bandwidth", input.checked);
      this.announce(
        input.checked ? "Low-bandwidth display enabled." : "Full display enabled.",
      );
    });
  },

  bindExperience(): void {
    const select = this.root.querySelector<HTMLSelectElement>("#experience-mode");
    const history = this.root.querySelector<HTMLButtonElement>("#conversation-toggle");
    history?.addEventListener("click", () => {
      const open = history.getAttribute("aria-expanded") !== "true";
      history.setAttribute("aria-expanded", String(open));
      this.root.dataset["mobileHistory"] = open ? "open" : "closed";
      if (open) this.root.querySelector<HTMLInputElement>("#conversation-query")?.focus();
    });
    this.root.querySelector<HTMLElement>("#conversation-panel")?.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && history?.getAttribute("aria-expanded") === "true") {
        history.setAttribute("aria-expanded", "false");
        this.root.dataset["mobileHistory"] = "closed";
        (this.root.querySelector<HTMLButtonElement>("#workspace-history-toggle") ?? history).focus();
      }
    });
    const apply = (): void => {
      this.root.dataset["experience"] = this.experienceMode;
      if (select) select.value = this.experienceMode;
      const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
      if (input && !input.readOnly) input.placeholder = this.root.dataset["localText"] ? t("shell.localPlaceholder") : this.experienceMode === "simple"
        ? t("app.askImbraOrAddYour")
        : t("app.askForSomethingOrName");
      this.renderLocalisedChrome();
      const selected = [...this.root.querySelectorAll<HTMLElement>("[data-view-target]")].find(tab => tab.getAttribute("aria-selected") === "true");
      this.placeResearch(selected?.dataset["viewTarget"] ?? "messenger");
    };
    apply();
    select?.addEventListener("change", () => {
      this.experienceMode = select.value === "expert" ? "expert" : "simple";
      const saved = saveExperienceMode(browserPreferences(), this.experienceMode);
      apply();
      this.workspaceLayout?.reportAppearanceSave("experience", saved);
      this.showWorkbench(this.experienceMode === "expert" && readProjectStore("imbra.app:workbench-open") !== "no", false);
      this.renderMessenger();
    });
    const detail = this.root.querySelector<HTMLSelectElement>("#chat-detail");
    const applyDetail = (): void => {
      this.root.dataset["chatDetail"] = this.chatDetail;
      if (detail) detail.value = this.chatDetail;
    };
    applyDetail();
    detail?.addEventListener("change", () => {
      this.chatDetail = detail.value === "minimal" || detail.value === "full" ? detail.value : "standard";
      const saved = saveChatDetail(browserPreferences(), this.chatDetail);
      applyDetail();
      this.workspaceLayout?.reportAppearanceSave("detail", saved);
      this.renderMessenger();
    });
  },

  updateLibraryMode(): void {
    const managed = this.libraryWorkspace?.ready() === true;
    this.root.dataset["libraryMode"] = managed ? "managed" : "local";
    const local = this.root.querySelector<HTMLElement>("#library-local");
    const remote = this.root.querySelector<HTMLElement>("#managed-library");
    if (local) local.hidden = managed;
    if (remote) remote.hidden = !managed;
    const panel = this.root.querySelector<HTMLElement>("#add-folder-panel");
    const host = this.root.querySelector<HTMLElement>(managed ? "#legacy-library" : "#local-import-host");
    if (panel && host && panel.parentElement !== host) host.append(panel);
    /*
     * Both belong to a connected shared workspace. The disclosure holds the folder panel only then —
     * otherwise it is a heading over nothing — and the shared workspace's graph beside Info's graph of
     * this machine's store read as the same thing offered twice.
     */
    const legacy = this.root.querySelector<HTMLElement>("#legacy-library");
    if (legacy) legacy.hidden = !managed;
    const sharedGraph = this.root.querySelector<HTMLElement>("#library-graph");
    if (sharedGraph) sharedGraph.hidden = !managed;
  },
});
