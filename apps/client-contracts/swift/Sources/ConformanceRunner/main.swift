// The Swift protocol-v1 conformance runner.
//
// Direct port of imbra's src/imbra/language/conformance.py's fixture resolution, digest
// verification, and per-case execution (and its TypeScript sibling,
// apps/client-contracts/typescript/tools/conformance-runner.mjs), targeting the same released
// fixture kit (protocols/v1/ in the imbra repo) and producing a report matching
// protocols/v1/conformance.schema.json#/$defs/report, ready for
// imbra.language.conformance.verify_consumer_report to check.
//
// Usage: swift run conformance-runner <path-to-imbra-repo> [--out report.json]

import CryptoKit
import Foundation
import ImbraClientContracts

let arguments = Array(CommandLine.arguments.dropFirst())
guard let repoArg = arguments.first(where: { !$0.hasPrefix("--") }) else {
    FileHandle.standardError.write("usage: conformance-runner <path-to-imbra-repo> [--out report.json]\n".data(using: .utf8)!)
    exit(2)
}
let outPath: String? = {
    guard let index = arguments.firstIndex(of: "--out"), index + 1 < arguments.count else { return nil }
    return arguments[index + 1]
}()

let protocolDir = URL(fileURLWithPath: repoArg).appendingPathComponent("protocols/v1")

func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func loadJSON(_ url: URL) throws -> RawJSON {
    try RawJSON.parse(Data(contentsOf: url))
}

struct FixtureSpec {
    let caseId: String
    let fixture: String
    let schemaFile: String
    let schemaPointer: String
    let contract: String?
    let behavior: String?
    let expectedSchema: String
    let expectedContract: String
    let expectedBehavior: String
}

func stringValue(_ value: RawJSON?) -> String? { value?.asString }

func manifestRawFamilies(_ manifest: [String: RawJSON]) -> [[String: RawJSON]] {
    (manifest["raw_families"]?.asArray ?? []).compactMap { $0.asObject }
}
func manifestCaseFamilies(_ manifest: [String: RawJSON]) -> [[String: RawJSON]] {
    (manifest["case_families"]?.asArray ?? []).compactMap { $0.asObject }
}

func prefixMatches(_ filename: String, _ entries: [[String: RawJSON]]) -> [[String: RawJSON]] {
    entries.filter { entry in
        guard let prefix = stringValue(entry["prefix"]) else { return false }
        return filename.hasPrefix(prefix + ".") || filename.hasPrefix(prefix + "-")
    }
}

func pointerFor(_ filename: String, _ entry: [String: RawJSON]) throws -> String {
    if let pointer = stringValue(entry["schema_pointer"]) { return pointer }
    if let bySuffix = entry["schema_pointer_by_suffix"]?.asObject {
        let matches = bySuffix.filter { filename.hasSuffix($0.key) }
        if matches.count == 1, let value = matches.first?.value.asString { return value }
    }
    throw RunnerError.generic("no unambiguous schema pointer for \(filename)")
}

enum RunnerError: Error, CustomStringConvertible {
    case generic(String)
    var description: String {
        switch self { case .generic(let message): return message }
    }
}

let outcomes: Set<String> = ["accept", "reject", "not_run"]

func suffixExpectation(_ filename: String, _ expectations: [String: RawJSON]) throws -> (String, String) {
    let matches = expectations.filter { filename.hasSuffix($0.key) }
    guard matches.count == 1, let value = matches.first?.value.asObject else {
        throw RunnerError.generic("raw fixture \(filename) matches \(matches.count) expectation suffixes")
    }
    guard let schema = stringValue(value["schema"]), let contract = stringValue(value["contract"]),
          outcomes.contains(schema), outcomes.contains(contract)
    else {
        throw RunnerError.generic("raw fixture expectation uses an unknown outcome")
    }
    return (schema, contract)
}

func relativePath(_ path: String) -> String {
    let base = protocolDir.path
    if path.hasPrefix(base) {
        var rel = String(path.dropFirst(base.count))
        if rel.hasPrefix("/") { rel.removeFirst() }
        return rel
    }
    return path
}

func matchesGlob(_ name: String, _ pattern: String) -> Bool {
    let escaped = NSRegularExpression.escapedPattern(for: pattern).replacingOccurrences(of: "\\*", with: ".*")
    guard let regex = try? NSRegularExpression(pattern: "^\(escaped)$") else { return false }
    return regex.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)) != nil
}

func artifactSetDigest(_ manifest: [String: RawJSON]) throws -> String {
    guard let artifactSet = manifest["artifact_set"]?.asObject,
          stringValue(artifactSet["algorithm"]) == "sha256-path-nul-content-sha256-lf-v1"
    else {
        throw RunnerError.generic("unsupported conformance artifact-set algorithm")
    }
    let patterns = (artifactSet["patterns"]?.asArray ?? []).compactMap { $0.asString }
    var paths: Set<String> = []
    let fm = FileManager.default
    for pattern in patterns {
        if pattern.contains("/") {
            let parts = pattern.split(separator: "/", maxSplits: 1)
            let subdir = protocolDir.appendingPathComponent(String(parts[0]))
            let filePattern = String(parts[1])
            for name in try fm.contentsOfDirectory(atPath: subdir.path) where matchesGlob(name, filePattern) {
                paths.insert(subdir.appendingPathComponent(name).path)
            }
        } else if pattern.contains("*") {
            for name in try fm.contentsOfDirectory(atPath: protocolDir.path) where matchesGlob(name, pattern) {
                paths.insert(protocolDir.appendingPathComponent(name).path)
            }
        } else {
            paths.insert(protocolDir.appendingPathComponent(pattern).path)
        }
    }
    let sorted = paths.sorted { relativePath($0) < relativePath($1) }
    var hasher = SHA256()
    for path in sorted {
        let rel = relativePath(path)
        let content = try Data(contentsOf: URL(fileURLWithPath: path))
        let contentDigest = sha256Hex(content)
        hasher.update(data: Data(rel.utf8))
        hasher.update(data: Data([0]))
        hasher.update(data: Data(contentDigest.utf8))
        hasher.update(data: Data("\n".utf8))
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
}

func fixtureSpecs(_ manifest: [String: RawJSON]) throws -> [FixtureSpec] {
    let fixtureDir = protocolDir.appendingPathComponent("fixtures")
    var rawFiles: [String: [String: RawJSON]] = [:]
    for entry in (manifest["raw_files"]?.asArray ?? []).compactMap({ $0.asObject }) {
        if let fixture = stringValue(entry["fixture"]) { rawFiles[fixture] = entry }
    }
    var specs: [FixtureSpec] = []
    let filenames = try FileManager.default.contentsOfDirectory(atPath: fixtureDir.path)
        .filter { $0.hasSuffix(".json") }.sorted()
    let rawFamilies = manifestRawFamilies(manifest)
    let caseFamilies = manifestCaseFamilies(manifest)
    for filename in filenames {
        let rawExact = rawFiles[filename]
        let rawMatches = prefixMatches(filename, rawFamilies)
        let caseMatches = prefixMatches(filename, caseFamilies)
        let totalMatches = (rawExact != nil ? 1 : 0) + rawMatches.count + caseMatches.count
        guard totalMatches == 1 else {
            throw RunnerError.generic("fixture \(filename) has \(totalMatches) manifest routes")
        }
        let entry = rawExact ?? rawMatches.first ?? caseMatches.first!
        let caseId = String(filename.dropLast(5))
        if !caseMatches.isEmpty {
            specs.append(FixtureSpec(
                caseId: caseId, fixture: "fixtures/\(filename)",
                schemaFile: stringValue(entry["schema_file"])!, schemaPointer: try pointerFor(filename, entry),
                contract: nil, behavior: stringValue(entry["behavior"]),
                expectedSchema: "accept", expectedContract: "not_run", expectedBehavior: "accept"
            ))
        } else {
            let (expectedSchema, expectedContractRaw) = try suffixExpectation(filename, manifest["raw_expectations"]?.asObject ?? [:])
            let contract = stringValue(entry["contract"])
            let expectedContract = contract == nil ? "not_run" : expectedContractRaw
            specs.append(FixtureSpec(
                caseId: caseId, fixture: "fixtures/\(filename)",
                schemaFile: stringValue(entry["schema_file"])!, schemaPointer: try pointerFor(filename, entry),
                contract: contract, behavior: nil,
                expectedSchema: expectedSchema, expectedContract: expectedContract, expectedBehavior: "not_run"
            ))
        }
    }
    for entry in (manifest["reference_files"]?.asArray ?? []).compactMap({ $0.asObject }) {
        let fixture = stringValue(entry["fixture"])!
        specs.append(FixtureSpec(
            caseId: "reference-\(fixture.hasSuffix(".json") ? String(fixture.dropLast(5)) : fixture)",
            fixture: fixture, schemaFile: stringValue(entry["schema_file"])!,
            schemaPointer: stringValue(entry["schema_pointer"])!,
            contract: nil, behavior: "reference_fixture",
            expectedSchema: "accept", expectedContract: "not_run", expectedBehavior: "accept"
        ))
    }
    let caseIds = specs.map(\.caseId)
    guard Set(caseIds).count == caseIds.count else { throw RunnerError.generic("conformance case identifiers must be unique") }
    return specs.sorted { $0.caseId < $1.caseId }
}

// -- case-family behaviors ----------------------------------------------------------------

func errorCode(_ error: Error) -> String {
    if let error = error as? CanonicalJSONError {
        switch error {
        case .duplicateKeyAfterNormalization: return "nfc_key_collision"
        case .unsafeInteger: return "unsafe_integer"
        default: break
        }
    }
    if let error = error as? SchemaNegotiationError { return error.reason.rawValue }
    let message: String
    if let error = error as? SchemaMigrationError { message = error.message }
    else if let error = error as? SchemaEvolutionError { message = error.message }
    else { message = "\(error)" }
    if message.contains("non-namespaced") { return "invalid_extension_namespace" }
    if message.contains("unsupported source") { return "unsupported_schema_version" }
    if message.contains("missing required") { return "missing_required_fields" }
    return String(describing: type(of: error))
}

func behaviorVersionedDocument(_ payload: [String: RawJSON]) throws -> RawJSON {
    let schemaId = stringValue(payload["schema_id"])!
    let versionsRaw = payload["versions"]!.asArray!
    let schemas = try versionsRaw.map { entry -> SchemaVersion in
        let record = entry.asObject!
        let extensionField: String?
        if case .string(let s)? = record["extension_field"] { extensionField = s }
        else if case .null? = record["extension_field"] { extensionField = nil }
        else { extensionField = "extensions" }
        var extensionRequired = false
        if case .bool(let b)? = record["extension_required"] { extensionRequired = b }
        return try SchemaVersion(
            schemaId: schemaId, version: stringValue(record["version"])!,
            requiredFields: (record["required_fields"]?.asArray ?? []).compactMap(\.asString),
            optionalFields: (record["optional_fields"]?.asArray ?? []).compactMap(\.asString),
            extensionField: extensionField, extensionRequired: extensionRequired
        )
    }
    let evolution = try SchemaEvolution(schemas)
    let result = try evolution.validate(payload["document"]!)
    return .object(result)
}

func behaviorSchemaNegotiation(_ payload: [String: RawJSON]) throws -> RawJSON {
    let producer = try decodeSchemaSupportFromRaw(payload["producer"]!)
    let consumer = try decodeSchemaSupportFromRaw(payload["consumer"]!)
    let required = (payload["required_extension_namespaces"]?.asArray ?? []).compactMap(\.asString)
    let negotiated = try negotiateSchema(producer: producer, consumer: consumer, requiredExtensionNamespaces: required)
    return .object([
        "schema_id": .string(negotiated.schemaID),
        "version": .string(negotiated.version),
        "required_extension_namespaces": .array(negotiated.requiredExtensionNamespaces.sorted().map { .string($0) }),
    ])
}

func decodeSchemaSupportFromRaw(_ value: RawJSON) throws -> SchemaSupport {
    let record = value.asObject!
    return try SchemaSupport(
        schemaID: stringValue(record["schema_id"])!,
        readableVersions: (record["readable_versions"]?.asArray ?? []).compactMap(\.asString),
        writableVersions: (record["writable_versions"]?.asArray ?? []).compactMap(\.asString),
        understoodExtensionNamespaces: (record["understood_extension_namespaces"]?.asArray ?? []).compactMap(\.asString),
        preservesUnknownExtensions: {
            if case .bool(let b)? = record["preserves_unknown_extensions"] { return b }; return true
        }()
    )
}

func behaviorExtensionRoundTrip(_ payload: [String: RawJSON]) throws -> RawJSON {
    let document = payload["document"]!.asObject!
    let extensionField = stringValue(payload["extension_field"])!
    let required = document.keys.filter { $0 != "schema_version" && $0 != extensionField && $0 != "nested" }
    let optional = document.keys.contains("nested") ? ["nested"] : []
    let schema = try SchemaVersion(
        schemaId: "https://imbra.ai/protocols/fixture-record", version: "1.0.0",
        requiredFields: Array(required), optionalFields: optional, extensionField: extensionField
    )
    let evolution = try SchemaEvolution([schema])
    return .object(try evolution.validate(payload["document"]!))
}

func behaviorUnsupportedVersion(_ payload: [String: RawJSON]) throws -> RawJSON {
    let schema = try SchemaVersion(
        schemaId: "https://imbra.ai/protocols/fixture-record", version: "1.0.0", requiredFields: ["record_id"]
    )
    let evolution = try SchemaEvolution([schema])
    return .object(try evolution.validate(payload["document"]!))
}

func behaviorReferenceFixture(_ payload: [String: RawJSON]) throws -> RawJSON {
    try buildValueSpec(payload["value"]!)
    try buildObservationSpec(payload["observation"]!)
    return .object(payload)
}

let behaviors: [String: ([String: RawJSON]) throws -> RawJSON] = [
    "versioned_document": behaviorVersionedDocument,
    "schema_negotiation": behaviorSchemaNegotiation,
    "extension_round_trip": behaviorExtensionRoundTrip,
    "unsupported_version": behaviorUnsupportedVersion,
    "reference_fixture": behaviorReferenceFixture,
]

func sortedJSONDescription(_ value: RawJSON) -> String {
    switch value {
    case .null: return "null"
    case .bool(let v): return v ? "true" : "false"
    case .number(let v): return String(v)
    case .string(let v): return "\"\(v)\""
    case .array(let items): return "[" + items.map(sortedJSONDescription).joined(separator: ",") + "]"
    case .object(let items):
        let sortedKeys = items.keys.sorted()
        return "{" + sortedKeys.map { "\"\($0)\":\(sortedJSONDescription(items[$0]!))" }.joined(separator: ",") + "}"
    }
}

func behaviorMatches(_ name: String, _ payload: [String: RawJSON]) -> (Bool, String?) {
    let expected: RawJSON? = name == "reference_fixture" ? .object(payload) : payload["expected"]
    let isErrorExpectation: Bool = {
        if case .object(let e)? = expected, e.count == 1, e["error"] != nil { return true }
        return false
    }()
    do {
        let actual = try behaviors[name]!(payload)
        if isErrorExpectation {
            return (false, "expected error \(String(describing: expected)), behavior accepted")
        }
        if sortedJSONDescription(actual) != sortedJSONDescription(expected!) {
            return (false, "behavior output did not equal the published expected value")
        }
        return (true, nil)
    } catch {
        if isErrorExpectation, case .object(let e)? = expected, case .string(let expectedCode)? = e["error"] {
            let actualCode = errorCode(error)
            if actualCode == expectedCode { return (true, nil) }
            return (false, "expected error \"\(expectedCode)\", got \"\(actualCode)\"")
        }
        return (false, "unexpected \(type(of: error)): \(error)")
    }
}

// -- per-case execution --------------------------------------------------------------------

struct CaseResult {
    let caseId: String
    let fixture: String
    let fixtureSha256: String
    let expectedSchema: String
    let expectedContract: String
    let expectedBehavior: String
    let actualSchema: String
    let actualContract: String
    let actualBehavior: String
    let diagnostics: [String]
    let passed: Bool
}

func runCase(_ store: SchemaStore, _ spec: FixtureSpec) throws -> CaseResult {
    let fixtureURL = protocolDir.appendingPathComponent(spec.fixture)
    let fixtureData = try Data(contentsOf: fixtureURL)
    let fixtureSha256 = sha256Hex(fixtureData)
    let payload = try RawJSON.parse(fixtureData)
    let payloadObject = payload.asObject ?? [:]

    var diagnostics: [String] = []

    let schemaErrors = try validateSchema(payload, schemaFile: spec.schemaFile, pointer: spec.schemaPointer, store: store)
    let actualSchema = schemaErrors.isEmpty ? "accept" : "reject"
    if actualSchema != spec.expectedSchema {
        diagnostics.append("schema expected \(spec.expectedSchema), got \(actualSchema): \(schemaErrors.prefix(3).joined(separator: "; "))")
    }

    var actualContract = "not_run"
    if spec.expectedContract != "not_run" {
        guard let builder = contractBuilders[spec.contract!] else {
            throw RunnerError.generic("no Swift contract builder registered for \(spec.contract!)")
        }
        do {
            try builder(.object(payloadObject))
            actualContract = "accept"
            if spec.expectedContract != "accept" { diagnostics.append("contract expected rejection, got acceptance") }
        } catch {
            actualContract = "reject"
            if spec.expectedContract != "reject" {
                diagnostics.append("contract expected accept, got \(type(of: error))")
            }
        }
    }

    var actualBehavior = "not_run"
    if let behaviorName = spec.behavior {
        let (matched, reason) = behaviorMatches(behaviorName, payloadObject)
        actualBehavior = matched ? "accept" : "reject"
        if let reason { diagnostics.append(reason) }
    }

    let passed = actualSchema == spec.expectedSchema && actualContract == spec.expectedContract
        && actualBehavior == spec.expectedBehavior && diagnostics.isEmpty

    return CaseResult(
        caseId: spec.caseId, fixture: spec.fixture, fixtureSha256: fixtureSha256,
        expectedSchema: spec.expectedSchema, expectedContract: spec.expectedContract, expectedBehavior: spec.expectedBehavior,
        actualSchema: actualSchema, actualContract: actualContract, actualBehavior: actualBehavior,
        diagnostics: diagnostics, passed: passed
    )
}

// -- main -----------------------------------------------------------------------------------

let manifestURL = protocolDir.appendingPathComponent("conformance-manifest.json")
let manifestData = try Data(contentsOf: manifestURL)
let manifest = try loadJSON(manifestURL).asObject!
let kitDigest = try artifactSetDigest(manifest)
let expectedKitDigest = stringValue(manifest["artifact_set"]?.asObject?["sha256"])
guard kitDigest == expectedKitDigest else {
    throw RunnerError.generic("conformance artifact-set digest mismatch: expected=\(expectedKitDigest ?? "nil"), actual=\(kitDigest)")
}
let manifestDigest = sha256Hex(manifestData)
let store = SchemaStore(directory: protocolDir)
let specs = try fixtureSpecs(manifest)
let cases = try specs.map { try runCase(store, $0) }
let passedCount = cases.filter { (c: CaseResult) in c.passed }.count

func caseResultJSON(_ c: CaseResult) -> RawJSON {
    .object([
        "case_id": .string(c.caseId),
        "fixture": .string(c.fixture),
        "fixture_sha256": .string(c.fixtureSha256),
        "expected_schema": .string(c.expectedSchema),
        "actual_schema": .string(c.actualSchema),
        "expected_contract": .string(c.expectedContract),
        "actual_contract": .string(c.actualContract),
        "expected_behavior": .string(c.expectedBehavior),
        "actual_behavior": .string(c.actualBehavior),
        "diagnostics": .array(c.diagnostics.map { .string($0) }),
        "passed": .bool(c.passed),
    ])
}

let implementationJSON: RawJSON = .object([
    "language": .string("swift"),
    "implementation_id": .string("imbra-app-swift-client-contracts"),
    "implementation_version": .string("0.1.0"),
])
let casesJSON: RawJSON = .array(cases.map(caseResultJSON))
var report: [String: RawJSON] = [:]
report["schema_version"] = .string("1.0.0")
report["protocol_version"] = .string("v1")
report["kit_sha256"] = .string(kitDigest)
report["manifest_sha256"] = .string(manifestDigest)
report["implementation"] = implementationJSON
report["passed"] = .bool(passedCount == cases.count)
report["case_count"] = .number(Double(cases.count))
report["passed_count"] = .number(Double(passedCount))
report["failed_count"] = .number(Double(cases.count - passedCount))
report["cases"] = casesJSON

func toFoundationJSON(_ value: RawJSON) -> Any {
    switch value {
    case .null: return NSNull()
    case .bool(let v): return v
    case .number(let v): return v
    case .string(let v): return v
    case .array(let items): return items.map(toFoundationJSON)
    case .object(let items): return items.mapValues(toFoundationJSON)
    }
}

if let outPath {
    let data = try JSONSerialization.data(withJSONObject: toFoundationJSON(.object(report)), options: [.prettyPrinted, .sortedKeys])
    try data.write(to: URL(fileURLWithPath: outPath))
}

print("\(passedCount)/\(cases.count) cases passed")
let failures = cases.filter { !$0.passed }
if !failures.isEmpty {
    print("FAILURES:")
    for failure in failures {
        print("  \(failure.caseId): expected schema=\(failure.expectedSchema) contract=\(failure.expectedContract) behavior=\(failure.expectedBehavior), got schema=\(failure.actualSchema) contract=\(failure.actualContract) behavior=\(failure.actualBehavior) diagnostics=\(failure.diagnostics)")
    }
    exit(1)
}
