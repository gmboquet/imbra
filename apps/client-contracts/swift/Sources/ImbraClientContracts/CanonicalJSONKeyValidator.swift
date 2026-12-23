import Foundation

/// Validate raw JSON object-key identity before Foundation materializes a
/// dictionary. Foundation dictionaries use canonical-equivalent `String`
/// equality, so validation after materialization is too late to detect two
/// byte-distinct keys that collapse under NFC normalization.
enum CanonicalJSONKeyValidator {
    static func validate(_ data: Data) throws {
        guard let text = String(data: data, encoding: .utf8) else {
            throw CanonicalJSONError.malformedInput
        }
        var parser = CanonicalJSONRawParser(text)
        try parser.parseDocument()
    }
}

private struct CanonicalJSONRawParser {
    private let scalars: [UnicodeScalar]
    private var index = 0

    init(_ text: String) {
        scalars = Array(text.unicodeScalars)
    }

    mutating func parseDocument() throws {
        skipWhitespace()
        try parseValue()
        skipWhitespace()
        guard index == scalars.count else {
            throw CanonicalJSONError.malformedInput
        }
    }

    private mutating func parseValue() throws {
        guard let scalar = current else {
            throw CanonicalJSONError.malformedInput
        }
        switch scalar {
        case "{":
            try parseObject()
        case "[":
            try parseArray()
        case "\"":
            _ = try parseString()
        case "t":
            try consumeLiteral("true")
        case "f":
            try consumeLiteral("false")
        case "n":
            try consumeLiteral("null")
        case "-", "0"..."9":
            try parseNumber()
        default:
            throw CanonicalJSONError.malformedInput
        }
    }

    private mutating func parseObject() throws {
        try consume("{")
        skipWhitespace()
        if consumeIf("}") { return }

        var normalizedKeys: Set<String> = []
        while true {
            guard current == "\"" else {
                throw CanonicalJSONError.malformedInput
            }
            let key = try parseString().precomposedStringWithCanonicalMapping
            guard normalizedKeys.insert(key).inserted else {
                throw CanonicalJSONError.duplicateKeyAfterNormalization
            }
            skipWhitespace()
            try consume(":")
            skipWhitespace()
            try parseValue()
            skipWhitespace()
            if consumeIf("}") { return }
            try consume(",")
            skipWhitespace()
        }
    }

    private mutating func parseArray() throws {
        try consume("[")
        skipWhitespace()
        if consumeIf("]") { return }
        while true {
            try parseValue()
            skipWhitespace()
            if consumeIf("]") { return }
            try consume(",")
            skipWhitespace()
        }
    }

    private mutating func parseString() throws -> String {
        try consume("\"")
        var decoded = String.UnicodeScalarView()
        while let scalar = current {
            index += 1
            if scalar == "\"" {
                return String(decoded)
            }
            if scalar == "\\" {
                guard let escaped = current else {
                    throw CanonicalJSONError.malformedInput
                }
                index += 1
                switch escaped {
                case "\"", "\\", "/":
                    decoded.append(escaped)
                case "b":
                    decoded.append(UnicodeScalar(0x08)!)
                case "f":
                    decoded.append(UnicodeScalar(0x0C)!)
                case "n":
                    decoded.append(UnicodeScalar(0x0A)!)
                case "r":
                    decoded.append(UnicodeScalar(0x0D)!)
                case "t":
                    decoded.append(UnicodeScalar(0x09)!)
                case "u":
                    try appendUnicodeEscape(to: &decoded)
                default:
                    throw CanonicalJSONError.malformedInput
                }
            } else {
                guard scalar.value >= 0x20 else {
                    throw CanonicalJSONError.malformedInput
                }
                decoded.append(scalar)
            }
        }
        throw CanonicalJSONError.malformedInput
    }

    private mutating func appendUnicodeEscape(
        to decoded: inout String.UnicodeScalarView
    ) throws {
        let first = try readHexQuad()
        if (0xD800...0xDBFF).contains(first) {
            try consume("\\")
            try consume("u")
            let second = try readHexQuad()
            guard (0xDC00...0xDFFF).contains(second) else {
                throw CanonicalJSONError.malformedInput
            }
            let value = 0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00)
            guard let scalar = UnicodeScalar(value) else {
                throw CanonicalJSONError.malformedInput
            }
            decoded.append(scalar)
        } else {
            guard
                !(0xDC00...0xDFFF).contains(first),
                let scalar = UnicodeScalar(first)
            else {
                throw CanonicalJSONError.malformedInput
            }
            decoded.append(scalar)
        }
    }

    private mutating func readHexQuad() throws -> UInt32 {
        var result: UInt32 = 0
        for _ in 0..<4 {
            guard let scalar = current, let digit = hexadecimalValue(scalar) else {
                throw CanonicalJSONError.malformedInput
            }
            result = result * 16 + digit
            index += 1
        }
        return result
    }

    private func hexadecimalValue(_ scalar: UnicodeScalar) -> UInt32? {
        switch scalar.value {
        case 0x30...0x39:
            return scalar.value - 0x30
        case 0x41...0x46:
            return scalar.value - 0x41 + 10
        case 0x61...0x66:
            return scalar.value - 0x61 + 10
        default:
            return nil
        }
    }

    private mutating func parseNumber() throws {
        _ = consumeIf("-")
        if consumeIf("0") {
            if let scalar = current, ("0"..."9").contains(scalar) {
                throw CanonicalJSONError.malformedInput
            }
        } else {
            guard let scalar = current, ("1"..."9").contains(scalar) else {
                throw CanonicalJSONError.malformedInput
            }
            consumeDigits()
        }
        if consumeIf(".") {
            guard let scalar = current, ("0"..."9").contains(scalar) else {
                throw CanonicalJSONError.malformedInput
            }
            consumeDigits()
        }
        if consumeIf("e") || consumeIf("E") {
            _ = consumeIf("+") || consumeIf("-")
            guard let scalar = current, ("0"..."9").contains(scalar) else {
                throw CanonicalJSONError.malformedInput
            }
            consumeDigits()
        }
    }

    private mutating func consumeDigits() {
        while let scalar = current, ("0"..."9").contains(scalar) {
            index += 1
        }
    }

    private mutating func consumeLiteral(_ value: String) throws {
        for scalar in value.unicodeScalars {
            try consume(scalar)
        }
    }

    private mutating func consume(_ expected: UnicodeScalar) throws {
        guard current == expected else {
            throw CanonicalJSONError.malformedInput
        }
        index += 1
    }

    private mutating func consumeIf(_ expected: UnicodeScalar) -> Bool {
        guard current == expected else { return false }
        index += 1
        return true
    }

    private mutating func skipWhitespace() {
        while let scalar = current, [" ", "\t", "\n", "\r"].contains(scalar) {
            index += 1
        }
    }

    private var current: UnicodeScalar? {
        index < scalars.count ? scalars[index] : nil
    }
}
