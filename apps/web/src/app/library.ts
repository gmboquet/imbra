import { decodeKnowledgeGraph } from "@imbra/client-contracts";
import type { WorkbenchDocument } from "../workbench-models.js";
import type { CarriedFile } from "../dropped-files.js";
import { ClientGateway } from "../gateway.js";
import { indexingLine } from "../insight.js";
import { readModalities, renderModalities } from "../modalities.js";
import { t } from "../i18n.js";
import { claimToCorrect } from "../admin-model.js";
import { closeCorrection, openCorrection } from "../admin-view.js";
import { factRow, retireWarnings } from "../fact-row.js";
import { dressRetire } from "../retire-control.js";
import { mountIndexJobs, type IndexJobsView } from "../index-jobs-view.js";
import { mountAddedFolders, type AddedFoldersView } from "../library-folders-view.js";
import { readStoredFiles, renderStoredFiles, type StoredFile } from "../stored-files-view.js";
import { readReaders, readerName, renderPictureReader } from "../readers-view.js";
import { install } from "./core.js";
import { CLAIM_PAGE, readArray, $, element, errorMessage } from "./support.js";

/*
 * The Library: stored claims and corrections, adding folders, what this machine can read, and the
 * knowledge view.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    searchStore(query: string): Promise<void>;
    heldClaim(id: string): WorkbenchDocument["knowledge"]["claims"][number] | null;
    bindClaims(): void;
    handleCorrection(event: Event): void;
    pressRetire(id: string): Promise<boolean> | null;
    dressRetires(): void;
    retireFromList(event: Event): boolean;
    openFacts(): void;
    connectInfo(): void;
    wireAddFolder(): void;
    showModalities(): void;
    showSavings(): void;
    showStoredFiles(): void;
    openStoredFile(file: StoredFile): void;
    readFilesAgain(files: StoredFile[], model: string | null): Promise<void>;
    findStoredFiles(text: string): Promise<StoredFile[]>;
    showReaders(): void;
    renderKnowledge(): void;
  }
}

install({
  /**
   * Ask the daemon to search the whole store, not the window it sent.
   *
   * The document carries the newest few hundred claims because carrying fourteen thousand made a
   * 30 MB response the panel never finished fetching. Filtering those in the browser searches three
   * per cent of the store, and finding nothing there reads as the workspace never having read the
   * thing -- which is the opposite of what it means.
   *
   * The local filter still runs first and its result is shown immediately, so typing stays responsive
   * and the store's answer replaces it when it lands. Ordered by the same ranking the models get
   * through `search_knowledge`: one notion of relevance, not a good one for the fleet and a substring
   * match for the person.
   */
  async searchStore(query: string): Promise<void> {
    const asked = query.trim();
    this.searching = asked;
    if (asked === "") {
      this.storeHits = null;
      this.renderKnowledge();
      return;
    }
    try {
      const found = await this.gateway.searchClaims(asked, 60);
      // Dropped if the box moved on while this was in flight, so a slow answer to an old query cannot
      // overwrite a newer one.
      if (this.searching !== asked) return;
      this.storeHits = { query: asked, ...found };
      this.renderKnowledge();
    } catch {
      // The local filter is already on screen and is a true subset of the answer. Falling back to it
      // silently is right; the count line says the search was of the window either way.
      if (this.searching === asked) this.storeHits = null;
    }
  },

  /**
   * A claim this page holds, from the workbench's window or from the last search of the whole store.
   *
   * The list under the search box shows the store's answer, which reaches far past the five hundred
   * newest claims the workbench carries — "12 of 14,758 stored match" — and both correction handlers
   * looked only in those five hundred. "Correct" on a search result opened an empty box, and "It is
   * already right" found no text to confirm and returned without a word or a request.
   */
  heldClaim(id: string): WorkbenchDocument["knowledge"]["claims"][number] | null {
    return this.state?.knowledge.claims.find((claim) => claim.claim_id === id)
      ?? this.storeHits?.claims.find((claim) => claim.claim_id === id)
      // And what the graph's find box brought back, so a fact it drew from the store opens in full.
      ?? this.foundClaims?.get(id)
      ?? null;
  },

  /** Search and paging for the stored claims. */
  bindClaims(): void {
    const search = this.root.querySelector<HTMLInputElement>("#claim-search");
    const more = this.root.querySelector<HTMLButtonElement>("#claim-more");
    search?.addEventListener("input", () => {
      this.claimQuery = search.value;
      // A new search starts from the top; keeping the old depth would show 200 rows of a 3-row result.
      this.claimsShown = CLAIM_PAGE;
      this.renderKnowledge();
      void this.searchStore(search.value);
    });
    more?.addEventListener("click", () => {
      this.claimsShown += CLAIM_PAGE;
      this.renderKnowledge();
    });
    /*
     * Correcting from the Knowledge tab.
     *
     * Delegated to the list rather than bound per row, because the rows are rebuilt on every poll and
     * a handler attached to each would be re-attached with them — and the editor has to survive those
     * rebuilds, which is what `renderKnowledge` skipping an open one below is for.
     */
    const list = this.root.querySelector<HTMLElement>("#claim-list");
    list?.addEventListener("click", (event) => {
      if (!this.retireFromList(event)) this.handleCorrection(event);
    });
    /*
     * Settings counts the store and sends somebody here. It listed the same facts a second time, each
     * titled with the statement as stored, which is two lists to keep in step and one of them behind
     * a collapsed section nobody opens; everything it offered is on these rows now.
     */
    this.root.querySelector<HTMLElement>("#admin-stored")?.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest("[data-open-facts]")) this.openFacts();
    });
  },

  /** Info › Facts, with the search box ready. */
  openFacts(): void {
    this.showView("info");
    this.info?.show("facts");
    this.root.querySelector<HTMLInputElement>("#claim-search")?.focus();
  },

  /**
   * A press on a Retire control for a stored fact: the first arms it, the second retires it.
   *
   * The pattern Settings used, moved to where facts are found — Facts rows, the correction editor and
   * the graph's card — and keyed by the fact, so every control for it shows it armed and one that
   * shifts under the pointer can only arm another fact. Returns null when the press only armed;
   * otherwise whether the store retired it.
   */
  pressRetire(id: string): Promise<boolean> | null {
    if (id === "") return null;
    if (this.armedRetire !== id) {
      this.armedRetire = id;
      this.dressRetires();
      return null;
    }
    this.armedRetire = null;
    this.dressRetires();
    return this.commandAccepted("knowledge.delete", { item_id: id });
  },

  /** Every Retire control on the page says whether it is the armed one, and only one ever is. */
  dressRetires(): void {
    this.root.querySelectorAll<HTMLElement>("[data-retire-claim]").forEach((button) => {
      dressRetire(button, button.dataset["retireClaim"] === this.armedRetire);
    });
  },

  /**
   * Retire pressed in the Facts list, or in a correction editor open on one of its rows.
   *
   * Where the keyboard goes afterwards matters: the list is redrawn from the daemon's answer, so the
   * focused button goes with the row, and focus falling back to the document drops somebody moving by
   * keyboard at the top of the page. The next row's Retire is where the list continues.
   */
  retireFromList(event: Event): boolean {
    const target = event.target as HTMLElement;
    const control = target.closest<HTMLElement>("[data-retire-claim]");
    if (!control) return false;
    const id = control.dataset["retireClaim"] ?? "";
    const list = this.root.querySelector<HTMLElement>("#claim-list");
    const rows = [...(list?.querySelectorAll<HTMLElement>("[data-retire-claim]") ?? [])].filter((b) => b.dataset["retireClaim"] !== id || b === control);
    const at = rows.indexOf(control);
    const next = (rows[at + 1] ?? rows[at - 1])?.dataset["retireClaim"] ?? null;
    const row = target.closest<HTMLElement>("li");
    const sent = this.pressRetire(id);
    if (sent === null) return true;
    void sent.then((retired) => {
      if (!retired) return;
      // An editor open on the row froze the list; the fact it was correcting is gone.
      if (row) closeCorrection(row);
      this.renderKnowledge();
      const landing = next ? list?.querySelector<HTMLElement>(`[data-retire-claim="${CSS.escape(next)}"]`) : null;
      (landing ?? this.root.querySelector<HTMLElement>("#claim-search"))?.focus();
    });
    return true;
  },

  /**
   * What the Facts list hands the graph: the store search, facts by id, and retiring.
   *
   * Connected after the Info view mounts rather than passed when it does, because these belong to the
   * list; the graph only borrows them, so its find box searches what the list searches and its card
   * retires the way a row does. A daemon without the route by id gets none, and the graph pages on
   * to find what was asked for instead.
   */
  connectInfo(): void {
    const byId = this.gateway.knowledgeGraphNodes !== ClientGateway.prototype.knowledgeGraphNodes;
    this.info?.connect({
      searchFacts: async (query) => {
        const found = await this.gateway.searchClaims(query, 60);
        for (const claim of found.claims) this.foundClaims.set(claim.claim_id, claim);
        // Bounded: this remembers what a find turned up so the card can show it whole, not the store.
        for (const old of [...this.foundClaims.keys()].slice(0, Math.max(0, this.foundClaims.size - 600))) this.foundClaims.delete(old);
        return { ids: found.claims.map((claim) => claim.claim_id), searched: found.searched };
      },
      ...(byId ? { graphNodes: async (ids: readonly string[]) => decodeKnowledgeGraph(await this.gateway.knowledgeGraphNodes(ids)) } : {}),
      retireFact: (id) => this.pressRetire(id),
      armedFact: () => this.armedRetire,
    });
  },

  /**
   * Opening, cancelling, confirming and saving a correction, from any list that offers one.
   *
   * The claim is looked up among the loaded window and the store's search results alike: a claim found
   * by searching the whole store is outside the newest five hundred, and correcting it opened an empty
   * editor with no message.
   */
  handleCorrection(event: Event): void {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>("li");
    if (!row) return;
    const opening = target.closest<HTMLElement>("[data-correct-claim]") ?? target.closest<HTMLElement>("[data-correct]");
    if (opening) {
      const id = opening.dataset["correctClaim"] ?? opening.dataset["correct"] ?? "";
      const claim = this.heldClaim(id);
      // Not an empty editor: a box with nothing in it invites typing a claim from memory over one
      // nobody can see.
      if (claim === null) {
        this.announce("That claim is no longer loaded here. Search for it again, then correct it.", true);
        return;
      }
      openCorrection(row, {
        id,
        // The claim's whole text, from the document rather than from the row: the row is truncated by
        // design, and a correction typed against a truncated view silently deletes what was below it.
        text: claimToCorrect(claim.statement, claim.limits),
        sourcePath: claim.source_path ?? null,
        recognized: claim.basis === "recognized",
        // What the editor's Retire is named for: the line the row leads with.
        names: row.querySelector("strong")?.textContent?.slice(0, 60) ?? claim.statement.slice(0, 60),
      });
      // A fact already armed in its row is armed in its editor too: one fact, one state.
      this.dressRetires();
      void this.showCorrectedPage(row);
      return;
    }
    if (target.closest("[data-cancel-correction]")) {
      closeCorrection(row);
      return;
    }
    /*
     * Saying a claim is right, which the daemon records as a correction whose text did not change.
     *
     * One command rather than two, because they are the same act: a person read the claim and said
     * what it should say. Sending the claim's own text is what makes it a confirmation, and doing
     * that here rather than asking the person to press Save on an untouched box is the difference
     * between a measurement people take part in and one they never find.
     */
    const confirming = target.closest<HTMLElement>("[data-confirm-claim]");
    if (confirming) {
      const id = confirming.dataset["confirmClaim"] ?? "";
      const field = row.querySelector<HTMLTextAreaElement>(`[data-correction-for="${CSS.escape(id)}"]`);
      const claim = this.heldClaim(id);
      // The stored text, not whatever is in the box: somebody who typed a change and then pressed
      // this meant the original, and confirming their edit would record the opposite of what they said.
      const text = claim?.statement.trim() ?? field?.defaultValue.trim() ?? "";
      if (!text) {
        this.announce("That claim is no longer loaded here, so nothing was recorded. Search for it again, then confirm it.", true);
        return;
      }
      /*
       * Said as what it is. The correction's message — "your version is what answers use now; the old
       * one is kept, marked superseded" — was announced for a confirmation, and the daemon supersedes
       * nothing when the text has not changed.
       */
      void this.adminCommand("knowledge.correct", { item_id: id, text }, {
        done: "Confirmed as it stands. Nothing was replaced; the confirmation is recorded with the claim.",
        failed: "That confirmation could not be recorded.",
      }).then(() => {
        closeCorrection(row);
      });
      return;
    }
    const saving = target.closest<HTMLElement>("[data-save-correction]");
    if (saving) {
      const id = saving.dataset["saveCorrection"] ?? "";
      const field = row.querySelector<HTMLTextAreaElement>(`[data-correction-for="${CSS.escape(id)}"]`);
      const text = field?.value.trim() ?? "";
      if (!text) {
        // Refused here rather than sent and refused there. An empty box is somebody who meant to
        // retire this, or who cleared it by accident, and neither is served by a round trip. The
        // message pointed at a Retire that lived in Settings; the editor offers its own now.
        this.announce(t("info.emptyCorrection"), true);
        const retire = row.querySelector<HTMLElement>("[data-correction]")?.querySelector<HTMLElement>("[data-retire-claim]");
        if (retire) {
          retire.hidden = false;
          retire.focus();
        } else field?.focus();
        return;
      }
      // Closed on the way out, not on the way in: the list is frozen while an editor is open, so
      // leaving it up after a successful save would freeze the panel on the claim just replaced.
      void this.adminCommand("knowledge.correct", { item_id: id, text }).then(() => {
        closeCorrection(row);
      });
    }
  },

  wireAddFolder(): void {
    // What is being read in the background sits beside the files it is being read into, and the folders
    // kept up to date beside that, where one can be taken off the list.
    const local = this.root.querySelector<HTMLElement>("#library-local");
    let jobsView: IndexJobsView | null = null;
    let foldersView: AddedFoldersView | null = null;
    if (local && !this.root.querySelector("#library-jobs")) {
      const jobs = element("section", undefined, "workspace-hub-section");
      jobs.id = "library-jobs";
      const folders = element("section", undefined, "workspace-hub-section");
      folders.id = "library-folders";
      local.after(jobs, folders);
      jobsView = mountIndexJobs(jobs, this.gateway);
      foldersView = mountAddedFolders(folders, {
        listAddedFolders: () => this.gateway.listAddedFolders(),
        removeAddedFolder: (path) => this.gateway.removeAddedFolder(path),
        // Settled once the read is queued: the folder then says it is being read, and Processing follows it.
        readFolderNow: (path) => new Promise<void>((resolve, reject) => {
          this.gateway.indexFolder(path, undefined, { pace: "fast", onQueued: () => resolve() }).then(() => resolve(), reject);
        }),
      });
    }
    const field = this.root.querySelector<HTMLInputElement>("#folder-path");
    const button = this.root.querySelector<HTMLButtonElement>("#add-folder");
    const zone = this.root.querySelector<HTMLElement>("#folder-drop");
    const report = this.root.querySelector<HTMLElement>("#folder-report");
    if (!field || !button || !zone || !report) return;

    const run = async (path: string): Promise<void> => {
      const trimmed = path.trim();
      if (trimmed === "") {
        report.classList.add("report-error");
        report.textContent = t("app.giveAFolderOnThis");
        return;
      }
      // That it started; Processing follows the read from here, file by file.
      report.textContent = t("app.reading", { trimmed });
      button.disabled = true;
      try {
        /*
         * Queued, and followed to its report. The request used to stay open for the whole read, so the
         * button stayed disabled for an hour and after ten minutes the line reported a timeout over a
         * read that was still going; now the read is listed with the others as soon as it is queued,
         * and another folder can be added meanwhile.
         */
        // No model is named: pictures are read with the one Settings › Readers names.
        const result = await this.gateway.indexFolder(trimmed, undefined, {
          onQueued: (job) => {
            button.disabled = false;
            report.classList.remove("report-error");
            report.textContent = t("library.folderQueued", { folder: job.path });
            void jobsView?.refresh();
            void foldersView?.refresh();
          },
        });
        report.classList.remove("report-error");
        report.textContent = result.summary;
        void foldersView?.refresh();
        // Refresh so the claims appear under the panel that just created them; a folder that indexed
        // but shows nothing new reads as one that failed.
        this.state = await this.gateway.getWorkbench();
        this.renderKnowledge();
      } catch (error) {
        // A failure here is also news about the connection, and the folder panel is not where somebody
        // looks to find that out. A *timeout* is not that news: the daemon is answering, it is simply
        // still reading, and marking the app disconnected over a folder that is being indexed
        // successfully is a false report about the one thing this line exists to keep true.
        if (/could not be reached/i.test(errorMessage(error, ""))) this.showConnection(false);
        report.textContent = errorMessage(error, t("app.thatFolderCouldNotBe"));
        report.classList.add("report-error");
      } finally {
        button.disabled = false;
      }
    };

    // The OS picker, shown only in the desktop shell — a browser cannot open one, and a button that
    // does nothing is worse than no button. Typing a path still works, and dragging a folder onto the
    // window still works; this is for the majority who know where a folder is but not what it is called.
    const browse = this.root.querySelector<HTMLButtonElement>("#browse-folder");
    const invoke = (globalThis as { __TAURI__?: { core?: { invoke?: unknown } } }).__TAURI__?.core
      ?.invoke as ((cmd: string) => Promise<unknown>) | undefined;
    if (browse && typeof invoke === "function") {
      browse.hidden = false;
      browse.addEventListener("click", () => {
        void invoke("select_folder").then((picked) => {
          // `null` is the person closing the dialog, which is not an error and must not be reported as
          // one.
          if (typeof picked === "string" && picked !== "") {
            field.value = picked;
            void run(picked);
          }
        });
      });
    }

    if (browse && typeof invoke !== "function") {
      browse.hidden = false;
      browse.addEventListener("click", () => this.root.querySelector<HTMLInputElement>("#folder-picker")?.click());
    }
    this.root.querySelector<HTMLButtonElement>("#browse-files")?.addEventListener("click", () =>
      this.root.querySelector<HTMLInputElement>("#file-picker")?.click());
    for (const id of ["#folder-picker", "#file-picker"]) {
      const picker = this.root.querySelector<HTMLInputElement>(id);
      picker?.addEventListener("change", () => {
        const files = Array.from(picker.files ?? []).map((file): CarriedFile => ({
          name: file.name, size: file.size, type: file.type,
          relativePath: file.webkitRelativePath || file.name, arrayBuffer: () => file.arrayBuffer(),
          slice: (start, end) => file.slice(start, end),
        }));
        this.queueBrowserDrop({ files }, "index");
        picker.value = "";
      });
    }
    this.root.querySelector<HTMLButtonElement>("#import-stop")?.addEventListener("click", () => {
      this.activeImport?.abort();
      this.announce("Stopping after the current file finishes.");
    });

    button.addEventListener("click", () => void run(field.value));
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") void run(field.value);
    });

    zone.addEventListener("dragover", (event) => {
      event.preventDefault();
      zone.dataset["over"] = "true";
    });
    zone.addEventListener("dragleave", () => delete zone.dataset["over"]);
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      delete zone.dataset["over"];
      this.queueBrowserDrop(event.dataTransfer, "index");
    });
  },

  /**
   * What indexing has saved, as the daemon measured it.
   *
   * Shown beside the control that creates it: the justification for reading folders locally is token
   * economy, and a claim about arithmetic that nobody can check is a slogan. The daemon reports a
   * caveat when the evidence is thin, and it is rendered as given rather than trimmed to the number.
   */
  /**
   * What this machine can read, beside the control that asks for a folder.
   *
   * Drawn on every render like the model picker, and for the same reason: it depends on what the
   * daemon can see right now — a vision model pulled, ffmpeg installed, tesseract found — and a list
   * built once at wiring time would report the machine as it was before any of that.
   */
  showModalities(): void {
    const list = this.root.querySelector<HTMLElement>("#modality-list");
    if (!list) return;
    const rows = readModalities(this.state?.session?.extensions?.["imbra.app:modalities"]);
    renderModalities(list, rows);
    const summary = this.root.querySelector<HTMLElement>("#modality-summary");
    if (summary) {
      // Under Settings › Readers now, so it says only how much can be read; what is missing is in the
      // list it opens, row by row.
      const readable = rows.filter((row) => row.available).length;
      summary.textContent = rows.length === 0 ? t("app.whatThisMachineCanRead2") : t("readers.allKinds", { readable, total: rows.length });
    }
  },

  showSavings(): void {
    const line = this.root.querySelector<HTMLElement>("#index-savings");
    if (!line) return;
    const shown = indexingLine(this.state?.session?.extensions?.["imbra.app:index_savings"]);
    line.textContent = shown.text;
    line.classList.toggle("working", shown.working);
  },

  /** The files the store holds passages of, under Files; see `stored-files-view.ts`. */
  showStoredFiles(): void {
    const host = this.root.querySelector<HTMLElement>("#library-stored-files");
    if (!host) return;
    const readers = readReaders(this.state?.session?.extensions?.["imbra.app:readers"]);
    renderStoredFiles(host, readStoredFiles(this.state?.session?.extensions?.["imbra.app:stored_files"]), {
      showFacts: (file) => this.openStoredFile(file),
      readAgain: (files, model) => this.readFilesAgain(files, model),
      readAgainModels: readers.picture.options.map((option) => ({ value: option.value, label: readerName(option) })),
      ...(readers.picture.effective ? { readerNow: readerName(readers.picture.effective) } : {}),
      findFiles: (text) => this.findStoredFiles(text),
    });
  },

  /** Files the store holds whose passages the words find, as rows of the Library's list: by path, newest reading first. */
  async findStoredFiles(text: string): Promise<StoredFile[]> {
    const { claims } = await this.gateway.searchClaims(text, 60);
    const byPath = new Map<string, StoredFile>();
    for (const claim of claims) {
      const path = typeof claim.source_path === "string" && claim.source_path.startsWith("/") ? claim.source_path : null;
      if (path === null) continue;
      const held = byPath.get(path);
      if (held) { held.passages += 1; continue; }
      const chat = /\/\.(?:imbra-gateway|mixle-agent)\/daemon\/(?:dropped|upload-groups)\//.test(path);
      byPath.set(path, {
        path,
        name: path.slice(path.lastIndexOf("/") + 1),
        origin: chat ? "chat" : "folder",
        folder: chat ? null : path.slice(0, path.lastIndexOf("/")),
        passages: 1,
        modality: typeof claim.modality === "string" ? claim.modality : "text",
        readAt: typeof claim.recorded_at === "string" ? claim.recorded_at : "",
      });
    }
    return [...byPath.values()];
  },

  /**
   * Read the files chosen in the Library again, each as a job of its own, with the model named or the
   * one Settings › Readers names. Queued rather than awaited: the Processing list follows them, and a
   * picture on a local vision model takes minutes.
   */
  async readFilesAgain(files: StoredFile[], model: string | null): Promise<void> {
    if (files.length === 0) return;
    const queued = files.map((file) => new Promise<boolean>((settled) => {
      this.gateway.indexFolder(file.path, model ?? undefined, { reread: true, pace: "fast", onQueued: () => settled(true) })
        .then(() => settled(true), () => settled(false))
        .finally(() => { void this.refresh(true); });
    }));
    const taken = (await Promise.all(queued)).filter(Boolean).length;
    const readers = readReaders(this.state?.session?.extensions?.["imbra.app:readers"]);
    const chosen = model === null ? null : readers.picture.options.find((option) => option.value === model);
    this.announce(taken === files.length
      ? t("library.readingAgain", { count: taken, model: chosen ? readerName(chosen) : t("library.theReaderInSettings") })
      : t("library.readingAgainPartly", { count: taken, total: files.length }), taken < files.length);
  },

  /**
   * A stored file, opened where what was read out of it is shown: Info's Files view, or, for a file the
   * explorer has not placed, its passages under Facts, found by its path.
   */
  openStoredFile(file: StoredFile): void {
    if (this.revealFile(file.path)) return;
    this.openFacts();
    const search = this.root.querySelector<HTMLInputElement>("#claim-search");
    if (search) search.value = file.path;
    this.claimQuery = file.path;
    this.claimsShown = CLAIM_PAGE;
    this.renderKnowledge();
    void this.searchStore(file.path);
  },

  /**
   * Which model reads pictures, in Settings › Readers and nowhere else.
   *
   * The Library once asked beside every import and forgot the answer on every reload; then it said the
   * choice in a line of its own with a Change button, which was one more thing on a page for adding
   * files. The setting is made once, where settings are.
   */
  showReaders(): void {
    const readers = readReaders(this.state?.session?.extensions?.["imbra.app:readers"]);
    const host = this.root.querySelector<HTMLElement>("#readers-picture");
    if (host) {
      renderPictureReader(host, readers, {
        choose: (picture) => this.commandAccepted("config.readers.set", { picture }).then(async (taken) => {
          if (taken) await this.refresh(true);
          return taken;
        }),
      });
    }
  },

  renderKnowledge(): void {
    const claims = $<HTMLUListElement>(this.root, "#claim-list");
    /*
     * Never redraw over somebody who is typing.
     *
     * The same rule the Settings list follows, and for the same reason: this is rebuilt on every poll,
     * so an open correction and everything typed into it would vanish a second or two after it opened.
     * The list going stale while an editor is open is the right trade, and it stops the moment the
     * editor is saved or cancelled.
     */
    if (claims.querySelector("[data-correction]")) return;
    claims.replaceChildren();

    const query = this.claimQuery.trim().toLowerCase();
    const all = this.state.knowledge.claims;
    /*
     * The daemon's answer when it has one, the local filter until then.
     *
     * The local filter is a true subset of the store's answer -- it can only match what arrived --
     * so showing it first keeps typing responsive and never shows something the store would not.
     */
    const fromStore = this.storeHits && this.storeHits.query === this.claimQuery.trim()
      ? this.storeHits
      : null;
    const matching = query === ""
      ? all
      : fromStore
        ? fromStore.claims
        : all.filter((c) => c.statement.toLowerCase().includes(query));
    const visible = matching.slice(0, this.claimsShown);
    // How much was actually looked at, when the daemon searched rather than the client filtering the
    // window it happens to hold. Zero means the search has not come back yet.
    const searchedAll = fromStore?.searched ?? 0;

    // A list that simply goes blank cannot be told from a panel that failed to load, and a reader will
    // assume the second. The two empty cases are different things and say so: a store with nothing in
    // it is a workspace nobody has added anything to, and a search with no hits is a search with no
    // hits — one is fixed by adding a folder and the other by typing something else.
    if (visible.length === 0) {
      claims.append(
        element(
          "li",
          query === ""
            ? "Nothing has been read into this workspace yet. Add a folder above."
            /*
             * With the scope in it, because that is the question a fruitless search raises: was the
             * whole store looked at, or only part of it? The count line above says nothing when there
             * is nothing — two sentences saying the same thing is how a panel loses the one fact it
             * had to offer.
             */
            : searchedAll > 0
              ? `Nothing in the ${searchedAll.toLocaleString()} stored matches "${this.claimQuery.trim()}".`
              : `Nothing stored matches "${this.claimQuery.trim()}".`,
          "empty-state",
        ),
      );
    }

    /*
     * One row per fact, built where the graph's card and the tests can reach it (`fact-row.ts`): the
     * statement or the line that says what it is, where it came from, and its controls in one row --
     * Show in Files, Open the chat, Correct and Retire. A fact others rest on says so on its Retire.
     */
    const warnings = retireWarnings(all);
    for (const claim of visible) {
      claims.append(factRow(claim, { armed: this.armedRetire, warning: warnings.get(claim.claim_id) ?? null }));
    }

    /*
     * Said rather than implied by a scrollbar: a reader looking at 25 of 272 rows and not told so reads
     * them as everything there is.
     *
     * Silent when there is nothing stored, because the list below already says so. Both lines are
     * right on their own and they collided in the one case a newcomer always sees: the first run of the
     * Knowledge tab read "Nothing stored yet. Add a folder above and its contents appear here." with
     * "Nothing has been read into this workspace yet. Add a folder above." directly beneath it — the
     * same instruction twice in different words, which reads as two components each reporting the same
     * fault. This line's job is to say how much of the store is on screen, and with nothing stored
     * there is no count to give. A search with no hits is different and keeps both: "0 of 272 match"
     * is a fact the row cannot carry.
     */
    /*
     * The window, said as a window.
     *
     * The daemon used to send every claim and this said "of N stored", which was true. It now sends
     * the newest few hundred and reports the real total separately, because embedding thirteen
     * thousand made a 30 MB document that took 28 seconds to build and the panel showed nothing at
     * all. "Showing 25 of 500" would now be a lie about a store holding thirteen thousand.
     *
     * The search is the part that matters most here: it runs over what arrived, so a person who
     * searches and finds nothing has to know they searched the recent few hundred rather than the
     * store, or they will conclude the workspace never read the thing they are looking for.
     */
    const held = this.state.knowledge.total_claims ?? all.length;
    const windowed = held > all.length;
    const countLine = this.root.querySelector<HTMLElement>("#claim-count");
    if (countLine) {
      // A file opened from the Library searches by its whole path; the line names the file, not the path.
      const typed = this.claimQuery.trim();
      const named = /^(?:\/|[A-Za-z]:[\\/])/.test(typed) ? typed.slice(Math.max(typed.lastIndexOf("/"), typed.lastIndexOf("\\")) + 1) || typed : typed;
      countLine.textContent =
        all.length === 0
          ? ""
          : query === ""
            ? windowed
              ? t("app.showingOfTheMostRecent", { length: visible.length, length2: all.length, toLocaleString: held.toLocaleString() })
              : t("app.showingOfStored", { length: visible.length, length2: all.length })
            : fromStore
              // "showing 0, best first" orders nothing and offers to show it. The empty list below
              // carries the sentence instead, with the size of the store in it.
              ? matching.length === 0
                ? ""
                : t("app.ofStoredMatch", { length: matching.length, toLocaleString: fromStore.searched.toLocaleString() }) +
                  t("app.showingBestFirst", { trim: named, length: visible.length })
              : windowed
                ? t("app.ofTheMostRecentMatch", { length: matching.length, length2: all.length, trim: named }) +
                  t("app.showingSearchingTheOther", { length: visible.length, toLocaleString: (held - all.length).toLocaleString() })
                : t("app.ofMatchShowing", { length: matching.length, length2: all.length, trim: named, length3: visible.length });
    }
    const more = this.root.querySelector<HTMLButtonElement>("#claim-more");
    if (more) {
      more.hidden = visible.length >= matching.length;
      more.textContent = t("app.showMore", { min: Math.min(CLAIM_PAGE, matching.length - visible.length) });
    }
    const gaps = $<HTMLUListElement>(this.root, "#gap-list");
    gaps.replaceChildren(
      ...this.state.knowledge.gaps.map((gap) => element("li", gap.statement)),
    );
    // The explanation is only useful while there is nothing to explain.
    const gapEmpty = this.root.querySelector<HTMLElement>("#gap-empty");
    if (gapEmpty) gapEmpty.hidden = this.state.knowledge.gaps.length > 0;
    this.info?.refresh();
  },
});
