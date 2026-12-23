import CryptoKit
import Foundation
import ImbraClientContracts

public actor OfflineObservationStore {
    private let fileURL: URL
    private let encoder = JSONEncoder()

    public init(fileURL: URL) {
        self.fileURL = fileURL
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    }

    public static func applicationSupport(
        fileManager: FileManager = .default,
        gatewayOrigin: String? = nil
    ) throws -> OfflineObservationStore {
        var directory = try fileManager.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        ).appendingPathComponent("ai.imbra.mobile", isDirectory: true)
        if let gatewayOrigin {
            let key = SHA256.hash(data: Data(gatewayOrigin.utf8)).map { String(format: "%02x", $0) }.joined()
            directory = directory.appendingPathComponent(key, isDirectory: true)
        }
        try fileManager.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
        )
        return OfflineObservationStore(
            fileURL: directory.appendingPathComponent("observations.json")
        )
    }

    public func load() throws -> [OfflineObservation] {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return [] }
        let saved = try CanonicalJSON.decode(
            [OfflineObservation].self,
            from: Data(contentsOf: fileURL)
        )
        guard saved.allSatisfy({ !$0.id.isEmpty }), Set(saved.map(\.id)).count == saved.count else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return saved
    }

    /// Written atomically, and on a phone written encrypted.
    ///
    /// `.completeFileProtection` is an iOS data-protection class: the file is unreadable while the
    /// device is locked, which is the case worth defending, since a captured observation sits on a
    /// device that gets left in taxis. On macOS the class does not exist and the write fails outright
    /// with `NSFileWriteNoPermissionError` — so the package's own tests could not pass on the machine
    /// they are developed on, and the option was silently costing more than it bought there.
    ///
    /// Dropping it off-iOS is a real reduction in protection and not a tidy-up: a macOS host keeps this
    /// file at the mercy of the account's own permissions. That is the same protection every other file
    /// in a user's home directory has, and it is the most this platform offers here.
    public func save(_ observations: [OfflineObservation]) throws {
        let data = try encoder.encode(observations)
        #if os(iOS)
        try data.write(to: fileURL, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: fileURL, options: [.atomic])
        #endif
    }
}
