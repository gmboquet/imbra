import Foundation
import XCTest
@testable import ImbraClientContracts

final class ProjectDatasetTests: XCTestCase {
    private func fixtures() throws -> [[String: Any]] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/project-dataset/roundtrip.json"))
        let document = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return try XCTUnwrap(document["cases"] as? [[String: Any]])
    }

    func testAllProducerValuesPreserveExactRecords() throws {
        let cases = try fixtures()
        XCTAssertGreaterThanOrEqual(cases.count, 100)
        for item in cases {
            let definition = try XCTUnwrap(item["definition"] as? String)
            let data = try JSONSerialization.data(withJSONObject: XCTUnwrap(item["value"]))
            let decoded = try ProjectDatasetContracts.decode(from: data, definition: definition)
            XCTAssertEqual(try CanonicalJSON.encode(decoded), try CanonicalJSON.encode(CanonicalJSON.decode(data)))
            if definition == "dataset_detail" {
                let detail = try ProjectDatasetContracts.decode(DatasetDetail.self, from: data)
                XCTAssertFalse(detail.spec.requirements.isEmpty)
            }
            if definition == "dataset_submission_receipt" {
                _ = try ProjectDatasetContracts.decode(DatasetSubmissionReceipt.self, from: data)
            }
            if definition == "dataset_records_page" {
                _ = try ProjectDatasetContracts.decode(DatasetRecordsPage.self, from: data)
            }
        }
    }

    func testAuthorityVersionsAndContradictoryReceiptsFailClosed() throws {
        let cases = try fixtures()
        let original = try XCTUnwrap(cases.first { $0["definition"] as? String == "dataset_create_request" }?["value"] as? [String: Any])
        for patch: [String: Any] in [["owner": "admin"], ["schema_version": "2.0.0"], ["extensions": ["authority": true]], ["plan_revision": 9007199254740992]] {
            let value = original.merging(patch) { _, next in next }
            XCTAssertThrowsError(try ProjectDatasetContracts.decode(DatasetCreateRequest.self, from: JSONSerialization.data(withJSONObject: value)))
        }
        var receipt = try XCTUnwrap(cases.first { $0["definition"] as? String == "dataset_submission_receipt" }?["value"] as? [String: Any])
        receipt["outcome"] = "rejected"
        receipt["rejection"] = ["code": "transport_error", "detail": "uncertain", "current_revision": NSNull()]
        XCTAssertThrowsError(try ProjectDatasetContracts.decode(DatasetSubmissionReceipt.self, from: JSONSerialization.data(withJSONObject: receipt)))
        XCTAssertThrowsError(try ProjectDatasetContracts.decode(from: Data("{}".utf8), definition: "dataset_unknown"))
    }
}


extension ProjectDatasetTests {
    func testManagedConnectionProducerEnvelopesAndSecretRefusal() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/project-dataset/connections.json"))
        let document = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let cases = try XCTUnwrap(document["cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 16)
        for item in cases {
            let definition = try XCTUnwrap(item["definition"] as? String)
            let raw = try JSONSerialization.data(withJSONObject: XCTUnwrap(item["value"]))
            let decoded = try ProjectDatasetContracts.decode(from: raw, definition: definition)
            XCTAssertEqual(try CanonicalJSON.encode(decoded), try CanonicalJSON.encode(CanonicalJSON.decode(raw)))
            if definition == "dataset_connection_mutation_result" {
                let typed = try ProjectDatasetContracts.decode(DatasetConnectionMutationResult.self, from: raw)
                XCTAssertGreaterThan(typed.connection.revision, 0)
            }
            if definition == "dataset_connection_test_result" {
                let typed = try ProjectDatasetContracts.decode(DatasetConnectionTestResult.self, from: raw)
                XCTAssertTrue(["passed", "failed"].contains(try XCTUnwrap(typed.connection.lastTest?.status)))
            }
        }
        let original = try XCTUnwrap(cases.first { $0["definition"] as? String == "dataset_connection_mutation_result" }?["value"] as? [String: Any])
        for patch: [String: Any] in [["credentials": ["token": "synthetic-private"]], ["can_review": true], ["revision": 0]] {
            var invalid = original
            let connection = try XCTUnwrap(original["connection"] as? [String: Any])
            invalid["connection"] = connection.merging(patch) { _, new in new }
            XCTAssertThrowsError(try ProjectDatasetContracts.decode(DatasetConnectionMutationResult.self,
                from: JSONSerialization.data(withJSONObject: invalid)))
        }
    }
}
