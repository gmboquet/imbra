import Foundation

public enum KnowledgeGraphContracts {
    public static func decode(from data: Data) throws -> WorkspaceKnowledgeGraph {
        guard data.count <= 8 * 1024 * 1024 else { throw ContractError("knowledge graph exceeds 8 MiB") }
        let canonical = try CanonicalJSON.encode(CanonicalJSON.decode(data))
        guard let schema = Bundle.module.url(forResource: "knowledge-graph.schema", withExtension: "json") else {
            throw ContractError("bundled knowledge graph schema is unavailable")
        }
        let errors = try validateSchema(RawJSON.parse(canonical), schemaFile: "knowledge-graph.schema.json",
                                       pointer: "#/$defs/graph_page", store: SchemaStore(directory: schema.deletingLastPathComponent()))
        guard errors.isEmpty else { throw ContractError(errors.prefix(10).joined(separator: "; ")) }
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(WorkspaceKnowledgeGraph.self, from: canonical)
    }
}

public struct WorkspaceKnowledgeGraph: Decodable {
    public let schemaVersion, revision: String
    public let scope: WorkspaceGraphScope
    public let nodes: [WorkspaceGraphNode]
    public let edges: [WorkspaceGraphEdge]
    public let counts: WorkspaceGraphCounts
    public let nextCursor: String?
    public let complete: Bool
    public let extensions: [String: JSONValue]
}
public struct WorkspaceGraphScope: Decodable {
    public let kind, account: String
    public let sources, excluded: [String]
}
public struct WorkspaceGraphCounts: Decodable {
    public let nodes, edges, files, parts, unread, issues: Int64
}
public struct WorkspaceGraphNode: Decodable {
    public let id, kind, label, modality, availability, reading, detail: String
    public let artifact: WorkspacePlanArtifact?
    public let locator: WorkspaceGraphLocator
    public let provenance: WorkspaceGraphProvenance
}
public struct WorkspaceGraphLocator: Decodable {
    public let work, upload, path: String?
    public let ordinal: Int64?
    public let location: [String: JSONValue]
}
public struct WorkspaceGraphProvenance: Decodable {
    public let schemaId, schemaVersion, producer, model, transform, fidelity: String?
}
public struct WorkspaceGraphEdge: Decodable {
    public let id, source, target, kind, basis, targetStatus: String
    public let predicate: String?
}
