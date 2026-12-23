// Shared hostile conformance fixtures.
import XCTest
@testable import ImbraClientContracts

private struct AcceptedNegotiationCase: Decodable {
    let caseID: String
    let producer: SchemaSupport
    let consumer: SchemaSupport
    let requiredExtensionNamespaces: [String]
    let expected: NegotiatedSchema

    enum CodingKeys: String, CodingKey {
        case caseID = "case_id"
        case producer, consumer
        case requiredExtensionNamespaces = "required_extension_namespaces"
        case expected
    }
}

private struct RejectedNegotiationCase: Decodable {
    struct Expected: Decodable {
        let error: SchemaNegotiationReason
    }

    let producer: SchemaSupport
    let consumer: SchemaSupport
    let requiredExtensionNamespaces: [String]
    let expected: Expected

    enum CodingKeys: String, CodingKey {
        case producer, consumer
        case requiredExtensionNamespaces = "required_extension_namespaces"
        case expected
    }
}

private struct ExtensionRoundTripCase: Decodable {
    let extensionField: String
    let document: [String: JSONValue]
    let expected: [String: JSONValue]

    enum CodingKeys: String, CodingKey {
        case extensionField = "extension_field"
        case document, expected
    }
}

private struct ExtensionRejectionCase: Decodable {
    let extensionField: String
    let document: [String: JSONValue]

    enum CodingKeys: String, CodingKey {
        case extensionField = "extension_field"
        case document
    }
}

final class ContractTests: XCTestCase {
    private func fixture(_ name: String) throws -> Data {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return try Data(
            contentsOf: root
                .appendingPathComponent("contracts/upstream/imbra/v1/fixtures")
                .appendingPathComponent(name)
        )
    }

    func testUnknownNamespacedExtensionsRoundTrip() throws {
        let source = """
        {
          "schema_version":"1.0.0",
          "session_id":"session-1",
          "principal_id":"user-1",
          "created_at":"2026-07-17T08:00:00Z",
          "expires_at":"2026-07-17T09:00:00Z",
          "authority":{
            "principals":["user-1"],
            "readable_scopes":[],
            "writable_scopes":[],
            "allowed_effects":["pure"],
            "approvals":[]
          },
          "event_cursor":null,
          "extensions":{"example:future":{"enabled":true}}
        }
        """.data(using: .utf8)!
        let session = try CanonicalJSON.decode(ClientSession.self, from: source)
        XCTAssertEqual(
            session.extensions["example:future"],
            .object(["enabled": .bool(true)])
        )
        let encoded = try JSONEncoder().encode(session)
        let replayed = try CanonicalJSON.decode(ClientSession.self, from: encoded)
        XCTAssertEqual(replayed.extensions, session.extensions)
    }

    func testCanonicalBridgeKeepsIntegerAndFloatingTokensDistinct() throws {
        let source = Data(#"{"future:float":1.0,"future:int":1}"#.utf8)
        let value = try CanonicalJSON.decode(source)
        XCTAssertEqual(
            value,
            .object(["future:float": .number(1.0), "future:int": .integer(1)])
        )
        XCTAssertEqual(try CanonicalJSON.encode(value), source)
    }

    func testCanonicalBridgeRejectsNFCEquivalentDuplicateKeys() {
        let source = Data(#"{"é":1,"e\u0301":2}"#.utf8)
        XCTAssertThrowsError(try CanonicalJSON.decode(source)) { error in
            XCTAssertEqual(
                error as? CanonicalJSONError,
                .duplicateKeyAfterNormalization
            )
        }
    }

    func testSharedSchemaNegotiationFixtures() throws {
        for name in [
            "schema-negotiation.valid.json",
            "schema-negotiation-internal-newline.valid.json",
        ] {
            let accepted = try CanonicalJSON.decode(
                AcceptedNegotiationCase.self,
                from: fixture(name)
            )
            let receipt = try negotiateSchema(
                producer: accepted.producer,
                consumer: accepted.consumer,
                requiredExtensionNamespaces: accepted.requiredExtensionNamespaces
            )
            XCTAssertEqual(receipt, accepted.expected, accepted.caseID)
        }

        for name in [
            "schema-negotiation.invalid.json",
            "schema-negotiation.consumer-namespace.invalid.json",
            "schema-negotiation.non-preserving.invalid.json",
            "schema-negotiation.nfc-collision.invalid.json",
            "schema-negotiation.unsupported-version.invalid.json",
        ] {
            let rejected = try CanonicalJSON.decode(
                RejectedNegotiationCase.self,
                from: fixture(name)
            )
            XCTAssertThrowsError(
                try negotiateSchema(
                    producer: rejected.producer,
                    consumer: rejected.consumer,
                    requiredExtensionNamespaces: rejected.requiredExtensionNamespaces
                )
            ) { error in
                XCTAssertEqual(
                    (error as? SchemaNegotiationError)?.reason,
                    rejected.expected.error,
                    name
                )
            }
        }
    }

    func testSharedUnknownExtensionFixtureStaysOpaque() throws {
        let value = try CanonicalJSON.decode(
            ExtensionRoundTripCase.self,
            from: fixture("schema-extension-roundtrip.valid.json")
        )
        let forwarded = try preserveUnknownExtensions(
            in: value.document,
            extensionField: value.extensionField
        )
        XCTAssertEqual(forwarded, value.expected)
        let encoded = try JSONEncoder().encode(forwarded)
        XCTAssertEqual(
            try CanonicalJSON.decode([String: JSONValue].self, from: encoded),
            value.expected
        )
    }

    func testSharedExtensionCanonicalizationAndRejections() throws {
        let unicode = try CanonicalJSON.decode(
            ExtensionRoundTripCase.self,
            from: fixture("schema-extension-unicode.valid.json")
        )
        XCTAssertEqual(
            try preserveUnknownExtensions(
                in: unicode.document,
                extensionField: unicode.extensionField
            ),
            unicode.expected
        )

        let malformed = try CanonicalJSON.decode(
            ExtensionRejectionCase.self,
            from: fixture("schema-extension-malformed.invalid.json")
        )
        XCTAssertThrowsError(
            try preserveUnknownExtensions(
                in: malformed.document,
                extensionField: malformed.extensionField
            )
        )
        XCTAssertThrowsError(
            try CanonicalJSON.decode(
                ExtensionRejectionCase.self,
                from: fixture("schema-extension-unsafe-integer.invalid.json")
            )
        )
        XCTAssertThrowsError(
            try CanonicalJSON.decode(
                ExtensionRejectionCase.self,
                from: fixture("schema-extension-nfc-collision.invalid.json")
            )
        ) { error in
            XCTAssertEqual(
                error as? CanonicalJSONError,
                .duplicateKeyAfterNormalization
            )
        }
    }

    func testSharedUnsupportedClientVersionFailsClosed() throws {
        let raw = try fixture("schema-client-version.invalid.json")
        let wrapper = try JSONSerialization.jsonObject(with: raw) as! [String: Any]
        var value = wrapper["document"] as! [String: Any]
        let document = try JSONSerialization.data(withJSONObject: value)
        XCTAssertThrowsError(try CanonicalJSON.decode(ClientSession.self, from: document))

        value["schema_version"] = clientProtocolVersion
        value["extensions"] = ["future:value": "e\u{301}"]
        let canonical = try CanonicalJSON.decode(
            ClientSession.self,
            from: JSONSerialization.data(withJSONObject: value)
        )
        XCTAssertEqual(canonical.extensions["future:value"], .string("é"))

        value["extensions"] = ["not_namespaced": true]
        XCTAssertThrowsError(
            try CanonicalJSON.decode(
                ClientSession.self,
                from: JSONSerialization.data(withJSONObject: value)
            )
        )
        value["extensions"] = ["future:unsafe": 9_007_199_254_740_992]
        XCTAssertThrowsError(
            try CanonicalJSON.decode(
                ClientSession.self,
                from: JSONSerialization.data(withJSONObject: value)
            )
        )
    }

    func testSchemaSupportRejectsDuplicateNamespacesAndOversizedVersions() {
        XCTAssertThrowsError(
            try SchemaSupport(
                schemaID: "schema:test",
                readableVersions: ["1.0.0"],
                writableVersions: ["1.0.0"],
                understoodExtensionNamespaces: ["acme", "acme"],
                preservesUnknownExtensions: true
            )
        )
        XCTAssertThrowsError(
            try SchemaSupport(
                schemaID: "schema:test",
                readableVersions: ["1.0.0"],
                writableVersions: ["1.0.0"],
                understoodExtensionNamespaces: ["café", "cafe\u{301}"],
                preservesUnknownExtensions: true
            )
        )
        XCTAssertThrowsError(
            try SchemaSupport(
                schemaID: "schema:test",
                readableVersions: ["1000000000000000.0.0"],
                writableVersions: ["1.0.0"],
                understoodExtensionNamespaces: [],
                preservesUnknownExtensions: true
            )
        )
        XCTAssertNoThrow(
            try negotiateSchema(
                producer: SchemaSupport(
                    schemaID: "schema:test",
                    readableVersions: ["1.0.0"],
                    writableVersions: ["1.0.0"],
                    understoodExtensionNamespaces: ["cafe\u{301}"],
                    preservesUnknownExtensions: true
                ),
                consumer: SchemaSupport(
                    schemaID: "schema:test",
                    readableVersions: ["1.0.0"],
                    writableVersions: ["1.0.0"],
                    understoodExtensionNamespaces: ["café"],
                    preservesUnknownExtensions: true
                ),
                requiredExtensionNamespaces: ["café"]
            )
        )
        for boundary in ["\u{0085}", "\u{FEFF}", "\u{200B}"] {
            XCTAssertNoThrow(
                try SchemaSupport(
                    schemaID: "schema\(boundary)",
                    readableVersions: ["1.0.0"],
                    writableVersions: ["1.0.0"],
                    understoodExtensionNamespaces: ["a\(boundary)"],
                    preservesUnknownExtensions: true
                )
            )
        }
    }
}
