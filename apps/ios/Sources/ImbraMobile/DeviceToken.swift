import Foundation
import Security
import ImbraClientContracts

/**
 The device token, kept in the Keychain.

 A paired device's token is a bearer credential for a daemon that can read files and run tools. It is
 issued once — the daemon keeps only its hash — so losing it means pairing again, and leaking it means
 somebody else holds the device's authority until it is revoked.

 `UserDefaults` would have been three lines. It is also world-readable to anything that can read the
 app container, survives in unencrypted backups, and shows up in plists people paste into bug reports.
 The Keychain is the only place on this platform that is neither.

 `ThisDeviceOnly` on purpose: a token restored onto a *different* phone from a backup is a credential
 the daemon believes is the original device. Pairing again takes fifteen seconds.
 */
public enum DeviceToken {
    /// Namespaced so a second Imbra install (or a different daemon) does not silently reuse this one.
    private static let service = "ai.imbra.device-token"

    public enum StoreError: Error, CustomStringConvertible {
        case keychain(OSStatus)

        public var description: String {
            switch self {
            case .keychain(let status):
                // The numeric status is included because it is the only thing that distinguishes
                // "denied" from "the device is locked" when this fails on somebody else's phone.
                return "The Keychain refused the request (status \(status))."
            }
        }
    }

    private static func query(for host: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            // Keyed by daemon, so a phone paired to a laptop and a desktop holds both rather than
            // overwriting one with the other.
            kSecAttrAccount as String: host,
        ]
    }

    /// Store a token, replacing any token already held for that daemon.
    public static func save(_ token: String, for host: String) throws {
        var attributes = query(for: host)
        // Delete-then-add rather than update: an update against a missing item fails, and the branch
        // that handles it is the branch nobody tests.
        SecItemDelete(attributes as CFDictionary)
        attributes[kSecValueData as String] = Data(token.utf8)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw StoreError.keychain(status) }
    }

    /// The token for a daemon, or `nil` when this device has not paired with it.
    public static func load(for host: String) -> String? {
        var attributes = query(for: host)
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        guard SecItemCopyMatching(attributes as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Forget a token. Used when unpairing, and after the daemon says a token is no longer known.
    public static func forget(for host: String) {
        SecItemDelete(query(for: host) as CFDictionary)
    }
}

/**
 Redeeming a pairing code for a token.

 Separate from `MobileGateway` because it runs *before* there is a session: the whole point is that this
 device cannot yet authenticate, so it cannot go through a transport that attaches a bearer token.
 */
public enum Pairing {
    public struct Result: Decodable, Sendable {
        public let deviceID: String
        public let label: String
        public let token: String

        enum CodingKeys: String, CodingKey {
            case deviceID = "device_id"
            case label
            case token
        }
    }

    public enum Failure: Error, CustomStringConvertible {
        case refused(String)
        case unreachable(String)

        public var description: String {
            switch self {
            case .refused(let why): return why
            case .unreachable(let why): return why
            }
        }
    }

    /**
     Exchange a code for a token, and keep the token.

     The daemon's own message is surfaced verbatim on refusal. It already distinguishes a wrong code
     (with attempts remaining) from an expired one from a closed one, and rewording that here would lose
     the distinction that tells somebody whether to retype or to ask for a new code.
     */
    public static func redeem(
        code: String,
        label: String,
        at baseURL: URL,
        session: URLSession? = nil
    ) async throws -> Result {
        guard let origin = GatewayAddress.origin(baseURL) else {
            throw Failure.refused("Pairing requires an HTTPS gateway address.")
        }
        let result = try await exchange(code: code, label: label, at: baseURL, session: session)
        try DeviceToken.save(result.token, for: origin)
        return result
    }

    /// Keep the wire exchange independent of the phone's Keychain.
    static func exchange(
        code: String, label: String, at baseURL: URL, session: URLSession?
    ) async throws -> Result {
        guard GatewayAddress.refusal(for: baseURL) == nil, baseURL.scheme?.lowercased() == "https",
              let endpoint = URL(string: "v1/devices", relativeTo: baseURL) else {
            throw Failure.refused("Pairing requires an HTTPS gateway address.")
        }
        guard code.utf8.count == 6, code.utf8.allSatisfy({ (48...57).contains($0) }),
              !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw Failure.refused("Enter a six-digit code and a device name.")
        }
        var request = URLRequest(url: endpoint)
        request.httpShouldHandleCookies = false
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["code": code, "label": label])
        request.timeoutInterval = 15

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await (session ?? GatewayTransport.session).data(for: request, delegate: GatewayTransport())
        } catch {
            throw Failure.unreachable(
                "Could not reach \(baseURL.host ?? "the daemon"). Check the address and that both are on the same network."
            )
        }

        guard let http = response as? HTTPURLResponse else {
            throw Failure.unreachable("The daemon sent something this app could not read.")
        }
        guard (200..<300).contains(http.statusCode) else {
            let message = (try? JSONDecoder().decode([String: String].self, from: data))?["message"]
            throw Failure.refused(message ?? "The daemon refused the code (\(http.statusCode)).")
        }

        let result = try CanonicalJSON.decode(Result.self, from: data)
        guard !result.token.isEmpty, result.token.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw Failure.refused("The gateway did not return a usable device credential.")
        }
        return result
    }
}
