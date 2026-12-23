import Foundation
import XCTest
@testable import ImbraClientContracts

final class LibraryTests: XCTestCase {
    private func fixtures() throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let url = root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/workspace/library.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func decode<T: WorkspaceValue>(_ type: T.Type, _ values: [String: Any]) throws -> T {
        let raw = try JSONSerialization.data(withJSONObject: XCTUnwrap(values[T.schemaDefinition]))
        return try WorkspaceContracts.decode(type, from: raw)
    }

    func testLibraryRequestsAndRealPipelineReceiptsDecode() throws {
        let values = try fixtures()
        _ = try decode(LibraryPolicy.self, values)
        _ = try decode(LibraryBatchRequest.self, values)
        _ = try decode(LibraryBatchResult.self, values)
        _ = try decode(LibraryBatchPage.self, values)
        _ = try decode(LibraryFileRequest.self, values)
        _ = try decode(LibraryUploadResult.self, values)
        _ = try decode(LibraryFilePage.self, values)
        _ = try decode(LibraryChunkRequest.self, values)
        _ = try decode(LibraryUploadChunks.self, values)
        _ = try decode(LibraryEmptyRequest.self, values)
        _ = try decode(LibraryQueueRequest.self, values)
        _ = try decode(LibraryJobRequest.self, values)
        _ = try decode(LibraryJobResult.self, values)
        _ = try decode(LibraryJobPage.self, values)
        _ = try decode(LibraryItemRequest.self, values)
        _ = try decode(LibraryItemPage.self, values)
        _ = try decode(LibraryPartRequest.self, values)
        _ = try decode(LibraryPartPage.self, values)
        let candidates = try decode(LibraryCandidatePage.self, values)
        XCTAssertEqual(candidates.preparation?.trainingStatus, "not_admitted")
        XCTAssertGreaterThan(candidates.items.count, 0)
        _ = try decode(LibraryPreviewRequest.self, values)
        _ = try decode(LibraryPreview.self, values)
        _ = try decode(LibraryNativeRequest.self, values)
        let native = try decode(LibraryNativeChunk.self, values)
        XCTAssertEqual(native.number, 0)
        let item = try decode(LibraryItem.self, values)
        XCTAssertEqual(item.kinds.image, 1)
        XCTAssertEqual(item.transfer.chunks, 1)
    }

    func testLibraryFailsClosedOnVersionsAuthorityQuantitiesAndActivePreviews() throws {
        let values = try fixtures()
        let original = try XCTUnwrap(values["library_file_request"] as? [String: Any])
        for patch: [String: Any] in [
            ["schema_version": "2.0.0"], ["owner": "admin"], ["size_bytes": true],
            ["size_bytes": 9_007_199_254_740_992], ["extensions": ["unscoped": true]]
        ] {
            let value = original.merging(patch) { _, next in next }
            let raw = try JSONSerialization.data(withJSONObject: value)
            XCTAssertThrowsError(try WorkspaceContracts.decode(LibraryFileRequest.self, from: raw))
        }
        var preview = try XCTUnwrap(values["library_preview"] as? [String: Any])
        preview["format"] = "html"
        XCTAssertThrowsError(try WorkspaceContracts.decode(LibraryPreview.self,
                            from: JSONSerialization.data(withJSONObject: preview)))
    }
}
