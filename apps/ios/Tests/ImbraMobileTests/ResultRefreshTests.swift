import Foundation
import ImbraClientContracts
import XCTest
@testable import ImbraMobile

private actor ResultGateway: MobileGateway {
    enum Phase { case previous, running, completed, otherCommand, wrongRun, offline, failed, legacy }
    private var phase = Phase.previous
    private var commandID = ""
    private(set) var submissions = 0

    func publish(_ phase: Phase) { self.phase = phase }

    func loadWorkbench() async throws -> WorkbenchSnapshot {
        if phase == .offline { throw URLError(.notConnectedToInternet) }
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "workbench", withExtension: "json", subdirectory: "Fixtures")
        )
        var snapshot = try CanonicalJSON.decode(WorkbenchSnapshot.self, from: Data(contentsOf: url))
        snapshot.session.expiresAt = "2099-01-01T00:00:00Z"
        let output = #"{"artifact_id":"answer","schema_id":"text","schema_version":"1.0.0","content_sha256":"synthetic","media_type":"text/plain","revision":1}"#
        snapshot.result?.output = try CanonicalJSON.decode(ArtifactRef.self, from: Data(output.utf8))
        if phase == .previous { return snapshot }
        snapshot.problem.problemID = "problem-next"
        snapshot.problem.objective = "Compare totals"
        snapshot.result?.problemID = snapshot.problem.problemID
        snapshot.result?.runID = phase == .wrongRun ? "run-other" : "run-next"
        if phase == .legacy { return snapshot }
        let state = phase == .failed ? "failed" : phase == .running ? "running" : "completed"
        snapshot.session.extensions["imbra.app:submission"] = .object([
            "command_id": .string(phase == .otherCommand ? "command-other" : commandID),
            "run_id": .string("run-next"), "state": .string(state),
        ])
        snapshot.execution = .init(runID: "run-next", status: state)
        if phase == .failed { snapshot.result = nil }
        return snapshot
    }

    func loadArtifactText(artifactID: String) async throws -> String? {
        phase == .previous ? "Earlier answer" : "Updated answer"
    }

    func submit(_ command: CommandEnvelope) async throws -> CommandReceipt {
        submissions += 1
        commandID = command.commandID
        return CommandReceipt(commandID: commandID, idempotencyKey: command.idempotencyKey,
                              state: "accepted", revision: 2)
    }

    func decide(_ decision: ApprovalDecision) async throws -> ApprovalReceipt {
        throw MobileGatewayError.invalidResponse
    }

    func proposeObservations(_ observations: [OfflineObservation], session: ClientSession) async throws -> [ObservationUploadReceipt] {
        throw MobileGatewayError.invalidResponse
    }
}

final class ResultRefreshTests: XCTestCase {
    @MainActor
    private func submit(to gateway: ResultGateway) async -> MobileAppModel {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = MobileAppModel(gateway: gateway, observationStore: OfflineObservationStore(fileURL: url))
        await model.load()
        XCTAssertEqual(model.answer, "Earlier answer")
        model.problemDraft.objective = "Compare totals"
        await model.submitProblem()
        XCTAssertNil(model.answer)
        XCTAssertNil(model.result)
        XCTAssertEqual(model.resultNotice, .waiting)
        return model
    }

    @MainActor
    func testDelayedSnapshotAndRunningPlaceholderDoNotRestoreAnEarlierAnswer() async {
        let gateway = ResultGateway()
        let model = await submit(to: gateway)
        await model.load()
        XCTAssertNil(model.result)
        XCTAssertEqual(model.problemDraft.objective, "Compare totals")
        model.problemDraft.objective = "Next draft"
        await gateway.publish(.running)
        await model.load()
        XCTAssertNil(model.answer)
        XCTAssertNil(model.result)
        XCTAssertEqual(model.resultNotice, .waiting)
        await gateway.publish(.completed)
        await model.followResult()
        XCTAssertEqual(model.answer, "Updated answer")
        XCTAssertEqual(model.result?.runID, "run-next")
        XCTAssertEqual(model.problemDraft.objective, "Next draft")
        XCTAssertNil(model.resultNotice)
    }

    @MainActor
    func testRefreshRejectsUnrelatedRunsAndRecoversWithoutResubmission() async {
        let gateway = ResultGateway()
        let model = await submit(to: gateway)
        for phase in [ResultGateway.Phase.otherCommand, .wrongRun, .offline, .failed] {
            await gateway.publish(phase)
            await model.followResult()
            XCTAssertNil(model.result)
            XCTAssertNil(model.answer)
            guard case .unavailable = model.resultNotice else { return XCTFail("Expected a retry message") }
        }
        await gateway.publish(.completed)
        await model.followResult()
        XCTAssertEqual(model.answer, "Updated answer")
        let count = await gateway.submissions
        XCTAssertEqual(count, 1)
    }

    @MainActor
    func testAChangedMatchingProblemWorksWithoutOptionalGatewayMetadata() async {
        let gateway = ResultGateway()
        let model = await submit(to: gateway)
        await gateway.publish(.legacy)
        await model.followResult()
        XCTAssertEqual(model.answer, "Updated answer")
    }
}
