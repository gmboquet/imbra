import Foundation

public protocol ScientificValue: Decodable { static var schemaDefinition: String { get } }
public enum ScientificContracts {
    /// Structural decoding only. Native artifact integrity and result custody require separate verification.
    public static func decode<T: ScientificValue>(_ type: T.Type, from data: Data) throws -> T {
        guard data.count <= 1024 * 1024 else { throw ContractError("assessment exceeds 1 MiB") }
        let canonical = try CanonicalJSON.encode(CanonicalJSON.decode(data))
        guard let schema = Bundle.module.url(forResource: "scientific-assessment.schema", withExtension: "json") else { throw ContractError("assessment schema unavailable") }
        let errors = try validateSchema(RawJSON.parse(canonical), schemaFile: "scientific-assessment.schema.json", pointer: "#/$defs/\(T.schemaDefinition)", store: SchemaStore(directory: schema.deletingLastPathComponent()))
        guard errors.isEmpty else { throw ContractError(errors.prefix(5).joined(separator: "; ")) }
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(type, from: canonical)
    }
}
public enum ScientificVerdict: String, Decodable { case passed, rejected, notEvaluated = "not_evaluated", pending, unknown }
public struct ScientificArtifact: Decodable {
    public let artifactId, schemaId, schemaVersion, contentSha256, mediaType: String
    public let revision, sizeBytes: Int64
}
public struct ScientificCriterion: Decodable {
    public struct Source: Decodable { public let receiptSha256, jsonPointer: String }
    public struct Value: Decodable { public let kind: String; public let value: JSONValue }
    public struct Comparison: Decodable { public let `operator`: String; public let threshold: JSONValue }
    public let id: String; public let source: Source; public let value: Value
    public let comparison: Comparison?; public let producerVerdict: ScientificVerdict; public let unit: String
}
public struct ScientificAssessment: Decodable {
    public struct Execution: Decodable { public let status: String; public let reason: String? }
    public struct Numerical: Decodable { public let verdict: ScientificVerdict; public let reason: String?; public let criterionIds: [String] }
    public struct Predictive: Decodable { public let verdict: ScientificVerdict; public let reason: String?; public let scheduled: Bool }
    public struct Uncertainty: Decodable { public let weightKind: String; public let calibratedFloodProbability: Double?; public let weightsAvailable: Bool? }
    public struct Receipt: Decodable { public let path, sha256: String; public let artifactRef: ScientificArtifact? }
    public struct External: Decodable {
        public let producerRunId, platformBindingStatus: String
        public let projectId, taskId, resultId, runId: String?; public let artifactRef: ScientificArtifact?
    }
    public struct Model: Decodable { public let requested, reported, reason: String? }
    public let id, label, producer: String
    public let execution: Execution; public let numericalAssessment: Numerical; public let predictiveAssessment: Predictive
    public let uncertainty: Uncertainty; public let sourceReceipt: Receipt; public let limitations: [String]
    public let externalIdentity: External; public let interpretationModel: Model; public let criteria: [ScientificCriterion]; public let scope: [String: JSONValue]
}
public struct ScientificLineage: Decodable { public let result, resultReceiptSha256, predecessor, predecessorReceiptSha256, reason: String }
public struct ScientificBinding: Decodable { public let kind, project, task, runId, problemSha256, programSha256, operationId: String }
public struct ScientificCollection: ScientificValue {
    public static let schemaDefinition = "collection"
    public let schemaVersion, kind: String; public let sourceCollection: ScientificArtifact
    public let binding: ScientificBinding?; public let assessments: [ScientificAssessment]; public let lineage: [ScientificLineage]; public let extensions: [String: JSONValue]
}
public struct ScientificProposal: ScientificValue {
    public struct Previous: Decodable { public let path, sha256: String }
    public static let schemaDefinition = "proposal"
    public let schemaVersion, createdUtc, consumerIntegrationStatus, unknownSchemaPolicy: String
    public let intendedInterpretationProvider: String?; public let assessments: [ScientificAssessment]; public let lineage: [ScientificLineage]; public let previousCollection: Previous
}
public struct ScientificPackage: ScientificValue {
    public struct Block: Decodable { public let artifact: ScientificArtifact; public let contentBase64: String }
    public static let schemaDefinition = "package"
    public let schemaVersion, kind: String; public let collection: Block; public let sources: [Block]; public let extensions: [String: JSONValue]
}
