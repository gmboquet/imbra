import Foundation
import XCTest
@testable import ImbraClientContracts

final class WorkspaceTests: XCTestCase {
    func testPinnedLanguageReferenceAndCaveatBounds() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let store = SchemaStore(directory: root.appendingPathComponent("contracts/upstream/imbra/v1"))
        for path in ["program_node/properties/dependencies/items", "program_node/properties/input_refs/items", "result/properties/limitations/items", "result/properties/unresolved/items"] {
            let empty = try RawJSON.parse(Data("\"\"".utf8))
            let valid = try RawJSON.parse(Data("\"bound-reference-or-caveat\"".utf8))
            XCTAssertFalse(try validateSchema(empty, schemaFile: "language.schema.json", pointer: "#/$defs/\(path)", store: store).isEmpty)
            XCTAssertTrue(try validateSchema(valid, schemaFile: "language.schema.json", pointer: "#/$defs/\(path)", store: store).isEmpty)
        }
    }

    private func fixtures() throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let url = root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/workspace/roundtrip.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func data(_ fixtures: [String: Any], _ name: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: XCTUnwrap(fixtures[name]))
    }

    func testAllWorkspaceFamiliesAndPreservedExtensions() throws {
        let values = try fixtures()
        let detail = try WorkspaceContracts.decode(WorkspaceProjectDetail.self, from: data(values, "project_detail"))
        XCTAssertEqual(detail.project.id, "p")
        XCTAssertNotNil(detail.extensions["lab:display"])
        _ = try WorkspaceContracts.decode(WorkspacePolicy.self, from: data(values, "workspace_policy"))
        _ = try WorkspaceContracts.decode(WorkspaceProjectCreate.self, from: data(values, "project_create"))
        _ = try WorkspaceContracts.decode(WorkspaceProjectList.self, from: data(values, "project_list"))
        _ = try WorkspaceContracts.decode(WorkspaceTaskPage.self, from: data(values, "task_page"))
        _ = try WorkspaceContracts.decode(WorkspaceChangePage.self, from: data(values, "change_page"))
        _ = try WorkspaceContracts.decode(WorkspaceRevision.self, from: data(values, "revision_result"))
        _ = try WorkspaceContracts.decode(WorkspacePulse.self, from: data(values, "pulse_result"))
        _ = try WorkspaceContracts.decode(WorkspaceDispatch.self, from: data(values, "dispatch_result"))
        _ = try WorkspaceContracts.decode(WorkspaceProjectPlan.self, from: data(values, "plan_document"))
        let snapshot = try WorkspaceContracts.decode(WorkspacePlanSnapshot.self, from: data(values, "plan_snapshot"))
        XCTAssertEqual(snapshot.plan?.sources.first?.artifactId, "fixture-evidence")
        let program = try WorkspaceContracts.decode(WorkspaceProgramRequest.self, from: data(values, "program_request"))
        XCTAssertEqual(program.planRevision, 1)
        XCTAssertEqual(program.programs["double"]?.schemaId, "imbra.runtime.program-bundle")
        let admitted = try WorkspaceContracts.decode(WorkspaceProgramResult.self, from: data(values, "program_result"))
        XCTAssertEqual(admitted.tasks.count, 1)
        _ = try WorkspaceContracts.decode(WorkspaceResultRequest.self, from: data(values, "result_request"))
        _ = try WorkspaceContracts.decode(WorkspaceResultPreviewRequest.self, from: data(values, "result_preview_request"))
        let result = try WorkspaceContracts.decode(WorkspaceTaskResult.self, from: data(values, "task_result"))
        XCTAssertEqual(result.evidence.count, 1)
        let preview = try WorkspaceContracts.decode(WorkspaceResultPreview.self, from: data(values, "result_preview"))
        XCTAssertEqual(preview.format, "json")
        _ = try WorkspaceContracts.decode(WorkspaceHumanRequest.self, from: data(values, "human_completion_request"))
        let human = try WorkspaceContracts.decode(WorkspaceHumanCompletion.self, from: data(values, "human_completion"))
        XCTAssertEqual(human.actor, "alice")
        let humans = try WorkspaceContracts.decode(WorkspaceHumanTaskPage.self, from: data(values, "human_task_page"))
        XCTAssertNotNil(humans.items.first?.completion)
        XCTAssertFalse(humans.items.first?.canComplete ?? true)
    }

    func testUnknownVersionAndAuthorityAndUnsafeQuantitiesAreRejected() throws {
        let values = try fixtures()
        let original = try XCTUnwrap(values["project_create"] as? [String: Any])
        for patch: [String: Any] in [
            ["schema_version": "2.0.0"], ["owner": "admin"], ["max_active": true],
            ["max_active": 9_007_199_254_740_992], ["extensions": ["unscoped": true]]
        ] {
            let value = original.merging(patch) { _, next in next }
            let data = try JSONSerialization.data(withJSONObject: value)
            XCTAssertThrowsError(try WorkspaceContracts.decode(WorkspaceProjectCreate.self, from: data))
        }
    }
}
