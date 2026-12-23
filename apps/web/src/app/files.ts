import { dataKind } from "../data-kinds.js";
import { nativeDrop, type NativeInvoke } from "../native-drop.js";
import type { IndexedArtifact } from "../gateway.js";
import { isMissingRoute } from "../http-gateway.js";
import { nameOf, isPicture, renderAttachments, stateFromReport, type Attachment } from "../attachments.js";
import { readFolderDrop, type TransferLike, type Dropped, type FolderDrop } from "../dropped-files.js";
import { validateGroupFiles, type GroupUpload } from "../artifact-groups.js";
import { sha256, uploadArtifact } from "../artifact-transfer.js";
import { t } from "../i18n.js";
import { install } from "./core.js";
import { forget, errorMessage } from "./support.js";

/*
 * Files dropped on the window or the composer: reading them, attaching them to a message, and
 * importing them into the Library.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    bindShellDrop(): void;
    recordShell(): void;
    loadThumbnail(path: string): Promise<void>;
    showCorrectedPage(row: HTMLElement): Promise<void>;
    attachDropped(paths: readonly string[], signal?: AbortSignal): Promise<void>;
    indexDropped(paths: readonly string[], signal?: AbortSignal): Promise<void>;
    setAttachment(path: string, change: Partial<Attachment>): void;
    sendOnceRead(): void;
    renderAttachments(): void;
    retryAttachment(attachment: Attachment): void;
    bindAttachments(): void;
    queueBrowserDrop(transfer: TransferLike | null, use: "attach" | "index"): void;
    queueDrop(drop: Promise<FolderDrop>, use: "attach" | "index", controller: AbortController, release?: () => Promise<void>): void;
    importResult(name: string, detail: string, failed?: boolean, retry?: () => void): void;
    bindComposerDrop(): void;
    sendDropped(dropped: Dropped, use: "attach" | "index", signal?: AbortSignal): Promise<void>;
    sendGroupedDropped(dropped: Dropped, use: "attach" | "index", signal?: AbortSignal): Promise<void>;
    stageDropped(bytes: Uint8Array, filename: string, visionModel?: string, uploaded?: (artifactId: string) => void): Promise<IndexedArtifact>;
  }
}

install({
  /**
   * The composer.
   *
   * Bound once, at mount, because the form is markup rather than something a render replaces. Sending
   * goes through the same `problem.submit` the typed form uses: a post is an utterance, the platform
   * decides what Problem it becomes, and a composer that built one itself would be a second opinion
   * about that with no way to reconcile the two.
   */
  /**
   * Dropping a file into the conversation.
   *
   * It is indexed, not attached. A file "attached" to a message is readable only inside that message
   * and vanishes from every later question; indexed, it answers questions in this conversation and in
   * every other one, which is what somebody dropping a PDF into a chat actually wants.
   *
   * It goes through the same route a folder does, so a document added here and the same document added
   * by its folder produce one claim, not two that a reader would have to reconcile.
   *
   * A plain browser hands over the bytes and withholds the location, so there the drop is refused with
   * the reason rather than appearing to work.
   */
  /**
   * Folders dropped onto the desktop window.
   *
   * Tauri intercepts file drops before the DOM sees them and emits its own event instead, so the HTML5
   * `drop` handlers below never fired in the shipped app — an auditor reported "no Browse button, no
   * drag-and-drop", and they were right. This listens for the event the shell actually sends, which is
   * also the only place a real filesystem path is available: a browser deliberately hands a page the
   * bytes of a dropped file and never its location.
   *
   * Silent when the bridge is absent, which is the ordinary case in a browser.
   */
  bindShellDrop(): void {
    const shell = (globalThis as { __TAURI__?: { event?: { listen?: unknown }; core?: { invoke?: NativeInvoke } } }).__TAURI__;
    const listen = shell?.event?.listen as
      | ((name: string, handler: (e: { payload?: unknown }) => void) => Promise<unknown>)
      | undefined;

    /*
     * What the shell offered, recorded rather than assumed.
     *
     * This used to return in silence when the bridge was absent, which made "dropping does not work"
     * impossible to tell apart from "the drop arrived and the indexing failed" — and from a window that
     * had simply ignored it. A capability the application decided it does not have is a fact worth
     * writing down, and the Settings panel states it in words.
     */
    this.shellDrop = {
      bridge: shell !== undefined,
      listen: typeof listen === "function",
      listening: [],
      lastDrop: null,
    };
    this.recordShell();
    if (typeof listen !== "function") return;

    // Routed by the screen you are on, not by where the pointer happened to be.
    //
    // Hit-testing the composer meant a drop two centimetres too high went to the Knowledge panel and
    // navigated the window away mid-message. Which view is open already says what somebody means: in a
    // conversation, a dropped file belongs to the message being written; on the Knowledge panel, it is
    // being added to the store. Nobody has to aim at anything.
    const inChat = (): boolean => {
      const view = this.root.querySelector<HTMLElement>('[data-view="messenger"]');
      return !!view && !view.hidden;
    };
    const zone = (): HTMLElement | null =>
      this.root.querySelector<HTMLElement>(inChat() ? "#messenger-composer" : "#folder-drop");

    // Hover feedback. Without it the window sat inert while a folder was held over it, which is most of
    // what "drag and drop does not work" felt like even before the drop itself was reaching anything.
    const mark = (on: boolean): void => {
      for (const el of this.root.querySelectorAll<HTMLElement>("[data-drop-over]")) {
        delete el.dataset["dropOver"];
      }
      const target = zone();
      if (on && target) target.dataset["dropOver"] = "true";
    };
    // Both spellings, because the event was renamed between Tauri versions and a window that silently
    // ignores the hover is indistinguishable from one that does not support dropping at all.
    // Registration is awaited rather than fired and forgotten. `listen` returns a promise that
    // *rejects* when the shell's permission list does not admit the event — and `void` on that promise
    // turns a refused subscription into a window that silently ignores every drop, which is
    // indistinguishable from a window nobody dropped anything on.
    const attach = (name: string, handler: (e: { payload?: unknown }) => void): void => {
      listen(name, handler).then(
        () => {
          this.shellDrop.listening = [...this.shellDrop.listening, name];
          this.recordShell();
        },
        (error: unknown) => {
          this.shellDrop.refused = [
            ...(this.shellDrop.refused ?? []),
            `${name}: ${error instanceof Error ? error.message : String(error)}`,
          ];
          this.recordShell();
        },
      );
    };
    for (const name of ["tauri://drag-enter", "tauri://drag-over", "tauri://file-drop-hover"]) {
      attach(name, () => mark(true));
    }
    for (const name of ["tauri://drag-leave", "tauri://file-drop-cancelled"]) {
      attach(name, () => mark(false));
    }

    const handle = (event: { payload?: unknown }): void => {
      mark(false);
      this.shellDrop.lastDrop = `Native drop received at ${new Date().toISOString()}`;
      this.recordShell();
      try {
        const invoke = shell?.core?.invoke;
        if (!invoke) throw new Error("The desktop cannot read this selection. Reopen Imbra and select the file again.");
        const batch = nativeDrop(event.payload, invoke);
        if (inChat() && batch.dropped.paths.length === 1 && batch.dropped.carried.length === 0 && batch.dropped.issues.length === 0) {
          this.chooseChatFolder(batch.dropped.paths[0]); void batch.release();
        } else this.queueDrop(Promise.resolve(batch.dropped), inChat() ? "attach" : "index", new AbortController(), () => batch.release());
      } catch (error) {
        this.announce(errorMessage(error, "This file was not attached."), true);
      }
    };
    // Raw Tauri paths are diagnostics only. Only the native grant event authorizes file reads.
    attach("imbra://artifacts-dropped", handle);
    attach("tauri://drag-drop", () => mark(false));
  },

  /**
   * What the desktop shell offers this window, in words.
   *
   * Stated in Settings because a person who drops a folder and sees nothing has no other way to find
   * out whether the window is refusing the drop or the reading failed afterwards.
   */
  recordShell(): void {
    try {
      window.localStorage.setItem("imbra.shell", JSON.stringify(this.shellDrop));
    } catch {
      // A blocked store costs the record, not the application.
    }
    const line = this.root.querySelector<HTMLElement>("#shell-drop-state");
    if (!line) return;
    const refused = this.shellDrop.refused ?? [];
    line.textContent = refused.length > 0
      ? t("app.theShellRefusedToDeliver", { join: refused.join("; ") })
      : !this.shellDrop.bridge
      ? t("app.thisWindowHasNoDesktop")
      : !this.shellDrop.listen
        ? t("app.theDesktopBridgeIsPresent")
        : this.shellDrop.lastDrop
          ? t("app.checkTheAttachmentChipsFor", { lastDrop: this.shellDrop.lastDrop })
          : this.shellDrop.listening.includes("imbra://artifacts-dropped")
            ? t("app.desktopDropListenerConnectedNo")
            : t("app.connectingTheDesktopDropListener");
  },

  /**
   * Take dropped files into the message being written.
   *
   * The chip appears at once, before the file has been read, because a drop that shows nothing for
   * several seconds reads as a drop that was ignored. It carries its own state from there.
   */
  /**
   * Fetch a dropped picture so the chip can show it.
   *
   * Through the daemon rather than as a `file://` URL: the desktop window admits images from itself,
   * `blob:` and `data:` and nothing else, so a picture on disk has to arrive over the one channel the
   * policy does allow. A failure is silent by design — the chip keeps the glyph for its type, which is
   * a smaller loss than an error about a thumbnail.
   */
  async loadThumbnail(path: string): Promise<void> {
    if (!isPicture(nameOf(path))) return;
    try {
      const url = this.gateway.previewUrl(path);
      if (url === "") return;
      const response = await fetch(url);
      if (!response.ok) return;
      const blob = await response.blob();
      this.setAttachment(path, { thumbnail: URL.createObjectURL(blob) });
    } catch {
      // The glyph stands in.
    }
  },

  /**
   * Fill in the page a correction is being typed against.
   *
   * Same channel as a dropped picture's thumbnail: the desktop window admits images from itself,
   * `blob:` and `data:` and nothing else, so a file on disk arrives as a fetch turned into a blob.
   *
   * A failure removes the frame rather than leaving a broken one. An editor with no picture is the
   * state this surface was in until now and is perfectly usable; an empty box claiming to be the page
   * is not.
   */
  async showCorrectedPage(row: HTMLElement): Promise<void> {
    const figure = row.querySelector<HTMLElement>("[data-correction-page]");
    const path = figure?.dataset["correctionPage"];
    const picture = figure?.querySelector("img");
    if (!figure || !path || !picture) return;
    try {
      const url = this.gateway.previewUrl(path);
      if (url === "") throw new Error("no preview channel");
      const response = await fetch(url);
      if (!response.ok) throw new Error(String(response.status));
      picture.src = URL.createObjectURL(await response.blob());
      picture.hidden = false;
    } catch {
      figure.remove();
    }
  },

  async attachDropped(paths: readonly string[], signal?: AbortSignal): Promise<void> {
    for (const path of paths) {
      if (!this.attachments.some((a) => a.path === path)) {
        this.attachments = [...this.attachments, { path, name: nameOf(path), state: "reading" }];
      }
    }
    this.renderAttachments();
    // Started at once, alongside the reading: a picture you dropped should appear as itself while the
    // model is still being shown it, not after.
    for (const path of paths) void this.loadThumbnail(path);
    this.announce(
      paths.length === 1
        ? `Reading ${nameOf(paths[0] ?? "")}…`
        : `Reading ${paths.length} files…`,
    );

    for (const path of paths) {
      if (signal?.aborted) {
        this.setAttachment(path, { state: "unread", detail: "Import stopped before this file was read" });
        continue;
      }
      try {
        // Fast: somebody is waiting to ask about it, so it goes ahead of anything read in the background.
        // No model is named: pictures are read with the one Settings › Readers names.
        const result = await this.gateway.indexFolder(path, undefined, { pace: "fast" });
        // What the run actually achieved. A picture left waiting for a vision model stored nothing, so
        // calling it "ready" claims the model can see a photograph nobody has looked at.
        this.setAttachment(path, { ...stateFromReport(result), ...(this.attachments.find(item => item.path === path)?.directory ? { detail: result.summary } : {}) });
        this.announce(result.summary);
      } catch (error) {
        // Left on screen as failed rather than removed: a chip that vanishes looks like the drop never
        // happened, and the person needs to know *this* file is the one the model will not have.
        this.setAttachment(path, {
          state: "failed",
          detail: errorMessage(error, "could not be read"),
        });
      }
    }
    // The store has new passages, so the panel that lists them is out of date.
    try {
      this.state = await this.gateway.getWorkbench();
      this.renderKnowledge();
    } catch {
      // A stale Knowledge panel is not worth losing the attachment over.
    }
    this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
  },

  /** Add dropped paths to the store, which is what a drop on the Knowledge panel means. */
  async indexDropped(paths: readonly string[], signal?: AbortSignal): Promise<void> {
    const field = this.root.querySelector<HTMLInputElement>("#folder-path");
    if (field) field.value = paths[0] ?? "";
    this.showView("knowledge");
    for (const path of paths) {
      if (signal?.aborted) break;
      this.announce(`Reading ${nameOf(path)}…`);
      try {
        const result = await this.gateway.indexFolder(path);
        const report = this.root.querySelector<HTMLElement>("#folder-report");
        if (report) report.textContent = result.summary;
        this.importResult(nameOf(path), result.summary, result.failed.length > 0);
        this.state = await this.gateway.getWorkbench();
        this.renderKnowledge();
        this.announce(result.summary);
      } catch (error) {
        this.importResult(nameOf(path), errorMessage(error, t("app.couldNotReadThisFolder")), true);
        this.announce(errorMessage(error, "That could not be read."), true);
      }
    }
  },

  setAttachment(path: string, change: Partial<Attachment>): void {
    this.attachments = this.attachments.map(attachment => {
      if (attachment.path !== path) return attachment;
      const updated = { ...attachment, ...change };
      // A completed report replaces the progress message as well as the state.
      if (change.state !== undefined && !("detail" in change)) delete updated.detail;
      return updated;
    });
    this.renderAttachments();
    this.sendOnceRead();
  },

  /**
   * The message somebody sent while their files were still being read, sent now that they are.
   *
   * Through the form's own submit, so the same checks run as for a press: a file that could not be
   * read stops it with the same sentence, and the draft stays.
   */
  sendOnceRead(): void {
    if (!this.sendWhenRead) return;
    if (this.pendingImports > 0 || this.attachments.some((file) => file.state === "reading")) return;
    this.sendWhenRead = false;
    this.submitComposer?.();
  },

  renderAttachments(): void {
    const row = this.root.querySelector<HTMLElement>("#composer-attachments");
    if (row) renderAttachments(row, this.attachments, (attachment, trigger) => {
      if (attachment.directory) { this.openReferenceFolder(attachment.path); return; }
      this.resourcePreview?.open({
      ...(attachment.artifactId ? { artifactId: attachment.artifactId } : {}), ...(attachment.path.startsWith("/") ? { path: attachment.path } : {}),
      ...(attachment.previewPath ? { preview: (band?: number) => this.gateway.resourcePreview(attachment.previewPath!, band) } : {}),
      label: attachment.name, kind: dataKind(attachment.mediaType ?? null, null, attachment.name), mediaType: attachment.mediaType ?? null, sizeBytes: attachment.sizeBytes ?? null,
      href: attachment.artifactId ? this.gateway.artifactUrl(attachment.artifactId) : attachment.thumbnail ?? null,
    }, trigger); }, (attachment) => this.retryAttachment(attachment));
  },

  /** Read a staged file again after its first read failed, in place, with the same chip. */
  retryAttachment(attachment: Attachment): void {
    this.setAttachment(attachment.path, { state: "reading" });
    void this.attachDropped([attachment.path]);
  },

  bindAttachments(): void {
    const row = this.root.querySelector<HTMLElement>("#composer-attachments");
    row?.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-remove-attachment]");
      const path = button?.dataset["removeAttachment"];
      if (!path) return;
      const removed = this.attachments.find((a) => a.path === path);
      forget(removed);
      this.attachments = this.attachments.filter((a) => a.path !== path);
      this.renderAttachments();
      if (removed) this.announce(`${removed.name} is no longer attached to this message.`);
      this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    });
  },

  queueBrowserDrop(transfer: TransferLike | null, use: "attach" | "index"): void {
    const controller = new AbortController();
    // Capture handles before returning from the drop event; serialize uploads behind prior imports.
    this.queueDrop(readFolderDrop(transfer, { signal: controller.signal }), use, controller);
  },

  queueDrop(drop: Promise<FolderDrop>, use: "attach" | "index", controller: AbortController, release?: () => Promise<void>): void {
    this.pendingImports += 1;
    const settled = drop.then(
      (value) => ({ value }), (error: unknown) => ({ error }));
    this.importQueue = this.importQueue.then(async () => {
      this.activeImport = controller;
      const stop = this.root.querySelector<HTMLButtonElement>("#import-stop");
      if (stop) stop.hidden = false;
      this.announce("Finding files to add…");
      try {
        const result = await settled;
        if ("error" in result) throw result.error;
        const dropped = result.value;
        if (controller.signal.aborted) return;
        /*
         * Bytes first, path second, and the order is the whole point.
         *
         * A path sends the read to the daemon, which is a command-line process macOS attributes to
         * whichever shell started it — so a file in Downloads, Desktop or Documents is refused with
         * `EPERM` and there is no prompt to grant, because TCC only prompts for bundled applications.
         * The drop already handed over the bytes; using them asks the operating system for nothing.
         *
         * Paths still matter for what has no bytes: a dropped *folder* is a location and nothing else,
         * and that is what `indexFolder` is named after.
         */
        if (dropped.carried.length > 0) {
          await this.sendDropped(dropped, use, controller.signal);
          // Folders in the same drop, which carried no bytes to prefer.
          const carriedNames = new Set(dropped.carried.map((file) => file.name));
          const foldersOnly = dropped.paths.filter((path) => !carriedNames.has(nameOf(path)));
          if (foldersOnly.length > 0) {
            if (use === "index") await this.indexDropped(foldersOnly, controller.signal);
            else await this.attachDropped(foldersOnly, controller.signal);
          }
        } else if (dropped.paths.length > 0) {
          if (use === "attach") await this.attachDropped(dropped.paths, controller.signal);
          else await this.indexDropped(dropped.paths, controller.signal);
        }
        else if (dropped.names.length > 0) this.askFolderAccess(dropped.names, use);
        else this.announce("No readable files were found in this selection.");
        for (const issue of dropped.issues) this.importResult(issue.path, issue.message, true);
        if (dropped.issues.length > 0) this.announce(`${dropped.issues.length} folder entries need attention. See Library import results.`, true);
      } catch (error) {
        this.announce(controller.signal.aborted ? "Import stopped." : errorMessage(error, "The folder could not be opened."), !controller.signal.aborted);
      } finally {
        this.pendingImports -= 1;
        // The last import to finish sends a message that was held for it; see `sendOnceRead`.
        this.sendOnceRead();
        if (stop) stop.hidden = true;
        this.activeImport = null;
        await release?.();
      }
    });
  },

  importResult(name: string, detail: string, failed = false, retry?: () => void): void {
    const list = this.root.querySelector<HTMLElement>("#folder-file-results");
    if (!list) return;
    const row = document.createElement("li");
    row.textContent = `${name}: ${detail}`;
    row.dataset["state"] = failed ? "failed" : "processed";
    if (retry) {
      const button = document.createElement("button"); button.type = "button"; button.className = "secondary";
      button.textContent = t("app.retryFile"); button.setAttribute("aria-label", t("app.retry", { name }));
      button.addEventListener("click", () => { button.disabled = true; retry(); }); row.append(button);
    }
    list.append(row);
    while (list.children.length > 100) list.children[0]?.remove();
  },

  bindComposerDrop(): void {
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (!input) return;

    input.addEventListener("dragover", (event) => {
      event.preventDefault();
      input.dataset["over"] = "true";
    });
    input.addEventListener("dragleave", () => delete input.dataset["over"]);
    input.addEventListener("drop", (event) => {
      event.preventDefault();
      delete input.dataset["over"];
      this.queueBrowserDrop(event.dataTransfer, "attach");
      /*
       * No path is not a failure, and it is not a question either: the file itself is right here.
       *
       * A browser hands a page the *contents* of a dropped file and deliberately withholds where it
       * came from. This used to turn the status line red — "This window cannot see where that file came
       * from" — which is true about the location and beside the point about the file, and it left the
       * reader to work out the absolute path of something they had just dragged and type it in. The
       * bytes go to the daemon instead, and the daemon reads them where they land.
       */
    });
  },

  /**
   * Hand the daemon the file, because the drop handed us the file.
   *
   * The location a browser withholds was never the point — it was only ever how the daemon was told
   * which bytes to read, and the bytes are in hand. They go up by the artifact upload route and come
   * back read, staged on the machine under their own name so a decoder can tell a PDF from a PNG.
   *
   * One file at a time rather than all at once. Reading a picture runs a local vision model for as long
   * as it takes, and a browser that opened six of those in parallel would queue them behind each other
   * inside the daemon anyway while making every one of them look stalled.
   */
  async sendDropped(dropped: Dropped, use: "attach" | "index", signal?: AbortSignal): Promise<void> {
    if (use === "index" && this.libraryWorkspace?.ready()) {
      this.showView("knowledge");
      await this.libraryWorkspace.importFiles(dropped.carried, signal);
      return;
    }
    /*
     * Digesting and uploading both need `crypto.subtle`, which a page served over plain HTTP from
     * anything but localhost does not have.
     *
     * Said rather than thrown: on such a host the folder question is the way through, and it is the
     * behaviour this app had for every drop until now.
     */
    if (typeof crypto === "undefined" || crypto.subtle === undefined) {
      this.askFolderAccess(dropped.names, use);
      return;
    }

    /*
     * Empty files are refused one by one, before the drop is split into a group or single files.
     *
     * A group uploads every member before any is read, so one empty member failed the whole group and
     * the files beside it were never read: the abandoned drop the single-file path below already
     * refuses, come back by the other route.
     */
    const empty = dropped.carried.filter(file => file.size === 0);
    if (empty.length > 0) {
      for (const file of empty) {
        const message = t("app.fileIsEmpty", { name: file.relativePath ?? file.name });
        if (use === "attach") this.attachments = [...this.attachments, { path: `pending:${crypto.randomUUID()}`, name: file.name, state: "failed", detail: message }];
        this.importResult(file.relativePath ?? file.name, message, true);
        this.announce(message, true);
      }
      if (use === "attach") this.renderAttachments();
      dropped = { ...dropped, carried: dropped.carried.filter(file => file.size !== 0) };
      if (dropped.carried.length === 0) return;
    }

    // Small batches preserve all relative paths. Larger independent batches keep the existing
    // sequential import; formats with companions must stay together or use a native folder path.
    if (dropped.carried.length > 1 && ((dropped.carried.length <= 32 && dropped.carried.reduce((total, file) => total + (file.size ?? 0), 0) <= 128 * 1024 * 1024) || dropped.carried.some(file => /\.(hdr|gltf|mhd)$/i.test(file.name)))) {
      await this.sendGroupedDropped(dropped, use, signal);
      return;
    }
    const report = use === "index" ? this.root.querySelector<HTMLElement>("#folder-report") : null;
    // A drop on the Knowledge panel is an act performed on that panel, so it is the panel you end on.
    if (use === "index") this.showView("knowledge");
    // Chips that exist before their file has a path, so an upload and a minute of vision model are
    // visible as the thing you dropped rather than as nothing at all. Held so a 404 can take them back.
    const waiting: string[] = [];
    let processed = 0;
    let failed = 0;

    for (const file of dropped.carried) {
      if (signal?.aborted) break;
      const holding = use === "attach" ? `pending:${crypto.randomUUID()}` : null;
      if (holding) {
        waiting.push(holding);
        this.attachments = [...this.attachments, { path: holding, name: file.name, state: "reading" }];
        this.renderAttachments();
      }
      let bytes: Uint8Array;
      try {
        if (file.size !== undefined && file.size > 64 * 1024 * 1024) {
          throw new Error(`${file.relativePath ?? file.name} exceeds the current 64 MB browser upload limit. Add its local folder through the desktop app.`);
        }
        bytes = new Uint8Array(await file.arrayBuffer());
        /*
         * An empty file, refused on its own.
         *
         * Nothing uploads for zero bytes, so the daemon's read of it answered 404 — which the 404 below
         * took for a daemon too old to have the route, abandoning the whole drop for the folder question
         * and never uploading the files beside it. This file has nothing in it to read; the others do.
         */
        if (bytes.byteLength === 0) throw new Error(t("app.fileIsEmpty", { name: file.relativePath ?? file.name }));
      } catch (error) {
        // A file the browser will not hand over is nothing this can go on to do anything with.
        this.announce(errorMessage(error, `${file.name} could not be opened.`), true);
        if (holding) this.setAttachment(holding, { state: "failed", detail: errorMessage(error, "Could not open file") });
        failed += 1;
        this.importResult(file.relativePath ?? file.name, errorMessage(error, t("app.couldNotOpenFile")), true);
        continue;
      }

      if (holding) {
        /*
         * The picture appears now, out of the bytes in hand, not when the daemon has finished with it.
         *
         * The thumbnail used to be fetched back from the daemon once the file had a path, so a
         * photograph being described by a local vision model — minutes of work — sat in the composer as
         * a generic glyph the whole time, while the browser held the image itself. Making it here also
         * spares a round trip: the bytes the daemon would send back are the bytes that were sent to it.
         */
        // The bytes as their own buffer: `Uint8Array` over a shared or resizable buffer is not a
        // `BlobPart`, and slicing the exact range is what makes it one.
        const shown = isPicture(file.name)
          ? URL.createObjectURL(
              new Blob(
                [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
                file.type ? { type: file.type } : {},
              ),
            )
          : null;
        if (shown) this.setAttachment(holding, { thumbnail: shown });
      }
      this.announce(`Reading ${file.name}…`);
      if (report) {
        report.classList.remove("report-error");
        report.textContent = t("app.reading2", { name: file.name });
      }
      try {
        const read = await this.stageDropped(bytes, file.name, undefined, artifactId => {
          if (holding) this.setAttachment(holding, { artifactId, mediaType: file.type || "application/octet-stream", sizeBytes: bytes.byteLength });
        });
        processed += 1;
        this.importResult(file.relativePath ?? file.name, read.summary, read.failed.length > 0);
        this.announce(read.summary);
        if (report) report.textContent = read.summary;
        /*
         * The chip takes the path the bytes were staged at, which is the point of asking for it back.
         *
         * Attachments travel to a run as paths, and `attachedPaths` says why: naming the file in the
         * message text instead sent a model looking for a file by that name and reporting no content
         * from it, while the passage that answered the question sat in front of it under another one.
         *
         * And the state comes from what the run actually achieved. A picture left waiting on a vision
         * model stored nothing, so calling it ready would claim a model can see a photograph nobody
         * has looked at.
         */
        // The chip keeps the picture it already has; only its path and what the run achieved change.
        if (holding) this.setAttachment(holding, { path: read.path, ...stateFromReport(read) });
      } catch (error) {
        /*
         * A daemon that predates this route is the one failure with a way out.
         *
         * It answers 404 because there is no such route, not because anything about the file is wrong,
         * and the folder question still works against it — so the app falls back to what it did before
         * rather than telling somebody their picture is unreadable.
         */
        // A missing route, not a missing file: `artifact_not_found` is about this upload, and says so below.
        if (isMissingRoute(error)) {
          this.announce("");
          for (const held of this.attachments) if (waiting.includes(held.path)) forget(held);
          this.attachments = this.attachments.filter((a) => !waiting.includes(a.path));
          this.renderAttachments();
          this.askFolderAccess(dropped.names, use);
          return;
        }
        const said = errorMessage(error, t("app.couldNotBeRead", { name: file.name }));
        failed += 1;
        this.importResult(file.relativePath ?? file.name, said, true, () => this.queueBrowserDrop({ files: [file] }, use));
        this.announce(said, true);
        // Left on screen as failed rather than removed: a chip that vanishes looks like the drop never
        // happened, and the person needs to know *this* file is the one the model will not have.
        if (holding) this.setAttachment(holding, { state: "failed", detail: said });
        if (report) {
          report.classList.add("report-error");
          report.textContent = said;
        }
      }
    }
    if (use === "attach") this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    if (dropped.carried.length > 1 || signal?.aborted) {
      const summary = (signal?.aborted ? t("app.stoppedFilesProcessedFailedRemaining", { processed, failed, value: dropped.carried.length - processed - failed }) : t("app.finishedFilesProcessedFailedRemaining", { processed, failed, value: dropped.carried.length - processed - failed }));
      if (report) report.textContent = summary;
      this.announce(summary, failed > 0);
    }

    // The store has new passages, so the panel that lists them is out of date.
    try {
      this.state = await this.gateway.getWorkbench();
      this.renderKnowledge();
    } catch {
      // A stale Knowledge panel is not worth losing what was just read.
    }
  },

  /** Upload companions before indexing any member, retaining their verified paths on failure. */
  async sendGroupedDropped(dropped: Dropped, use: "attach" | "index", signal?: AbortSignal): Promise<void> {
    const entries = dropped.carried.map(file => ({ file, key: `pending:${crypto.randomUUID()}`, finished: false }));
    if (use === "attach") {
      this.attachments = [...this.attachments, ...entries.map(({ file, key }) => ({ path: key, name: file.name, state: "reading" as const, detail: "Uploading files together…" }))];
      this.renderAttachments();
    } else this.showView("knowledge");
    const stopped = () => { if (signal?.aborted) throw new Error("Import stopped. Uploaded files are kept; add the group again to continue."); };
    let processed = 0, failures = 0;
    try {
      const planned = validateGroupFiles(entries.map(({ file }) => ({ artifact_id: "pending", filename: file.relativePath ?? file.name, content_sha256: "0".repeat(64), size_bytes: file.size ?? 1 })));
      const uploaded: GroupUpload[] = [];
      for (const [index, entry] of entries.entries()) {
        stopped(); this.announce(`Uploading ${entry.file.name} (${index + 1} of ${entries.length})…`);
        const bytes = new Uint8Array(await entry.file.arrayBuffer()); stopped();
        const digest = await sha256(bytes), artifactId = `drop-${digest}`;
        const file = { artifact_id: artifactId, filename: planned[index]!.filename, content_sha256: digest, size_bytes: bytes.byteLength };
        validateGroupFiles([...uploaded, file]);
        await uploadArtifact(this.gateway, { artifact_id: artifactId, schema_id: artifactId, schema_version: "1.0.0", content_sha256: digest, media_type: "application/octet-stream", revision: 1, size_bytes: bytes.byteLength }, bytes);
        uploaded.push(file);
        if (use === "attach") {
          const thumbnail = isPicture(entry.file.name) ? URL.createObjectURL(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: entry.file.type || "application/octet-stream" })) : undefined;
          this.setAttachment(entry.key, { artifactId, mediaType: entry.file.type || "application/octet-stream", sizeBytes: bytes.byteLength, ...(thumbnail ? { thumbnail } : {}) });
        }
      }
      stopped(); this.announce("Keeping uploaded files together…");
      const group = await this.gateway.stageArtifactGroup(uploaded);
      // Retain every path before starting an indexer: even the first parser can fail or take time.
      for (const [index, entry] of entries.entries()) {
        const member = group.files.find(file => file.filename === uploaded[index]!.filename)!;
        if (use === "attach") this.setAttachment(entry.key, { path: member.path, previewPath: member.path, detail: "Reading file…" });
        entry.key = member.path;
      }
      for (const entry of entries) {
        stopped(); this.announce(`Reading ${entry.file.name}…`);
        try {
          // A file attached to a message is waited on; one added to the Library is read politely.
          const result = await this.gateway.indexFolder(entry.key, undefined, use === "attach" ? { pace: "fast" } : {}), state = stateFromReport(result);
          if (use === "attach") this.setAttachment(entry.key, state);
          const failed = state.state === "failed" || state.state === "unread";
          if (failed) failures += 1; else processed += 1;
          this.importResult(entry.file.relativePath ?? entry.file.name, result.summary, failed, failed ? () => this.queueBrowserDrop({ files: dropped.carried }, use) : undefined);
        } catch (error) {
          failures += 1; const message = errorMessage(error, t("app.thisFileCouldNotBe"));
          if (use === "attach") this.setAttachment(entry.key, { state: "failed", detail: message });
          this.importResult(entry.file.relativePath ?? entry.file.name, message, true, () => this.queueBrowserDrop({ files: dropped.carried }, use));
        }
        entry.finished = true;
      }
    } catch (error) {
      const message = isMissingRoute(error) ? t("app.keepingCompanionFilesTogetherRequires") : errorMessage(error, t("app.thisFileGroupCouldNot"));
      for (const entry of entries.filter(entry => !entry.finished)) {
        failures += 1;
        if (use === "attach") this.setAttachment(entry.key, { state: "failed", detail: message });
        this.importResult(entry.file.relativePath ?? entry.file.name, message, true, () => this.queueBrowserDrop({ files: dropped.carried }, use));
      }
      this.announce(message, true);
    }
    const summary = (signal?.aborted ? t("app.stoppedFilesReadNeedAttention", { processed, failures }) : t("app.finishedFilesReadNeedAttention", { processed, failures }));
    const report = use === "index" ? this.root.querySelector<HTMLElement>("#folder-report") : null;
    if (report) { report.textContent = summary; report.classList.toggle("report-error", failures > 0); }
    this.announce(summary, failures > 0);
    if (use === "attach") this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    try { this.state = await this.gateway.getWorkbench(); this.renderKnowledge(); } catch { /* Upload state survives a failed refresh. */ }
  },

  /**
   * Put one dropped file on the machine: its bytes up, then read where they landed.
   *
   * Named after its own contents, so dropping the same file twice is one artifact rather than two and
   * the second drop costs a digest instead of a re-read. The media type is passed for the shape of the
   * envelope only — the upload route carries the id, the offset and the digests and nothing else, so
   * what the file *is* is decided at the far end by the name.
   */
  async stageDropped(
    bytes: Uint8Array,
    filename: string,
    visionModel?: string,
    uploaded?: (artifactId: string) => void,
  ): Promise<IndexedArtifact> {
    const digest = await sha256(bytes);
    const artifactId = `drop-${digest}`;
    await uploadArtifact(
      this.gateway,
      {
        artifact_id: artifactId,
        schema_id: artifactId,
        schema_version: "1.0.0",
        content_sha256: digest,
        media_type: "application/octet-stream",
        revision: 1,
        size_bytes: bytes.byteLength,
      },
      bytes,
    );
    uploaded?.(artifactId);
    return this.gateway.indexArtifact(artifactId, filename, visionModel);
  },
});
