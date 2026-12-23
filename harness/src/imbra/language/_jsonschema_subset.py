"""Dependency-free validator for the JSON Schema subset used by protocol v1.

This is deliberately not a general JSON Schema implementation.  It exists so
the installed Language conformance runner can check the released fixture kit
without importing repository tests or adding a runtime dependency.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


class SchemaStore:
    """Load and cache sibling schema documents from one protocol directory."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self._cache: dict[str, Any] = {}

    def load(self, filename: str) -> Any:
        if filename not in self._cache:
            path = self.directory / filename
            self._cache[filename] = json.loads(path.read_text(encoding="utf-8"))
        return self._cache[filename]


def validate(
    instance: Any,
    *,
    schema_file: str,
    pointer: str,
    store: SchemaStore,
) -> tuple[str, ...]:
    """Return stable-path diagnostics; an empty tuple means schema-valid."""

    errors: list[str] = []
    schema = _resolve_pointer(store.load(schema_file), pointer)
    _check(instance, schema, store=store, base=schema_file, path="$", errors=errors)
    return tuple(errors)


def _resolve_pointer(document: Any, pointer: str) -> Any:
    if pointer in ("", "#"):
        return document
    if pointer.startswith("#"):
        pointer = pointer[1:]
    if not pointer.startswith("/"):
        raise ValueError(f"unsupported JSON pointer: {pointer!r}")
    current = document
    for raw in pointer.split("/")[1:]:
        segment = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict):
            current = current[segment]
        elif isinstance(current, list):
            current = current[int(segment)]
        else:
            raise ValueError(f"cannot descend through {type(current).__name__}")
    return current


def _resolve_ref(
    reference: str,
    *,
    store: SchemaStore,
    base: str,
) -> tuple[Any, str]:
    file_part, _, pointer = reference.partition("#")
    target_file = file_part or base
    return _resolve_pointer(store.load(target_file), pointer), target_file


_TYPE_CHECKS = {
    "null": lambda value: value is None,
    "boolean": lambda value: isinstance(value, bool),
    "integer": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "number": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    "string": lambda value: isinstance(value, str),
    "array": lambda value: isinstance(value, list),
    "object": lambda value: isinstance(value, dict),
}


def _same(left: Any, right: Any) -> bool:
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return left == right
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return set(left) == set(right) and all(
            _same(left[key], right[key]) for key in left
        )
    if isinstance(left, list):
        return len(left) == len(right) and all(
            _same(a, b) for a, b in zip(left, right, strict=True)
        )
    return bool(left == right)


def _valid_here(
    instance: Any,
    schema: Any,
    *,
    store: SchemaStore,
    base: str,
) -> bool:
    errors: list[str] = []
    _check(instance, schema, store=store, base=base, path="$", errors=errors)
    return not errors


def _check(
    instance: Any,
    schema: Any,
    *,
    store: SchemaStore,
    base: str,
    path: str,
    errors: list[str],
) -> None:
    if isinstance(schema, bool):
        if not schema:
            errors.append(f"{path}: false schema")
        return
    if not isinstance(schema, dict):
        raise TypeError(f"schema at {path} must be an object or boolean")
    if "$ref" in schema:
        target, target_base = _resolve_ref(schema["$ref"], store=store, base=base)
        _check(
            instance,
            target,
            store=store,
            base=target_base,
            path=path,
            errors=errors,
        )
        return

    if "const" in schema and not _same(instance, schema["const"]):
        errors.append(f"{path}: const mismatch")
    if "enum" in schema and not any(_same(instance, item) for item in schema["enum"]):
        errors.append(f"{path}: enum mismatch")

    expected = schema.get("type")
    if expected is not None:
        expected_types = expected if isinstance(expected, list) else [expected]
        if not any(
            item in _TYPE_CHECKS and _TYPE_CHECKS[item](instance)
            for item in expected_types
        ):
            errors.append(f"{path}: expected type {expected!r}")
            return

    if isinstance(instance, str):
        _check_string(instance, schema, path=path, errors=errors)
    elif isinstance(instance, bool):
        pass
    elif isinstance(instance, (int, float)):
        _check_number(instance, schema, path=path, errors=errors)
    elif isinstance(instance, list):
        _check_array(
            instance,
            schema,
            store=store,
            base=base,
            path=path,
            errors=errors,
        )
    elif isinstance(instance, dict):
        _check_object(
            instance,
            schema,
            store=store,
            base=base,
            path=path,
            errors=errors,
        )

    for branch in schema.get("allOf", ()):
        _check(instance, branch, store=store, base=base, path=path, errors=errors)
    any_of = schema.get("anyOf")
    if any_of is not None and not any(
        _valid_here(instance, branch, store=store, base=base)
        for branch in any_of
    ):
        errors.append(f"{path}: matched no anyOf branch")
    one_of = schema.get("oneOf")
    if one_of is not None:
        matches = sum(
            _valid_here(instance, branch, store=store, base=base)
            for branch in one_of
        )
        if matches != 1:
            errors.append(f"{path}: matched {matches} oneOf branches")
    if "not" in schema and _valid_here(
        instance,
        schema["not"],
        store=store,
        base=base,
    ):
        errors.append(f"{path}: matched prohibited schema")
    if "if" in schema:
        if _valid_here(instance, schema["if"], store=store, base=base):
            if "then" in schema:
                _check(
                    instance,
                    schema["then"],
                    store=store,
                    base=base,
                    path=path,
                    errors=errors,
                )
        elif "else" in schema:
            _check(
                instance,
                schema["else"],
                store=store,
                base=base,
                path=path,
                errors=errors,
            )


def _check_string(
    instance: str,
    schema: dict[str, Any],
    *,
    path: str,
    errors: list[str],
) -> None:
    if len(instance) < schema.get("minLength", 0):
        errors.append(f"{path}: below minLength")
    maximum = schema.get("maxLength")
    if maximum is not None and len(instance) > maximum:
        errors.append(f"{path}: above maxLength")
    pattern = schema.get("pattern")
    if pattern is not None and re.search(pattern, instance) is None:
        errors.append(f"{path}: pattern mismatch")


def _check_number(
    instance: int | float,
    schema: dict[str, Any],
    *,
    path: str,
    errors: list[str],
) -> None:
    minimum = schema.get("minimum")
    if minimum is not None and instance < minimum:
        errors.append(f"{path}: below minimum")
    maximum = schema.get("maximum")
    if maximum is not None and instance > maximum:
        errors.append(f"{path}: above maximum")
    exclusive_minimum = schema.get("exclusiveMinimum")
    if exclusive_minimum is not None and instance <= exclusive_minimum:
        errors.append(f"{path}: below exclusiveMinimum")
    exclusive_maximum = schema.get("exclusiveMaximum")
    if exclusive_maximum is not None and instance >= exclusive_maximum:
        errors.append(f"{path}: above exclusiveMaximum")


def _check_array(
    instance: list[Any],
    schema: dict[str, Any],
    *,
    store: SchemaStore,
    base: str,
    path: str,
    errors: list[str],
) -> None:
    if len(instance) < schema.get("minItems", 0):
        errors.append(f"{path}: below minItems")
    maximum = schema.get("maxItems")
    if maximum is not None and len(instance) > maximum:
        errors.append(f"{path}: above maxItems")
    if schema.get("uniqueItems"):
        for index, item in enumerate(instance):
            if any(_same(item, previous) for previous in instance[:index]):
                errors.append(f"{path}: duplicate item")
                break
    item_schema = schema.get("items")
    if item_schema is not None:
        for index, item in enumerate(instance):
            _check(
                item,
                item_schema,
                store=store,
                base=base,
                path=f"{path}[{index}]",
                errors=errors,
            )
    contains = schema.get("contains")
    if contains is not None and not any(
        _valid_here(item, contains, store=store, base=base) for item in instance
    ):
        errors.append(f"{path}: contains mismatch")


def _check_object(
    instance: dict[str, Any],
    schema: dict[str, Any],
    *,
    store: SchemaStore,
    base: str,
    path: str,
    errors: list[str],
) -> None:
    if len(instance) < schema.get("minProperties", 0):
        errors.append(f"{path}: below minProperties")
    maximum = schema.get("maxProperties")
    if maximum is not None and len(instance) > maximum:
        errors.append(f"{path}: above maxProperties")
    missing = [key for key in schema.get("required", ()) if key not in instance]
    if missing:
        errors.append(f"{path}: missing required {missing}")
    properties = schema.get("properties", {})
    property_names = schema.get("propertyNames")
    if property_names is not None:
        for key in instance:
            _check(
                key,
                property_names,
                store=store,
                base=base,
                path=f"{path}.<key>",
                errors=errors,
            )
    additional = schema.get("additionalProperties", True)
    if additional is False:
        extras = sorted(key for key in instance if key not in properties)
        if extras:
            errors.append(f"{path}: unexpected properties {extras}")
    for key, value in instance.items():
        child = properties.get(key)
        if child is None and isinstance(additional, dict):
            child = additional
        if child is not None:
            _check(
                value,
                child,
                store=store,
                base=base,
                path=f"{path}.{key}",
                errors=errors,
            )


__all__ = ["SchemaStore", "validate"]
