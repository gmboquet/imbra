import ImbraClientContracts
import SwiftUI

public struct ImbraRootView: View {
    @StateObject private var model: MobileAppModel
    private let origin: String?
    private let disconnect: (() -> Void)?
    @State private var confirmDisconnect = false

    public init(
        gateway: any MobileGateway,
        observationStore: OfflineObservationStore,
        origin: String? = nil,
        disconnect: (() -> Void)? = nil
    ) {
        self.origin = origin
        self.disconnect = disconnect
        _model = StateObject(
            wrappedValue: MobileAppModel(
                gateway: gateway,
                observationStore: observationStore
            )
        )
    }

    public var body: some View {
        TabView {
            NavigationStack { ProblemComposerView(model: model) }
                .tabItem { Label("Problem", systemImage: "square.and.pencil") }
            NavigationStack { ResultEvidenceView(model: model) }
                .tabItem { Label("Result", systemImage: "checkmark.seal") }
            NavigationStack { ApprovalInboxView(model: model) }
                .tabItem { Label("Approvals", systemImage: "person.badge.key") }
                .badge(model.approvals.count)
            NavigationStack { ObservationCaptureView(model: model) }
                .tabItem { Label("Capture", systemImage: "sensor.tag.radiowaves.forward") }
            if let origin, let disconnect {
                NavigationStack {
                    Form {
                        Section("Gateway") {
                            Text(origin).textSelection(.enabled)
                            SessionHeader(model: model)
                            Button("Refresh workbench") { Task { await model.load() } }
                                .disabled(model.isWorking)
                        }
                        Section {
                            Button("Forget gateway", role: .destructive) { confirmDisconnect = true }
                                .disabled(model.isWorking)
                                .confirmationDialog("Forget this gateway?", isPresented: $confirmDisconnect) {
                                    Button("Forget gateway", role: .destructive, action: disconnect)
                                } message: {
                                    Text("This removes the local pairing. Saved observations stay on this device for this gateway. Revoke access on the gateway separately.")
                                }
                        }
                    }
                    .navigationTitle("Connection")
                }
                .tabItem { Label("Connection", systemImage: "network") }
            }
        }
        .task { await model.load() }
    }
}

private struct SessionHeader: View {
    // Must be observed, not merely held. As a plain `let` this compiled and rendered, but SwiftUI
    // compares the struct between passes, sees the same class reference, and skips the body — so the
    // header sat on "No active session / Not connected", spinner turning, while the very same screen
    // showed the objective the daemon had just returned. The fields below read the model directly;
    // only `$model.problemDraft` bindings elsewhere hid the bug by reading through.
    @ObservedObject var model: MobileAppModel

    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(model.session?.principalID ?? "No active session")
                    .font(.subheadline.weight(.semibold))
                Text(model.status)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if model.isWorking { ProgressView().controlSize(.small) }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}

private struct ProblemComposerView: View {
    @ObservedObject var model: MobileAppModel

    var body: some View {
        Form {
            Section { SessionHeader(model: model) }
            Section("Objective") {
                TextEditor(text: $model.problemDraft.objective)
                    .frame(minHeight: 120)
                    .accessibilityLabel("Problem objective")
            }
            Section("Acceptance") {
                LabeledContent("Confidence") {
                    TextField(
                        "0.90",
                        value: $model.problemDraft.confidenceTarget,
                        format: .number.precision(.fractionLength(2))
                    )
                    .decimalKeyboard()
                    .multilineTextAlignment(.trailing)
                }
                Toggle("Require linked evidence", isOn: $model.problemDraft.requiresEvidence)
            }
            Section("Budget") {
                Stepper(
                    "\(model.problemDraft.wallSeconds) seconds",
                    value: $model.problemDraft.wallSeconds,
                    in: 30...86_400,
                    step: 30
                )
                .accessibilityLabel("Wall-time budget")
            }
            Button("Submit problem") {
                Task { await model.submitProblem() }
            }
            .disabled(model.isWorking || model.session?.writableProjectScope == nil || model.problemDraft.objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            if model.session != nil && model.session?.writableProjectScope == nil {
                Text("This session cannot submit problems. You can still view results and capture observations.")
                    .font(.caption)
            }
        }
        .navigationTitle("Problem")
    }
}

private struct ResultEvidenceView: View {
    @ObservedObject var model: MobileAppModel
    @State private var refreshID = 0

    var body: some View {
        List {
            Section { SessionHeader(model: model) }
            if let result = model.result {
                Section("Status") {
                    Label(result.status.rawValue.replacingOccurrences(of: "_", with: " "), systemImage: statusIcon(result.status))
                }
                if !result.limitations.isEmpty || !result.unresolved.isEmpty {
                    Section("Limitations and gaps") {
                        ForEach(result.limitations, id: \.self) { Text($0) }
                        ForEach(result.unresolved, id: \.self) {
                            Label($0, systemImage: "questionmark.circle")
                        }
                    }
                }
                // The answer, first and in full. Everything else on this screen is *about* the answer,
                // and the screen previously showed all of that and none of this — a status badge
                // reading "satisfied" with no hint of what had been satisfied.
                Section("Answer") {
                    if let answer = model.answer {
                        Text(formatted(answer))
                            .textSelection(.enabled)
                            .font(.body)
                    } else if let problem = model.answerProblem {
                        Label(problem, systemImage: "doc.questionmark")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    } else {
                        Text("This run finished without producing an answer.")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Evidence") {
                    if result.evidence.isEmpty {
                        // An empty `ForEach` renders a section header floating over nothing, which
                        // reads as a screen that failed to load rather than a run that cited nothing.
                        Text("Nothing was cited for this answer.")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    ForEach(result.evidence) { artifact in
                        VStack(alignment: .leading) {
                            Text(artifact.artifactID).font(.headline)
                            Text(artifact.schemaID)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            } else if model.resultNotice == .waiting {
                ContentUnavailableView(
                    "Waiting for a result",
                    systemImage: "hourglass",
                    description: Text("Check Approvals for any decisions. Refresh to check again without resubmitting.")
                )
            } else if case let .unavailable(reason) = model.resultNotice {
                ContentUnavailableView(
                    "Result unavailable",
                    systemImage: "exclamationmark.triangle",
                    description: Text(reason)
                )
            } else {
                ContentUnavailableView(
                    "No result yet",
                    systemImage: "hourglass",
                    description: Text("A supported, partial, or unresolved Result will appear here.")
                )
            }
        }
        .navigationTitle("Result & evidence")
        .toolbar {
            Button("Refresh result", systemImage: "arrow.clockwise") { refreshID += 1 }
                .disabled(model.isWorking)
        }
        .task(id: refreshID) { await model.followResult() }
    }

    /// The answer as prose rather than as source.
    ///
    /// Models write markdown whether or not anyone asked, so `**Lincoln**` was reaching the screen with
    /// its asterisks intact — which reads as the app having failed to do something.
    ///
    /// Inline-only, preserving whitespace: full markdown parsing treats the text as a document and
    /// reflows it, collapsing the line breaks that carry the shape of a multi-paragraph answer. On
    /// anything that will not parse, the original string is shown unchanged — an answer displayed with
    /// stray asterisks is far better than an answer not displayed.
    private func formatted(_ text: String) -> AttributedString {
        (try? AttributedString(
            markdown: text,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(text)
    }

    private func statusIcon(_ status: ResultStatus) -> String {
        switch status {
        case .satisfied: "checkmark.seal.fill"
        case .partial: "circle.lefthalf.filled"
        case .failed, .cancelled: "xmark.octagon"
        default: "questionmark.diamond"
        }
    }
}

private struct ApprovalInboxView: View {
    @ObservedObject var model: MobileAppModel

    var body: some View {
        List {
            Section { SessionHeader(model: model) }
            if model.approvals.isEmpty {
                ContentUnavailableView("No pending approvals", systemImage: "checkmark.shield")
            }
            ForEach(model.approvals) { approval in
                Section {
                    Text(approval.action).font(.headline)
                    Text(approval.reason)
                    LabeledContent(
                        "Effects",
                        value: approval.requestedAuthority.allowedEffects.map(\.rawValue).joined(separator: ", ")
                    )
                    LabeledContent("Expires", value: approval.expiresAt)
                    if let rollback = approval.rollback {
                        LabeledContent("Rollback", value: rollback)
                    }
                    HStack {
                        Button("Deny", role: .destructive) {
                            Task { await model.decide(approval, state: .denied) }
                        }
                        Spacer()
                        Button("Narrow") {
                            Task { await model.decide(approval, state: .narrowed) }
                        }
                        Button("Approve once") {
                            Task { await model.decide(approval, state: .approved) }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    .buttonStyle(.borderless)
                    .disabled(model.isWorking)
                } header: {
                    Text(approval.approvalID)
                }
            }
        }
        .navigationTitle("Approvals")
    }
}

private struct ObservationCaptureView: View {
    @ObservedObject var model: MobileAppModel
    @State private var quantity = ""
    @State private var valueText = ""
    @State private var unit = ""
    @State private var notes = ""
    @State private var latitude = ""
    @State private var longitude = ""
    @State private var consent = ObservationConsent.privateDraft
    @State private var confirmProposal = false

    private var value: Double? { OfflineObservation.parseValue(valueText) }

    private var validLocation: Bool {
        if latitude.isEmpty && longitude.isEmpty { return true }
        guard let lat = Double(latitude), let lon = Double(longitude) else { return false }
        return (-90...90).contains(lat) && (-180...180).contains(lon)
    }

    var body: some View {
        Form {
            Section { SessionHeader(model: model) }
            Section("Observation") {
                TextField("Quantity", text: $quantity)
                TextField("Value", text: $valueText)
                    .decimalKeyboard()
                if !valueText.isEmpty && value == nil {
                    Text("Enter a number without thousands separators.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                TextField("Unit", text: $unit)
                TextField("Notes", text: $notes, axis: .vertical)
            }
            Section("Optional location") {
                TextField("Latitude", text: $latitude).decimalKeyboard()
                TextField("Longitude", text: $longitude).decimalKeyboard()
                Text(validLocation ? "Leave both fields blank to omit location." : "Enter a latitude from −90 to 90 and a longitude from −180 to 180.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Section("Consent") {
                Picker("Disclosure", selection: $consent) {
                    ForEach(ObservationConsent.allCases, id: \.self) {
                        Text(label($0)).tag($0)
                    }
                }
            }
            Button("Protect offline observation") {
                guard let value else { return }
                let observation = OfflineObservation(
                    capturedAt: MobileAppModel.timestamp(Date()),
                    quantity: quantity,
                    value: value,
                    unit: unit,
                    notes: notes,
                    latitude: Double(latitude),
                    longitude: Double(longitude),
                    consent: consent
                )
                Task {
                    if await model.capture(observation) {
                        quantity = ""; valueText = ""; unit = ""; notes = ""
                        latitude = ""; longitude = ""
                        consent = .privateDraft
                    }
                }
            }
            .disabled(!model.storeReady || value == nil || !validLocation || quantity.trimmingCharacters(in: .whitespaces).isEmpty || unit.trimmingCharacters(in: .whitespaces).isEmpty)

            Section("Pending and reviewed") {
                ForEach(model.observations) { observation in
                    VStack(alignment: .leading) {
                        Text("\(observation.quantity): \(observation.value.formatted()) \(observation.unit)")
                        Text("\(observation.syncState == .accepted ? "Delivered for review" : observation.syncState.rawValue) · \(label(observation.consent))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        if case .string(let scope) = observation.extensions["imbra.field:project_scope"] {
                            Text(scope).font(.caption)
                        }
                    }
                }
                Text("Only Project only observations for this destination are sent. Other drafts stay on this device.")
                    .font(.caption)
                if model.session != nil && model.proposalScope == nil {
                    Text("Refresh your session or pair with a code that allows observation proposals.")
                        .font(.caption)
                }
                Button("Propose project observations (\(model.proposalCount))") {
                    confirmProposal = true
                }
                .disabled(model.proposalScope == nil || model.proposalCount == 0 || !model.storeReady)
                .confirmationDialog("Send observations to \(model.proposalScope ?? "project")?", isPresented: $confirmProposal) {
                    Button("Send \(model.proposalCount) proposals") {
                        Task { await model.synchronizeObservations() }
                    }
                } message: {
                    Text("Each proposal includes your notes and any location you entered.")
                }
            }
        }
        .disabled(model.isWorking)
        .navigationTitle("Field capture")
    }

    private func label(_ consent: ObservationConsent) -> String {
        switch consent {
        case .privateDraft: "Private draft"
        case .projectOnly: "Project only"
        case .reviewedSharing: "Share only after review"
        }
    }
}

private extension View {
    @ViewBuilder
    func decimalKeyboard() -> some View {
#if os(iOS)
        self.keyboardType(.numbersAndPunctuation)
#else
        self
#endif
    }
}
