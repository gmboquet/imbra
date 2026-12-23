import Foundation
import XCTest
@testable import ImbraClientContracts

final class ScientificAssessmentTests: XCTestCase {
    private func fixtures() throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/scientific-assessment/roundtrip.json"))) as? [String: Any])
    }
    func testSeparateVerdictsAndPreparedIdentity() throws {
        let values = try fixtures()
        let result = try ScientificContracts.decode(ScientificCollection.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(values["collection"])))
        XCTAssertNil(result.binding)
        XCTAssertEqual(result.assessments[0].execution.status, "completed")
        XCTAssertEqual(result.assessments[0].numericalAssessment.verdict, .rejected)
        XCTAssertEqual(result.assessments[0].predictiveAssessment.verdict, .notEvaluated)
        XCTAssertEqual(result.assessments[0].externalIdentity.platformBindingStatus, "unbound")
        XCTAssertNotNil(result.assessments[0].sourceReceipt.artifactRef)
        _ = try ScientificContracts.decode(ScientificProposal.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(values["proposal"])))
        _ = try ScientificContracts.decode(ScientificPackage.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(values["package"])))
    }
    func testUnsupportedVersionAndAuthorityFailClosed() throws {
        let values = try fixtures(), original = try XCTUnwrap(values["collection"] as? [String: Any])
        for patch: [String: Any] in [["schema_version":"9.0.0"],["owner":"self"],["extensions":["unscoped":true]]] {
            XCTAssertThrowsError(try ScientificContracts.decode(ScientificCollection.self, from: JSONSerialization.data(withJSONObject: original.merging(patch) { _, next in next })))
        }
    }
}
