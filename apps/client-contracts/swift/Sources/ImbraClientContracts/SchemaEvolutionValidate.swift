// A focused port of imbra's src/imbra/language/evolution.py's SchemaVersion/SchemaEvolution
// registry and strict-field validation -- only the `validate()` path, mirroring the TypeScript
// sibling (apps/client-contracts/typescript/src/schemaEvolutionValidate.ts). Migration
// (SchemaMigration, convert, upgrade, downgrade, path-finding) is deliberately not ported: no
// conformance fixture exercises it. Keep all three in sync if evolution.py changes.

import Foundation

public struct SchemaEvolutionError: Error, CustomStringConvertible {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

public struct SchemaMigrationError: Error, CustomStringConvertible {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

private let maxVersionComponent: Int64 = 9_007_199_254_740_991

public struct LanguageProtocolVersion: Comparable {
    public let major: Int64
    public let minor: Int64
    public let patch: Int64

    public static func < (lhs: LanguageProtocolVersion, rhs: LanguageProtocolVersion) -> Bool {
        if lhs.major != rhs.major { return lhs.major < rhs.major }
        if lhs.minor != rhs.minor { return lhs.minor < rhs.minor }
        return lhs.patch < rhs.patch
    }

    public static func == (lhs: LanguageProtocolVersion, rhs: LanguageProtocolVersion) -> Bool {
        lhs.major == rhs.major && lhs.minor == rhs.minor && lhs.patch == rhs.patch
    }
}

public func parseProtocolVersion(_ value: String) throws -> LanguageProtocolVersion {
    let parts = value.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3,
          parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) }),
          parts.allSatisfy({ !($0.count > 1 && $0.first == "0") })
    else {
        throw SchemaEvolutionError("invalid schema version \(value); expected major.minor.patch")
    }
    let components = parts.compactMap { Int64($0) }
    guard components.count == 3, components.allSatisfy({ $0 <= maxVersionComponent }) else {
        throw SchemaEvolutionError("schema version components must be cross-language safe integers")
    }
    return LanguageProtocolVersion(major: components[0], minor: components[1], patch: components[2])
}

private func fieldNames(_ values: [String], _ label: String) throws -> Set<String> {
    if values.contains(where: \.isEmpty) {
        throw SchemaEvolutionError("\(label) contains an invalid field name")
    }
    let result = Set(values)
    if result.contains("schema_version") {
        throw SchemaEvolutionError("\(label) must not redeclare schema_version")
    }
    return result
}

public final class SchemaVersion {
    public let schemaId: String
    public let version: String
    public let parsedVersion: LanguageProtocolVersion
    public let requiredFields: Set<String>
    public let optionalFields: Set<String>
    public let extensionField: String?
    public let extensionRequired: Bool

    public init(
        schemaId: String, version: String, requiredFields: [String], optionalFields: [String] = [],
        extensionField: String? = "extensions", extensionRequired: Bool = false
    ) throws {
        guard !schemaId.isEmpty, schemaId.trimmingCharacters(in: .whitespacesAndNewlines) == schemaId else {
            throw SchemaEvolutionError("schema_id must be a non-empty string")
        }
        self.schemaId = schemaId
        self.version = version
        self.parsedVersion = try parseProtocolVersion(version)
        let required = try fieldNames(requiredFields, "required_fields")
        let optional = try fieldNames(optionalFields, "optional_fields")
        if !required.isDisjoint(with: optional) {
            throw SchemaEvolutionError("required_fields and optional_fields must not overlap")
        }
        self.requiredFields = required
        self.optionalFields = optional
        if let extensionField {
            if extensionField.isEmpty { throw SchemaEvolutionError("extension_field must be a non-empty string or null") }
            if extensionField == "schema_version" { throw SchemaEvolutionError("extension_field must not be schema_version") }
            if required.contains(extensionField) || optional.contains(extensionField) {
                throw SchemaEvolutionError("extension_field is declared separately from ordinary fields")
            }
        }
        self.extensionField = extensionField
        if extensionRequired && extensionField == nil {
            throw SchemaEvolutionError("extension_required cannot be true when extension_field is null")
        }
        self.extensionRequired = extensionRequired
    }

    public func validate(_ document: RawJSON) throws -> [String: RawJSON] {
        guard case .object(let normalized) = document else {
            throw SchemaMigrationError("versioned document must be an object")
        }
        // Mirrors evolution.py's SchemaVersion.validate() calling canonical.normalize(document)
        // first. Two of that step's checks are ported here, scoped to just this document (not
        // the whole fixture file RawJSON.parse already read):
        //
        // 1. Cross-language-safe integer bound -- real and complete: RawJSON.number(Double)
        //    still holds the full magnitude, so a whole-number value outside +/-(2^53-1) is
        //    detected here exactly like the Python/TypeScript references detect it in
        //    canonical.normalize()/canonicalJsonValue().
        // 2. NFC-equivalent duplicate object keys -- NOT detected here and cannot be, structurally:
        //    RawJSON.parse already went through JSONSerialization -> Swift Dictionary, and
        //    Swift's String == (and therefore Dictionary key equality) is Unicode-canonical-
        //    -equivalence aware, so two byte-distinct-but-NFC-equivalent keys were already
        //    silently collapsed into one entry before this function ever runs. This is a genuine,
        //    documented Swift-specific gap -- see this repo's LAN-04 notes
        //    ("schema-extension-nfc-collision.invalid" is the one fixture it affects).
        try checkSafeIntegers(document)
        let normalizedSchemaVersion: String? = { if case .string(let s)? = normalized["schema_version"] { return s }; return nil }()
        guard normalizedSchemaVersion == version else {
            throw SchemaMigrationError("document schema_version must be \(version), got \(normalizedSchemaVersion ?? "null")")
        }
        var allowed = requiredFields.union(optionalFields)
        allowed.insert("schema_version")
        if let extensionField { allowed.insert(extensionField) }
        var required = requiredFields
        if extensionRequired, let extensionField { required.insert(extensionField) }
        let keys = Set(normalized.keys)
        let missing = required.subtracting(keys).sorted()
        let unknown = keys.subtracting(allowed).sorted()
        if !missing.isEmpty { throw SchemaMigrationError("document is missing required fields: \(missing)") }
        if !unknown.isEmpty { throw SchemaMigrationError("document has unknown non-namespaced fields: \(unknown)") }
        if let extensionField {
            try collectExtensions(document, path: [], extensionField: extensionField)
        }
        return normalized
    }
}

private func checkSafeIntegers(_ value: RawJSON) throws {
    switch value {
    case .number(let n):
        if n.truncatingRemainder(dividingBy: 1) == 0, abs(n) > Double(9_007_199_254_740_991) {
            throw CanonicalJSONError.unsafeInteger
        }
    case .array(let items):
        for item in items { try checkSafeIntegers(item) }
    case .object(let record):
        for item in record.values { try checkSafeIntegers(item) }
    default:
        break
    }
}

private func isNamespacedExtensionKey(_ value: String) -> Bool {
    guard let index = value.firstIndex(of: ":"), index != value.startIndex else { return false }
    return value.index(after: index) != value.endIndex
}

private func collectExtensions(_ value: RawJSON, path: [String], extensionField: String) throws {
    if case .object(let record) = value {
        if let extensions = record[extensionField] {
            guard case .object(let extensionsObject) = extensions else {
                throw SchemaMigrationError("\(extensionField) at \(path.isEmpty ? "$" : path.joined(separator: ".")) must be an object")
            }
            let invalid = extensionsObject.keys.filter { !isNamespacedExtensionKey($0) }.sorted()
            if !invalid.isEmpty {
                throw SchemaMigrationError(
                    "\(extensionField) at \(path.isEmpty ? "$" : path.joined(separator: ".")) contain non-namespaced keys: \(invalid)"
                )
            }
        }
        for (key, item) in record where key != extensionField {
            try collectExtensions(item, path: path + [key], extensionField: extensionField)
        }
    } else if case .array(let items) = value {
        for (index, item) in items.enumerated() {
            try collectExtensions(item, path: path + [String(index)], extensionField: extensionField)
        }
    }
}

public final class SchemaEvolution {
    public let schemaId: String
    private let schemas: [String: SchemaVersion]

    public init(_ schemas: [SchemaVersion]) throws {
        guard !schemas.isEmpty else { throw SchemaEvolutionError("at least one schema version is required") }
        let schemaIds = Set(schemas.map(\.schemaId))
        guard schemaIds.count == 1 else { throw SchemaEvolutionError("all schema versions must use the same schema_id") }
        let versions = schemas.map(\.version)
        guard Set(versions).count == versions.count else { throw SchemaEvolutionError("schema versions must be unique") }
        try SchemaEvolution.validateCompatibleEvolution(schemas)
        self.schemaId = schemas[0].schemaId
        self.schemas = Dictionary(uniqueKeysWithValues: schemas.map { ($0.version, $0) })
    }

    public func validate(_ document: RawJSON) throws -> [String: RawJSON] {
        guard case .object(let record) = document else { throw SchemaMigrationError("versioned document must be an object") }
        guard case .string(let version)? = record["schema_version"], let schema = schemas[version] else {
            let versionDescription: String
            if case .string(let s)? = record["schema_version"] { versionDescription = s } else { versionDescription = "null" }
            throw SchemaMigrationError("unsupported source schema version \(versionDescription)")
        }
        return try schema.validate(document)
    }

    private static func validateCompatibleEvolution(_ schemas: [SchemaVersion]) throws {
        let ordered = schemas.sorted { $0.parsedVersion < $1.parsedVersion }
        for i in ordered.indices {
            let older = ordered[i]
            for j in (i + 1)..<ordered.count {
                let newer = ordered[j]
                if older.parsedVersion.major != newer.parsedVersion.major { continue }
                if older.extensionField != newer.extensionField {
                    throw SchemaEvolutionError("same-major schemas must retain the extension field")
                }
                if older.extensionRequired != newer.extensionRequired {
                    throw SchemaEvolutionError("same-major schemas must retain extension requiredness")
                }
                if older.parsedVersion.minor == newer.parsedVersion.minor {
                    if older.requiredFields != newer.requiredFields || older.optionalFields != newer.optionalFields {
                        throw SchemaEvolutionError("patch schema versions must accept the same fields")
                    }
                    continue
                }
                if older.requiredFields != newer.requiredFields {
                    throw SchemaEvolutionError("minor schema versions cannot add, remove, or relax required fields")
                }
                if !older.optionalFields.isSubset(of: newer.optionalFields) {
                    throw SchemaEvolutionError("minor schema versions cannot remove optional fields")
                }
            }
        }
    }
}
