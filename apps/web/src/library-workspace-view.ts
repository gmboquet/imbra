import type { LibraryBatch, LibraryItem, LibraryJob, LibraryPart, LibraryPolicy, LibrarySummary, WorkspacePolicy } from "@imbra/client-contracts";
import { readFolderDrop, type CarriedFile } from "./dropped-files.js";
import { sha256 } from "./artifact-transfer.js";
import { downloadLibraryFile, uploadLibraryFile, type LibraryDownloadSink } from "./library-transfer.js";
import { previewBytes, showArtifactPreview } from "./project-result-view.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import { t } from "./i18n.js";
import { iconButton } from "./icons.js";

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag); element.textContent = text; element.className = className; return element;
}
function button(text: string, action: () => void, className = ""): HTMLButtonElement {
  const element = node("button", text, className); element.type = "button"; element.addEventListener("click", action); return element;
}
const message = (error: unknown) => error instanceof Error ? error.message : t("library.theLibraryRequestCouldNot");
const bytes = (value: number) => value < 1024 ? `${value} B` : value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KiB`
  : value < 1024 ** 3 ? `${(value / 1024 ** 2).toFixed(1)} MiB` : `${(value / 1024 ** 3).toFixed(1)} GiB`;
const statusLabel = (value: string) => ({ indexed: t("library.ready"), partial: t("library.partlyIndexed"), stored: t("library.originalStored"), failed: t("library.needsAttention"),
  queued: t("library.queued"), waiting: t("library.waiting"), waiting_for_resources: t("library.waitingForResources"), indexing: t("library.indexing"), reconciling: t("library.finishing"),
  cancelling: t("library.stopping"), cancelled: t("library.cancelled"), completed: t("library.finished") })[value] ?? value;
const sourceLabel = (part: LibraryPart) => {
  const location = part.location;
  const kind = part.kind.charAt(0).toUpperCase() + part.kind.slice(1);
  return [kind, location.page !== undefined ? `${location.part?.startsWith("ppt/") ? t("library.slide") : t("library.page")} ${location.page}` : "",
    location.paragraph !== undefined ? t("library.paragraph", { paragraph: location.paragraph }) : ""].filter(Boolean).join(" · ");
};
type SaveFileWindow = Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{ createWritable(): Promise<LibraryDownloadSink> }> };

/** One shared workspace connection; the view receives a credential-bound transport, never a token event. */
export function mountLibraryWorkspace(root: HTMLElement, openConnection: () => void) {
  let gateway: WorkspaceGateway | null = null, policy: WorkspacePolicy | null = null, limits: LibraryPolicy | null = null;
  let generation = 0, refreshing = false, refreshPending = false, active: AbortController | null = null, selected: string | null = null;
  let downloading = false;
  const externalPreviews = new Set<() => void>();
  let items: LibrarySummary[] = [], next: number | null = null, jobs: LibraryJob[] = [], batches: LibraryBatch[] = [];
  let resume: LibraryBatch | null = null, searchRequest: AbortController | null = null;
  const notice = node("p", t("library.connectYourWorkspaceToAdd"), "library-notice"); notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  const connection = button(t("library.connectWorkspace"), openConnection, "secondary");
  const heading = node("div", "", "library-heading");
  const copy = node("div"); copy.append(node("h3", t("library.yourResearchInOnePlace")), node("p", t("library.addFoldersFindInformationAnd"), "muted"));
  heading.append(copy, connection);
  const folderPicker = node("input"), filePicker = node("input");
  folderPicker.type = filePicker.type = "file"; folderPicker.multiple = filePicker.multiple = true;
  folderPicker.setAttribute("webkitdirectory", ""); folderPicker.hidden = filePicker.hidden = true;
  const addFolder = button(t("library.addFolder"), () => folderPicker.click()), addFiles = button(t("library.addFiles"), () => filePicker.click(), "secondary");
  const stop = button(t("library.pauseUpload"), () => active?.abort(), "secondary"); stop.hidden = true;
  const drop = node("div", "", "library-drop"); drop.id = "library-drop";
  drop.append(node("span", t("library.dropFoldersOrFilesHere"), "library-drop-title"), node("span", t("library.documentsImagesAndScientificData"), "muted"), addFolder, addFiles, stop);
  const progress = node("progress"); progress.max = 1; progress.value = 0; progress.hidden = true; progress.setAttribute("aria-label", t("library.fileTransferProgress"));
  const transfers = node("ul", "", "library-transfer-log"); transfers.setAttribute("aria-label", t("library.recentFileTransfers"));
  const search = node("input"); search.type = "search"; search.placeholder = t("library.searchFilesAndExtractedContent"); search.setAttribute("aria-label", t("library.searchLibrary"));
  const toolbar = node("div", "", "library-search"); toolbar.append(search, iconButton("refresh", t("library.refresh"), () => void refresh()));
  const list = node("div", "", "library-files"), inspector = node("section", "", "library-inspector");
  inspector.setAttribute("aria-label", t("library.selectedFile")); inspector.hidden = true;
  const content = node("div", "", "library-content"); content.append(list, inspector);
  const imports = node("details", "", "library-imports"); imports.append(node("summary", t("library.importsAndUploadRecovery")));
  const jobList = node("div"), batchList = node("div"); imports.append(jobList, batchList);
  root.replaceChildren(heading, drop, folderPicker, filePicker, notice, progress, transfers, toolbar, content, imports);

  const ready = () => !!gateway && Array.isArray(policy?.extensions["imbra.workspace:capabilities"])
    && policy!.extensions["imbra.workspace:capabilities"].includes("library-imports");
  const report = (text: string, failed = false) => { notice.textContent = text; notice.dataset["error"] = String(failed); };
  const log = (path: string, detail: string, failed = false) => {
    const row = node("li", `${path} · ${detail}`); row.dataset["error"] = String(failed); transfers.append(row);
    while (transfers.children.length > 100) transfers.firstElementChild?.remove();
  };
  function controls(): void {
    addFolder.disabled = addFiles.disabled = !!active || !ready() || !policy?.can_manage || !policy?.can_dispatch;
    search.disabled = !ready(); connection.textContent = gateway ? t("library.workspaceSettings") : t("library.connectWorkspace");
    stop.hidden = !active; progress.hidden = !active;
    stop.textContent = downloading ? t("library.cancelDownload") : t("library.pauseUpload");
  }
  function renderFiles(): void {
    list.replaceChildren();
    if (!items.length) {
      const empty = node("div", "", "library-empty");
      empty.append(node("h4", search.value ? t("library.noMatchingFiles") : t("library.buildYourResearchLibrary")),
        node("p", search.value ? t("library.tryAFileNameOr") : t("library.addAFolderToStart"), "muted"));
      list.append(empty);
    }
    for (const item of items) {
      const row = button("", () => void inspect(item.work), "library-file");
      row.setAttribute("aria-pressed", String(selected === item.work));
      const name = item.path.split("/").at(-1) || item.path;
      row.append(node("span", name.includes(".") ? name.split(".").at(-1)!.slice(0, 7).toUpperCase() : t("library.file"), "library-file-kind"));
      const text = node("span", "", "library-file-copy"); text.append(node("strong", name), node("span", item.path, "muted"));
      if (item.match) text.append(node("span", item.match.excerpt, "library-excerpt"));
      row.append(text, node("span", bytes(item.source.size_bytes ?? 0), "muted"), node("span", statusLabel(item.status), `library-state ${item.status}`));
      list.append(row);
    }
    if (next !== null) list.append(button(t("library.showMoreFiles"), () => void refresh(true), "secondary"));
  }
  function renderImports(): void {
    jobList.replaceChildren(node("h4", t("library.recentIndexingJobs")));
    for (const job of jobs) {
      const row = node("div", "", "library-job"); row.append(node("span", job.path), node("span", statusLabel(job.state), "muted"));
      if (job.detail) row.append(node("span", job.detail.replaceAll("_", " "), "library-caption"));
      if (job.item) row.append(button(t("library.open"), () => void inspect(job.item!), "secondary"));
      else if (!['completed', 'failed', 'cancelled'].includes(job.state) && policy?.can_manage) row.append(button(t("library.cancel"), () => {
        void gateway!.libraryCancelJob(job.id).then(() => refresh()).catch(error => report(message(error), true));
      }, "secondary"));
      jobList.append(row);
    }
    if (!jobs.length) jobList.append(node("p", t("library.noIndexingJobsYet"), "muted"));
    batchList.replaceChildren(node("h4", t("library.resumeAnUpload")), node("p", t("library.chooseAnImportThenSelect"), "muted"));
    for (const batch of batches) batchList.append(button(t("library.files", { title: batch.title, files: batch.files }), () => {
      resume = batch; report(t("library.resumingChooseTheSameFolder", { title: batch.title })); folderPicker.click();
    }, "library-resume"));
    if (resume) batchList.append(button(t("library.startANewImportInstead"), () => { resume = null; report(t("library.theNextSelectionWillCreate")); renderImports(); }, "secondary"));
  }
  async function refresh(more = false): Promise<void> {
    if (!ready() || !gateway || active) return;
    if (refreshing) { refreshPending = true; return; }
    refreshing = true; const current = generation, connected = gateway;
    searchRequest?.abort(); const request = new AbortController(); searchRequest = request;
    try {
      const [files, pending, folders] = await Promise.all([connected.libraryItems(search.value, more ? next ?? 0 : 0, request.signal),
        connected.libraryJobs(), connected.libraryBatches()]);
      if (current !== generation) return;
      const changed = more || JSON.stringify(items) !== JSON.stringify(files.items) || next !== files.next;
      const importsChanged = JSON.stringify(jobs) !== JSON.stringify(pending.jobs) || JSON.stringify(batches) !== JSON.stringify(folders.batches);
      items = more ? [...items, ...files.items] : files.items; next = files.next; jobs = pending.jobs; batches = folders.batches;
      if (changed) renderFiles();
      if (importsChanged && !imports.contains(document.activeElement)) renderImports();
      if (!selected) report((next !== null ? t("library.filesImportsInProgress", { length: items.length, length2: jobs.filter(job => !['completed', 'failed', 'cancelled'].includes(job.state)).length }) : t("library.filesImportsInProgress2", { length: items.length, length2: jobs.filter(job => !['completed', 'failed', 'cancelled'].includes(job.state)).length })));
    } catch (error) { if (current === generation && !request.signal.aborted) report(message(error), true); }
    finally { refreshing = false; if (refreshPending) { refreshPending = false; void refresh(); } }
  }
  async function inspect(work: string): Promise<void> {
    if (!gateway) return;
    const current = generation, connected = gateway; selected = work; renderFiles();
    inspector.hidden = false; inspector.replaceChildren(node("p", t("library.openingFile"), "muted"));
    try {
      const [item, page] = await Promise.all([connected.libraryItem(work), connected.libraryParts(work)]);
      if (current !== generation || selected !== work) return;
      inspector.replaceChildren();
      const title = node("h4", item.path.split("/").at(-1) || item.path); title.tabIndex = -1;
      inspector.append(button(t("library.closeFile"), () => { selected = null; inspector.hidden = true; renderFiles(); }, "secondary"), title,
        node("p", `${statusLabel(item.status)} · ${bytes(item.source.size_bytes ?? 0)}`, "muted"),
        button(t("library.downloadOriginal"), () => void download(item), "secondary"));
      if (policy?.can_manage && policy.can_dispatch) inspector.append(button(t("library.reindexFile"), () => {
        void connected.libraryReindex(item.upload, crypto.randomUUID()).then(() => { report(t("library.reindexingQueued")); void refresh(); }).catch(error => report(message(error), true));
      }, "secondary"));
      if (item.issues.length) {
        const issues = node("details"); issues.append(node("summary", t("library.indexingNotes", { length: item.issues.length })));
        for (const issue of item.issues) issues.append(node("p", issue.code.replaceAll("-", " "), "library-caption"));
        inspector.append(issues);
      }
      const preparation = node("details"); preparation.append(node("summary", t("library.datasetPreparation")));
      const prepared = node("div"); preparation.append(prepared); inspector.append(preparation);
      let preparationLoaded = false, candidateNext: number | null = 0;
      const loadCandidates = async () => {
        if (candidateNext === null) return;
        candidateMore.disabled = true;
        try {
          const result = await connected.libraryCandidates(work, candidateNext);
          if (current !== generation || selected !== work) return;
          if (!preparationLoaded) {
            prepared.replaceChildren();
            if (result.preparation) {
              const counts = result.preparation.counts;
              prepared.append(node("p", t("library.textCandidatesDuplicatesNeedChecks", { accepted: counts.accepted, duplicate: counts.duplicate, quarantined: counts.quarantined }), "library-caption"),
                node("p", t("library.preparedAutomaticallyForDatasetSelection"), "muted"));
            } else prepared.append(node("p", t("library.reindexThisFileToPrepare"), "muted"));
          }
          for (const candidate of result.items) {
            const label = candidate.status === "accepted" ? t("library.textChecksPassed") : candidate.status === "duplicate" ? t("library.duplicateText") : t("library.needsAQualityCheck");
            const row = node("div", "", "library-candidate");
            row.append(node("span", `${sourceLabel(candidate)} · ${label}`, "library-caption"));
            if (candidate.findings.length) row.append(node("p", candidate.findings.map(finding =>
              finding === "requires_modality_quality_check" ? "A format-specific check is needed before dataset use." : finding.replaceAll("_", " ")).join(" "), "muted"));
            prepared.append(row);
          }
          preparationLoaded = true; candidateNext = result.next; candidateMore.hidden = candidateNext === null;
        } catch (error) { if (current === generation && selected === work) prepared.append(node("p", message(error), "muted")); }
        finally { candidateMore.disabled = false; }
      };
      const candidateMore = button(t("library.moreDatasetCandidates"), () => void loadCandidates(), "secondary"); candidateMore.hidden = true;
      preparation.append(candidateMore);
      preparation.addEventListener("toggle", () => { if (preparation.open && !preparationLoaded && !candidateMore.disabled) void loadCandidates(); });
      const partList = node("div", "", "library-parts"), preview = node("div", "", "library-preview");
      let previewGeneration = 0;
      const append = (parts: LibraryPart[]) => {
        for (const part of parts) partList.append(button(sourceLabel(part), () => {
          const revision = ++previewGeneration; preview.replaceChildren(node("p", t("library.loadingPreview")));
          void connected.libraryPreview(work, part.ordinal).then(async value => {
            const raw = await previewBytes(value);
            if (revision === previewGeneration && current === generation && selected === work) showArtifactPreview(preview, value, raw);
          }).catch(error => { if (revision === previewGeneration) preview.replaceChildren(node("p", message(error))); });
        }, "secondary"));
      };
      append(page.items); let partNext = page.next;
      const more = button(t("library.moreExtractedContent"), () => {
        if (partNext === null) return;
        more.disabled = true;
        void connected.libraryParts(work, partNext).then(page => { append(page.items); partNext = page.next; more.hidden = partNext === null; })
          .catch(error => report(message(error), true)).finally(() => { more.disabled = false; });
      }, "secondary"); more.hidden = partNext === null;
      inspector.append(node("h5", t("library.extractedContent")), partList, more, preview);
      if (!page.items.length) {
        if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(item.source.media_type) && item.transfer.chunks === 1) {
          const chunk = await connected.libraryNative(work, 0);
          const value = { artifact: item.source, content: chunk.content, format: "image" as const };
          const data = await previewBytes(value);
          if (current === generation && selected === work) showArtifactPreview(preview, value, data);
        } else preview.append(node("p", t("library.theOriginalIsStoredThis"), "muted"));
      } else partList.querySelector<HTMLButtonElement>("button")?.click();
      title.focus();
    } catch (error) { if (current === generation && selected === work) inspector.replaceChildren(node("p", message(error))); }
  }
  function previewItem(work: string, host: HTMLElement): { destroy(): void } {
    const connected = gateway, current = generation; let live = true, request = 0;
    const valid = () => live && current === generation && connected === gateway;
    const clear = () => { live = false; request++; host.replaceChildren(); externalPreviews.delete(clear); };
    externalPreviews.add(clear);
    host.replaceChildren(node("p", t("library.openingSharedFile"), "muted"));
    if (!connected) { host.replaceChildren(node("p", t("library.connectTheSharedWorkspaceTo"))); return { destroy: clear }; }
    const content = node("div", "", "library-preview"), parts = node("div", "", "resource-preview-tools");
    const fail = (error: unknown) => { if (valid()) content.replaceChildren(node("p", message(error), "muted")); };
    const show = async (ordinal: number) => {
      const ticket = ++request; content.replaceChildren(node("p", t("library.loadingExtractedContent"), "muted"));
      try { const value = await connected.libraryPreview(work, ordinal), raw = await previewBytes(value); if (!valid() || ticket !== request) return; showArtifactPreview(content, value, raw); }
      catch (error) { if (ticket === request) fail(error); }
    };
    void Promise.all([connected.libraryItem(work), connected.libraryParts(work)]).then(async ([item, page]) => {
      if (!valid()) return;
      host.replaceChildren(node("h4", item.path.split("/").at(-1) || item.path), node("p", statusLabel(item.status), "muted"), parts, content);
      host.append(button(t("library.downloadOriginal"), () => void download(item), "secondary"));
      let next = page.next;
      const append = (values: LibraryPart[]) => { for (const part of values) parts.append(button(sourceLabel(part), () => void show(part.ordinal), "secondary")); };
      append(page.items);
      const more = button(t("library.moreExtractedContent"), () => {
        if (next === null || more.disabled) return; more.disabled = true;
        void connected.libraryParts(work, next).then(page => { if (!valid()) return; append(page.items); next = page.next; more.hidden = next === null; }).catch(fail).finally(() => { more.disabled = false; });
      }, "secondary"); more.hidden = next === null; host.append(more);
      if (page.items[0]) await show(page.items[0].ordinal);
      else if (["image/png", "image/jpeg", "image/webp", "image/gif"].includes(item.source.media_type) && item.transfer.chunks === 1) {
        const chunk = await connected.libraryNative(work, 0), value = { artifact: item.source, format: "image" as const, content: chunk.content }, raw = await previewBytes(value);
        if (valid()) showArtifactPreview(content, value, raw);
      } else content.append(node("p", t("library.theOriginalIsStoredNo"), "muted"));
    }).catch(error => { if (valid()) host.replaceChildren(node("p", message(error), "muted")); });
    return { destroy: clear };
  }
  async function download(item: LibraryItem): Promise<void> {
    if (!gateway || active) return;
    const controller = new AbortController(), connected = gateway, current = generation; active = controller; downloading = true; controls();
    const name = (item.path.split("/").at(-1) || "original").replace(/[\x00-\x1f\\/]/g, "_");
    try {
      let sink: LibraryDownloadSink;
      const picker = (window as SaveFileWindow).showSaveFilePicker;
      if (picker) sink = await (await picker.call(window, { suggestedName: name })).createWritable();
      else {
        if ((item.source.size_bytes ?? 0) > 64 * 1024 * 1024) throw new Error("Saving large files requires a browser that supports streaming file downloads.");
        const chunks: BlobPart[] = [];
        sink = { async write(value) { chunks.push(value as Uint8Array<ArrayBuffer>); }, async abort() { chunks.length = 0; },
          async close() { const url = URL.createObjectURL(new Blob(chunks, { type: item.source.media_type }));
            const link = node("a"); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); } };
      }
      await downloadLibraryFile(connected, item, sink, { signal: controller.signal, progress: done => {
        progress.value = done / Math.max(1, item.source.size_bytes ?? 1); report(t("library.downloading", { name, bytes: bytes(done) }));
      } }); report(t("library.downloaded", { name }));
    } catch (error) {
      const cancelled = controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
      if (current === generation) report(cancelled ? t("library.downloadCancelled") : message(error), !cancelled);
    }
    finally { active = null; downloading = false; controls(); }
  }
  async function importFiles(files: readonly CarriedFile[], signal?: AbortSignal): Promise<void> {
    if (!ready() || !gateway) { report(t("library.connectYourWorkspaceToAdd2")); openConnection(); return; }
    if (!policy?.can_manage || !policy.can_dispatch) { report(t("library.thisConnectionCannotAddFiles"), true); return; }
    if (active) { report(t("library.anUploadIsAlreadyIn")); return; }
    const controller = new AbortController(), connected = gateway, current = generation;
    const abort = () => controller.abort(); signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) controller.abort(); active = controller; controls(); transfers.replaceChildren();
    let queued = 0, failures = 0;
    try {
      const nextLimits = limits ?? await connected.libraryPolicy();
      if (current !== generation || controller.signal.aborted) throw new DOMException("Transfer paused.", "AbortError");
      limits = nextLimits;
      if (files.length > limits.max_files) throw new Error(`Choose at most ${limits.max_files.toLocaleString()} files in one import.`);
      if (!files.length) return;
      const title = files[0]!.relativePath?.split("/")[0] || (files.length === 1 ? files[0]!.name : `${files.length} files`);
      const batch = resume ?? (await connected.libraryBeginBatch(crypto.randomUUID(), title)).batch;
      if (current !== generation || controller.signal.aborted) throw new DOMException("Transfer paused.", "AbortError");
      resume = batch;
      for (const file of files) {
        if (controller.signal.aborted || current !== generation) break;
        const path = file.relativePath || file.name;
        try {
          if ((file.size ?? Infinity) > limits.max_file_bytes) throw new Error(`This file exceeds the workspace's ${bytes(limits.max_file_bytes)} file limit.`);
          const request = "file:" + await sha256(new TextEncoder().encode(path.normalize("NFC")));
          const imported = await uploadLibraryFile(connected, batch.id, request, file, { signal: controller.signal, progress: state => {
            if (current !== generation) return;
            progress.value = state.bytes / Math.max(1, state.total); report(`${state.phase === "checking" ? t("library.checkingSavedChunks") : state.phase === "queued" ? t("library.queuedForIndexing") : t("library.uploading")} · ${path} · ${bytes(state.bytes)} / ${bytes(state.total)}`);
          } });
          if (current !== generation) break;
          queued++; log(path, imported.state === "completed" ? t("library.alreadyInLibrary") : t("library.queuedForIndexing"));
        } catch (error) { if (controller.signal.aborted) break; failures++; log(path, message(error), true); }
      }
      if (current !== generation) return;
      if (!controller.signal.aborted && failures === 0) { await connected.libraryCloseBatch(batch.id); if (current === generation) resume = null; }
      report(controller.signal.aborted ? t("library.uploadPausedChooseTheSame") : t("library.filesAccepted", { queued, value: failures ? t("library.needAttention", { failures }) : "" }), failures > 0);
    } catch (error) { if (current === generation) report(message(error), true); }
    finally { signal?.removeEventListener("abort", abort); active = null; controls(); if (current === generation) void refresh(); }
  }
  for (const picker of [folderPicker, filePicker]) picker.addEventListener("change", () => {
    const files = Array.from(picker.files ?? []).map((file): CarriedFile => ({ name: file.name, size: file.size, type: file.type,
      relativePath: file.webkitRelativePath || file.name, arrayBuffer: () => file.arrayBuffer(), slice: (start, end) => file.slice(start, end) }));
    picker.value = ""; void importFiles(files);
  });
  drop.addEventListener("dragover", event => { event.preventDefault(); drop.dataset["over"] = "true"; });
  drop.addEventListener("dragleave", () => delete drop.dataset["over"]);
  drop.addEventListener("drop", event => {
    event.preventDefault(); delete drop.dataset["over"];
    void readFolderDrop(event.dataTransfer).then(async result => {
      await importFiles(result.carried); for (const issue of result.issues) log(issue.path, issue.message, true);
      if (result.paths.length && !result.carried.length) report(t("library.useAddFolderToSelect"));
    }).catch(error => report(message(error), true));
  });
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener("input", () => { clearTimeout(searchTimer); searchRequest?.abort(); searchTimer = setTimeout(() => void refresh(), 250); });
  controls(); renderFiles(); renderImports();
  const timer = setInterval(() => {
    if (!root.isConnected) { clearInterval(timer); return; }
    if (!root.closest("[hidden]") && jobs.some(job => !['completed', 'failed', 'cancelled'].includes(job.state))) void refresh();
  }, 4000);
  return { ready, previewItem, refresh: () => { void refresh(); }, importFiles,
    openItem: (work: string) => { void inspect(work); },
    setConnection(nextGateway: WorkspaceGateway | null, nextPolicy: WorkspacePolicy | null): void {
      for (const clear of [...externalPreviews]) clear();
      generation++; active?.abort(); searchRequest?.abort(); gateway = nextGateway; policy = nextPolicy; limits = null;
      selected = null; resume = null; items = []; jobs = []; batches = []; next = null; inspector.hidden = true; transfers.replaceChildren();
      controls(); renderFiles(); renderImports();
      report(ready() ? t("library.connected", { principal: policy!.principal }) : gateway ? t("library.folderIndexingIsNotAvailable") : t("library.connectYourWorkspaceToAdd"));
      if (ready()) void refresh();
    },
  };
}
