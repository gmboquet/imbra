// Typed meeting values reviewed against the pinned meeting schema.
import Foundation

public struct MeetingAudio: Decodable {
    public let sha256: String
    public let sizeBytes: Int64
    public let receivedBytes: Int64
    public let mediaType: String
}

public struct MeetingSegment: Decodable {
    public let id: String
    public let startMs: Int64
    public let endMs: Int64
    public let text: String
    public let speaker: String?
}

public struct MeetingCandidate: Decodable {
    public let personId: String
    public let name: String
    public let score: Double
}

public struct MeetingSpeaker: Decodable {
    public let id: String
    public let personId: String?
    public let name: String?
    public let matchState: String
    public let candidates: [MeetingCandidate]
}

public struct MeetingActivity: Decodable {
    public let id: String
    public let text: String
    public let kind: String
    public let segmentIds: [String]
    public let speaker: String?
    public let status: String
}

public struct MeetingSummary: Decodable {
    public let id: String
    public let title: String
    public let startedAt: String
    public let durationMs: Int64
    public let state: String
    public let revision: Int64
    public let audio: MeetingAudio
    public let error: String?
}

public struct MeetingDetail: Decodable {
    public let id: String
    public let title: String
    public let startedAt: String
    public let durationMs: Int64
    public let state: String
    public let revision: Int64
    public let audio: MeetingAudio
    public let error: String?
    public let model: String?
    public let embeddingModel: String?
    public let segments: [MeetingSegment]
    public let speakers: [MeetingSpeaker]
    public let activities: [MeetingActivity]
    public let chunkReceipts: [MeetingChunkReceipt]
}

public struct MeetingPerson: Decodable {
    public let id: String
    public let name: String
    public let revision: Int64
}

public struct MeetingPolicy: MeetingValue {
    public static let schemaDefinition = "meeting_policy"
    public let schemaVersion: String
    public let available: Bool
    public let voiceAvailable: Bool
    public let model: String?
    public let embeddingModel: String?
    public let maxAudioBytes: Int64
    public let chunkBytes: Int64
    public let detail: String
    public let matchThreshold: Double
    public let ambiguityMargin: Double
    public let extensions: [String: JSONValue]
}

public struct MeetingResult: MeetingValue {
    public static let schemaDefinition = "meeting_result"
    public let schemaVersion: String
    public let meeting: MeetingDetail
    public let extensions: [String: JSONValue]
}

public struct MeetingPage: MeetingValue {
    public static let schemaDefinition = "meeting_page"
    public let schemaVersion: String
    public let items: [MeetingSummary]
    public let next: String?
    public let extensions: [String: JSONValue]
}

public struct MeetingPeople: MeetingValue {
    public static let schemaDefinition = "meeting_people"
    public let schemaVersion: String
    public let items: [MeetingPerson]
    public let next: String?
    public let extensions: [String: JSONValue]
}

public struct MeetingCreate: MeetingValue {
    public static let schemaDefinition = "meeting_create"
    public let schemaVersion: String
    public let request: String
    public let title: String
    public let startedAt: String
    public let durationMs: Int64
    public let mediaType: String
    public let sizeBytes: Int64
    public let sha256: String
    public let extensions: [String: JSONValue]
}

public struct MeetingRead: MeetingValue {
    public static let schemaDefinition = "meeting_read"
    public let schemaVersion: String
    public let meeting: String
    public let extensions: [String: JSONValue]
}

public struct MeetingChunk: MeetingValue {
    public static let schemaDefinition = "meeting_chunk"
    public let schemaVersion: String
    public let meeting: String
    public let offset: Int64
    public let sha256: String
    public let content: String
    public let extensions: [String: JSONValue]
}

public struct MeetingChunkRead: MeetingValue {
    public static let schemaDefinition = "meeting_chunk_read"
    public let schemaVersion: String
    public let meeting: String
    public let offset: Int64
    public let extensions: [String: JSONValue]
}

public struct MeetingChunkResult: MeetingValue {
    public static let schemaDefinition = "meeting_chunk_result"
    public let schemaVersion: String
    public let meeting: String
    public let offset: Int64
    public let sha256: String
    public let content: String
    public let extensions: [String: JSONValue]
}

public struct MeetingUploadResult: MeetingValue {
    public static let schemaDefinition = "meeting_upload_result"
    public let schemaVersion: String
    public let meeting: String
    public let receivedBytes: Int64
    public let revision: Int64
    public let extensions: [String: JSONValue]
}

public struct MeetingTranscribe: MeetingValue {
    public static let schemaDefinition = "meeting_transcribe"
    public let schemaVersion: String
    public let meeting: String
    public let request: String
    public let expectedRevision: Int64
    public let extensions: [String: JSONValue]
}

public struct MeetingSpeakerConfirm: MeetingValue {
    public static let schemaDefinition = "meeting_speaker_confirm"
    public let schemaVersion: String
    public let meeting: String
    public let request: String
    public let expectedRevision: Int64
    public let speaker: String
    public let personId: String?
    public let name: String?
    public let extensions: [String: JSONValue]
}

public struct MeetingActivityConfirm: MeetingValue {
    public static let schemaDefinition = "meeting_activity_confirm"
    public let schemaVersion: String
    public let meeting: String
    public let request: String
    public let expectedRevision: Int64
    public let activity: String
    public let status: String
    public let extensions: [String: JSONValue]
}

public struct MeetingChunkReceipt: Decodable {
    public let offset: Int64
    public let sha256: String
    public let sizeBytes: Int64
}

public struct MeetingPersonMeeting: Decodable {
    public let meeting: MeetingSummary
    public let speakerIds: [String]
    public let activities: [MeetingActivity]
}

public struct MeetingPersonRequest: MeetingValue {
    public static let schemaDefinition = "meeting_person_request"
    public let schemaVersion: String
    public let person: String
    public let after: String
    public let limit: Int64
    public let snapshot: String?
    public let extensions: [String: JSONValue]
}

public struct MeetingPersonResult: MeetingValue {
    public static let schemaDefinition = "meeting_person_result"
    public let schemaVersion: String
    public let person: MeetingPerson
    public let items: [MeetingPersonMeeting]
    public let next: String?
    public let snapshot: String
    public let extensions: [String: JSONValue]
}
