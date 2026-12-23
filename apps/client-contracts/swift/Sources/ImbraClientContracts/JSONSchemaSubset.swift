// Dependency-free validator for the JSON Schema subset used by protocol v1.
//
// A direct, faithful port of imbra's src/imbra/language/_jsonschema_subset.py (and its
// TypeScript sibling, jsonSchemaSubset.ts, in apps/client-contracts/typescript/src/). It exists
// so a Swift conformance runner can check the released fixture kit without a JSON Schema
// library dependency. Keep it in sync with those two if either changes.

import Foundation

public enum RawJSON {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([RawJSON])
    case object([String: RawJSON])

    public static func parse(_ data: Data) throws -> RawJSON {
        // Deliberately does NOT run CanonicalJSONKeyValidator here (unlike CanonicalJSON.decode).
        // Doing so would check the *entire* fixture file's raw bytes for NFC-colliding keys
        // anywhere in the document -- including fields the current case isn't even testing --
        // and Swift's Dictionary already silently collapses such collisions in whatever
        // JSONSerialization produces regardless, so a whole-file check can only crash the parse
        // of an otherwise-fine fixture rather than precisely flag the one nested value under
        // test. See ConformanceRunner's handling of `schema-extension-nfc-collision.invalid` for
        // the one fixture this limitation genuinely affects, and its documented, honest failure.
        let object = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        return try convert(object)
    }

    private static func convert(_ value: Any) throws -> RawJSON {
        // Deliberately does not reject unsafe integers here (unlike CanonicalJSON.swift) for the
        // same reason RawJSON.parse doesn't run the NFC-duplicate-key check: this parses the
        // *entire* fixture file, including metadata this specific case isn't testing. The
        // safe-integer bound is instead checked in SchemaVersion.validate(), scoped to just the
        // nested "document" value under test -- matching where Python's canonical.normalize()
        // and TypeScript's canonicalJsonValue() apply the same check.
        if value is NSNull { return .null }
        if let value = value as? NSNumber {
            if CFGetTypeID(value) == CFBooleanGetTypeID() { return .bool(value.boolValue) }
            return .number(value.doubleValue)
        }
        if let value = value as? String { return .string(value) }
        if let value = value as? [Any] { return .array(try value.map(convert)) }
        if let value = value as? [String: Any] { return .object(try value.mapValues(convert)) }
        throw JSONSchemaSubsetError.malformed("unsupported JSON value")
    }

    public var asObject: [String: RawJSON]? {
        if case .object(let value) = self { return value }
        return nil
    }

    public var asArray: [RawJSON]? {
        if case .array(let value) = self { return value }
        return nil
    }

    public var asString: String? {
        if case .string(let value) = self { return value }
        return nil
    }
}

public enum JSONSchemaSubsetError: Error {
    case malformed(String)
}

public final class SchemaStore {
    private let directory: URL
    private var cache: [String: RawJSON] = [:]

    public init(directory: URL) {
        self.directory = directory
    }

    public func load(_ filename: String) throws -> RawJSON {
        if let cached = cache[filename] { return cached }
        let data = try Data(contentsOf: directory.appendingPathComponent(filename))
        let value = try RawJSON.parse(data)
        cache[filename] = value
        return value
    }
}

public func validateSchema(_ instance: RawJSON, schemaFile: String, pointer: String, store: SchemaStore) throws -> [String] {
    var errors: [String] = []
    let schema = try resolvePointer(store.load(schemaFile), pointer)
    check(instance, schema, store: store, base: schemaFile, path: "$", errors: &errors)
    return errors
}

private func resolvePointer(_ document: RawJSON, _ pointer: String) throws -> RawJSON {
    if pointer.isEmpty || pointer == "#" { return document }
    var p = pointer
    if p.hasPrefix("#") { p.removeFirst() }
    guard p.hasPrefix("/") else {
        throw JSONSchemaSubsetError.malformed("unsupported JSON pointer: \(pointer)")
    }
    var current = document
    for raw in p.split(separator: "/", omittingEmptySubsequences: false).dropFirst() {
        let segment = raw.replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~")
        switch current {
        case .object(let object):
            guard let next = object[segment] else {
                throw JSONSchemaSubsetError.malformed("cannot descend through object at \(segment)")
            }
            current = next
        case .array(let array):
            guard let index = Int(segment), index >= 0, index < array.count else {
                throw JSONSchemaSubsetError.malformed("cannot descend through array at \(segment)")
            }
            current = array[index]
        default:
            throw JSONSchemaSubsetError.malformed("cannot descend further at \(segment)")
        }
    }
    return current
}

private func resolveRef(_ reference: String, store: SchemaStore, base: String) throws -> (RawJSON, String) {
    let parts = reference.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
    let filePart = parts.count > 0 ? String(parts[0]) : ""
    let pointer = parts.count > 1 ? String(parts[1]) : ""
    let targetFile = filePart.isEmpty ? base : filePart
    return (try resolvePointer(store.load(targetFile), pointer), targetFile)
}

private func typeMatches(_ type: String, _ instance: RawJSON) -> Bool {
    switch (type, instance) {
    case ("null", .null): return true
    case ("boolean", .bool): return true
    case ("integer", .number(let n)): return n.rounded() == n && n.isFinite
    case ("number", .number(let n)): return n.isFinite
    case ("string", .string): return true
    case ("array", .array): return true
    case ("object", .object): return true
    default: return false
    }
}

// Swift's String == (and therefore Set<String>/Dictionary<String, _> equality and hashing) is
// Unicode-canonical-equivalence aware: two byte-distinct-but-NFC-equivalent strings compare
// equal. Python's and TypeScript's string equality do not do this -- they compare exact
// codepoint sequences. JSON Schema's `const`/`enum`/`uniqueItems` value equality must match that
// exact-codepoint semantics (this is precisely what protocols/v1/fixtures/schema-negotiation.
// nfc-collision.invalid.json exercises), so string comparisons in `same` deliberately compare
// Unicode scalars directly rather than using `==`.
private func exactStringEquals(_ left: String, _ right: String) -> Bool {
    left.unicodeScalars.elementsEqual(right.unicodeScalars)
}

private func same(_ left: RawJSON, _ right: RawJSON) -> Bool {
    switch (left, right) {
    case (.null, .null): return true
    case (.bool(let l), .bool(let r)): return l == r
    case (.number(let l), .number(let r)): return l == r
    case (.string(let l), .string(let r)): return exactStringEquals(l, r)
    case (.array(let l), .array(let r)):
        return l.count == r.count && zip(l, r).allSatisfy { same($0, $1) }
    case (.object(let l), .object(let r)):
        guard l.count == r.count else { return false }
        for (key, value) in l {
            guard let match = r.first(where: { exactStringEquals($0.key, key) }), same(value, match.value) else {
                return false
            }
        }
        return true
    default: return false
    }
}

private func validHere(_ instance: RawJSON, _ schema: RawJSON, store: SchemaStore, base: String) -> Bool {
    var errors: [String] = []
    check(instance, schema, store: store, base: base, path: "$", errors: &errors)
    return errors.isEmpty
}

private func check(_ instance: RawJSON, _ schema: RawJSON, store: SchemaStore, base: String, path: String, errors: inout [String]) {
    if case .bool(let literal) = schema {
        if !literal { errors.append("\(path): false schema") }
        return
    }
    guard case .object(let schemaObj) = schema else {
        errors.append("\(path): schema must be an object or boolean")
        return
    }

    if case .string(let ref)? = schemaObj["$ref"] {
        do {
            let (target, targetBase) = try resolveRef(ref, store: store, base: base)
            check(instance, target, store: store, base: targetBase, path: path, errors: &errors)
        } catch {
            errors.append("\(path): could not resolve $ref \(ref)")
        }
        return
    }

    if let constValue = schemaObj["const"], !same(instance, constValue) {
        errors.append("\(path): const mismatch")
    }
    if case .array(let options)? = schemaObj["enum"] {
        if !options.contains(where: { same(instance, $0) }) {
            errors.append("\(path): enum mismatch")
        }
    }

    if let expected = schemaObj["type"] {
        let expectedTypes: [String]
        switch expected {
        case .string(let one): expectedTypes = [one]
        case .array(let many): expectedTypes = many.compactMap { $0.asString }
        default: expectedTypes = []
        }
        if !expectedTypes.contains(where: { typeMatches($0, instance) }) {
            errors.append("\(path): expected type \(expectedTypes)")
            return
        }
    }

    switch instance {
    case .string(let value): checkString(value, schemaObj, path: path, errors: &errors)
    case .bool: break
    case .number(let value): checkNumber(value, schemaObj, path: path, errors: &errors)
    case .array(let value): checkArray(value, schemaObj, store: store, base: base, path: path, errors: &errors)
    case .object(let value): checkObject(value, schemaObj, store: store, base: base, path: path, errors: &errors)
    case .null: break
    }

    if case .array(let allOf)? = schemaObj["allOf"] {
        for branch in allOf { check(instance, branch, store: store, base: base, path: path, errors: &errors) }
    }
    if case .array(let anyOf)? = schemaObj["anyOf"] {
        if !anyOf.contains(where: { validHere(instance, $0, store: store, base: base) }) {
            errors.append("\(path): matched no anyOf branch")
        }
    }
    if case .array(let oneOf)? = schemaObj["oneOf"] {
        let matches = oneOf.filter { validHere(instance, $0, store: store, base: base) }.count
        if matches != 1 { errors.append("\(path): matched \(matches) oneOf branches") }
    }
    if let notSchema = schemaObj["not"], validHere(instance, notSchema, store: store, base: base) {
        errors.append("\(path): matched prohibited schema")
    }
    if let ifSchema = schemaObj["if"] {
        if validHere(instance, ifSchema, store: store, base: base) {
            if let thenSchema = schemaObj["then"] {
                check(instance, thenSchema, store: store, base: base, path: path, errors: &errors)
            }
        } else if let elseSchema = schemaObj["else"] {
            check(instance, elseSchema, store: store, base: base, path: path, errors: &errors)
        }
    }
}

private func checkString(_ instance: String, _ schema: [String: RawJSON], path: String, errors: inout [String]) {
    let length = instance.count
    if case .number(let minLength)? = schema["minLength"], Double(length) < minLength {
        errors.append("\(path): below minLength")
    }
    if case .number(let maxLength)? = schema["maxLength"], Double(length) > maxLength {
        errors.append("\(path): above maxLength")
    }
    if case .string(let pattern)? = schema["pattern"] {
        if (try? NSRegularExpression(pattern: pattern))?.firstMatch(
            in: instance, range: NSRange(instance.startIndex..., in: instance)
        ) == nil {
            errors.append("\(path): pattern mismatch")
        }
    }
}

private func checkNumber(_ instance: Double, _ schema: [String: RawJSON], path: String, errors: inout [String]) {
    if case .number(let minimum)? = schema["minimum"], instance < minimum { errors.append("\(path): below minimum") }
    if case .number(let maximum)? = schema["maximum"], instance > maximum { errors.append("\(path): above maximum") }
    if case .number(let exclusiveMinimum)? = schema["exclusiveMinimum"], instance <= exclusiveMinimum {
        errors.append("\(path): below exclusiveMinimum")
    }
    if case .number(let exclusiveMaximum)? = schema["exclusiveMaximum"], instance >= exclusiveMaximum {
        errors.append("\(path): above exclusiveMaximum")
    }
}

private func checkArray(
    _ instance: [RawJSON], _ schema: [String: RawJSON], store: SchemaStore, base: String, path: String, errors: inout [String]
) {
    if case .number(let minItems)? = schema["minItems"], Double(instance.count) < minItems {
        errors.append("\(path): below minItems")
    }
    if case .number(let maxItems)? = schema["maxItems"], Double(instance.count) > maxItems {
        errors.append("\(path): above maxItems")
    }
    if case .bool(true)? = schema["uniqueItems"] {
        for index in instance.indices {
            if instance[..<index].contains(where: { same($0, instance[index]) }) {
                errors.append("\(path): duplicate item")
                break
            }
        }
    }
    if let itemSchema = schema["items"] {
        for (index, item) in instance.enumerated() {
            check(item, itemSchema, store: store, base: base, path: "\(path)[\(index)]", errors: &errors)
        }
    }
    if let contains = schema["contains"] {
        if !instance.contains(where: { validHere($0, contains, store: store, base: base) }) {
            errors.append("\(path): contains mismatch")
        }
    }
}

private func checkObject(
    _ instance: [String: RawJSON], _ schema: [String: RawJSON], store: SchemaStore, base: String, path: String, errors: inout [String]
) {
    if case .number(let minProperties)? = schema["minProperties"], Double(instance.count) < minProperties {
        errors.append("\(path): below minProperties")
    }
    if case .number(let maxProperties)? = schema["maxProperties"], Double(instance.count) > maxProperties {
        errors.append("\(path): above maxProperties")
    }
    if case .array(let required)? = schema["required"] {
        let missing = required.compactMap { $0.asString }.filter { !instance.keys.contains($0) }
        if !missing.isEmpty { errors.append("\(path): missing required \(missing)") }
    }
    let properties: [String: RawJSON] = schema["properties"]?.asObject ?? [:]
    if let propertyNames = schema["propertyNames"] {
        for key in instance.keys {
            check(.string(key), propertyNames, store: store, base: base, path: "\(path).<key>", errors: &errors)
        }
    }
    let additional = schema["additionalProperties"]
    if case .bool(false)? = additional {
        let extras = instance.keys.filter { !properties.keys.contains($0) }.sorted()
        if !extras.isEmpty { errors.append("\(path): unexpected properties \(extras)") }
    }
    for (key, value) in instance {
        var child = properties[key]
        if child == nil, case .object? = additional {
            child = additional
        }
        if let child {
            check(value, child, store: store, base: base, path: "\(path).\(key)", errors: &errors)
        }
    }
}
