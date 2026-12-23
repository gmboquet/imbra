"""A minimal, dependency-free validator for the JSON Schema subset used by protocols/v1.

Imbra's Language component is a dependency floor: it may not require a
third-party ``jsonschema`` package to prove its own published wire contracts
are self-consistent. This module implements exactly the JSON Schema
(2020-12) keyword subset ``protocols/v1/*.schema.json`` files use --
nothing more. It is not a general-purpose JSON Schema implementation and
does not attempt draft compliance for keywords the protocol schemas do not
use (``patternProperties``, ``prefixItems``, ``$anchor``, ``$dynamicRef``,
``not``, numeric ``multipleOf``, string ``format`` beyond what a schema's
own ``pattern`` already encodes, and so on).

Supported keywords: ``type`` (string or array of strings), ``const``,
``enum``, ``properties``, ``required``, ``additionalProperties`` (bool or
schema), ``minProperties``, ``maxProperties``, ``propertyNames``, ``items``
(a single schema applied to every element), ``minItems``, ``maxItems``,
``uniqueItems``, ``contains``, ``minLength``, ``maxLength``, ``pattern``
(unanchored search, matching the JSON Schema specification -- every pattern
in this repository's schemas is already explicitly ``^``/``$`` anchored
where full-string matching is intended), ``minimum``, ``maximum``, ``$ref``
(same-document ``#/$defs/...`` and cross-file ``other.schema.json#/$defs/...``),
``allOf``, ``anyOf``, ``oneOf``, ``not``, and ``if``/``then``/``else``.

``$ref`` is resolved on its own: this repository's schemas never mix ``$ref``
with sibling keywords in the same schema object, so siblings alongside a
``$ref`` are intentionally ignored rather than given a (here, ambiguous)
draft-2019-09-or-later interpretation.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

JsonValue = Any


class SchemaStore:
    """Loads and caches sibling ``*.schema.json`` files from one directory."""

    def __init__(self, directory: Path) -> None:
        self._directory = directory
        self._cache: dict[str, JsonValue] = {}

    def load(self, filename: str) -> JsonValue:
        if filename not in self._cache:
            path = self._directory / filename
            self._cache[filename] = json.loads(path.read_text())
        return self._cache[filename]


def validate(instance: JsonValue, *, schema_file: str, pointer: str, store: SchemaStore) -> list[str]:
    """Validate ``instance`` against ``pointer`` (e.g. ``#/$defs/problem``) in ``schema_file``.

    Returns a list of human-readable error messages; an empty list means
    ``instance`` is valid.
    """

    schema = _resolve_pointer(store.load(schema_file), pointer)
    errors: list[str] = []
    _check(instance, schema, store=store, base=schema_file, path="$", errors=errors)
    return errors


def is_valid(instance: JsonValue, *, schema_file: str, pointer: str, store: SchemaStore) -> bool:
    return not validate(instance, schema_file=schema_file, pointer=pointer, store=store)


def get_definition(store: SchemaStore, schema_file: str, pointer: str) -> JsonValue:
    """Return the raw schema object at ``pointer`` in ``schema_file`` (e.g. for field-parity checks)."""

    return _resolve_pointer(store.load(schema_file), pointer)


def _resolve_pointer(document: JsonValue, pointer: str) -> JsonValue:
    if not pointer or pointer == "#":
        return document
    if pointer.startswith("#"):
        pointer = pointer[1:]
    if not pointer:
        return document
    if not pointer.startswith("/"):
        raise ValueError(f"unsupported JSON pointer: {pointer!r}")
    current = document
    for raw_segment in pointer.split("/")[1:]:
        segment = raw_segment.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict):
            if segment not in current:
                raise KeyError(f"pointer segment {segment!r} not found in {pointer!r}")
            current = current[segment]
        elif isinstance(current, list):
            current = current[int(segment)]
        else:
            raise ValueError(f"cannot descend into {type(current).__name__} at segment {segment!r}")
    return current


def _resolve_ref(ref: str, *, store: SchemaStore, base: str) -> tuple[JsonValue, str]:
    file_part, _, pointer = ref.partition("#")
    target_file = file_part or base
    document = store.load(target_file)
    return _resolve_pointer(document, pointer), target_file


_TYPE_CHECKS: dict[str, Any] = {
    "null": lambda value: value is None,
    "boolean": lambda value: isinstance(value, bool),
    "integer": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "number": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    "string": lambda value: isinstance(value, str),
    "array": lambda value: isinstance(value, list),
    "object": lambda value: isinstance(value, dict),
}


def _matches_type(value: JsonValue, expected: str) -> bool:
    check = _TYPE_CHECKS.get(expected)
    if check is None:
        raise ValueError(f"unsupported JSON Schema type: {expected!r}")
    return bool(check(value))


def _same(left: JsonValue, right: JsonValue) -> bool:
    """JSON-equality that does not let ``True``/``False`` collide with ``1``/``0``."""

    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return left == right
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return set(left) == set(right) and all(_same(left[key], right[key]) for key in left)
    if isinstance(left, list):
        return len(left) == len(right) and all(_same(x, y) for x, y in zip(left, right, strict=True))
    return bool(left == right)


def _is_valid_here(instance: JsonValue, schema: JsonValue, *, store: SchemaStore, base: str) -> bool:
    probe: list[str] = []
    _check(instance, schema, store=store, base=base, path="$", errors=probe)
    return not probe


def _check(
    instance: JsonValue,
    schema: JsonValue,
    *,
    store: SchemaStore,
    base: str,
    path: str,
    errors: list[str],
) -> None:
    if isinstance(schema, bool):
        if not schema:
            errors.append(f"{path}: schema `false` never validates")
        return
    if not isinstance(schema, dict):
        raise TypeError(f"schema at {path} must be an object or boolean, got {type(schema).__name__}")

    if "$ref" in schema:
        # This repository's schemas never place sibling keywords next to $ref,
        # so a $ref fully replaces the rest of this schema object.
        target, target_base = _resolve_ref(schema["$ref"], store=store, base=base)
        _check(instance, target, store=store, base=target_base, path=path, errors=errors)
        return

    if "const" in schema and not _same(instance, schema["const"]):
        errors.append(f"{path}: must equal {schema['const']!r}, got {instance!r}")
    if "enum" in schema and not any(_same(instance, item) for item in schema["enum"]):
        errors.append(f"{path}: must be one of {schema['enum']!r}, got {instance!r}")

    expected_type = schema.get("type")
    if expected_type is not None:
        expected_types = expected_type if isinstance(expected_type, list) else [expected_type]
        if not any(_matches_type(instance, item) for item in expected_types):
            errors.append(f"{path}: expected type {expected_type!r}, got {type(instance).__name__}")
            return  # further keyword checks assume the declared shape; a type
            # mismatch already fails validation and would otherwise cascade
            # into confusing (e.g. "properties" on a list) follow-on errors.

    if isinstance(instance, str):
        _check_string(instance, schema, path=path, errors=errors)
    elif isinstance(instance, bool):
        pass  # bool is a subtype of int in Python but never of "number"/"integer" here
    elif isinstance(instance, (int, float)):
        _check_number(instance, schema, path=path, errors=errors)
    elif isinstance(instance, list):
        _check_array(instance, schema, store=store, base=base, path=path, errors=errors)
    elif isinstance(instance, dict):
        _check_object(instance, schema, store=store, base=base, path=path, errors=errors)

    for sub_schema in schema.get("allOf", ()):
        _check(instance, sub_schema, store=store, base=base, path=path, errors=errors)

    any_of = schema.get("anyOf")
    if any_of is not None and not any(_is_valid_here(instance, sub, store=store, base=base) for sub in any_of):
        errors.append(f"{path}: matched none of anyOf")

    one_of = schema.get("oneOf")
    if one_of is not None:
        matches = sum(1 for sub in one_of if _is_valid_here(instance, sub, store=store, base=base))
        if matches != 1:
            errors.append(f"{path}: matched {matches} of oneOf branches, expected exactly 1")

    if "not" in schema and _is_valid_here(instance, schema["not"], store=store, base=base):
        errors.append(f"{path}: must not match the 'not' schema")

    if "if" in schema:
        if _is_valid_here(instance, schema["if"], store=store, base=base):
            if "then" in schema:
                _check(instance, schema["then"], store=store, base=base, path=path, errors=errors)
        elif "else" in schema:
            _check(instance, schema["else"], store=store, base=base, path=path, errors=errors)


def _check_string(instance: str, schema: dict[str, Any], *, path: str, errors: list[str]) -> None:
    min_length = schema.get("minLength")
    if min_length is not None and len(instance) < min_length:
        errors.append(f"{path}: {instance!r} is shorter than minLength {min_length}")
    max_length = schema.get("maxLength")
    if max_length is not None and len(instance) > max_length:
        errors.append(f"{path}: {instance!r} is longer than maxLength {max_length}")
    pattern = schema.get("pattern")
    if pattern is not None and re.search(pattern, instance) is None:
        errors.append(f"{path}: {instance!r} does not match pattern {pattern!r}")


def _check_number(instance: float, schema: dict[str, Any], *, path: str, errors: list[str]) -> None:
    minimum = schema.get("minimum")
    if minimum is not None and instance < minimum:
        errors.append(f"{path}: {instance!r} is below minimum {minimum}")
    maximum = schema.get("maximum")
    if maximum is not None and instance > maximum:
        errors.append(f"{path}: {instance!r} is above maximum {maximum}")


def _check_array(
    instance: list[Any],
    schema: dict[str, Any],
    *,
    store: SchemaStore,
    base: str,
    path: str,
    errors: list[str],
) -> None:
    min_items = schema.get("minItems")
    if min_items is not None and len(instance) < min_items:
        errors.append(f"{path}: has {len(instance)} items, fewer than minItems {min_items}")
    max_items = schema.get("maxItems")
    if max_items is not None and len(instance) > max_items:
        errors.append(f"{path}: has {len(instance)} items, more than maxItems {max_items}")
    if schema.get("uniqueItems"):
        seen: list[Any] = []
        for item in instance:
            if any(_same(item, other) for other in seen):
                errors.append(f"{path}: items must be unique")
                break
            seen.append(item)
    item_schema = schema.get("items")
    if item_schema is not None:
        for index, item in enumerate(instance):
            _check(item, item_schema, store=store, base=base, path=f"{path}[{index}]", errors=errors)
    contains_schema = schema.get("contains")
    if contains_schema is not None and not any(
        _is_valid_here(item, contains_schema, store=store, base=base) for item in instance
    ):
        errors.append(f"{path}: no item matches 'contains'")


def _check_object(
    instance: dict[str, Any],
    schema: dict[str, Any],
    *,
    store: SchemaStore,
    base: str,
    path: str,
    errors: list[str],
) -> None:
    min_properties = schema.get("minProperties")
    if min_properties is not None and len(instance) < min_properties:
        errors.append(f"{path}: has {len(instance)} properties, fewer than minProperties {min_properties}")
    max_properties = schema.get("maxProperties")
    if max_properties is not None and len(instance) > max_properties:
        errors.append(f"{path}: has {len(instance)} properties, more than maxProperties {max_properties}")
    required = schema.get("required", ())
    missing = [name for name in required if name not in instance]
    if missing:
        errors.append(f"{path}: missing required properties {missing}")
    properties = schema.get("properties", {})
    property_names_schema = schema.get("propertyNames")
    if property_names_schema is not None:
        for key in instance:
            _check(
                key,
                property_names_schema,
                store=store,
                base=base,
                path=f"{path} (property name {key!r})",
                errors=errors,
            )
    additional = schema.get("additionalProperties", True)
    if additional is False:
        extra = sorted(key for key in instance if key not in properties)
        if extra:
            errors.append(f"{path}: unexpected properties {extra}")
    for key, value in instance.items():
        child_schema = properties.get(key)
        if child_schema is None and isinstance(additional, dict):
            child_schema = additional
        if child_schema is not None:
            _check(value, child_schema, store=store, base=base, path=f"{path}.{key}", errors=errors)
