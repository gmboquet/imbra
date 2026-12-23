import Foundation
import ImbraClientContracts

/// Everything one screen needs, as the daemon hands it over.
///
/// The daemon serves this as a single document at `GET /v1/workbench`, and the phone reads it that way
/// rather than assembling it from per-noun routes. Two reasons, and the second is the one that matters.
///
/// One round trip instead of four is worth having on a phone. But the four were also *inconsistent*:
/// fetched concurrently, they could return a session from one daemon state, a problem from the next and
/// approvals from a third, and the screen would show a combination that never actually existed. A
/// snapshot cannot disagree with itself.
///
/// Decoded leniently on purpose — the document carries `program`, `knowledge`, `artifacts`
/// and an event page that this client has no use for, and a decoder that insisted on knowing every field
/// would break the phone every time the daemon grew one.
public struct WorkbenchSnapshot: Decodable, Sendable {
    public var session: ClientSession
    public var problem: Problem
    /// Absent until the problem has been worked.
    public var result: Result?
    public var approvals: [ApprovalRequest]

    // Older gateways omit execution. Current ones can publish a temporary Result while running.
    struct Execution: Decodable, Sendable {
        var runID: String?
        var status: String?

        enum CodingKeys: String, CodingKey {
            case runID = "run_id"
            case status
        }
    }
    var execution: Execution?

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case session, problem, result, approvals, execution
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        _ = try container.decode(SupportedSchemaVersion.self, forKey: .schemaVersion)
        session = try container.decode(ClientSession.self, forKey: .session)
        if let required = session.extensions["imbra.app:protocol_required"],
           required != .string(clientProtocolVersion) {
            throw MobileGatewayError.unsupportedProtocol
        }
        problem = try container.decode(Problem.self, forKey: .problem)
        result = try container.decodeIfPresent(Result.self, forKey: .result)
        execution = try container.decodeIfPresent(Execution.self, forKey: .execution)
        // A daemon with nothing waiting omits the key rather than sending an empty list, and an empty
        // inbox is not a failure to report one.
        approvals = try container.decodeIfPresent([ApprovalRequest].self, forKey: .approvals) ?? []
    }

    public init(
        session: ClientSession,
        problem: Problem,
        result: Result? = nil,
        approvals: [ApprovalRequest] = []
    ) {
        self.session = session
        self.problem = problem
        self.result = result
        self.approvals = approvals
    }
}

/// Gateway session and approval deadlines use RFC 3339 with optional fractional seconds.
func isUnexpired(_ timestamp: String, now: Date = Date()) -> Bool {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let deadline = formatter.date(from: timestamp) ?? ISO8601DateFormatter().date(from: timestamp)
    else { return false }
    return deadline > now
}

extension ClientSession {
    /// The gateway can grant proposal delivery without granting commands or tool execution.
    var observationScope: String? {
        guard isUnexpired(expiresAt) else { return nil }
        if let grant = extensions["imbra.app:observation_scope"] {
            guard case .string(let scope) = grant, !scope.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { return nil }
            return scope
        }
        return writableProjectScope
    }

    var writableProjectScope: String? {
        guard isUnexpired(expiresAt), authority.allowedEffects.contains(.write),
              let scope = authority.writableScopes.first,
              !scope.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return scope
    }
}

public protocol MobileGateway: Sendable {
    func loadWorkbench() async throws -> WorkbenchSnapshot
    /// The bytes an artifact holds, as text when it is text.
    ///
    /// A `Result` carries only a *reference* to its output, so without this the app can say a run was
    /// satisfied and cannot say what the answer was.
    func loadArtifactText(artifactID: String) async throws -> String?
    func submit(_ command: CommandEnvelope) async throws -> CommandReceipt
    func decide(_ decision: ApprovalDecision) async throws -> ApprovalReceipt
    func proposeObservations(
        _ observations: [OfflineObservation],
        session: ClientSession
    ) async throws -> [ObservationUploadReceipt]
}

public enum MobileGatewayError: Error {
    case invalidResponse
    case unsupportedProtocol
    case rejected(status: Int, message: String)
    /// The address would send a bearer token in clear text to somewhere it could be read.
    case insecureAddress(String)
}

/// Pair only over HTTPS. The same-host simulator can connect without a bearer credential.
public enum GatewayAddress {
    public static func isLoopbackHost(_ host: String) -> Bool {
        ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased())
    }

    public static func refusal(for url: URL) -> String? {
        guard let scheme = url.scheme?.lowercased(), let host = url.host, !host.isEmpty,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.percentEncodedPath),
              !url.absoluteString.contains("%"),
              (1...65535).contains(url.port ?? 443)
        else {
            return "Enter just the gateway origin, for example https://gateway.example.com."
        }
        if scheme == "https" || (scheme == "http" && isLoopbackHost(host)) { return nil }
        return "Use HTTPS to keep credentials out of clear text. HTTP is available only on loopback."
    }

    /// Scope persisted credentials and observations to an exact gateway origin.
    public static func origin(_ url: URL) -> String? {
        guard refusal(for: url) == nil, let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased() else { return nil }
        let port = url.port ?? (scheme == "https" ? 443 : 80)
        return "\(scheme)://\(host):\(port)"
    }
}

/// A redirect must never silently forward a pairing code or a command to another origin.
final class GatewayTransport: NSObject, URLSessionTaskDelegate {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public actor URLSessionMobileGateway: MobileGateway {
    private let baseURL: URL
    private let accessToken: @Sendable () async throws -> String?
    private let session: URLSession
    private let encoder = JSONEncoder()

    public init(
        baseURL: URL,
        session: URLSession? = nil,
        accessToken: @escaping @Sendable () async throws -> String?
    ) {
        self.baseURL = baseURL
        self.session = session ?? GatewayTransport.session
        self.accessToken = accessToken
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    }

    public func loadWorkbench() async throws -> WorkbenchSnapshot {
        try await request("v1/workbench")
    }

    public func loadArtifactText(artifactID: String) async throws -> String? {
        let data = try await bytes(
            "v1/artifacts/\(escaped(artifactID))",
            method: "GET",
            bodyData: nil,
            accept: "*/*"
        )
        // An artifact that is not text is not a failure to read — it is a picture or a PDF, and the
        // caller is told "nothing to show as text" rather than handed mojibake.
        return String(data: data, encoding: .utf8)
    }

    public func submit(_ command: CommandEnvelope) async throws -> CommandReceipt {
        try await request("v1/commands", method: "POST", body: command)
    }

    public func decide(_ decision: ApprovalDecision) async throws -> ApprovalReceipt {
        try await request(
            "v1/approvals/\(escaped(decision.approvalID))/decisions",
            method: "POST",
            body: decision
        )
    }

    public func proposeObservations(
        _ observations: [OfflineObservation],
        session: ClientSession
    ) async throws -> [ObservationUploadReceipt] {
        struct Proposal: Encodable {
            var schemaVersion = clientProtocolVersion
            var clientRequestID: String
            var idempotencyKey: String
            var scope: String
            var observations: [OfflineObservation]

            enum CodingKeys: String, CodingKey {
                case schemaVersion = "schema_version"
                case clientRequestID = "client_request_id"
                case idempotencyKey = "idempotency_key"
                case scope, observations
            }
        }
        guard let scope = session.observationScope, !observations.isEmpty,
              observations.allSatisfy({ $0.canPropose(to: scope) }),
              Set(observations.map(\.observationID)).count == observations.count
        else { throw MobileGatewayError.invalidResponse }
        let identities = observations.map(\.observationID).sorted().joined(separator: ":")
        let proposal = Proposal(
            clientRequestID: "ios-\(UUID().uuidString.lowercased())",
            idempotencyKey: "observation.propose:\(identities)",
            scope: scope,
            observations: observations
        )
        let data = try encoder.encode(proposal)
        if observations.count > 100 || data.count > 1_048_576 {
            guard observations.count > 1 else { throw MobileGatewayError.invalidResponse }
            let split = observations.count / 2
            let first = try await proposeObservations(Array(observations[..<split]), session: session)
            return try await first + proposeObservations(Array(observations[split...]), session: session)
        }
        return try await request("v1/data/observation-proposals", method: "POST", bodyData: data)
    }

    private func request<Response: Decodable>(
        _ path: String,
        method: String = "GET"
    ) async throws -> Response {
        try await request(path, method: method, bodyData: nil)
    }

    private func request<Response: Decodable, Body: Encodable>(
        _ path: String,
        method: String,
        body: Body
    ) async throws -> Response {
        try await request(path, method: method, bodyData: try encoder.encode(body))
    }

    private func request<Response: Decodable>(
        _ path: String,
        method: String,
        bodyData: Data?
    ) async throws -> Response {
        let data = try await bytes(path, method: method, bodyData: bodyData, accept: "application/json")
        return try CanonicalJSON.decode(Response.self, from: data)
    }

    /// The transport, without assuming the answer is JSON.
    ///
    /// Split out because artifact content is not: an artifact is whatever was produced — text, an
    /// image, a PDF — and served under its own media type. Decoding it as JSON would fail on every
    /// artifact that has ever existed. Everything that makes a request a request, though — the bearer
    /// token, the timeout, the status handling — is shared, so an artifact fetch cannot quietly skip
    /// the authorization header the way a second hand-rolled fetch would.
    private func bytes(
        _ path: String,
        method: String,
        bodyData: Data?,
        accept: String
    ) async throws -> Data {
        if let reason = GatewayAddress.refusal(for: baseURL) {
            throw MobileGatewayError.insecureAddress(reason)
        }
        guard let url = URL(string: path, relativeTo: baseURL) else {
            throw MobileGatewayError.invalidResponse
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = bodyData
        request.timeoutInterval = 15
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(accept, forHTTPHeaderField: "Accept")
        if bodyData != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.httpShouldHandleCookies = false
        if baseURL.scheme?.lowercased() == "https" {
            guard let token = try await accessToken(), !token.isEmpty,
                  token.utf8.allSatisfy({ (33...126).contains($0) })
            else { throw MobileGatewayError.rejected(status: 401, message: "Pair this device first.") }
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await session.data(for: request, delegate: GatewayTransport())
        guard let http = response as? HTTPURLResponse else {
            throw MobileGatewayError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            let message = String(data: data, encoding: .utf8) ?? "Gateway rejected the request."
            throw MobileGatewayError.rejected(status: http.statusCode, message: message)
        }
        return data
    }

    private func escaped(_ value: String) throws -> String {
        guard !["", ".", ".."].contains(value),
              let escaped = value.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        else { throw MobileGatewayError.invalidResponse }
        return escaped
    }
}
