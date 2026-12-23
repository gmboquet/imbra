import Foundation
import XCTest
@testable import ImbraClientContracts

final class KnowledgeGraphTests: XCTestCase {
    private func fixture() throws -> Data {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return try Data(contentsOf: root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/knowledge-graph/workspace-page.json"))
    }
    func testWorkspaceEvidenceKeepsNativeModalitiesAndConfirmedAttendance() throws {
        let graph = try KnowledgeGraphContracts.decode(from: fixture())
        XCTAssertTrue(graph.scope.sources.contains("library"))
        XCTAssertTrue(graph.scope.sources.contains("meetings"))
        XCTAssertTrue(graph.nodes.contains { $0.modality == "image" && $0.reading == "unread" })
        XCTAssertTrue(graph.edges.contains { $0.kind == "participated_in" })
        XCTAssertEqual(graph.nodes.count, Int(graph.counts.nodes))
    }
    func testUnsupportedVersionAndUnscopedExtensionsFail() throws {
        let original = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture()) as? [String: Any])
        for patch: [String: Any] in [["schema_version": "2.0.0"], ["extensions": ["unscoped": true]]] {
            let value = original.merging(patch) { _, next in next }
            XCTAssertThrowsError(try KnowledgeGraphContracts.decode(from: JSONSerialization.data(withJSONObject: value)))
        }
    }
}
