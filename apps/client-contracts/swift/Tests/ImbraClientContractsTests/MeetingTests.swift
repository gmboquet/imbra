import Foundation
import XCTest
@testable import ImbraClientContracts

final class MeetingTests: XCTestCase {
    private func fixtures() throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let url = root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/meeting/roundtrip.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }
    private func decode<T: MeetingValue>(_ type: T.Type, _ values: [String: Any]) throws -> T {
        let raw = try JSONSerialization.data(withJSONObject: XCTUnwrap(values[T.schemaDefinition]))
        return try MeetingContracts.decode(type, from: raw)
    }
    func testMeetingRequestsAndProvisionalServiceReceiptsDecode() throws {
        let values = try fixtures()
        _ = try decode(MeetingPolicy.self, values)
        var policy = try XCTUnwrap(values["meeting_policy"] as? [String: Any])
        policy["extensions"] = ["meeting:display": ["name": "研究", "visible": true]]
        let extended = try MeetingContracts.decode(MeetingPolicy.self, from: JSONSerialization.data(withJSONObject: policy))
        XCTAssertNotNil(extended.extensions["meeting:display"])
        _ = try decode(MeetingPage.self, values)
        _ = try decode(MeetingPeople.self, values)
        _ = try decode(MeetingPersonRequest.self, values)
        _ = try decode(MeetingPersonResult.self, values)
        _ = try decode(MeetingCreate.self, values)
        _ = try decode(MeetingRead.self, values)
        _ = try decode(MeetingChunk.self, values)
        _ = try decode(MeetingChunkRead.self, values)
        _ = try decode(MeetingChunkResult.self, values)
        _ = try decode(MeetingUploadResult.self, values)
        _ = try decode(MeetingTranscribe.self, values)
        _ = try decode(MeetingSpeakerConfirm.self, values)
        _ = try decode(MeetingActivityConfirm.self, values)
        let result = try decode(MeetingResult.self, values)
        XCTAssertFalse(result.meeting.segments.isEmpty)
        XCTAssertEqual(result.meeting.activities.first?.status, "proposed")
    }
    func testMeetingAuthorityVersionsAndUnsafeQuantitiesFailClosed() throws {
        let values = try fixtures()
        let original = try XCTUnwrap(values["meeting_create"] as? [String: Any])
        for patch: [String: Any] in [
            ["schema_version": "2.0.0"], ["owner": "admin"], ["size_bytes": true],
            ["size_bytes": 9_007_199_254_740_992], ["extensions": ["unscoped": true]]
        ] {
            let value = original.merging(patch) { _, next in next }
            let raw = try JSONSerialization.data(withJSONObject: value)
            XCTAssertThrowsError(try MeetingContracts.decode(MeetingCreate.self, from: raw))
        }
        let duplicate = Data("{\"schema_version\":\"1.0.0\",\"schema_version\":\"2.0.0\"}".utf8)
        XCTAssertThrowsError(try MeetingContracts.decode(MeetingCreate.self, from: duplicate))
    }
}
