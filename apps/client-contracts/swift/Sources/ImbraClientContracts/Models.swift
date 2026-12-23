// Fail-closed versioned Imbra client models.
import Foundation

public let clientProtocolVersion = "1.0.0"

public enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case integer(Int64)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        let decoded: JSONValue
        if value.decodeNil() { decoded = .null }
        else if let item = try? value.decode(Bool.self) { decoded = .bool(item) }
        else if let item = try? value.decode(Int64.self) { decoded = .integer(item) }
        else if let item = try? value.decode(Double.self) { decoded = .number(item) }
        else if let item = try? value.decode(String.self) { decoded = .string(item) }
        else if let item = try? value.decode([JSONValue].self) { decoded = .array(item) }
        else { decoded = .object(try value.decode([String: JSONValue].self)) }
        self = try decoded.canonicalized()
    }

    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch try canonicalized() {
        case .null: try value.encodeNil()
        case .bool(let item): try value.encode(item)
        case .integer(let item): try value.encode(item)
        case .number(let item): try value.encode(item)
        case .string(let item): try value.encode(item)
        case .array(let item): try value.encode(item)
        case .object(let item): try value.encode(item)
        }
    }

    func canonicalized() throws -> JSONValue {
        switch self {
        case .null, .bool:
            return self
        case .integer(let item):
            guard
                item >= -CanonicalJSON.maximumSafeInteger,
                item <= CanonicalJSON.maximumSafeInteger
            else {
                throw CanonicalJSONError.unsafeInteger
            }
            return .integer(item)
        case .number(let item):
            guard item.isFinite else { throw CanonicalJSONError.nonFiniteNumber }
            return .number(item == 0 ? 0 : item)
        case .string(let item):
            return .string(item.precomposedStringWithCanonicalMapping)
        case .array(let items):
            return .array(try items.map { try $0.canonicalized() })
        case .object(let items):
            var normalized: [String: JSONValue] = [:]
            for (key, value) in items {
                let canonicalKey = key.precomposedStringWithCanonicalMapping
                guard normalized[canonicalKey] == nil else {
                    throw CanonicalJSONError.unsupportedValue
                }
                normalized[canonicalKey] = try value.canonicalized()
            }
            return .object(normalized)
        }
    }
}

public typealias Extensions = [String: JSONValue]

@propertyWrapper
public struct SupportedSchemaVersion: Codable, Equatable, Sendable {
    public var wrappedValue: String

    public init(wrappedValue: String) {
        self.wrappedValue = wrappedValue
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let value = try container.decode(String.self)
        guard value == clientProtocolVersion else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "unsupported client protocol version \(value)"
            )
        }
        wrappedValue = value
    }

    public func encode(to encoder: Encoder) throws {
        guard wrappedValue == clientProtocolVersion else {
            throw EncodingError.invalidValue(
                wrappedValue,
                EncodingError.Context(
                    codingPath: encoder.codingPath,
                    debugDescription: "unsupported client protocol version"
                )
            )
        }
        var container = encoder.singleValueContainer()
        try container.encode(wrappedValue)
    }
}

private func canonicalExtensions(_ extensions: Extensions) throws -> Extensions {
    var normalized: Extensions = [:]
    for (key, value) in extensions {
        let canonicalKey = key.precomposedStringWithCanonicalMapping
        guard
            let separator = canonicalKey.firstIndex(of: ":"),
            separator != canonicalKey.startIndex,
            canonicalKey.index(after: separator) != canonicalKey.endIndex,
            normalized[canonicalKey] == nil
        else {
            throw CanonicalJSONError.unsupportedValue
        }
        normalized[canonicalKey] = try value.canonicalized()
    }
    return normalized
}

@propertyWrapper
public struct NamespacedExtensions: Codable, Equatable, Sendable {
    public var wrappedValue: Extensions

    public init(wrappedValue: Extensions) {
        self.wrappedValue = wrappedValue
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        wrappedValue = try canonicalExtensions(container.decode(Extensions.self))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(canonicalExtensions(wrappedValue))
    }
}

public enum Effect: String, Codable, Sendable {
    case pure, read, write, external, privileged
}

public struct Authority: Codable, Equatable, Sendable {
    public var principals: [String]
    public var readableScopes: [String]
    public var writableScopes: [String]
    public var allowedEffects: [Effect]
    public var approvals: [String]

    enum CodingKeys: String, CodingKey {
        case principals
        case readableScopes = "readable_scopes"
        case writableScopes = "writable_scopes"
        case allowedEffects = "allowed_effects"
        case approvals
    }

    public init(
        principals: [String],
        readableScopes: [String],
        writableScopes: [String],
        allowedEffects: [Effect],
        approvals: [String]
    ) {
        self.principals = principals
        self.readableScopes = readableScopes
        self.writableScopes = writableScopes
        self.allowedEffects = allowedEffects
        self.approvals = approvals
    }

    public static let none = Authority(
        principals: [], readableScopes: [], writableScopes: [],
        allowedEffects: [.pure], approvals: []
    )
}

public struct ResourceBudget: Codable, Equatable, Sendable {
    public var wallSeconds: Double
    public var cpuSeconds: Double
    public var acceleratorSeconds: Double
    public var memoryBytes: Int
    public var storageBytes: Int
    public var networkBytes: Int
    public var tokens: Int
    public var cost: Double
    public var childDepth: Int

    enum CodingKeys: String, CodingKey {
        case wallSeconds = "wall_seconds"
        case cpuSeconds = "cpu_seconds"
        case acceleratorSeconds = "accelerator_seconds"
        case memoryBytes = "memory_bytes"
        case storageBytes = "storage_bytes"
        case networkBytes = "network_bytes"
        case tokens, cost
        case childDepth = "child_depth"
    }
}

public struct ArtifactRef: Codable, Equatable, Identifiable, Sendable {
    public var artifactID: String
    public var schemaID: String
    public var schemaVersion: String
    public var contentSHA256: String
    public var mediaType: String
    public var revision: Int
    public var sizeBytes: Int?
    public var id: String { artifactID }

    enum CodingKeys: String, CodingKey {
        case artifactID = "artifact_id"
        case schemaID = "schema_id"
        case schemaVersion = "schema_version"
        case contentSHA256 = "content_sha256"
        case mediaType = "media_type"
        case revision
        case sizeBytes = "size_bytes"
    }
}

public struct ClientSession: Codable, Equatable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var sessionID: String
    public var principalID: String
    public var createdAt: String
    public var expiresAt: String
    public var authority: Authority
    public var eventCursor: String?
    @NamespacedExtensions public var extensions: Extensions

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case sessionID = "session_id"
        case principalID = "principal_id"
        case createdAt = "created_at"
        case expiresAt = "expires_at"
        case authority
        case eventCursor = "event_cursor"
        case extensions
    }
}

public struct CommandEnvelope: Codable, Equatable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var commandID: String
    public var clientRequestID: String
    public var idempotencyKey: String
    public var commandType: String
    public var targetID: String
    public var scope: String
    public var payload: [String: JSONValue]
    public var authority: Authority
    public var issuedAt: String
    public var deadline: String
    public var expectedRevision: Int?
    @NamespacedExtensions public var extensions: Extensions

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case commandID = "command_id"
        case clientRequestID = "client_request_id"
        case idempotencyKey = "idempotency_key"
        case commandType = "command_type"
        case targetID = "target_id"
        case scope
        case payload, authority
        case issuedAt = "issued_at"
        case deadline
        case expectedRevision = "expected_revision"
        case extensions
    }

    public init(
        schemaVersion: String = clientProtocolVersion,
        commandID: String,
        clientRequestID: String,
        idempotencyKey: String,
        commandType: String,
        targetID: String,
        scope: String,
        payload: [String: JSONValue],
        authority: Authority,
        issuedAt: String,
        deadline: String,
        expectedRevision: Int?,
        extensions: Extensions
    ) {
        self.schemaVersion = schemaVersion
        self.commandID = commandID
        self.clientRequestID = clientRequestID
        self.idempotencyKey = idempotencyKey
        self.commandType = commandType
        self.targetID = targetID
        self.scope = scope
        self.payload = payload
        self.authority = authority
        self.issuedAt = issuedAt
        self.deadline = deadline
        self.expectedRevision = expectedRevision
        self.extensions = extensions
    }
}

public struct EventEnvelope: Codable, Equatable, Identifiable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var eventID: String
    public var streamID: String
    public var sequence: Int
    public var eventType: String
    public var subjectID: String
    public var subjectRevision: Int
    public var occurredAt: String
    public var payload: [String: JSONValue]
    public var artifacts: [ArtifactRef]
    public var causationID: String?
    public var correlationID: String?
    @NamespacedExtensions public var extensions: Extensions
    public var id: String { eventID }

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case eventID = "event_id"
        case streamID = "stream_id"
        case sequence
        case eventType = "event_type"
        case subjectID = "subject_id"
        case subjectRevision = "subject_revision"
        case occurredAt = "occurred_at"
        case payload, artifacts
        case causationID = "causation_id"
        case correlationID = "correlation_id"
        case extensions
    }
}

public struct EventPage: Codable, Equatable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var events: [EventEnvelope]
    public var nextCursor: String
    public var hasMore: Bool

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case events
        case nextCursor = "next_cursor"
        case hasMore = "has_more"
    }
}

public struct ApprovalRequest: Codable, Equatable, Identifiable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var approvalID: String
    public var commandID: String
    public var requestedAuthority: Authority
    public var action: String
    public var reason: String
    public var expiresAt: String
    public var evidence: [ArtifactRef]
    public var rollback: String?
    public var id: String { approvalID }

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case approvalID = "approval_id"
        case commandID = "command_id"
        case requestedAuthority = "requested_authority"
        case action, reason
        case expiresAt = "expires_at"
        case evidence, rollback
    }
}

public enum ApprovalState: String, Codable, Sendable {
    case approved, denied, narrowed
}

public struct ApprovalDecision: Codable, Equatable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var decisionID: String
    public var approvalID: String
    public var principalID: String
    public var state: ApprovalState
    public var decidedAt: String
    public var effectiveAuthority: Authority
    public var reason: String?

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case decisionID = "decision_id"
        case approvalID = "approval_id"
        case principalID = "principal_id"
        case state
        case decidedAt = "decided_at"
        case effectiveAuthority = "effective_authority"
        case reason
    }

    public init(
        schemaVersion: String = clientProtocolVersion,
        decisionID: String,
        approvalID: String,
        principalID: String,
        state: ApprovalState,
        decidedAt: String,
        effectiveAuthority: Authority,
        reason: String?
    ) {
        self.schemaVersion = schemaVersion
        self.decisionID = decisionID
        self.approvalID = approvalID
        self.principalID = principalID
        self.state = state
        self.decidedAt = decidedAt
        self.effectiveAuthority = effectiveAuthority
        self.reason = reason
    }
}

public enum KnowledgeOperation: String, Codable, Sendable {
    case add, amend, retract, review
}

public struct KnowledgeMutation: Codable, Equatable, Identifiable, Sendable {
    public var mutationID: String
    public var operation: KnowledgeOperation
    public var subjectID: String
    public var expectedRevision: Int?
    public var payload: [String: JSONValue]
    public var evidence: [ArtifactRef]
    public var id: String { mutationID }

    enum CodingKeys: String, CodingKey {
        case mutationID = "mutation_id"
        case operation
        case subjectID = "subject_id"
        case expectedRevision = "expected_revision"
        case payload, evidence
    }

    public init(
        mutationID: String,
        operation: KnowledgeOperation,
        subjectID: String,
        expectedRevision: Int?,
        payload: [String: JSONValue],
        evidence: [ArtifactRef]
    ) {
        self.mutationID = mutationID
        self.operation = operation
        self.subjectID = subjectID
        self.expectedRevision = expectedRevision
        self.payload = payload
        self.evidence = evidence
    }
}

public struct KnowledgeSyncRequest: Codable, Equatable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var syncID: String
    public var clientRequestID: String
    public var idempotencyKey: String
    public var snapshotID: String
    public var eventCursor: String?
    public var mutations: [KnowledgeMutation]
    public var authority: Authority

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case syncID = "sync_id"
        case clientRequestID = "client_request_id"
        case idempotencyKey = "idempotency_key"
        case snapshotID = "snapshot_id"
        case eventCursor = "event_cursor"
        case mutations, authority
    }

    public init(
        schemaVersion: String = clientProtocolVersion,
        syncID: String,
        clientRequestID: String,
        idempotencyKey: String,
        snapshotID: String,
        eventCursor: String?,
        mutations: [KnowledgeMutation],
        authority: Authority
    ) {
        self.schemaVersion = schemaVersion
        self.syncID = syncID
        self.clientRequestID = clientRequestID
        self.idempotencyKey = idempotencyKey
        self.snapshotID = snapshotID
        self.eventCursor = eventCursor
        self.mutations = mutations
        self.authority = authority
    }
}

public struct Problem: Codable, Equatable, Identifiable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var problemID: String
    public var objective: String
    public var outputSchema: String
    public var acceptance: [String: JSONValue]
    public var evidence: [String]
    public var inputs: [ArtifactRef]
    public var authority: Authority
    public var budget: ResourceBudget
    public var parentProblemID: String?
    @NamespacedExtensions public var extensions: Extensions
    public var id: String { problemID }

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case problemID = "problem_id"
        case objective
        case outputSchema = "output_schema"
        case acceptance, evidence, inputs, authority, budget
        case parentProblemID = "parent_problem_id"
        case extensions
    }
}

public struct CapabilityRef: Codable, Equatable, Sendable {
    public var capabilityID: String
    public var version: String
    public var inputSchema: String
    public var outputSchema: String
    public var effects: [Effect]
    public var verifier: String?

    enum CodingKeys: String, CodingKey {
        case capabilityID = "capability_id"
        case version
        case inputSchema = "input_schema"
        case outputSchema = "output_schema"
        case effects, verifier
    }
}

public struct ProgramNode: Codable, Equatable, Identifiable, Sendable {
    public var nodeID: String
    public var operation: String
    public var capability: CapabilityRef?
    public var dependencies: [String]
    public var inputRefs: [String]
    public var childProblem: Problem?
    public var terminal: Bool
    public var id: String { nodeID }

    enum CodingKeys: String, CodingKey {
        case nodeID = "node_id"
        case operation, capability, dependencies
        case inputRefs = "input_refs"
        case childProblem = "child_problem"
        case terminal
    }
}

public struct Program: Codable, Equatable, Identifiable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var programID: String
    public var problemID: String
    public var nodes: [ProgramNode]
    public var architectureEpoch: String
    public var revision: Int
    public var parentProgramSHA256: String?
    public var id: String { programID }

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case programID = "program_id"
        case problemID = "problem_id"
        case nodes
        case architectureEpoch = "architecture_epoch"
        case revision
        case parentProgramSHA256 = "parent_program_sha256"
    }
}

public enum ResultStatus: String, Codable, Sendable {
    case satisfied, partial, unsupported, insufficient, conflicted
    case notIdentifiable = "not_identifiable"
    case budgetExhausted = "budget_exhausted"
    case failed, cancelled
}

public struct Result: Codable, Equatable, Sendable {
    @SupportedSchemaVersion public var schemaVersion: String
    public var problemID: String
    public var status: ResultStatus
    public var output: ArtifactRef?
    public var evidence: [ArtifactRef]
    public var limitations: [String]
    public var unresolved: [String]
    public var runID: String?

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case problemID = "problem_id"
        case status, output, evidence, limitations, unresolved
        case runID = "run_id"
    }
}
