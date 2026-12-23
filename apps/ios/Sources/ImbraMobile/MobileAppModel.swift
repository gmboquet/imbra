import Foundation
import ImbraClientContracts
import SwiftUI

@MainActor
public final class MobileAppModel: ObservableObject {
    @Published public private(set) var session: ClientSession?
    @Published public private(set) var problem: Problem?
    @Published public var problemDraft = ProblemDraft()
    @Published public private(set) var result: Result?
    enum ResultNotice: Equatable {
        case waiting
        case unavailable(String)
    }
    @Published private(set) var resultNotice: ResultNotice?

    private struct Submission {
        let commandID: String
        let previousProblemID: String
        let objective: String
        var runID: String?
    }
    private var submitted: Submission?
    /// The answer itself, fetched from the artifact the result points at.
    ///
    /// Separate from `result` because it lives behind a second request: a `Result` carries a reference,
    /// not the content. Without this the Result tab could report "satisfied" and never say what was
    /// satisfied, which is what it did.
    @Published public private(set) var answer: String?
    /// Set when the artifact could not be read, so the screen can say so instead of showing nothing.
    @Published public private(set) var answerProblem: String?
    @Published public private(set) var approvals: [ApprovalRequest] = []
    @Published public private(set) var observations: [OfflineObservation] = []
    @Published public private(set) var isWorking = false
    @Published public private(set) var isOffline = false
    @Published public private(set) var storeReady = false

    public var proposalScope: String? {
        session?.observationScope
    }

    public var proposalCount: Int {
        guard let scope = proposalScope else { return observations.filter(\.eligibleForProposal).count }
        return observations.filter { $0.canPropose(to: scope) }.count
    }
    @Published public private(set) var status = "Not connected"

    private let gateway: any MobileGateway
    private let observationStore: OfflineObservationStore
    // Refresh may finish while the user is typing, even on the first connection.
    private var draftBaseline = ProblemDraft()

    public init(
        gateway: any MobileGateway,
        observationStore: OfflineObservationStore
    ) {
        self.gateway = gateway
        self.observationStore = observationStore
    }

    public func load() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            observations = try await observationStore.load()
            storeReady = true
        } catch {
            storeReady = false
            status = "Cannot open protected observations. Unlock the device and retry."
            return
        }
        await readWorkbench()
    }

    /// Run only while Result is visible. Stop automatically after a short wait, on failure,
    /// or at a terminal result. An explicit refresh starts another check without resubmitting.
    func followResult() async {
        for attempt in 0...15 {
            if attempt > 0 {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
            }
            while isWorking {
                do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            }
            guard !Task.isCancelled else { return }
            if attempt > 0 && resultNotice != .waiting { return }
            if !storeReady {
                await load()
            } else {
                isWorking = true
                await readWorkbench()
                isWorking = false
            }
            guard resultNotice == .waiting else { return }
        }
    }

    private func clearResult(_ notice: ResultNotice?) {
        result = nil
        answer = nil
        answerProblem = nil
        resultNotice = notice
    }

    /// A workbench is shared. It may still show the previous request, or already show
    /// someone else's. A matching command and run take precedence over objective text.
    private func acceptSnapshot(_ snapshot: WorkbenchSnapshot) -> Bool {
        let info: [String: JSONValue]
        if case let .object(submission) = snapshot.session.extensions["imbra.app:submission"] {
            info = submission
        } else {
            info = [:]
        }
        let runID = snapshot.execution?.runID ?? snapshot.result?.runID
        let failed = info["state"] == .string("failed") || snapshot.execution?.status == "error"
        let running = info["state"] == .string("running") ||
            ["pending", "running"].contains(snapshot.execution?.status ?? "")
        let problemID = snapshot.problem.problemID

        if let request = submitted {
            let sameCommand = info["command_id"] == .string(request.commandID)
            if sameCommand && failed && info["run_id"] == .null {
                clearResult(.unavailable("The gateway could not start this problem. Check the draft before retrying."))
                return false
            }
            if problemID == request.previousProblemID {
                clearResult(.waiting)
                return false
            }
            // Gateways without command metadata must at least provide a new problem
            // for the submitted objective. Never accept a different known command.
            let sameObjective = snapshot.problem.objective.trimmingCharacters(in: .whitespacesAndNewlines)
                == request.objective.trimmingCharacters(in: .whitespacesAndNewlines)
            if (info["command_id"] != nil ? !sameCommand : !sameObjective) ||
                (request.runID != nil && request.runID != runID) {
                clearResult(.unavailable("The gateway is showing another request. Refresh to check your submission."))
                return false
            }
            submitted?.runID = runID
        }

        if problemID == "problem-none" {
            clearResult(nil)
        } else if running && !failed {
            clearResult(.waiting)
        } else if let current = snapshot.result {
            guard current.problemID == problemID,
                  current.runID == nil || current.runID == runID,
                  info["run_id"] == nil || info["run_id"] == .null || runID.map({ .string($0) }) == info["run_id"]
            else {
                clearResult(.unavailable("This result belongs to another run. Refresh to check again."))
                return false
            }
            result = current
            resultNotice = nil
            submitted = nil
        } else if failed || info["state"] == .string("completed") {
            clearResult(.unavailable("The run ended without a result. Refresh to check again."))
        } else {
            clearResult(submitted == nil ? nil : .waiting)
        }
        return true
    }

    private func readWorkbench() async {
        do {
            // One document, so the session, problem, result and approvals on screen are all the same
            // moment of the daemon's state rather than three or four different ones.
            let snapshot = try await gateway.loadWorkbench()
            try Task.checkCancellation()
            guard isUnexpired(snapshot.session.expiresAt) else {
                isOffline = true
                session = nil
                approvals = []
                status = "Session expired. Refresh the workbench to reconnect."
                clearResult(.unavailable(status))
                return
            }
            guard let seconds = Int(exactly: snapshot.problem.budget.wallSeconds.rounded(.down)),
                  seconds >= 0 else { throw MobileGatewayError.invalidResponse }
            self.session = snapshot.session
            self.approvals = snapshot.approvals
            isOffline = false
            status = "Connected"
            guard acceptSnapshot(snapshot) else { return }
            self.problem = snapshot.problem
            let fetchedDraft = ProblemDraft(
                objective: snapshot.problem.problemID == "problem-none" ? "" : snapshot.problem.objective,
                confidenceTarget: number(
                    snapshot.problem.acceptance["confidence_target"]
                        ?? snapshot.problem.acceptance["credible_mass"]
                ) ?? 0.9,
                requiresEvidence: boolean(snapshot.problem.acceptance["requires_evidence"]) ?? true,
                wallSeconds: (30...86_400).contains(seconds) ? seconds : 300
            )
            if problemDraft == draftBaseline { problemDraft = fetchedDraft }
            draftBaseline = fetchedDraft
            await loadAnswer(for: result)
        } catch {
            guard !Task.isCancelled else { return }
            isOffline = true
            session = nil
            approvals = []
            if case MobileGatewayError.rejected(401, _) = error {
                status = "Pairing expired. Forget this gateway and pair again."
            } else if case MobileGatewayError.unsupportedProtocol = error {
                status = "The gateway requires a different version of Imbra."
            } else {
                status = "Offline. Captured observations stay on this device."
            }
            clearResult(.unavailable("Could not refresh the result. Reconnect and try again."))
        }
    }

    /// Fetch what the result actually says.
    ///
    /// Deliberately does not fail the whole load. The workbench is worth showing even when one artifact
    /// cannot be read, and treating a missing answer as "offline" would hide a session, a problem and an
    /// approval queue that all arrived perfectly well.
    private func loadAnswer(for result: Result?) async {
        answer = nil
        answerProblem = nil
        guard let output = result?.output else { return }
        do {
            let text = try await gateway.loadArtifactText(artifactID: output.artifactID)
            if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                answer = text
            } else {
                // Not an error: an image or a PDF is a perfectly good answer that this screen cannot
                // render, and saying which it is beats an empty box.
                answerProblem = "This answer is \(output.mediaType), which this screen cannot show yet."
            }
        } catch {
            if !Task.isCancelled { answerProblem = "The answer could not be fetched. Refresh to try again." }
        }
    }

    public func submitProblem() async {
        guard !isWorking, let session, let problem else { return }
        guard let scope = session.writableProjectScope else {
            status = "Refresh the workbench and check the project permissions before submitting."
            return
        }
        guard !problemDraft.objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              (0...1).contains(problemDraft.confidenceTarget),
              (30...86_400).contains(problemDraft.wallSeconds) else {
            status = "Check the objective, confidence (0–1) and time budget."
            return
        }
        isWorking = true
        defer { isWorking = false }
        let submittedDraft = problemDraft
        let commandID = "command-\(UUID().uuidString.lowercased())"
        let now = Self.timestamp(Date())
        let deadline = Self.timestamp(Date().addingTimeInterval(60))
        let command = CommandEnvelope(
            commandID: commandID,
            clientRequestID: "ios-\(UUID().uuidString.lowercased())",
            idempotencyKey: "problem.submit:\(commandID)",
            commandType: "problem.submit",
            targetID: problem.problemID,
            scope: scope,
            payload: [
                "objective": .string(problemDraft.objective),
                "acceptance": .object([
                    "confidence_target": .number(problemDraft.confidenceTarget),
                    "requires_evidence": .bool(problemDraft.requiresEvidence),
                ]),
                "wall_seconds": .integer(Int64(problemDraft.wallSeconds)),
            ],
            authority: session.authority,
            issuedAt: now,
            deadline: deadline,
            expectedRevision: nil,
            extensions: ["imbra.app:surface": .string("ios")]
        )
        do {
            let receipt = try await gateway.submit(command)
            guard receipt.commandID == commandID, receipt.state == "accepted", receipt.revision >= 0,
                  receipt.idempotencyKey == nil || receipt.idempotencyKey == command.idempotencyKey
            else { throw MobileGatewayError.invalidResponse }
            draftBaseline = submittedDraft
            submitted = Submission(commandID: commandID, previousProblemID: problem.problemID,
                                   objective: submittedDraft.objective)
            clearResult(.waiting)
            approvals = []
            status = "Submitted. Open Result to follow progress."
            isOffline = false
        } catch {
            isOffline = true
            status = "Submission unconfirmed. Refresh before retrying."
        }
    }

    public func decide(_ approval: ApprovalRequest, state: ApprovalState) async {
        guard !isWorking, let session, approvals.contains(approval) else { return }
        guard isUnexpired(session.expiresAt), isUnexpired(approval.expiresAt) else {
            status = "Session or approval expired. Refresh the workbench."
            return
        }
        isWorking = true
        defer { isWorking = false }
        let effective: Authority
        switch state {
        case .denied:
            effective = .none
        case .approved:
            effective = approval.requestedAuthority
        case .narrowed:
            effective = Authority(
                principals: approval.requestedAuthority.principals,
                readableScopes: approval.requestedAuthority.readableScopes,
                writableScopes: [],
                allowedEffects: approval.requestedAuthority.allowedEffects.filter { $0 == .pure || $0 == .read },
                approvals: [approval.approvalID]
            )
        }
        let decision = ApprovalDecision(
            decisionID: "decision-\(UUID().uuidString.lowercased())",
            approvalID: approval.approvalID,
            principalID: session.principalID,
            state: state,
            decidedAt: Self.timestamp(Date()),
            effectiveAuthority: effective,
            reason: state == .narrowed ? "Limited to read-only effects." : nil
        )
        do {
            let receipt = try await gateway.decide(decision)
            guard receipt.decisionID == decision.decisionID, receipt.approvalID == approval.approvalID,
                  receipt.state == state, receipt.revision >= 0
            else { throw MobileGatewayError.invalidResponse }
            approvals.removeAll { $0.approvalID == approval.approvalID }
            status = "Approval \(state.rawValue)"
        } catch {
            status = "Approval unconfirmed. Refresh before deciding again."
        }
    }

    @discardableResult
    public func capture(_ observation: OfflineObservation) async -> Bool {
        guard storeReady, !isWorking else { return false }
        guard !observation.id.isEmpty, !observations.contains(where: { $0.id == observation.id }) else {
            status = "This observation needs a unique identifier."
            return false
        }
        isWorking = true
        defer { isWorking = false }
        var item = observation
        if item.eligibleForProposal, let scope = proposalScope,
           session?.extensions["imbra.app:observation_scope"] != nil {
            guard item.canPropose(to: scope) else {
                status = "This observation belongs to a different project."
                return false
            }
            item.extensions["imbra.field:project_scope"] = .string(scope)
        }
        let updated = observations + [item]
        do {
            try await observationStore.save(updated)
            observations = updated
            status = "Observation protected on this device"
            return true
        } catch {
            status = "Observation could not be saved. Your draft is still available."
            return false
        }
    }

    public func synchronizeObservations() async {
        guard !isWorking, storeReady, let session, let scope = proposalScope else {
            status = "Connect with permission to propose observations."
            return
        }
        let pending = observations.filter { $0.canPropose(to: scope) }
        guard !pending.isEmpty else {
            status = "No project observations are waiting"
            return
        }
        isWorking = true
        defer { isWorking = false }
        do {
            // Bind offline records at confirmation before the network request can lose a receipt.
            if session.extensions["imbra.app:observation_scope"] != nil {
                var bound = observations
                for i in bound.indices where bound[i].canPropose(to: scope) {
                    bound[i].extensions["imbra.field:project_scope"] = .string(scope)
                }
                if bound != observations {
                    try await observationStore.save(bound)
                    observations = bound
                }
            }
            let receipts = try await gateway.proposeObservations(
                observations.filter { $0.canPropose(to: scope) }, session: session
            )
            let pendingIDs = Set(pending.map(\.observationID))
            var byID: [String: ObservationUploadReceipt] = [:]
            for receipt in receipts {
                guard pendingIDs.contains(receipt.observationID), byID[receipt.observationID] == nil,
                      (receipt.revision ?? 0) >= 0,
                      [.accepted, .rejected, .conflicted].contains(receipt.state)
                else { throw MobileGatewayError.invalidResponse }
                byID[receipt.observationID] = receipt
            }
            guard byID.count == pending.count else { throw MobileGatewayError.invalidResponse }
            var updated = observations
            for index in updated.indices {
                if updated[index].eligibleForProposal, let receipt = byID[updated[index].observationID] {
                    updated[index].syncState = receipt.state
                    updated[index].expectedRevision = receipt.revision
                }
            }
            try await observationStore.save(updated)
            observations = updated
            isOffline = false
            status = "Proposal receipts saved. Acceptance means delivered for review."
        } catch MobileGatewayError.rejected(let code, _) where code == 401 || code == 403 {
            self.session = nil
            status = "Proposal access denied. Refresh or pair again. Your observations are still here."
        } catch {
            status = "Could not verify the proposal response. Pending observations are unchanged."
        }
    }

    private func number(_ value: JSONValue?) -> Double? {
        switch value {
        case .number(let value): value
        case .integer(let value): Double(value)
        default: nil
        }
    }

    private func boolean(_ value: JSONValue?) -> Bool? {
        guard case .bool(let value) = value else { return nil }
        return value
    }

    public static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }
}
