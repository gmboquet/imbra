// Optional recording controls. The standard workbench opens existing files in the Library.
import { browserCapture, MeetingCapture, meetingFilename, meetingStore, type CaptureHost, type MeetingStore } from "./meeting-capture.js";
import { mountMeetingWorkspace } from "./meeting-workspace-view.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import type { WorkspacePolicy } from "@imbra/client-contracts";
import { dateIn, t } from "./i18n.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const clock = (ms: number) => `${Math.floor(ms / 60_000).toString().padStart(2, "0")}:${Math.floor(ms / 1000 % 60).toString().padStart(2, "0")}`;
export interface MeetingOptions {
  captureHost?: CaptureHost;
  store?: MeetingStore;
  workspace: string;
  transcriber(): { available: boolean; detail: string };
  transcribe(file: File): Promise<string>;
  addFiles(): void;
  settings(): void;
}
export function mountMeetingCapture(root: HTMLElement, trigger: HTMLButtonElement, options: MeetingOptions) {
  let submitting = false, wasActive = false, url: string | null = null, notesUrl: string | null = null, previewId = "", newSession = true;
  let connectionRevision = 0, recordingConnection = 0, destinationNotice = "";
  const title = el("input"); title.placeholder = t("library.meetingTitleOptional"); title.setAttribute("aria-label", t("library.meetingTitle"));
  const heading = el("h3", t("library.recordAMeeting")), status = el("p", "", "meeting-status"), error = el("p", "", "meeting-error");
  status.setAttribute("role", "status"); error.setAttribute("role", "alert");
  const elapsed = el("span", "00:00", "meeting-clock"); elapsed.setAttribute("aria-label", t("library.recordedDuration"));
  const button = (label: string, action: () => void, cls = "secondary") => {
    const node = el("button", label, cls); node.type = "button"; node.addEventListener("click", action); return node;
  };
  const hide = button(t("library.minimize"), () => { root.hidden = true; trigger.focus(); });
  const top = el("div", "", "meeting-heading"); top.append(heading, elapsed, hide);
  const automatic = el("input"); automatic.type = "checkbox"; automatic.id = "meeting-auto-transcribe"; automatic.checked = true;
  const autoLabel = el("label", "", "meeting-option"); autoLabel.append(automatic, document.createTextNode(t("library.createATranscriptWhenI")));
  const capability = el("p", "", "muted");
  const start = button(t("library.startRecording"), () => { newSession = true; recordingConnection = connectionRevision; destinationNotice = ""; void capture.start(title.value); }, "");
  const pause = button(t("library.pause"), () => capture.draft?.state === "paused" ? capture.resume() : capture.pause());
  const stop = button(t("library.stopSave"), () => capture.stop());
  const audioPicker = el("input"); audioPicker.type = "file"; audioPicker.accept = "audio/*,.webm,.m4a,.mp3,.wav,.ogg,.flac"; audioPicker.hidden = true;
  const addRecording = button(t("library.addRecording"), () => audioPicker.click());
  const controls = el("div", "", "meeting-controls"); controls.append(start, pause, stop, addRecording, audioPicker);
  const importForm = el("form", "", "meeting-import"); importForm.hidden = true;
  const importedName = el("p"), importedDate = el("input"), importedDuration = el("input");
  importedDate.type = "datetime-local"; importedDate.required = true; importedDate.setAttribute("aria-label", t("library.recordingDateAndTime"));
  importedDuration.type = "number"; importedDuration.min = "0.001"; importedDuration.max = "86400"; importedDuration.step = "any"; importedDuration.required = true; importedDuration.setAttribute("aria-label", t("library.recordingDurationInSeconds"));
  const importSubmit = el("button", t("library.openRecording")); importSubmit.type = "submit";
  importForm.append(importedName, el("label", t("library.recordingDateAndTime")), importedDate, el("label", t("library.durationInSeconds")), importedDuration, importSubmit,
    button(t("library.cancelImport"), () => { importForm.hidden = true; importedFile = null; }));
  let importedFile: File | null = null;
  audioPicker.addEventListener("change", () => {
    const file = audioPicker.files?.[0]; audioPicker.value = ""; if (!file) return;
    importedFile = file; importForm.hidden = false; importedName.textContent = t("library.reviewTheDateAndDuration", { name: file.name });
    const date = new Date(file.lastModified || Date.now()); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); importedDate.value = date.toISOString().slice(0, 16); importedDuration.value = "";
    const media = el("audio"), url = URL.createObjectURL(file); media.preload = "metadata";
    const dispose = () => { media.removeAttribute("src"); media.load(); URL.revokeObjectURL(url); };
    const timeout = setTimeout(dispose, 5000);
    media.addEventListener("loadedmetadata", () => {
      if (importedFile === file && Number.isFinite(media.duration) && media.duration > 0) importedDuration.value = String(Math.ceil(media.duration * 1000) / 1000);
      clearTimeout(timeout); dispose();
    }, { once: true });
    media.addEventListener("error", () => { clearTimeout(timeout); dispose(); }, { once: true }); media.src = url;
  });
  importForm.addEventListener("submit", event => {
    event.preventDefault(); if (!importedFile || capture.active || submitting || !importForm.reportValidity()) return;
    void capture.importRecording(importedFile, title.value.trim() || importedFile.name, importedDate.value, Math.round(Number(importedDuration.value) * 1000))
      .then(() => { importForm.hidden = true; importedFile = null; transcript.textContent = t("library.recordingOpenedSaveItTo"); })
      .catch(failure => { error.textContent = failure instanceof Error ? failure.message : t("library.thisRecordingCouldNotBe"); });
  });
  const note = el("input"); note.placeholder = t("library.decisionActionOrKeyMoment"); note.maxLength = 2000; note.setAttribute("aria-label", t("library.meetingNote"));
  const noteForm = el("form", "", "meeting-note-form"); const add = el("button", t("library.markMoment")); add.type = "submit";
  noteForm.append(note, add); noteForm.addEventListener("submit", event => { event.preventDefault(); capture.addNote(note.value); note.value = ""; note.focus(); });
  const notes = el("ul", "", "meeting-notes"); notes.setAttribute("aria-label", t("library.timestampedMeetingNotes"));
  const audio = el("audio"); audio.controls = true;
  const download = el("a", t("library.downloadAudio")); download.className = "meeting-download";
  const downloadNotes = el("a", t("library.downloadNotes")); downloadNotes.className = "meeting-download";
  const transcript = el("p", "", "meeting-transcript"); transcript.setAttribute("role", "status");
  const transcribe = button(t("library.createTranscript"), () => void send());
  const result = el("div", "", "meeting-result"); result.append(audio, download, downloadNotes, transcribe, transcript);
  const speakerCapability = el("p", "", "muted");
  const details = el("details"); details.append(el("summary", t("library.recordingAndSpeakerDetails")),
    el("p", t("library.capturesYourMicrophoneIncludingPeople"), "muted"),
    speakerCapability,
    button(t("library.audioSettings"), () => { root.hidden = true; options.settings(); }));
  root.className = "meeting-dock"; root.hidden = true; root.setAttribute("role", "region"); root.setAttribute("aria-label", t("library.meetingRecorder"));
  root.append(top, el("p", t("library.letParticipantsKnowYouRe"), "muted"), title, status, error, controls, importForm, autoLabel, capability, noteForm, notes, result, details);
  const store = options.store ?? meetingStore(options.workspace);
  const capture = new MeetingCapture(store, options.captureHost ?? browserCapture, render);
  const workspaceRoot = el("section"); root.append(workspaceRoot);
  const managed = mountMeetingWorkspace(workspaceRoot, render, (id, text) => { if (capture.draft?.id === id) capture.setTranscript(text); });
  const history = el("details"); history.append(el("summary", t("library.savedMeetingsOnThisDevice")));
  const historyList = el("div", "", "meeting-history"); history.append(historyList); root.append(history);
  history.addEventListener("toggle", () => {
    if (!history.open) return;
    void capture.flushed().then(() => store.list?.() ?? []).then(items => {
      historyList.replaceChildren();
      if (!items.length) historyList.append(el("p", t("library.noSavedMeetingsYet"), "muted"));
      for (const item of items) {
        const open = button(`${item.title} · ${dateIn(item.startedAt)}`, () => {
          if (capture.active || capture.pending || submitting) return;
          transcript.textContent = "";
          void capture.open(item.id).catch(() => { error.textContent = t("library.thisSavedRecordingCouldNot"); });
        });
        open.disabled = capture.active || capture.pending || submitting; historyList.append(open);
      }
    }).catch(() => { historyList.replaceChildren(el("p", t("library.savedMeetingsCouldNotBe"))); });
  });
  async function send(): Promise<void> {
    const draft = capture.draft;
    if (!draft || capture.active || submitting || !draft.chunks.length) return;
    destinationNotice = "";
    const reader = managed.connected() ? managed.transcriber() : options.transcriber();
    if (!reader.available && !managed.connected()) { transcript.textContent = reader.detail; return; }
    submitting = true; transcript.textContent = t("library.creatingTranscriptYourOriginalAudio"); render();
    try {
      if (managed.connected()) { await managed.save(draft); transcript.textContent = t("library.savedToYourWorkspaceTranscript"); }
      else { const result = await options.transcribe(new File(draft.chunks, meetingFilename(draft), { type: draft.mimeType })); transcript.textContent = result; capture.setTranscript(result); }
    }
    catch (error) { transcript.textContent = t("library.yourAudioIsStillAvailable", { value: error instanceof Error ? error.message : t("library.transcriptionFailed") }); }
    finally { submitting = false; render(); }
  }
  function render(): void {
    const draft = capture.draft, active = capture.active, reader = managed.connected() ? managed.transcriber() : options.transcriber();
    const supported = !!options.captureHost || (typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia);
    start.disabled = !supported || capture.pending || active || submitting;
    addRecording.disabled = active || capture.pending || submitting;
    start.textContent = draft ? t("library.newRecording") : t("library.startRecording");
    title.disabled = active || capture.pending; automatic.disabled = active || !reader.available;
    pause.hidden = stop.hidden = !active; pause.textContent = draft?.state === "paused" ? t("library.resume") : t("library.pause");
    noteForm.hidden = !draft; result.hidden = !draft || active || !draft.chunks.length;
    elapsed.textContent = clock(capture.durationMs);
    trigger.textContent = active ? `${draft?.state === "paused" ? t("library.paused") : t("library.recording")} · ${clock(capture.durationMs)}` : t("library.recordMeeting");
    trigger.dataset["recording"] = String(active);
    status.textContent = capture.pending ? t("library.preparingRecording") : active ? `${draft?.state === "paused" ? t("library.paused") : t("library.recordingMicrophone")} · ${capture.persisted === false ? t("library.autosaveNeedsAttention") : t("library.autosavingOnThisDevice")}`
      : draft ? `${capture.persisted === false ? t("library.audioInThisWindowDownload") : capture.persisted === null ? t("library.savingOnThisDevice") : t("library.savedOnThisDevice")} · ${draft.title}` : t("library.readyWhenYouAre");
    error.textContent = supported ? [capture.error, destinationNotice].filter(Boolean).join(" ") : t("library.microphoneRecordingIsUnavailableIn");
    capability.textContent = reader.detail;
    transcript.hidden = managed.connected() && !!draft?.transcript;
    speakerCapability.textContent = managed.connected() ? t("library.workspaceTranscriptsRetainTimestampedSpeech")
      : t("library.connectAMeetingEnabledWorkspace");
    transcribe.textContent = managed.connected() ? reader.available ? t("library.saveTranscribeInWorkspace") : t("library.saveRecordingInWorkspace") : t("library.createTranscript");
    transcribe.disabled = submitting || (managed.connected() ? !managed.canSave() : !reader.available);
    if (draft && !active && draft.chunks.length && previewId !== draft.id) {
      if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(new Blob(draft.chunks, { type: draft.mimeType }));
      previewId = draft.id; audio.src = url; download.href = url; download.download = meetingFilename(draft);
    }
    notes.replaceChildren(...(draft?.notes ?? []).map(mark => el("li", `${clock(mark.atMs)} · ${mark.text}`)));
    if (draft && !active) {
      if (!submitting && draft.transcript) transcript.textContent = draft.transcript;
      if (notesUrl) URL.revokeObjectURL(notesUrl);
      notesUrl = URL.createObjectURL(new Blob([`${draft.title}\n${draft.startedAt}\n\n${draft.notes.map(mark => `${clock(mark.atMs)} · ${mark.text}`).join("\n")}\n\n${draft.transcript ?? "Transcript not created."}`], { type: "text/plain" }));
      downloadNotes.href = notesUrl; downloadNotes.download = `${draft.title.replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 100) || "Meeting"}-notes.txt`;
    }
    if (active) transcript.textContent = "";
    if (wasActive && !active && newSession && automatic.checked && reader.available && draft?.chunks.length) {
      newSession = false;
      if (recordingConnection !== connectionRevision) {
        destinationNotice = "The workspace changed during recording. Your audio is kept on this device. Choose Save & transcribe when you are ready to send it to the current workspace.";
        error.textContent = destinationNotice;
      } else void send();
    }
    wasActive = active;
  }
  trigger.addEventListener("click", () => { root.hidden = !root.hidden; render(); if (!root.hidden) start.focus(); });
  root.addEventListener("keydown", event => { if (event.key === "Escape") { root.hidden = true; trigger.focus(); } });
  window.addEventListener("beforeunload", event => { if (capture.active || capture.pending || submitting) { event.preventDefault(); event.returnValue = ""; } });
  const timer = setInterval(() => {
    if (!root.isConnected) { clearInterval(timer); capture.stop(); return; }
    if (capture.active) { elapsed.textContent = clock(capture.durationMs); trigger.textContent = `${capture.draft?.state === "paused" ? t("library.paused") : t("library.recording")} · ${clock(capture.durationMs)}`; }
  }, 1000);
  void capture.restore(); render();
  return { refresh: render, openMeeting: (id: string) => { root.hidden = false; render(); void managed.openMeeting(id); },
    openPerson: (id: string) => { root.hidden = false; render(); managed.openPerson(id); }, setConnection: (gateway: WorkspaceGateway | null, policy: WorkspacePolicy | null) => { connectionRevision++; managed.setConnection(gateway, policy); } };
}
