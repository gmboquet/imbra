import Foundation

public protocol ProjectDatasetValue: Decodable {
    static var schemaDefinition: String { get }
}

public enum ProjectDatasetContracts {
    public static func decode<T: ProjectDatasetValue>(_ type: T.Type, from data: Data) throws -> T {
        let canonical = try validate(data, definition: T.schemaDefinition)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(type, from: canonical)
    }

    /// Dynamic envelopes retain exact nested records after the same strict schema validation.
    public static func decode(from data: Data, definition: String) throws -> JSONValue {
        return try CanonicalJSON.decode(validate(data, definition: definition))
    }

    private static func validate(_ data: Data, definition: String) throws -> Data {
        guard data.count <= 8 * 1024 * 1024 else { throw ContractError("dataset document exceeds 8 MiB") }
        let canonical = try CanonicalJSON.encode(CanonicalJSON.decode(data))
        guard let schema = Bundle.module.url(forResource: "project-dataset.schema", withExtension: "json") else {
            throw ContractError("bundled dataset schema is unavailable")
        }
        let store = SchemaStore(directory: schema.deletingLastPathComponent())
        guard definition.hasPrefix("dataset_"), !definition.contains("/"), !definition.contains("~") else {
            throw ContractError("unsupported dataset definition")
        }
        let errors = try validateSchema(RawJSON.parse(canonical), schemaFile: "project-dataset.schema.json",
                                       pointer: "#/$defs/\(definition)", store: store)
        guard errors.isEmpty else { throw ContractError(errors.prefix(10).joined(separator: "; ")) }
        return canonical
    }
}
