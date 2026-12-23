import Foundation
import XCTest
@testable import ImbraClientContracts

/// The bi-temporal fields the daemon has always sent and no contract described.
///
/// The failure guarded here is not a crash. A client that cannot see valid time falls back to the
/// recorded date, draws an imported 2019 transcript at the moment it was imported, and looks
/// entirely correct while being years wrong.
final class ClaimTimeTests: XCTestCase {
    private let stated: [String: Any] = [
        "valid_from": "2024-03-03", "valid_to": "2024-03-03", "valid_basis": "stated",
        "valid_evidence": "Field notes taken 3 March 2024", "valid_ambiguous": false,
        "valid_confidence": 0.92, "valid_because": "The passage states the date.",
    ]

    private func decode(_ patch: [String: Any] = [:]) throws -> ClaimTime {
        var value = stated
        for (k, v) in patch { value[k] = v }
        return try ClaimTimeContracts.decode(from: JSONSerialization.data(withJSONObject: value))
    }

    func testAClaimsOwnTimeIsReadable() throws {
        let time = try decode()
        XCTAssertEqual(time.validFrom, "2024-03-03")
        XCTAssertEqual(time.validBasis, .stated)
        XCTAssertEqual(time.validConfidence, 0.92)
        XCTAssertFalse(time.validAmbiguous)
    }

    func testUndatedIsAnAnswerAndAnOpenEndIsNotToday() throws {
        // `none` is what an undated passage honestly reports; refusing it would push every such
        // claim onto its recorded date, which is the conflation this contract exists to prevent.
        let undated = try decode(["valid_from": NSNull(), "valid_to": NSNull(), "valid_basis": "none",
                                  "valid_evidence": NSNull(), "valid_confidence": NSNull(), "valid_because": NSNull()])
        XCTAssertEqual(undated.validBasis, ClaimTime.Basis.none)
        XCTAssertNil(undated.validFrom)

        // Nothing bounds it on that side. A renderer reading nil as "now" invents a fact.
        XCTAssertNil(try decode(["valid_to": NSNull()]).validTo)
    }

    func testBackwardsIntervalAndOutOfRangeValuesFailClosed() throws {
        // A bar of negative width draws as nothing, and the claim leaves the timeline in silence.
        XCTAssertThrowsError(try decode(["valid_from": "2024-05-01", "valid_to": "2024-03-03"]))
        XCTAssertThrowsError(try decode(["valid_confidence": 1.4]))
        XCTAssertThrowsError(try decode(["valid_confidence": -0.1]))
        XCTAssertThrowsError(try decode(["valid_basis": "guessed"]))
        XCTAssertThrowsError(try decode(["invented_field": true]))
    }

    /// The Swift resource and the TypeScript constant must be the same schema, or the two clients
    /// disagree about what is valid and only one of them is ever tested against a real daemon.
    func testSchemaResourceMatchesTheTypeScriptCopy() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let ts = try String(contentsOf: root.appendingPathComponent("apps/client-contracts/typescript/src/claim-time-schema.ts"), encoding: .utf8)
        let body = try XCTUnwrap(ts.range(of: "{").map { String(ts[$0.lowerBound...]) })
        let trimmed = String(body[..<(try XCTUnwrap(body.range(of: "} as const;")).upperBound)]).replacingOccurrences(of: "} as const;", with: "}")
        let fromTypeScript = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(trimmed.utf8)) as? NSDictionary)

        let url = try XCTUnwrap(Bundle.module.url(forResource: "claim-time.schema", withExtension: "json"))
        let fromSwift = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? NSDictionary)
        XCTAssertEqual(fromTypeScript, fromSwift, "the two copies of the claim time schema have drifted")
    }
}
