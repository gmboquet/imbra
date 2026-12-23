/** Local capture only. Transcription is handed to the existing authenticated gateway by the host. */
export interface MeetingDraft {
  id: string; title: string; startedAt: string; mimeType: string; durationMs: number;
  state: "recording" | "paused" | "saved"; chunks: Blob[]; notes: Array<{ atMs: number; text: string }>;
  transcript?: string;
}
export interface MeetingSummary { id: string; title: string; startedAt: string; }
function checkedDraft(draft: MeetingDraft | null): MeetingDraft | null {
  if (!draft) return null;
  if (typeof draft.id !== "string" || typeof draft.title !== "string" || typeof draft.mimeType !== "string"
    || !Number.isFinite(Date.parse(draft.startedAt)) || !Number.isFinite(draft.durationMs) || draft.durationMs < 0
    || !Array.isArray(draft.chunks) || !draft.chunks.every(chunk => chunk instanceof Blob)
    || !Array.isArray(draft.notes) || !draft.notes.every(note => note && Number.isFinite(note.atMs) && note.atMs >= 0 && typeof note.text === "string")) {
    throw new Error("The saved recording could not be read.");
  }
  return draft;
}
export interface MeetingStore { load(id?: string): Promise<MeetingDraft | null>; save(draft: MeetingDraft): Promise<void>; list?(): Promise<MeetingSummary[]>; }
export function meetingStore(workspace: string): MeetingStore {
  async function database(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("imbra-meeting-drafts", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts");
      request.onerror = () => reject(request.error); request.onsuccess = () => resolve(request.result);
    });
  }
  async function access(mode: IDBTransactionMode, draft?: MeetingDraft, id?: string): Promise<MeetingDraft | null> {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("drafts", mode), store = tx.objectStore("drafts");
        let result: MeetingDraft | null = null;
        const request = store.get(id ? [workspace, id] : workspace);
        request.onsuccess = () => {
          if (draft) {
            store.put(draft, [workspace, draft.id]); store.put(draft.id, workspace);
            const index = store.get([workspace, "index"]);
            index.onsuccess = () => store.put([{ id: draft.id, title: draft.title, startedAt: draft.startedAt },
              ...(Array.isArray(index.result) ? index.result : []).filter((entry: MeetingSummary) => entry.id !== draft.id)], [workspace, "index"]);
            result = draft;
          } else if (typeof request.result === "string") {
            const record = store.get([workspace, request.result]); record.onsuccess = () => { result = record.result ?? null; };
          } else result = request.result ?? null;
        };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }
  return { load: id => access("readonly", undefined, id), save: async draft => { await access("readwrite", draft); },
    async list() {
      const db = await database();
      try { return await new Promise<MeetingSummary[]>((resolve, reject) => {
        const request = db.transaction("drafts").objectStore("drafts").get([workspace, "index"]);
        request.onsuccess = () => resolve(request.result ?? []); request.onerror = () => reject(request.error);
      }); } finally { db.close(); }
    },
  };
}
export interface CaptureHost {
  stream(): Promise<MediaStream>; recorder(stream: MediaStream): MediaRecorder; now(): number;
}
export const browserCapture: CaptureHost = {
  stream: () => navigator.mediaDevices.getUserMedia({ audio: true }),
  recorder: stream => {
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type));
    return new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64000 });
  },
  now: () => Date.now(),
};
export const meetingFilename = (draft: MeetingDraft): string => `${draft.title.replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 100) || "Meeting"}-${draft.startedAt.slice(0, 10)}.${draft.mimeType.includes("mp4") ? "m4a" : draft.mimeType.includes("ogg") ? "ogg" : draft.mimeType.includes("mpeg") ? "mp3" : draft.mimeType.includes("wav") ? "wav" : draft.mimeType.includes("flac") ? "flac" : "webm"}`;

export class MeetingCapture {
  draft: MeetingDraft | null = null;
  error = "";
  pending = false;
  persisted: boolean | null = null;
  private recording: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private since = 0;
  private writes = Promise.resolve();
  constructor(private store: MeetingStore, private host: CaptureHost, private changed: () => void) {}
  get active(): boolean { return this.recording !== null; }
  get durationMs(): number { return (this.draft?.durationMs ?? 0) + (this.draft?.state === "recording" && this.active ? this.host.now() - this.since : 0); }
  async restore(): Promise<void> {
    try {
      const draft = checkedDraft(await this.store.load());
      if (!draft || this.active || this.pending || this.draft) return;
      this.draft = { ...draft, state: "saved" };
      this.persisted = true;
      if (draft.state !== "saved") this.error = "Recovered the last saved audio. Recording stopped when this window closed; the final unsaved seconds may be missing.";
    } catch { this.error = "Local recovery storage is unavailable. Download your recording before closing this window."; }
    this.changed();
  }
  private save(): void {
    if (!this.draft) return;
    const snapshot = { ...this.draft, durationMs: this.durationMs, chunks: [...this.draft.chunks], notes: [...this.draft.notes] };
    this.writes = this.writes.then(async () => {
      await this.store.save(snapshot); this.persisted = true; this.changed();
    }).catch(() => {
      this.persisted = false; this.error = "Autosave failed. Keep this window open and download your audio when you stop."; this.changed();
    });
  }
  async start(title: string): Promise<void> {
    if (this.active || this.pending) return;
    this.pending = true; this.error = ""; this.changed();
    try {
      const stream = await this.host.stream(); this.stream = stream;
      const recorder = this.host.recorder(stream);
      const draft: MeetingDraft = { id: crypto.randomUUID(), title: title.trim() || "Meeting", startedAt: new Date(this.host.now()).toISOString(),
        mimeType: recorder.mimeType, durationMs: 0, state: "recording", chunks: [], notes: [] };
      recorder.addEventListener("dataavailable", event => {
        if (event.data.size) { draft.chunks.push(event.data); this.save(); }
        // Keep the browser's bounded upload path and memory use within 64 MiB.
        if (draft.chunks.reduce((size, chunk) => size + chunk.size, 0) >= 60 * 1024 * 1024 && recorder.state !== "inactive") {
          this.error = "This recording reached its 60 MiB segment limit. Save this part and start the next."; this.stop();
        }
      });
      recorder.addEventListener("stop", () => {
        if (draft.state === "recording") draft.durationMs += this.host.now() - this.since;
        draft.state = "saved"; this.release(); this.save(); this.changed();
      });
      recorder.addEventListener("error", () => { this.error = "Recording was interrupted. Any captured audio is kept below."; this.stop(); });
      for (const track of stream.getTracks()) track.addEventListener("ended", () => {
        if (this.recording) { this.error = "Microphone disconnected. Captured audio has been kept."; this.stop(); }
      });
      // Do not replace a recovered draft until the microphone and recorder actually work.
      recorder.start(10_000); this.draft = draft; this.persisted = null; this.recording = recorder; this.since = this.host.now(); this.save();
    } catch (error) {
      this.release();
      this.error = error instanceof DOMException && error.name === "NotAllowedError"
        ? "Microphone access was not allowed. Enable it for this app and try again, or add an existing recording."
        : "The microphone could not start. Check your audio input or add an existing recording.";
    } finally { this.pending = false; this.changed(); }
  }
  pause(): void {
    if (!this.recording || !this.draft || this.draft.state !== "recording") return;
    this.recording.pause(); this.draft.durationMs += this.host.now() - this.since; this.draft.state = "paused"; this.save(); this.changed();
  }
  resume(): void {
    if (!this.recording || !this.draft || this.draft.state !== "paused") return;
    this.recording.resume(); this.since = this.host.now(); this.draft.state = "recording"; this.save(); this.changed();
  }
  stop(): void { if (this.recording?.state !== "inactive") this.recording?.stop(); }
  addNote(text: string): void {
    if (!this.draft || !text.trim()) return;
    this.draft.notes.push({ atMs: this.durationMs, text: text.trim().slice(0, 2000) }); this.save(); this.changed();
  }
  setTranscript(text: string): void { if (this.draft) { this.draft.transcript = text; this.save(); this.changed(); } }
  private release(): void {
    this.recording = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop(); this.stream = null;
  }
  async flushed(): Promise<void> { await this.writes; }
  async importRecording(file: File, title: string, startedAt: string, durationMs: number): Promise<void> {
    if (this.active || this.pending) throw new Error("Stop the current recording before opening another.");
    if (!file.size || file.size > 60 * 1024 * 1024) throw new Error("Choose a nonempty recording of at most 60 MiB.");
    if (!Number.isFinite(Date.parse(startedAt)) || !Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 86_400_000) throw new Error("Enter the recording date and a duration of up to 24 hours.");
    this.pending = true; this.changed();
    try {
      await this.flushed();
      this.draft = { id: crypto.randomUUID(), title: title.trim() || file.name, startedAt: new Date(startedAt).toISOString(),
        mimeType: file.type || ({ wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac" } as Record<string, string>)[file.name.split(".").at(-1)?.toLowerCase() ?? ""] || "audio/webm",
        durationMs, state: "saved", chunks: [file], notes: [] };
      this.error = ""; this.persisted = null; this.save(); this.changed(); await this.flushed();
    } finally { this.pending = false; this.changed(); }
  }
  async open(id: string): Promise<void> {
    if (this.active || this.pending) return;
    await this.flushed(); const draft = checkedDraft(await this.store.load(id));
    this.draft = draft ? { ...draft, state: "saved" } : null; this.persisted = draft ? true : null; this.error = ""; this.changed();
  }
}
