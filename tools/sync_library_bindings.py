"""Generate typed Library and chat values from the pinned workspace schema."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "contracts/upstream/imbra/v1/workspace.schema.json"


def pascal(value: str) -> str:
    return "".join(part[:1].upper() + part[1:] for part in value.split("_"))


def render(schema: dict, prefix: str = "library") -> tuple[str, str]:
    definitions = {key: value for key, value in schema["$defs"].items() if key.startswith(prefix + "_")}
    swift = {}

    def variants(value: dict) -> list[tuple[str, str]]:
        """Only named, uniquely tagged alternatives become public Swift enums."""
        choices = value.get("anyOf", [])
        result = []
        for choice in choices:
            reference = choice.get("$ref", "").rsplit("/", 1)[-1]
            target = definitions.get(reference, {})
            tag = target.get("properties", {}).get("kind", {}).get("const")
            if not isinstance(tag, str) or "kind" not in target.get("required", []):
                return []
            result.append((tag, pascal(reference)))
        return result if len(result) > 1 and len({tag for tag, _ in result}) == len(result) else []

    def ts_type(value: dict) -> str:
        if "$ref" in value:
            name = value["$ref"].rsplit("/", 1)[-1]
            return {"plan_artifact": "ArtifactRef", "extensions": "Extensions"}.get(name, pascal(name))
        if "const" in value:
            return json.dumps(value["const"])
        if "enum" in value:
            return " | ".join(json.dumps(item) for item in value["enum"])
        if "anyOf" in value:
            return " | ".join(ts_type(item) for item in value["anyOf"])
        kind = value["type"]
        if kind in {"string", "boolean", "null"}:
            return kind
        if kind in {"integer", "number"}:
            return "number"
        if kind == "array":
            return f"Array<{ts_type(value['items'])}>"
        if kind == "object":
            if "properties" not in value:
                return f"Record<string, {ts_type(value['additionalProperties'])}>"
            required = set(value.get("required", ()))
            return "{ " + " ".join(f"{key}{'' if key in required else '?'}: {ts_type(item)};"
                                    for key, item in value["properties"].items()) + " }"
        raise ValueError(f"unsupported Library schema kind: {kind}")

    def swift_type(value: dict, name: str) -> str:
        if "$ref" in value:
            reference = value["$ref"].rsplit("/", 1)[-1]
            return {"plan_artifact": "WorkspacePlanArtifact", "extensions": "[String: JSONValue]"}.get(
                reference, pascal(reference))
        if "const" in value:
            return "String" if isinstance(value["const"], str) else "Int64"
        if "enum" in value:
            return "String"
        if "anyOf" in value:
            choices = variants(value)
            if choices:
                definition = next(key for key in definitions if pascal(key) == name)
                lines = [f"public enum {name}: WorkspaceValue {{",
                         f'    public static let schemaDefinition = "{definition}"']
                for tag, target in choices:
                    lines.append(f"    case `{tag}`({target})")
                lines.extend(["    private enum CodingKeys: String, CodingKey { case kind }",
                              "    public init(from decoder: Decoder) throws {",
                              "        let container = try decoder.container(keyedBy: CodingKeys.self)",
                              "        switch try container.decode(String.self, forKey: .kind) {"])
                for tag, target in choices:
                    lines.append(f'        case "{tag}": self = .`{tag}`(try {target}(from: decoder))')
                lines.extend(['        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "Unsupported message kind")',
                              "        }", "    }", "}"])
                swift[name] = "\n".join(lines)
                return name
            non_null = [item for item in value["anyOf"] if item.get("type") != "null"]
            if len(non_null) == 1 and len(value["anyOf"]) == 2:
                return swift_type(non_null[0], name) + "?"
            return "JSONValue"
        kind = value["type"]
        if kind == "null":
            return "JSONValue"
        if kind in {"string", "boolean", "integer", "number"}:
            return {"string": "String", "boolean": "Bool", "integer": "Int64", "number": "Double"}[kind]
        if kind == "array":
            return "[" + swift_type(value["items"], name + "Element") + "]"
        if kind == "object":
            if "properties" not in value:
                return "[String: " + swift_type(value["additionalProperties"], name + "Value") + "]"
            if name not in swift:
                swift[name] = ""  # Reserve before recursively rendering nested structures.
                required = set(value.get("required", ()))
                definition = next((key for key in definitions if pascal(key) == name), None)
                envelope = definition and "schema_version" in value["properties"]
                lines = [f"public struct {name}: {'WorkspaceValue' if envelope else 'Decodable'} {{"]
                if envelope:
                    lines.append(f'    public static let schemaDefinition = "{definition}"')
                for key, item in value["properties"].items():
                    field = pascal(key)
                    field = field[:1].lower() + field[1:]
                    item_type = swift_type(item, name + pascal(key))
                    if key not in required and not item_type.endswith("?"):
                        item_type += "?"
                    lines.append(f"    public let {field}: {item_type}")
                swift[name] = "\n".join([*lines, "}"])
            return name
        raise ValueError(f"unsupported Library schema kind: {kind}")

    ts = ['// Generated by tools/sync_library_bindings.py from the pinned workspace schema.',
          'import type { ArtifactRef, Extensions } from "./models.js";', ""]
    mapping = []
    for definition, value in definitions.items():
        name = pascal(definition)
        ts.append(f"export type {name} = {ts_type(value)};")
        swift_type(value, name)
        if "schema_version" in value.get("properties", {}) or variants(value):
            mapping.append(f"  {definition}: {name};")
    ts.extend(["", f"export interface {pascal(prefix)}Types {{", *mapping, "}", ""])
    return "\n".join(ts), "// Generated by tools/sync_library_bindings.py from the pinned workspace schema.\n" \
        + "import Foundation\n\n" + "\n\n".join(swift.values()) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    outputs = {}
    for prefix in ("library", "chat"):
        typescript, swift = render(json.loads(SCHEMA.read_text()), prefix)
        outputs[ROOT / f"apps/client-contracts/typescript/src/{prefix}.ts"] = typescript
        outputs[ROOT / f"apps/client-contracts/swift/Sources/ImbraClientContracts/{pascal(prefix)}.swift"] = swift
    for path, value in outputs.items():
        if args.check:
            if not path.exists() or path.read_text() != value:
                raise SystemExit(f"stale Library contract binding: {path.relative_to(ROOT)}")
        else:
            path.write_text(value)


if __name__ == "__main__":
    main()
