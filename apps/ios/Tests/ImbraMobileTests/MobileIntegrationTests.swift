import Foundation
import Security
import XCTest
@testable import ImbraMobile

/// The test runner creates a fresh loopback certificate for this run. Never change system trust.
private final class LoopbackCertificate: NSObject, URLSessionDelegate {
    let certificate: Data
    init(_ certificate: Data) { self.certificate = certificate }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        guard space.host == "127.0.0.1", space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first, SecCertificateCopyData(leaf) as Data == certificate,
              SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

final class MobileIntegrationTests: XCTestCase {
    func testLocalSimulatorNeedsNoDeviceCredential() async throws {
        guard let endpoint = ProcessInfo.processInfo.environment["IMBRA_MOBILE_TEST_HTTP"] else {
            throw XCTSkip("Requires the local mobile integration test runner.")
        }
        let url = try XCTUnwrap(URL(string: endpoint))
        guard url.host == "127.0.0.1", url.scheme == "http" else {
            return XCTFail("Use a loopback gateway for local access.")
        }
        let gateway = URLSessionMobileGateway(baseURL: url) {
            XCTFail("HTTP loopback must never fetch a device credential.")
            return nil
        }
        let workbench = try await gateway.loadWorkbench()
        XCTAssertEqual(workbench.session.writableProjectScope, "workspace:field")
        XCTAssertEqual(workbench.session.observationScope, workbench.session.writableProjectScope)
    }

    /// Run through gateway/tests/mobile.test.mjs, which owns the temporary gateway and device grant.
    @MainActor
    func testPairAndSynchronizeAfterReconnect() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let endpoint = env["IMBRA_MOBILE_TEST_URL"] else {
            throw XCTSkip("Requires the local mobile integration test runner.")
        }
        let url = try XCTUnwrap(URL(string: endpoint))
        guard url.host == "127.0.0.1", url.scheme == "https", GatewayAddress.refusal(for: url) == nil else {
            return XCTFail("The mobile test is restricted to HTTPS loopback.")
        }
        let certificate = try Data(contentsOf: URL(fileURLWithPath: XCTUnwrap(env["IMBRA_MOBILE_TEST_DER"])))
        let network = URLSession(configuration: .ephemeral, delegate: LoopbackCertificate(certificate), delegateQueue: nil)
        defer { network.invalidateAndCancel() }
        let paired = try await Pairing.exchange(
            code: XCTUnwrap(env["IMBRA_MOBILE_TEST_CODE"]), label: "Test field device", at: url, session: network
        )
        let gateway = URLSessionMobileGateway(baseURL: url, session: network) { paired.token }
        let workbench = try await gateway.loadWorkbench()
        let scope = try XCTUnwrap(workbench.session.observationScope)
        XCTAssertNil(workbench.session.writableProjectScope)
        XCTAssertFalse(workbench.problem.problemID.isEmpty)

        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let disconnected = URLSessionMobileGateway(baseURL: url, session: network) {
            throw URLError(.notConnectedToInternet)
        }
        let offline = MobileAppModel(gateway: disconnected, observationStore: OfflineObservationStore(fileURL: file))
        await offline.load()
        XCTAssertTrue(offline.isOffline)
        for consent in [ObservationConsent.privateDraft, .reviewedSharing, .projectOnly] {
            let saved = await offline.capture(OfflineObservation(
                capturedAt: "2025-01-01T12:34:56Z", quantity: "synthetic depth", value: 4.25, unit: "m",
                notes: consent.rawValue, latitude: nil, longitude: nil, consent: consent
            ))
            XCTAssertTrue(saved)
        }
        await offline.synchronizeObservations()
        XCTAssertEqual(offline.proposalCount, 1)

        let app = MobileAppModel(gateway: gateway, observationStore: OfflineObservationStore(fileURL: file))
        await app.load()
        XCTAssertEqual(app.proposalScope, scope)
        XCTAssertEqual(app.proposalCount, 1)
        await app.synchronizeObservations()
        XCTAssertEqual(app.proposalCount, 0, app.status)
        let queue = try await OfflineObservationStore(fileURL: file).load()
        XCTAssertEqual(queue.map(\.syncState), [.pending, .pending, .accepted])
        var sent = try XCTUnwrap(queue.last)
        XCTAssertEqual(sent.expectedRevision, 1)
        XCTAssertEqual(sent.extensions["imbra.field:project_scope"], .string(scope))
        sent.syncState = .pending
        sent.expectedRevision = nil
        let replay = try await gateway.proposeObservations([sent], session: workbench.session)
        XCTAssertEqual(replay.map(\.state), [.accepted])
        sent.value = 5
        let conflict = try await gateway.proposeObservations([sent], session: workbench.session)
        XCTAssertEqual(conflict.map(\.state), [.conflicted])
        var different = workbench.session
        different.extensions["imbra.app:observation_scope"] = .string("workspace:other")
        do {
            _ = try await gateway.proposeObservations([sent], session: different)
            XCTFail("The queue sent an observation to a different project.")
        } catch MobileGatewayError.invalidResponse { }
    }
}
