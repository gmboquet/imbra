import ImbraClientContracts
import XCTest
@testable import ImbraMobile

/// Decode one synthetic workbench response using the same wire format as GET /v1/workbench.
/// The session, problem, result and approvals share a single snapshot.
final class WorkbenchSnapshotTests: XCTestCase {
    private func fixture() throws -> Data {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "workbench", withExtension: "json", subdirectory: "Fixtures")
        )
        return try Data(contentsOf: url)
    }

    func testDecodesSyntheticWorkbenchSnapshot() throws {
        let snapshot = try CanonicalJSON.decode(WorkbenchSnapshot.self, from: fixture())

        XCTAssertEqual(snapshot.session.principalID, "user:example")
        XCTAssertEqual(snapshot.problem.problemID, "problem-example")
        XCTAssertEqual(snapshot.problem.budget.wallSeconds, 120)
        XCTAssertEqual(snapshot.result?.problemID, snapshot.problem.problemID)
        XCTAssertTrue(snapshot.approvals.isEmpty)
    }

    func testUnknownRequiredProtocolRefusesTheSnapshot() throws {
        var document = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture()) as? [String: Any])
        var session = try XCTUnwrap(document["session"] as? [String: Any])
        session["extensions"] = ["imbra.app:protocol_required": "99.0.0"]
        document["session"] = session
        let data = try JSONSerialization.data(withJSONObject: document)
        XCTAssertThrowsError(try CanonicalJSON.decode(WorkbenchSnapshot.self, from: data))
    }

    func testDecodesAnApprovalReceiptUsingTheDecisionIdentifier() throws {
        let data = Data(#"{"approval_id":"a","decision_id":"d","state":"denied","revision":1}"#.utf8)
        let receipt = try CanonicalJSON.decode(ApprovalReceipt.self, from: data)
        XCTAssertEqual(receipt.decisionID, "d")
        XCTAssertEqual(receipt.state, .denied)
    }

    /// The daemon carries `program`, `execution`, `knowledge`, `artifacts` and an event page that this
    /// client never reads. Growing another must not break the phone.
    func testIgnoresFieldsTheMobileClientDoesNotUse() throws {
        var object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixture()) as? [String: Any]
        )
        object["something_added_next_release"] = ["nested": [1, 2, 3]]
        let grown = try JSONSerialization.data(withJSONObject: object)

        XCTAssertNoThrow(try CanonicalJSON.decode(WorkbenchSnapshot.self, from: grown))
    }

    /// A daemon with nothing waiting omits `approvals` rather than sending `[]`, and an empty inbox is
    /// not a failure to report one.
    func testAbsentApprovalsDecodeAsEmptyRatherThanFailing() throws {
        var object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixture()) as? [String: Any]
        )
        object.removeValue(forKey: "approvals")
        object.removeValue(forKey: "result")
        let sparse = try JSONSerialization.data(withJSONObject: object)

        let snapshot = try CanonicalJSON.decode(WorkbenchSnapshot.self, from: sparse)
        XCTAssertTrue(snapshot.approvals.isEmpty)
        XCTAssertNil(snapshot.result)
    }
}

/// Only the simulator loopback connection may run without TLS.
final class GatewayAddressTests: XCTestCase {
    private func url(_ string: String) throws -> URL {
        try XCTUnwrap(URL(string: string))
    }

    func testPermitsHTTPSAnywhere() throws {
        XCTAssertNil(GatewayAddress.refusal(for: try url("https://gateway.example.com/")))
    }

    func testPermitsPlaintextOnlyOnLoopback() throws {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            XCTAssertNil(GatewayAddress.refusal(for: try url("http://\(host):8732")))
        }
        for host in ["192.168.1.10", "10.0.0.4", "172.16.3.9", "169.254.1.1", "mac-studio.local"] {
            XCTAssertNotNil(GatewayAddress.refusal(for: try url("http://\(host):8732")))
            XCTAssertNil(GatewayAddress.refusal(for: try url("https://\(host):8732")))
        }
    }

    func testOriginSeparatesPortsAndForbidsEmbeddedCredentials() throws {
        let origin = GatewayAddress.origin(try url("https://IMBRA.example/"))
        XCTAssertEqual(origin, "https://imbra.example:443")
        XCTAssertEqual(origin, GatewayAddress.origin(try url("https://imbra.example:443")))
        XCTAssertNotEqual(origin, GatewayAddress.origin(try url("https://imbra.example:8443")))
        for address in ["https://user@host", "https://host/path", "https://host?password=x",
                        "https://host#fragment", "https://host:0", "https://host:65536"] {
            XCTAssertNil(GatewayAddress.origin(try url(address)))
        }
    }

    func testRejectsPairingBeforeSendingCredentials() async throws {
        for (address, code) in [("http://localhost", "123456"), ("http://10.0.0.4", "123456"),
                                ("https://imbra.invalid", "12345a")] {
            do {
                _ = try await Pairing.redeem(code: code, label: "Example", at: url(address))
                XCTFail("Invalid pairing input accepted")
            } catch Pairing.Failure.refused { }
        }
    }

    func testRefusesPlaintextToAPublicHost() throws {
        let refusal = GatewayAddress.refusal(for: try url("http://gateway.example.com/"))
        XCTAssertNotNil(refusal)
        // The reason is the point: a person who sees only "invalid" retypes the same address.
        XCTAssertTrue(refusal?.contains("clear") == true, "should say why, got: \(refusal ?? "nil")")
    }

    func testRefusesSchemesItCannotSpeak() throws {
        XCTAssertNotNil(GatewayAddress.refusal(for: try url("ftp://192.168.1.10/")))
    }
}

/// Where a paired device's token is kept.
///
/// A bearer credential for a daemon that reads files and runs tools. `UserDefaults` would have been
/// three lines and is world-readable to anything that can reach the app container, survives in
/// unencrypted backups, and turns up in plists people paste into bug reports.
final class DeviceTokenTests: XCTestCase {
    private let host = "test.imbra.invalid"

    override func tearDown() {
        DeviceToken.forget(for: host)
        super.tearDown()
    }

    func testATokenSurvivesBeingSavedAndRead() throws {
        try DeviceToken.save("token-one", for: host)

        XCTAssertEqual(DeviceToken.load(for: host), "token-one")
    }

    func testPairingAgainReplacesTheTokenRatherThanKeepingBoth() throws {
        try DeviceToken.save("token-one", for: host)
        try DeviceToken.save("token-two", for: host)

        // Delete-then-add, because an update against a missing item fails and that is the branch
        // nobody tests.
        XCTAssertEqual(DeviceToken.load(for: host), "token-two")
    }

    func testTokensAreKeptPerDaemon() throws {
        try DeviceToken.save("laptop-token", for: host)
        try DeviceToken.save("desktop-token", for: "other.imbra.invalid")
        defer { DeviceToken.forget(for: "other.imbra.invalid") }

        // A phone paired to two machines holds both, rather than one silently overwriting the other.
        XCTAssertEqual(DeviceToken.load(for: host), "laptop-token")
        XCTAssertEqual(DeviceToken.load(for: "other.imbra.invalid"), "desktop-token")
    }

    func testAnUnpairedDaemonHasNoToken() {
        XCTAssertNil(DeviceToken.load(for: "never.paired.invalid"))
    }

    func testForgettingRemovesIt() throws {
        try DeviceToken.save("token", for: host)
        DeviceToken.forget(for: host)

        XCTAssertNil(DeviceToken.load(for: host))
    }
}

/// Pairing is only demanded where it protects something.
final class LoopbackTests: XCTestCase {
    func testLoopbackNeedsNoPairing() {
        // The daemon asks for no credential from a caller on its own machine, so requiring one here
        // would block the one case that needs no protection — including the simulator.
        XCTAssertTrue(GatewayAddress.isLoopbackHost("127.0.0.1"))
        XCTAssertTrue(GatewayAddress.isLoopbackHost("localhost"))
    }

    func testAnythingReachedOverANetworkDoes() {
        XCTAssertFalse(GatewayAddress.isLoopbackHost("192.168.1.10"))
        XCTAssertFalse(GatewayAddress.isLoopbackHost("mac-studio.local"))
    }
}
