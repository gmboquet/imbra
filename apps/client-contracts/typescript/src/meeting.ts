// Typed meeting values reviewed against the pinned meeting schema.
import type { Extensions } from "./models.js";

export type MeetingAudio = { sha256: string; size_bytes: number; received_bytes: number; media_type: string; };
export type MeetingSegment = { id: string; start_ms: number; end_ms: number; text: string; speaker: string | null; };
export type MeetingCandidate = { person_id: string; name: string; score: number; };
export type MeetingSpeaker = { id: string; person_id: string | null; name: string | null; match_state: "unmatched" | "suggested" | "ambiguous" | "confirmed"; candidates: Array<MeetingCandidate>; };
export type MeetingActivity = { id: string; text: string; kind: "action" | "decision" | "question" | "update"; segment_ids: Array<string>; speaker: string | null; status: "proposed" | "confirmed" | "dismissed"; };
export type MeetingSummary = { id: string; title: string; started_at: string; duration_ms: number; state: "uploading" | "saved" | "processing" | "transcribed" | "unavailable" | "failed"; revision: number; audio: MeetingAudio; error: string | null; };
export type MeetingDetail = { id: string; title: string; started_at: string; duration_ms: number; state: "uploading" | "saved" | "processing" | "transcribed" | "unavailable" | "failed"; revision: number; audio: MeetingAudio; error: string | null; model: string | null; embedding_model: string | null; segments: Array<MeetingSegment>; speakers: Array<MeetingSpeaker>; activities: Array<MeetingActivity>; chunk_receipts: Array<MeetingChunkReceipt>; };
export type MeetingPerson = { id: string; name: string; revision: number; };
export type MeetingPolicy = { schema_version: "1.0.0"; available: boolean; voice_available: boolean; model: string | null; embedding_model: string | null; max_audio_bytes: number; chunk_bytes: number; detail: string; match_threshold: number; ambiguity_margin: number; extensions: Extensions; };
export type MeetingResult = { schema_version: "1.0.0"; meeting: MeetingDetail; extensions: Extensions; };
export type MeetingPage = { schema_version: "1.0.0"; items: Array<MeetingSummary>; next: string | null; extensions: Extensions; };
export type MeetingPeople = { schema_version: "1.0.0"; items: Array<MeetingPerson>; next: string | null; extensions: Extensions; };
export type MeetingCreate = { schema_version: "1.0.0"; request: string; title: string; started_at: string; duration_ms: number; media_type: string; size_bytes: number; sha256: string; extensions: Extensions; };
export type MeetingRead = { schema_version: "1.0.0"; meeting: string; extensions: Extensions; };
export type MeetingChunk = { schema_version: "1.0.0"; meeting: string; offset: number; sha256: string; content: string; extensions: Extensions; };
export type MeetingChunkRead = { schema_version: "1.0.0"; meeting: string; offset: number; extensions: Extensions; };
export type MeetingChunkResult = { schema_version: "1.0.0"; meeting: string; offset: number; sha256: string; content: string; extensions: Extensions; };
export type MeetingUploadResult = { schema_version: "1.0.0"; meeting: string; received_bytes: number; revision: number; extensions: Extensions; };
export type MeetingTranscribe = { schema_version: "1.0.0"; meeting: string; request: string; expected_revision: number; extensions: Extensions; };
export type MeetingSpeakerConfirm = { schema_version: "1.0.0"; meeting: string; request: string; expected_revision: number; speaker: string; person_id: string | null; name: string | null; extensions: Extensions; };
export type MeetingActivityConfirm = { schema_version: "1.0.0"; meeting: string; request: string; expected_revision: number; activity: string; status: "confirmed" | "dismissed"; extensions: Extensions; };
export type MeetingChunkReceipt = { offset: number; sha256: string; size_bytes: number; };
export type MeetingPersonMeeting = { meeting: MeetingSummary; speaker_ids: Array<string>; activities: Array<MeetingActivity>; };
export type MeetingPersonRequest = { schema_version: "1.0.0"; person: string; after: string; limit: number; snapshot: string | null; extensions: Extensions; };
export type MeetingPersonResult = { schema_version: "1.0.0"; person: MeetingPerson; items: Array<MeetingPersonMeeting>; next: string | null; snapshot: string; extensions: Extensions; };

export interface MeetingTypes {
  meeting_policy: MeetingPolicy;
  meeting_result: MeetingResult;
  meeting_page: MeetingPage;
  meeting_people: MeetingPeople;
  meeting_create: MeetingCreate;
  meeting_read: MeetingRead;
  meeting_chunk: MeetingChunk;
  meeting_chunk_read: MeetingChunkRead;
  meeting_chunk_result: MeetingChunkResult;
  meeting_upload_result: MeetingUploadResult;
  meeting_transcribe: MeetingTranscribe;
  meeting_speaker_confirm: MeetingSpeakerConfirm;
  meeting_activity_confirm: MeetingActivityConfirm;
  meeting_person_request: MeetingPersonRequest;
  meeting_person_result: MeetingPersonResult;
}
