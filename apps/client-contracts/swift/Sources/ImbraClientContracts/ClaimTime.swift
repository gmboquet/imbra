import Foundation

/// When a claim was true, as distinct from when it was written down.
///
/// The daemon has sent these seven fields on every claim for some time and no contract described
/// any of them, so this client could not see them at all. A timeline built from `recordedAt` alone
/// draws an imported transcript at the moment it was imported — years wrong, and indistinguishable
/// from correct.
public struct ClaimTime: Decodable, Equatable {
    /// Where the date came from, weakest last.
    public enum Basis: String, Decodable { case stated, named, filed, none }

    /// Bounds on when the statement held. Either side may be open.
    ///
    /// `validTo == nil` means nothing bounds it on that side, **not** "still true today". The store
    /// cannot tell those apart and neither should anything drawing it.
    public let validFrom: String?
    public let validTo: String?
    public let validBasis: Basis
    /// The exact text the date was read out of, so a reader can check rather than trust.
    public let validEvidence: String?
    /// Several dates were found and they disagree. The interval spans them; this stops that span
    /// being read as a precise claim about a period.
    public let validAmbiguous: Bool
    /// 0 to 1. Low means thin evidence, wide evidence, or sources that argued.
    public let validConfidence: Double?
    /// Said in words, including what disagreed.
    public let validBecause: String?
}

public enum ClaimTimeContracts {
    /// Structural decoding only. Whether the date is *right* is a question for the evidence it names.
    public static func decode(from data: Data) throws -> ClaimTime {
        guard data.count <= 64 * 1024 else { throw ContractError("claim time exceeds 64 KiB") }
        let canonical = try CanonicalJSON.encode(CanonicalJSON.decode(data))
        guard let schema = Bundle.module.url(forResource: "claim-time.schema", withExtension: "json") else {
            throw ContractError("claim time schema unavailable")
        }
        let errors = try validateSchema(
            RawJSON.parse(canonical),
            schemaFile: "claim-time.schema.json",
            pointer: "#/$defs/claim_time",
            store: SchemaStore(directory: schema.deletingLastPathComponent()))
        guard errors.isEmpty else { throw ContractError(errors.prefix(5).joined(separator: "; ")) }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let time = try decoder.decode(ClaimTime.self, from: canonical)
        // An interval that runs backwards is not a wide interval, it is a broken one. A renderer
        // given from > to draws a bar of negative width, which means it draws nothing and the claim
        // leaves the timeline without saying so. The schema cannot express this.
        if let from = time.validFrom, let to = time.validTo, from > to {
            throw ContractError("validFrom is after validTo")
        }
        return time
    }
}
