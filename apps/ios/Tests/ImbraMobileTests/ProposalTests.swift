import Foundation
import ImbraClientContracts
import XCTest
@testable import ImbraMobile

private actor ProposalGateway: MobileGateway {
    let writable: Bool
    let duplicateReceipt: Bool
    let revision: Int
    let expired: Bool
    let emptyProject: Bool
    private(set) var proposals: [OfflineObservation] = []

    init(
        writable: Bool = true,
        duplicateReceipt: Bool = false,
        revision: Int = 2,
        expired: Bool = false,
        emptyProject: Bool = false
    ) {
        self.writable = writable
        self.duplicateReceipt = duplicateReceipt
        self.expired = expired
        self.revision = revision
        self.emptyProject = emptyProject
    }

    func loadWorkbench() async throws -> WorkbenchSnapshot {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "workbench", withExtension: "json", subdirectory: "Fixtures")
        )
        var snapshot = try CanonicalJSON.decode(WorkbenchSnapshot.self, from: Data(contentsOf: url))
        snapshot.session.expiresAt = expired ? "2001-01-01T00:00:00Z" : "2099-01-01T00:00:00.000Z"
        if emptyProject {
            snapshot.problem.problemID = "problem-none"
            snapshot.problem.objective = "No objective has been submitted."
            snapshot.problem.budget.wallSeconds = 0
            snapshot.result = nil
        }
        if !writable {
            snapshot.session.authority.allowedEffects = [.read]
        }
        return snapshot
    }

    func loadArtifactText(artifactID: String) async throws -> String? { nil }
    func submit(_ command: CommandEnvelope) async throws -> CommandReceipt {
        throw MobileGatewayError.invalidResponse
    }
    func decide(_ decision: ApprovalDecision) async throws -> ApprovalReceipt {
        throw MobileGatewayError.invalidResponse
    }
    func proposeObservations(
        _ observations: [OfflineObservation],
        session: ClientSession
    ) async throws -> [ObservationUploadReceipt] {
        proposals.append(contentsOf: observations)
        let receipts = observations.map {
            ObservationUploadReceipt(observationID: $0.id, state: .accepted, revision: revision, reason: nil)
        }
        return duplicateReceipt ? receipts + receipts : receipts
    }
}

final class ProposalTests: XCTestCase {
    private let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    override func tearDown() {
        try? FileManager.default.removeItem(at: url)
        super.tearDown()
    }

    private func observation(_ consent: ObservationConsent) -> OfflineObservation {
        OfflineObservation(
            capturedAt: "2026-07-17T08:30:00Z",
            quantity: "temperature",
            value: 20,
            unit: "degC",
            notes: "Field reading",
            latitude: nil,
            longitude: nil,
            consent: consent
        )
    }

    @MainActor
    func testOnlyPendingProjectObservationsAreSentAndAcceptedOnce() async throws {
        let gateway = ProposalGateway()
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        let allowed = observation(.projectOnly)
        await model.capture(observation(.privateDraft))
        await model.capture(observation(.reviewedSharing))
        await model.capture(allowed)
        XCTAssertEqual(model.proposalCount, 1)
        await model.synchronizeObservations()
        await model.synchronizeObservations()
        let sent = await gateway.proposals
        let saved = try await store.load()
        XCTAssertEqual(sent, [allowed])
        XCTAssertEqual(saved.map(\.syncState), [.pending, .pending, .accepted])
        XCTAssertEqual(model.proposalCount, 0)
    }

    @MainActor
    func testReadOnlySessionCannotSendAnyObservation() async throws {
        let gateway = ProposalGateway(writable: false)
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        await model.capture(observation(.projectOnly))
        XCTAssertNil(model.proposalScope)
        await model.synchronizeObservations()
        let sent = await gateway.proposals
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(model.proposalCount, 1)
    }

    @MainActor
    func testDuplicateReceiptsLeaveTheWholeBatchPending() async throws {
        let gateway = ProposalGateway(duplicateReceipt: true)
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        let pending = observation(.projectOnly)
        await model.capture(pending)
        await model.synchronizeObservations()
        let saved = try await store.load()
        XCTAssertEqual(saved, [pending])
        XCTAssertEqual(model.observations, [pending])
    }

    @MainActor
    func testUnreadableStoreCannotBeOverwrittenByNewCapture() async throws {
        let original = Data("invalid".utf8)
        try original.write(to: url)
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: ProposalGateway(), observationStore: store)
        await model.load()
        let saved = await model.capture(observation(.projectOnly))
        XCTAssertFalse(saved)
        XCTAssertEqual(try Data(contentsOf: url), original)
    }

    @MainActor
    func testExpiredSessionRetainsObservationsWithoutSending() async throws {
        let gateway = ProposalGateway(expired: true)
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        await model.capture(observation(.projectOnly))
        await model.synchronizeObservations()
        let sent = await gateway.proposals
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(model.proposalCount, 1)
    }

    @MainActor
    func testNegativeReceiptRevisionLeavesObservationPending() async throws {
        let gateway = ProposalGateway(revision: -1)
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        let pending = observation(.projectOnly)
        await model.capture(pending)
        await model.synchronizeObservations()
        let saved = try await store.load()
        XCTAssertEqual(saved, [pending])
    }

    @MainActor
    func testDuplicateIdentityCannotChangePrivateObservationStatus() async throws {
        let gateway = ProposalGateway()
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        let draft = observation(.privateDraft)
        var project = observation(.projectOnly)
        project.observationID = draft.id
        await model.capture(draft)
        let savedDuplicate = await model.capture(project)
        XCTAssertFalse(savedDuplicate)
        await model.synchronizeObservations()
        let saved = try await store.load()
        XCTAssertEqual(saved, [draft])
    }

    @MainActor
    func testEmptyProjectStartsWithAnEmptyDraft() async throws {
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: ProposalGateway(emptyProject: true), observationStore: store)
        await model.load()
        XCTAssertEqual(model.problem?.problemID, "problem-none")
        XCTAssertEqual(model.problemDraft.objective, "")
        XCTAssertEqual(model.problemDraft.wallSeconds, 300)
    }

    @MainActor
    func testRefreshPreservesUnsubmittedEdits() async throws {
        let store = OfflineObservationStore(fileURL: url)
        let model = MobileAppModel(gateway: ProposalGateway(), observationStore: store)
        await model.load()
        XCTAssertEqual(model.problemDraft.objective, model.problem?.objective)
        XCTAssertEqual(model.problemDraft.wallSeconds, 120)
        model.problemDraft.objective = "Review river levels"
        model.problemDraft.wallSeconds = 150
        let draft = model.problemDraft
        await model.load()
        XCTAssertEqual(model.problemDraft, draft)
    }

    @MainActor
    func testAmbiguousStoredObservationsRemainUntouched() async throws {
        let store = OfflineObservationStore(fileURL: url)
        let original = observation(.projectOnly)
        try await store.save([original, original])
        let bytes = try Data(contentsOf: url)
        let gateway = ProposalGateway()
        let model = MobileAppModel(gateway: gateway, observationStore: store)
        await model.load()
        await model.synchronizeObservations()
        XCTAssertFalse(model.storeReady)
        let sent = await gateway.proposals
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(try Data(contentsOf: url), bytes)
    }

    func testDeadlinesFailClosedAtExpiryAndOnInvalidInput() {
        let now = Date(timeIntervalSince1970: 0)
        XCTAssertFalse(isUnexpired("not-a-date", now: now))
        XCTAssertFalse(isUnexpired("1970-01-01T00:00:00Z", now: now))
        XCTAssertTrue(isUnexpired("1970-01-01T00:00:00.100Z", now: now))
        XCTAssertTrue(isUnexpired("1970-01-01T01:00:01+01:00", now: now))
    }
}
