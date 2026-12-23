import CoreFoundation
import Foundation

public enum CanonicalJSONError: Error, Equatable {
    case unsupportedValue
    case nonFiniteNumber
    case unsafeInteger
    case malformedInput
    case duplicateKeyAfterNormalization
}

/// Lossless bridge for the canonical JSON value model.
///
/// `JSONDecoder` intentionally exposes semantic Codable values and may treat
/// the JSON tokens `1` and `1.0` as the same integer. Hash-sensitive callers
/// use this bridge, which retains integer and floating tokens separately.
public enum CanonicalJSON {
    public static let maximumSafeInteger: Int64 = 9_007_199_254_740_991

    public static func decode(_ data: Data) throws -> JSONValue {
        try CanonicalJSONKeyValidator.validate(data)
        let object = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        return try convert(object)
    }

    /// Decode an untrusted Codable contract only after raw object-key
    /// validation. Calling `JSONDecoder` directly cannot detect keys that
    /// Foundation collapses under canonical-equivalent `String` equality.
    public static func decode<T: Decodable>(
        _ type: T.Type,
        from data: Data,
        using decoder: JSONDecoder = JSONDecoder()
    ) throws -> T {
        try CanonicalJSONKeyValidator.validate(data)
        return try decoder.decode(type, from: data)
    }

    public static func encode(_ value: JSONValue) throws -> Data {
        Data(try render(value).utf8)
    }

    private static func convert(_ value: Any) throws -> JSONValue {
        if value is NSNull { return .null }
        if let value = value as? NSNumber {
            if CFGetTypeID(value) == CFBooleanGetTypeID() {
                return .bool(value.boolValue)
            }
            let code = String(cString: value.objCType)
            if ["f", "d"].contains(code) {
                let number = value.doubleValue
                guard number.isFinite else { throw CanonicalJSONError.nonFiniteNumber }
                return .number(number == 0 ? 0 : number)
            }
            let integer = value.int64Value
            guard integer >= -maximumSafeInteger, integer <= maximumSafeInteger else {
                throw CanonicalJSONError.unsafeInteger
            }
            return .integer(integer)
        }
        if let value = value as? String { return .string(value.precomposedStringWithCanonicalMapping) }
        if let value = value as? [Any] {
            return .array(try value.map(convert))
        }
        if let value = value as? [String: Any] {
            return .object(try value.mapValues(convert))
        }
        throw CanonicalJSONError.unsupportedValue
    }

    private static func render(_ value: JSONValue) throws -> String {
        switch value {
        case .null:
            return "null"
        case .bool(let item):
            return item ? "true" : "false"
        case .integer(let item):
            guard item >= -maximumSafeInteger, item <= maximumSafeInteger else {
                throw CanonicalJSONError.unsafeInteger
            }
            return String(item)
        case .number(let item):
            guard item.isFinite else { throw CanonicalJSONError.nonFiniteNumber }
            return String(item == 0 ? 0.0 : item)
        case .string(let item):
            let normalized = item.precomposedStringWithCanonicalMapping
            let data = try JSONSerialization.data(
                withJSONObject: normalized,
                options: [.fragmentsAllowed, .withoutEscapingSlashes]
            )
            guard let rendered = String(data: data, encoding: .utf8) else {
                throw CanonicalJSONError.unsupportedValue
            }
            return rendered
        case .array(let items):
            return "[" + (try items.map(render).joined(separator: ",")) + "]"
        case .object(let items):
            let keys = items.keys.sorted { left, right in
                left.utf8.lexicographicallyPrecedes(right.utf8)
            }
            return "{" + (try keys.map { key in
                let encodedKey = try render(.string(key))
                guard let value = items[key] else {
                    throw CanonicalJSONError.unsupportedValue
                }
                return encodedKey + ":" + (try render(value))
            }.joined(separator: ",")) + "}"
        }
    }
}
