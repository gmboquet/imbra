// Canonical extension-preserving schema evolution.
import Foundation

private let maximumVersionComponent: UInt64 = 999_999_999_999_999

public enum SchemaNegotiationReason: String, Codable, Sendable {
    case invalidSupport = "invalid_support"
    case schemaMismatch = "schema_mismatch"
    case producerNamespaceUndeclared = "producer_namespace_undeclared"
    case consumerNamespaceUnsupported = "consumer_namespace_unsupported"
    case consumerDoesNotPreserveExtensions = "consumer_does_not_preserve_extensions"
    case noExactCommonVersion = "no_exact_common_version"
}

public struct SchemaNegotiationError: Error, Equatable, Sendable {
    public let reason: SchemaNegotiationReason
    public let message: String

    public init(reason: SchemaNegotiationReason, message: String) {
        self.reason = reason
        self.message = message
    }
}

private struct ProtocolVersion: Comparable {
    let major: UInt64
    let minor: UInt64
    let patch: UInt64

    static func < (left: ProtocolVersion, right: ProtocolVersion) -> Bool {
        if left.major != right.major { return left.major < right.major }
        if left.minor != right.minor { return left.minor < right.minor }
        return left.patch < right.patch
    }

    static func parse(_ value: String) throws -> ProtocolVersion {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else {
            throw invalidSupport("schema version must be major.minor.patch")
        }
        let components = try parts.map { part -> UInt64 in
            guard
                !part.isEmpty,
                part.count <= 15,
                part.allSatisfy({ $0.isASCII && $0.isNumber }),
                !(part.count > 1 && part.first == "0"),
                let component = UInt64(part),
                component <= maximumVersionComponent
            else {
                throw invalidSupport("schema version has an unsafe component")
            }
            return component
        }
        return ProtocolVersion(
            major: components[0],
            minor: components[1],
            patch: components[2]
        )
    }
}

private func invalidSupport(_ message: String) -> SchemaNegotiationError {
    SchemaNegotiationError(reason: .invalidSupport, message: message)
}

private func validateSchemaID(_ value: String) throws {
    let boundaryWhitespace: Set<UnicodeScalar> = [" ", "\t", "\n", "\r"]
    guard
        let first = value.unicodeScalars.first,
        let last = value.unicodeScalars.last,
        !boundaryWhitespace.contains(first),
        !boundaryWhitespace.contains(last)
    else {
        throw invalidSupport("schema_id must be a non-empty, trimmed string")
    }
}

private func validateVersions(_ values: [String], label: String) throws {
    guard !values.isEmpty, Set(values).count == values.count else {
        throw invalidSupport("\(label) must be non-empty and unique")
    }
    for value in values { _ = try ProtocolVersion.parse(value) }
}

private func normalizedNamespaces(_ values: [String], label: String) throws -> [String] {
    let normalized = values.map(\.precomposedStringWithCanonicalMapping)
    let boundaryWhitespace: Set<UnicodeScalar> = [" ", "\t", "\n", "\r"]
    func hasValidBoundary(_ value: String) -> Bool {
        guard
            let first = value.unicodeScalars.first,
            let last = value.unicodeScalars.last
        else { return false }
        return !boundaryWhitespace.contains(first)
            && !boundaryWhitespace.contains(last)
    }
    guard Set(normalized).count == normalized.count else {
        throw invalidSupport("\(label) must be unique")
    }
    for value in normalized {
        guard
            !value.isEmpty,
            hasValidBoundary(value),
            !value.contains(":")
        else {
            throw invalidSupport("\(label) contains an invalid namespace")
        }
    }
    return normalized
}

private struct AnyCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int?

    init?(stringValue: String) {
        self.stringValue = stringValue
        self.intValue = nil
    }

    init?(intValue: Int) {
        self.stringValue = String(intValue)
        self.intValue = intValue
    }
}

private func rejectUnknownKeys(
    _ decoder: Decoder,
    allowed: Set<String>,
    label: String
) throws {
    let container = try decoder.container(keyedBy: AnyCodingKey.self)
    let unknown = Set(container.allKeys.map(\.stringValue)).subtracting(allowed)
    guard unknown.isEmpty else {
        throw invalidSupport("\(label) has unknown fields: \(unknown.sorted())")
    }
}

public struct SchemaSupport: Codable, Equatable, Sendable {
    public let schemaID: String
    public let readableVersions: [String]
    public let writableVersions: [String]
    public let understoodExtensionNamespaces: [String]
    public let preservesUnknownExtensions: Bool

    enum CodingKeys: String, CodingKey, CaseIterable {
        case schemaID = "schema_id"
        case readableVersions = "readable_versions"
        case writableVersions = "writable_versions"
        case understoodExtensionNamespaces = "understood_extension_namespaces"
        case preservesUnknownExtensions = "preserves_unknown_extensions"
    }

    public init(
        schemaID: String,
        readableVersions: [String],
        writableVersions: [String],
        understoodExtensionNamespaces: [String],
        preservesUnknownExtensions: Bool
    ) throws {
        try validateSchemaID(schemaID)
        try validateVersions(readableVersions, label: "readable_versions")
        try validateVersions(writableVersions, label: "writable_versions")
        let normalizedExtensionNamespaces = try normalizedNamespaces(
            understoodExtensionNamespaces,
            label: "understood_extension_namespaces"
        )
        self.schemaID = schemaID
        self.readableVersions = readableVersions
        self.writableVersions = writableVersions
        self.understoodExtensionNamespaces = normalizedExtensionNamespaces
        self.preservesUnknownExtensions = preservesUnknownExtensions
    }

    public init(from decoder: Decoder) throws {
        try rejectUnknownKeys(
            decoder,
            allowed: Set(CodingKeys.allCases.map(\.rawValue)),
            label: "schema support"
        )
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            schemaID: container.decode(String.self, forKey: .schemaID),
            readableVersions: container.decode([String].self, forKey: .readableVersions),
            writableVersions: container.decode([String].self, forKey: .writableVersions),
            understoodExtensionNamespaces: container.decode(
                [String].self,
                forKey: .understoodExtensionNamespaces
            ),
            preservesUnknownExtensions: container.decode(
                Bool.self,
                forKey: .preservesUnknownExtensions
            )
        )
    }
}

public struct NegotiatedSchema: Codable, Equatable, Sendable {
    public let schemaID: String
    public let version: String
    public let requiredExtensionNamespaces: [String]

    enum CodingKeys: String, CodingKey {
        case schemaID = "schema_id"
        case version
        case requiredExtensionNamespaces = "required_extension_namespaces"
    }
}

/// Select the highest exact producer-write/consumer-read wire contract.
public func negotiateSchema(
    producer: SchemaSupport,
    consumer: SchemaSupport,
    requiredExtensionNamespaces: [String] = []
) throws -> NegotiatedSchema {
    guard producer.schemaID == consumer.schemaID else {
        throw SchemaNegotiationError(
            reason: .schemaMismatch,
            message: "producer and consumer schema IDs differ"
        )
    }
    let normalizedRequired: [String]
    do {
        normalizedRequired = try normalizedNamespaces(
            requiredExtensionNamespaces,
            label: "required_extension_namespaces"
        )
    } catch {
        throw invalidSupport("required_extension_namespaces are invalid")
    }
    let required = Set(normalizedRequired)
    guard required.isSubset(of: Set(producer.understoodExtensionNamespaces)) else {
        throw SchemaNegotiationError(
            reason: .producerNamespaceUndeclared,
            message: "producer did not declare every required extension namespace"
        )
    }
    guard required.isSubset(of: Set(consumer.understoodExtensionNamespaces)) else {
        throw SchemaNegotiationError(
            reason: .consumerNamespaceUnsupported,
            message: "consumer does not understand every required extension namespace"
        )
    }
    guard consumer.preservesUnknownExtensions else {
        throw SchemaNegotiationError(
            reason: .consumerDoesNotPreserveExtensions,
            message: "consumer does not preserve unknown namespaced extensions"
        )
    }
    let readable = Set(consumer.readableVersions)
    let common = producer.writableVersions.filter(readable.contains)
    guard
        let version = try common.max(by: {
            try ProtocolVersion.parse($0) < ProtocolVersion.parse($1)
        })
    else {
        throw SchemaNegotiationError(
            reason: .noExactCommonVersion,
            message: "no exact common producer-write/consumer-read version"
        )
    }
    return NegotiatedSchema(
        schemaID: producer.schemaID,
        version: version,
        requiredExtensionNamespaces: normalizedRequired
    )
}

private func validateExtensionContainers(
    _ value: JSONValue,
    extensionField: String
) throws {
    switch value {
    case .array(let values):
        for value in values {
            try validateExtensionContainers(value, extensionField: extensionField)
        }
    case .object(let object):
        for (key, value) in object {
            if key == extensionField {
                guard case .object(let extensions) = value else {
                    throw invalidSupport("\(extensionField) must be an object")
                }
                let invalid = extensions.keys.filter { key in
                    guard let separator = key.firstIndex(of: ":") else { return true }
                    return separator == key.startIndex || key.index(after: separator) == key.endIndex
                }
                guard invalid.isEmpty else {
                    throw invalidSupport(
                        "\(extensionField) contains non-namespaced keys: \(invalid.sorted())"
                    )
                }
            } else {
                try validateExtensionContainers(value, extensionField: extensionField)
            }
        }
    default:
        break
    }
}

/// Validate and return an opaque semantic copy suitable for lossless forwarding.
public func preserveUnknownExtensions(
    in document: [String: JSONValue],
    extensionField: String = "extensions"
) throws -> [String: JSONValue] {
    guard !extensionField.isEmpty else {
        throw invalidSupport("extension field must be non-empty")
    }
    let canonicalField = extensionField.precomposedStringWithCanonicalMapping
    let normalized = try JSONValue.object(document).canonicalized()
    guard case .object(let canonicalDocument) = normalized else {
        throw invalidSupport("extension document must be an object")
    }
    try validateExtensionContainers(
        .object(canonicalDocument),
        extensionField: canonicalField
    )
    return canonicalDocument
}
