import Foundation
import ImbraClientContracts
import XCTest
@testable import ImbraMobile

final class OfflineObservationTests: XCTestCase {
    func testCaptureRequiresAnExplicitFiniteMeasurement() {
        let locale = Locale(identifier: "en_US")
        for input in ["", "   ", "-","12abc", "NaN", "1e999", "1,000", "0x10"] {
            XCTAssertNil(OfflineObservation.parseValue(input, locale: locale))
        }
        XCTAssertEqual(OfflineObservation.parseValue("0", locale: locale), 0)
        XCTAssertEqual(OfflineObservation.parseValue(" -3.5 ", locale: locale), -3.5)
        XCTAssertEqual(OfflineObservation.parseValue("2,5", locale: Locale(identifier: "fr_FR")), 2.5)
    }

    func testObservationFixtureRoundTripsWithoutLosingExtensions() throws {
        let data = """
        {
          "observation_id":"observation-local-01",
          "captured_at":"2026-07-17T08:30:00Z",
          "quantity":"water_level",
          "value":14.28,
          "unit":"m",
          "notes":"Manual field reading",
          "latitude":31.2304,
          "longitude":121.4737,
          "consent":"project_only",
          "attachment_ids":[],
          "sync_state":"pending",
          "expected_revision":null,
          "extensions":{"imbra.field:instrument":"staff-gauge"}
        }
        """.data(using: .utf8)!
        let value = try CanonicalJSON.decode(OfflineObservation.self, from: data)
        XCTAssertEqual(value.quantity, "water_level")
        XCTAssertNotNil(value.extensions["imbra.field:instrument"])
        let replayed = try CanonicalJSON.decode(
            OfflineObservation.self,
            from: JSONEncoder().encode(value)
        )
        XCTAssertEqual(replayed, value)
    }

    func testProtectedStorePersistsPendingObservation() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true
        )
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = OfflineObservationStore(
            fileURL: directory.appendingPathComponent("observations.json")
        )
        let value = OfflineObservation(
            capturedAt: "2026-07-17T08:30:00Z",
            quantity: "temperature",
            value: 20.5,
            unit: "degC",
            notes: "",
            latitude: nil,
            longitude: nil,
            consent: .privateDraft
        )
        try await store.save([value])
        let stored = try await store.load()
        XCTAssertEqual(stored, [value])
    }

    func testProtectedStoreRejectsCanonicalEquivalentDuplicateKeys() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true
        )
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("observations.json")
        try Data(#"[{"é":1,"e\u0301":2}]"#.utf8).write(to: fileURL)
        let store = OfflineObservationStore(fileURL: fileURL)

        do {
            _ = try await store.load()
            XCTFail("canonical-equivalent duplicate keys must fail closed")
        } catch {
            XCTAssertEqual(
                error as? CanonicalJSONError,
                .duplicateKeyAfterNormalization
            )
        }
    }

    func testProtectedStoreCanonicalizesAndRejectsInvalidExtensionKeys() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true
        )
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = OfflineObservationStore(
            fileURL: directory.appendingPathComponent("observations.json")
        )
        var value = OfflineObservation(
            observationID: "observation-extensions",
            capturedAt: "2026-07-17T00:00:00Z",
            quantity: "water_level",
            value: 2.1,
            unit: "m",
            notes: "",
            latitude: nil,
            longitude: nil,
            consent: .privateDraft
        )
        value.extensions = ["future:cafe\u{301}": .string("ok")]
        try await store.save([value])
        let replayed = try await store.load()
        XCTAssertEqual(replayed[0].extensions, ["future:café": .string("ok")])

        value.extensions = ["not_namespaced": .bool(true)]
        do {
            try await store.save([value])
            XCTFail("invalid extension keys must fail before persistence")
        } catch {
            XCTAssertEqual(error as? CanonicalJSONError, .unsupportedValue)
        }
    }
}
