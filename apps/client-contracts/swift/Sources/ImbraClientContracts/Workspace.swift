import Foundation

public protocol WorkspaceValue: Decodable {
    static var schemaDefinition: String { get }
}

public enum WorkspaceContracts {
    /// Validate raw keys, safe integers, required fields, versions and extensions before decoding.
    public static func decode<T: WorkspaceValue>(_ type: T.Type, from data: Data) throws -> T {
        guard data.count <= 8 * 1024 * 1024 else { throw ContractError("workspace document exceeds 8 MiB") }
        let canonical = try CanonicalJSON.encode(CanonicalJSON.decode(data))
        guard let schema = Bundle.module.url(forResource: "workspace.schema", withExtension: "json") else {
            throw ContractError("bundled workspace schema is unavailable")
        }
        let errors = try validateSchema(RawJSON.parse(canonical), schemaFile: "workspace.schema.json",
                                       pointer: "#/$defs/\(T.schemaDefinition)",
                                       store: SchemaStore(directory: schema.deletingLastPathComponent()))
        guard errors.isEmpty else { throw ContractError(errors.prefix(10).joined(separator: "; ")) }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(type, from: canonical)
    }
}

public struct WorkspaceResourceLimit: Codable {
    public let unit: String
    public let ceiling: Int64
    public let renewable: Bool
}

public struct WorkspaceResourceBalanceLine: Decodable {
    public let unit: String
    public let ceiling: Int64
    public let renewable: Bool
    public let reserved, spent, available: Int64
}

public struct WorkspaceResourceBalance: Decodable {
    public let account: String
    public let revision: Int64
    public let resources: [String: WorkspaceResourceBalanceLine]
}

public struct WorkspacePolicy: WorkspaceValue {
    public static let schemaDefinition = "workspace_policy"
    public let schemaVersion, principal: String
    public let account: WorkspaceResourceBalance
    public let maxActive, maxOutstanding: Int64
    public let canManage, canDispatch: Bool
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProjectCreate: WorkspaceValue {
    public static let schemaDefinition = "project_create"
    public let schemaVersion, id, title: String
    public let limits: [String: WorkspaceResourceLimit]
    public let maxActive, maxOutstanding: Int64
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProjectSummary: Decodable {
    public let id, title, state: String
    public let revision, maxActive, maxOutstanding: Int64
}

public struct WorkspaceProjectList: WorkspaceValue {
    public static let schemaDefinition = "project_list"
    public let schemaVersion: String
    public let items: [WorkspaceProjectSummary]
    public let nextCursor: String?
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProjectDetail: WorkspaceValue {
    public static let schemaDefinition = "project_detail"
    public let schemaVersion: String
    public let project: WorkspaceProjectSummary
    public let counts: [String: Int64]
    public let balance, parentBalance: WorkspaceResourceBalance
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProjectTask: Decodable {
    public let sequence: Int64
    public let id, title, milestone, state: String
    public let due, assignee, error, result: String?
}

public struct WorkspaceTaskPage: WorkspaceValue {
    public static let schemaDefinition = "task_page"
    public let schemaVersion: String
    public let items: [WorkspaceProjectTask]
    public let nextCursor: Int64?
    public let extensions: [String: JSONValue]
}

public struct WorkspaceResultRequest: WorkspaceValue {
    public static let schemaDefinition = "result_request"
    public let schemaVersion, task: String
    public let extensions: [String: JSONValue]
}

public struct WorkspaceResultPreviewRequest: WorkspaceValue {
    public static let schemaDefinition = "result_preview_request"
    public let schemaVersion, task, role: String
    public let index: Int64
    public let extensions: [String: JSONValue]
}

public struct WorkspaceTaskResult: WorkspaceValue {
    public static let schemaDefinition = "task_result"
    public let schemaVersion, project, task, status: String
    public let output: WorkspacePlanArtifact?
    public let evidence: [WorkspacePlanArtifact]
    public let limitations, unresolved: [String]
    public let extensions: [String: JSONValue]
}

public struct WorkspaceResultPreview: WorkspaceValue {
    public static let schemaDefinition = "result_preview"
    public let schemaVersion, project, task, role, format: String
    public let index: Int64
    public let artifact: WorkspacePlanArtifact
    public let content: String?
    public let extensions: [String: JSONValue]
}

public struct WorkspaceHumanRecord: Decodable {
    public let project, task, actor, note, completedAt: String
    public let planRevision: Int64
    public let evidence: [WorkspacePlanArtifact]
    public let receipt: WorkspacePlanArtifact
}

public struct WorkspaceHumanCompletion: WorkspaceValue {
    public static let schemaDefinition = "human_completion"
    public let schemaVersion, project, task, actor, note, completedAt: String
    public let planRevision: Int64
    public let evidence: [WorkspacePlanArtifact]
    public let receipt: WorkspacePlanArtifact
    public let extensions: [String: JSONValue]
}

public struct WorkspaceHumanRequest: WorkspaceValue {
    public static let schemaDefinition = "human_completion_request"
    public let schemaVersion, task, request, note: String
    public let planRevision: Int64
    public let evidence: [WorkspacePlanArtifact]
    public let extensions: [String: JSONValue]
}

public struct WorkspaceHumanTask: Decodable {
    public let task: String
    public let completion: WorkspaceHumanRecord?
    public let waitingFor: [String]
    public let canComplete: Bool
}

public struct WorkspaceHumanTaskPage: WorkspaceValue {
    public static let schemaDefinition = "human_task_page"
    public let schemaVersion, project: String
    public let planRevision: Int64
    public let items: [WorkspaceHumanTask]
    public let nextCursor: Int64?
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProjectChange: Decodable {
    public let revision: Int64
    public let request, digest: String
    public let detail: [String: JSONValue]
}

public struct WorkspaceChangePage: WorkspaceValue {
    public static let schemaDefinition = "change_page"
    public let schemaVersion: String
    public let items: [WorkspaceProjectChange]
    public let nextCursor: Int64?
    public let extensions: [String: JSONValue]
}

public struct WorkspaceRevision: WorkspaceValue {
    public static let schemaDefinition = "revision_result"
    public let schemaVersion: String
    public let revision: Int64
    public let extensions: [String: JSONValue]
}

public struct WorkspacePulse: WorkspaceValue {
    public static let schemaDefinition = "pulse_result"
    public let schemaVersion: String
    public let after, remainingCancellations: Int64
    public let extensions: [String: JSONValue]
}

public struct WorkspaceDispatch: WorkspaceValue {
    public static let schemaDefinition = "dispatch_result"
    public let schemaVersion: String
    public let outcomes: [String: String]
    public let extensions: [String: JSONValue]
}

public struct WorkspacePlanMilestone: Decodable {
    public let id, title: String
    public let due: String?
}

public struct WorkspacePlannedTask: Decodable {
    public let id, title, instructions, kind: String
    public let assignee, milestone, due: String?
    public let dependencies: [String]
    public let resources: [String: Int64]
}

public struct WorkspacePlanArtifact: Decodable {
    public let artifactId, schemaId, schemaVersion, contentSha256, mediaType: String
    public let revision: Int64
    public let sizeBytes: Int64?
}

public struct WorkspaceProjectPlan: WorkspaceValue {
    public static let schemaDefinition = "plan_document"
    public let schemaVersion, objective, strategy: String
    public let criteria: [String]
    public let milestones: [WorkspacePlanMilestone]
    public let tasks: [WorkspacePlannedTask]
    public let sources: [WorkspacePlanArtifact]
    public let extensions: [String: JSONValue]
}

public struct WorkspacePlanSnapshot: WorkspaceValue {
    public static let schemaDefinition = "plan_snapshot"
    public let schemaVersion, project: String
    public let revision: Int64
    public let digest, author: String?
    public let plan: WorkspaceProjectPlan?
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProgramRequest: WorkspaceValue {
    public static let schemaDefinition = "program_request"
    public let schemaVersion, request: String
    public let expectedRevision, planRevision: Int64
    public let programs: [String: WorkspacePlanArtifact]
    public let extensions: [String: JSONValue]
}

public struct WorkspaceProgramResult: WorkspaceValue {
    public static let schemaDefinition = "program_result"
    public let schemaVersion, project: String
    public let revision, planRevision: Int64
    public let tasks: [String: String]
    public let extensions: [String: JSONValue]
}
