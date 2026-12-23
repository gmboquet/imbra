import {
  decodeMeeting, type MeetingActivityConfirm, type MeetingDetail, type MeetingSpeakerConfirm, type MeetingTypes,
} from "@imbra/client-contracts";
import { sha256 } from "./artifact-transfer.js";

const CHUNK = 1024 * 1024;
const MAX_AUDIO = 60 * CHUNK;
const envelope = <T extends object>(value: T) => ({ schema_version: "1.0.0" as const, ...value, extensions: {} });
const check = (signal?: AbortSignal): void => { if (signal?.aborted) throw new DOMException("Meeting transfer paused.", "AbortError"); };

/** A WorkspaceGateway supplies the token, endpoint policy, response bounds and reconnect boundary. */
export interface MeetingServiceTransport {
  serviceRequest<T>(path: string, decode: (value: unknown) => T, body?: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<T>;
}
export interface MeetingFileProgress { phase: "checking" | "uploading" | "saved"; bytes: number; total: number; meeting: string | null; }
export interface MeetingFileOptions {
  request: string; title: string; startedAt: string; durationMs: number;
  signal?: AbortSignal; progress?: (value: MeetingFileProgress) => void;
}
export interface MeetingRevisionRequest { request: string; expectedRevision: number; }
export interface MeetingSpeakerRequest extends MeetingRevisionRequest { speaker: string; personId: string | null; name: string | null; }
export interface MeetingActivityRequest extends MeetingRevisionRequest { activity: string; status: "confirmed" | "dismissed"; }

function encode(bytes: Uint8Array): string {
  let raw = "";
  for (let start = 0; start < bytes.length; start += 8192) raw += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(raw);
}

/** Authenticated meeting transport. It never receives model credentials or a native filesystem path. */
export class MeetingGateway {
  constructor(private readonly workspace: MeetingServiceTransport) {}

  private request<K extends keyof MeetingTypes>(path: string, definition: K, body?: unknown, signal?: AbortSignal): Promise<MeetingTypes[K]> {
    return this.workspace.serviceRequest(`v1/meetings${path}`, value => decodeMeeting(value, definition), body, signal);
  }
  policy(signal?: AbortSignal) { return this.request("/policy", "meeting_policy", undefined, signal); }
  list(after: string | null = null, signal?: AbortSignal) {
    return this.request(`?limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`, "meeting_page", undefined, signal);
  }
  people(after: string | null = null, signal?: AbortSignal) {
    return this.request(`/people?limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`, "meeting_people", undefined, signal);
  }
  private detail(id: string, value: MeetingDetail): MeetingDetail {
    if (value.id !== id) throw new Error("The meeting response belongs to a different recording.");
    return value;
  }
  async read(id: string, signal?: AbortSignal): Promise<MeetingDetail> {
    return this.detail(id, (await this.request("/read", "meeting_result", decodeMeeting(envelope({ meeting: id }), "meeting_read"), signal)).meeting);
  }
  async person(id: string, after = "", snapshot: string | null = null, signal?: AbortSignal) {
    if (after && !snapshot) throw new Error("Continue a person history using its saved snapshot.");
    const page = await this.request("/people/read", "meeting_person_result", decodeMeeting(envelope({ person: id,
      after, snapshot, limit: 50 }), "meeting_person_request"), signal);
    if (page.person.id !== id || (snapshot !== null && page.snapshot !== snapshot)) throw new Error("The person history changed while reading this page. Refresh to see its current state.");
    return page;
  }
  async cancel(id: string, options: MeetingRevisionRequest, signal?: AbortSignal): Promise<MeetingDetail> {
    return this.detail(id, (await this.request("/cancel", "meeting_result", decodeMeeting(envelope({ meeting: id,
      request: options.request, expected_revision: options.expectedRevision }), "meeting_transcribe"), signal)).meeting);
  }
  async transcribe(id: string, options: MeetingRevisionRequest, signal?: AbortSignal): Promise<MeetingDetail> {
    return this.detail(id, (await this.request("/transcribe", "meeting_result", decodeMeeting(envelope({ meeting: id,
      request: options.request, expected_revision: options.expectedRevision }), "meeting_transcribe"), signal)).meeting);
  }
  async confirmSpeaker(id: string, options: MeetingSpeakerRequest, signal?: AbortSignal): Promise<MeetingDetail> {
    const body: MeetingSpeakerConfirm = envelope({ meeting: id, request: options.request,
      expected_revision: options.expectedRevision, speaker: options.speaker, person_id: options.personId, name: options.name });
    return this.detail(id, (await this.request("/speakers/confirm", "meeting_result", decodeMeeting(body, "meeting_speaker_confirm"), signal)).meeting);
  }
  async confirmActivity(id: string, options: MeetingActivityRequest, signal?: AbortSignal): Promise<MeetingDetail> {
    const body: MeetingActivityConfirm = envelope({ meeting: id, request: options.request,
      expected_revision: options.expectedRevision, activity: options.activity, status: options.status });
    return this.detail(id, (await this.request("/activities/confirm", "meeting_result", decodeMeeting(body, "meeting_activity_confirm"), signal)).meeting);
  }

  /** Reuse the same request key on retry: every acknowledged byte is checked against the selected file. */
  async saveFile(file: File, options: MeetingFileOptions): Promise<MeetingDetail> {
    const { signal, progress } = options;
    check(signal);
    if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_AUDIO) throw new Error("Choose a nonempty recording of at most 60 MiB.");
    const policy = await this.policy(signal);
    if (policy.chunk_bytes !== CHUNK || file.size > policy.max_audio_bytes) throw new Error("This recording exceeds the meeting service's supported transfer limit.");
    progress?.({ phase: "checking", bytes: 0, total: file.size, meeting: null });
    // WebCrypto has no incremental digest API. This single read is strictly bounded by the 60 MiB recording cap.
    const bytes = new Uint8Array(await file.arrayBuffer());
    check(signal);
    if (bytes.length !== file.size) throw new Error("The recording changed while it was being read.");
    const digest = await sha256(bytes);
    check(signal);
    const create = decodeMeeting(envelope({ request: options.request, title: options.title.normalize("NFC"),
      started_at: options.startedAt, duration_ms: options.durationMs, media_type: file.type || "audio/webm",
      size_bytes: file.size, sha256: digest }), "meeting_create");
    let meeting = (await this.request("", "meeting_result", create, signal)).meeting;
    const id = meeting.id;
    const bound = (value: MeetingDetail): void => {
      if (value.id !== id || value.title !== create.title || value.started_at !== create.started_at
        || value.duration_ms !== create.duration_ms || value.audio.sha256 !== digest || value.audio.size_bytes !== file.size
        || value.audio.media_type !== create.media_type || value.audio.received_bytes > file.size
        || (value.audio.received_bytes !== file.size && value.audio.received_bytes % CHUNK !== 0)) {
        throw new Error("The saved meeting does not match this recording. Keep both by starting a new upload.");
      }
    };
    bound(meeting);
    let checked = 0;
    for (const chunk of meeting.chunk_receipts) {
      check(signal);
      const size = Math.min(CHUNK, file.size - checked);
      if (chunk.offset !== checked || chunk.size_bytes !== size || checked + size > meeting.audio.received_bytes
        || await sha256(bytes.subarray(checked, checked + size)) !== chunk.sha256) throw new Error("This recording differs from the saved meeting upload.");
      checked += size;
      progress?.({ phase: "checking", bytes: checked, total: file.size, meeting: id });
    }
    if (checked !== meeting.audio.received_bytes) throw new Error("The saved meeting is missing acknowledged audio chunks. Retry to read its saved state.");
    if (meeting.state !== "uploading" && checked !== file.size) throw new Error("The saved meeting has an incomplete audio receipt.");
    let offset = checked;
    while (offset < file.size) {
      check(signal);
      const chunk = bytes.subarray(offset, Math.min(file.size, offset + CHUNK));
      const body = decodeMeeting(envelope({ meeting: id, offset, sha256: await sha256(chunk), content: encode(chunk) }), "meeting_chunk");
      check(signal);
      const receipt = await this.request("/chunks", "meeting_upload_result", body, signal);
      if (receipt.meeting !== id || receipt.received_bytes !== offset + chunk.length || receipt.revision < meeting.revision) {
        throw new Error("The meeting service did not acknowledge this exact audio chunk. Retry to read its saved state.");
      }
      offset = receipt.received_bytes;
      progress?.({ phase: "uploading", bytes: offset, total: file.size, meeting: id });
    }
    check(signal);
    if (meeting.state === "uploading") meeting = (await this.request("/seal", "meeting_result", decodeMeeting(envelope({ meeting: id }), "meeting_read"), signal)).meeting;
    bound(meeting);
    if (meeting.audio.received_bytes !== file.size || meeting.state === "uploading") throw new Error("The meeting service has not saved the complete recording. Retry to read its saved state.");
    progress?.({ phase: "saved", bytes: file.size, total: file.size, meeting: id });
    return meeting;
  }

  /** Download original audio with independent chunk and complete-recording verification. */
  async audio(meeting: MeetingDetail, signal?: AbortSignal): Promise<Blob> {
    if (meeting.audio.received_bytes !== meeting.audio.size_bytes || meeting.audio.size_bytes > MAX_AUDIO) throw new Error("The original recording is not fully saved.");
    const result = new Uint8Array(meeting.audio.size_bytes);
    for (let offset = 0; offset < result.length; offset += CHUNK) {
      check(signal);
      const receipt = await this.request("/audio", "meeting_chunk_result", decodeMeeting(envelope({ meeting: meeting.id, offset }), "meeting_chunk_read"), signal);
      if (receipt.meeting !== meeting.id || receipt.offset !== offset) throw new Error("The recording download changed its identity or byte range.");
      const raw = atob(receipt.content), bytes = Uint8Array.from(raw, value => value.charCodeAt(0));
      if (bytes.length !== Math.min(CHUNK, result.length - offset) || await sha256(bytes) !== receipt.sha256) throw new Error("The recording download failed its audio integrity check.");
      result.set(bytes, offset);
    }
    check(signal);
    if (await sha256(result) !== meeting.audio.sha256) throw new Error("The recording download does not match the saved original.");
    return new Blob([result], { type: meeting.audio.media_type });
  }
}
