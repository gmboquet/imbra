import ImbraMobile
import SwiftUI

/// The iOS application.
///
/// Thin on purpose. Everything it shows lives in `ImbraMobile`, which is a library so the same views
/// can be tested without a simulator and reused by any host. This target exists to give that library a
/// bundle identity and to hold the two things a phone needs and a desktop does not: the address of the
/// machine running the daemon, and a paired device token.
@main
struct ImbraApp: App {
    @StateObject private var settings = GatewaySettings()

    var body: some Scene {
        WindowGroup {
            RootScene(settings: settings)
        }
    }
}

/// Where the daemon is, and whether this phone is allowed to talk to it.
@MainActor
final class GatewaySettings: ObservableObject {
    @Published var stored: String = UserDefaults.standard.string(forKey: "imbra.gateway") ?? "" {
        didSet { UserDefaults.standard.set(stored, forKey: "imbra.gateway") }
    }
    /// Bumped after pairing so the views re-read the Keychain rather than caching a stale answer.
    @Published var pairedAt = Date.distantPast

    /// A usable URL, or nothing. An empty, malformed or refused address is not a connection attempt.
    var url: URL? {
        let trimmed = stored.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              GatewayAddress.refusal(for: url) == nil
        else { return nil }
        return url
    }

    /// The token this phone holds for that daemon, if it has paired with it.
    var token: String? {
        guard let url, let origin = GatewayAddress.origin(url) else { return nil }
        return DeviceToken.load(for: origin)
    }

    func forget() {
        if let url, let origin = GatewayAddress.origin(url) { DeviceToken.forget(for: origin) }
        stored = ""
        pairedAt = Date()
    }
}

/// Setup, pairing, or the workbench — in that order, because each needs the one before it.
struct RootScene: View {
    @ObservedObject var settings: GatewaySettings

    var body: some View {
        if let url = settings.url, let origin = GatewayAddress.origin(url) {
            // Only the simulator's explicit HTTP loopback mode can skip pairing.
            if url.scheme?.lowercased() == "http" || settings.token != nil {
                if let store = try? OfflineObservationStore.applicationSupport(gatewayOrigin: origin) {
                    ImbraRootView(
                        gateway: URLSessionMobileGateway(
                            baseURL: url,
                            accessToken: { DeviceToken.load(for: origin) }
                        ),
                        observationStore: store,
                        origin: origin,
                        disconnect: settings.forget
                    )
                    .id(settings.pairedAt)
                } else {
                    ContentUnavailableView {
                        Label("Storage unavailable", systemImage: "lock")
                    } description: {
                        Text("Unlock the device and retry to open your protected observations.")
                    } actions: {
                        Button("Retry") { settings.pairedAt = Date() }
                        Button("Forget gateway", role: .destructive, action: settings.forget)
                    }
                }
            } else {
                PairingScreen(settings: settings, url: url)
            }
        } else {
            GatewaySetup(settings: settings)
        }
    }
}

/// Asking for the daemon's address.
struct GatewaySetup: View {
    @ObservedObject var settings: GatewaySettings
    @State private var typed = ""

    /// Why the typed address will not do, or `nil` while it is empty or fine.
    private var refusal: String? {
        let trimmed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        guard let url = URL(string: trimmed), url.host != nil else {
            return "That is not a complete address. It needs to look like https://gateway.example.com"
        }
        return GatewayAddress.refusal(for: url)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://gateway.example.com", text: $typed)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .onSubmit(connect)
                } header: {
                    Text("Gateway address")
                } footer: {
                    Text("Enter the HTTPS address of your pairing-enabled Imbra gateway. On a phone, localhost refers to this device.")
                }

                if let refusal {
                    Label(refusal, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                        .font(.footnote)
                }

                Button("Continue", action: connect)
                    .disabled(typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                              || refusal != nil)
            }
            .navigationTitle("Imbra")
        }
    }

    private func connect() {
        guard !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, refusal == nil else { return }
        settings.stored = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Redeem a short-lived code for this device's own token.
struct PairingScreen: View {
    @ObservedObject var settings: GatewaySettings
    let url: URL

    @State private var code = ""
    @State private var label = "My device"
    @State private var problem: String?
    @State private var working = false

    private var ready: Bool {
        code.utf8.count == 6 && code.utf8.allSatisfy { (48...57).contains($0) }
            && !label.trimmingCharacters(in: .whitespaces).isEmpty
            && !working
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Ask the operator of this Imbra gateway for a six-digit pairing code. Only enter a code from a gateway you trust.")
                        .font(.callout)
                } header: {
                    Text("Get a code")
                }

                Section("Enter it here") {
                    TextField("000000", text: $code)
                        .keyboardType(.numberPad)
                        .font(.system(.title2, design: .monospaced))
                    TextField("Name for this device", text: $label)
                        .textInputAutocapitalization(.words)
                }

                if let problem {
                    Label(problem, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                        .font(.footnote)
                }

                Button(working ? "Pairing…" : "Pair this device") { Task { await pair() } }
                    .disabled(!ready)

                Section {
                    Button("Use a different address", role: .cancel) { settings.forget() }
                        .disabled(working)
                } footer: {
                    Text("Your gateway determines which projects and actions this device can access.")
                }
            }
            .navigationTitle("Pair with \(url.host ?? "the daemon")")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func pair() async {
        guard ready else { return }
        working = true
        problem = nil
        defer { working = false }
        do {
            _ = try await Pairing.redeem(
                code: code.trimmingCharacters(in: .whitespaces),
                label: label.trimmingCharacters(in: .whitespaces),
                at: url
            )
            // Nudges the root view to re-read the Keychain and show the workbench.
            settings.pairedAt = Date()
        } catch {
            // The daemon's own wording, kept: it distinguishes a wrong code with attempts left from an
            // expired one from a closed one, and that is exactly what tells somebody whether to retype
            // or to go and ask for a new code.
            problem = String(describing: error)
        }
    }
}
