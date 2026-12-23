import Foundation

public protocol MeetingValue: Decodable {
    static var schemaDefinition: String { get }
}

public enum MeetingContracts {
    /// Preserve canonical extension data and reject unsupported versions or client-granted authority.
    public static func decode<T: MeetingValue>(_ type: T.Type, from data: Data) throws -> T {
        guard data.count <= 8 * 1024 * 1024 else { throw ContractError("meeting document exceeds 8 MiB") }
        let canonical = try CanonicalJSON.encode(CanonicalJSON.decode(data))
        guard let schema = Bundle.module.url(forResource: "meeting.schema", withExtension: "json") else {
            throw ContractError("bundled meeting schema is unavailable")
        }
        let errors = try validateSchema(RawJSON.parse(canonical), schemaFile: "meeting.schema.json",
                                       pointer: "#/$defs/\(T.schemaDefinition)",
                                       store: SchemaStore(directory: schema.deletingLastPathComponent()))
        guard errors.isEmpty else { throw ContractError(errors.prefix(10).joined(separator: "; ")) }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(type, from: canonical)
    }
}
