import Foundation
import ImbraClientContracts

public struct ProblemDraft: Equatable, Sendable {
    public var objective: String
    public var confidenceTarget: Double
    public var requiresEvidence: Bool
    public var wallSeconds: Int

    public init(
        objective: String = "",
        confidenceTarget: Double = 0.9,
        requiresEvidence: Bool = true,
        wallSeconds: Int = 300
    ) {
        self.objective = objective
        self.confidenceTarget = confidenceTarget
        self.requiresEvidence = requiresEvidence
        self.wallSeconds = wallSeconds
    }
}

public enum ObservationConsent: String, Codable, CaseIterable, Sendable {
    case projectOnly = "project_only"
    case privateDraft = "private_draft"
    case reviewedSharing = "reviewed_sharing"
}

public enum ObservationSyncState: String, Codable, Sendable {
    case pending, uploading, accepted, rejected, conflicted
}

public struct OfflineObservation: Codable, Equatable, Identifiable, Sendable {
    public var observationID: String
    public var capturedAt: String
    public var quantity: String
    public var value: Double
    public var unit: String
    public var notes: String
    public var latitude: Double?
    public var longitude: Double?
    public var consent: ObservationConsent
    public var attachmentIDs: [String]
    public var syncState: ObservationSyncState
    public var expectedRevision: Int?
    @NamespacedExtensions public var extensions: Extensions
    public var id: String { observationID }

    /// Keep an empty field distinct from a deliberate zero. Parse the entire entry so that a
    /// malformed edit can never reuse the last valid number.
    static func parseValue(_ text: String, locale: Locale = .current) -> Double? {
        let input = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: locale.decimalSeparator ?? ".", with: ".")
        guard input.allSatisfy({ "0123456789+-.eE".contains($0) }),
              let value = Double(input), value.isFinite else { return nil }
        return value
    }

    /// Private drafts and records awaiting separate review stay on this device.
    public var eligibleForProposal: Bool {
        consent == .projectOnly && [.pending, .conflicted].contains(syncState)
    }

    func canPropose(to scope: String) -> Bool {
        guard eligibleForProposal else { return false }
        guard let saved = extensions["imbra.field:project_scope"] else { return true }
        return saved == .string(scope)
    }

    enum CodingKeys: String, CodingKey {
        case observationID = "observation_id"
        case capturedAt = "captured_at"
        case quantity, value, unit, notes, latitude, longitude, consent
        case attachmentIDs = "attachment_ids"
        case syncState = "sync_state"
        case expectedRevision = "expected_revision"
        case extensions
    }

    public init(
        observationID: String = UUID().uuidString.lowercased(),
        capturedAt: String,
        quantity: String,
        value: Double,
        unit: String,
        notes: String,
        latitude: Double?,
        longitude: Double?,
        consent: ObservationConsent,
        attachmentIDs: [String] = [],
        syncState: ObservationSyncState = .pending,
        expectedRevision: Int? = nil,
        extensions: Extensions = [:]
    ) {
        self.observationID = observationID
        self.capturedAt = capturedAt
        self.quantity = quantity
        self.value = value
        self.unit = unit
        self.notes = notes
        self.latitude = latitude
        self.longitude = longitude
        self.consent = consent
        self.attachmentIDs = attachmentIDs
        self.syncState = syncState
        self.expectedRevision = expectedRevision
        self.extensions = extensions
    }
}

public struct CommandReceipt: Codable, Equatable, Sendable {
    public var commandID: String
    public var idempotencyKey: String?
    public var state: String
    public var revision: Int

    enum CodingKeys: String, CodingKey {
        case commandID = "command_id"
        case idempotencyKey = "idempotency_key"
        case state, revision
    }
}

public struct ApprovalReceipt: Codable, Equatable, Sendable {
    public var decisionID: String
    public var approvalID: String
    public var state: ApprovalState
    public var revision: Int

    enum CodingKeys: String, CodingKey {
        case decisionID = "decision_id"
        case approvalID = "approval_id"
        case state, revision
    }
}

public struct ObservationUploadReceipt: Codable, Equatable, Sendable {
    public var observationID: String
    public var state: ObservationSyncState
    public var revision: Int?
    public var reason: String?

    enum CodingKeys: String, CodingKey {
        case observationID = "observation_id"
        case state, revision, reason
    }
}
