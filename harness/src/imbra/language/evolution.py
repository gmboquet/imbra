"""Fail-closed schema evolution for canonical Language values.

Protocol compatibility is explicit: peers advertise exact versions, select an
exact common version, and run only registered migrations.  Extension values are
opaque to this module and survive every conversion byte-for-byte in the
canonical value model.
"""

from __future__ import annotations

import unicodedata
from collections import deque
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from imbra.language import canonical
from imbra.language.model import ContractError

Transform = Callable[[dict[str, Any]], Mapping[str, Any]]
_Path = tuple[str | int, ...]
# A conservative decimal bound that is exactly representable by every
# supported language and can be expressed identically in JSON Schema.
_MAX_VERSION_COMPONENT = 999_999_999_999_999


class SchemaEvolutionError(ContractError):
    """Base class for schema compatibility failures."""


class SchemaNegotiationReason(StrEnum):
    """Stable cross-language categories for negotiation refusal."""

    INVALID_SUPPORT = "invalid_support"
    SCHEMA_MISMATCH = "schema_mismatch"
    PRODUCER_NAMESPACE_UNDECLARED = "producer_namespace_undeclared"
    CONSUMER_NAMESPACE_UNSUPPORTED = "consumer_namespace_unsupported"
    CONSUMER_DOES_NOT_PRESERVE_EXTENSIONS = "consumer_does_not_preserve_extensions"
    NO_EXACT_COMMON_VERSION = "no_exact_common_version"


class SchemaNegotiationError(SchemaEvolutionError):
    """Raised when two endpoints cannot select compatible wire semantics."""

    def __init__(self, reason: SchemaNegotiationReason, message: str) -> None:
        if not isinstance(reason, SchemaNegotiationReason):
            raise TypeError("reason must be a SchemaNegotiationReason")
        super().__init__(message)
        self.reason = reason


class SchemaMigrationError(SchemaEvolutionError):
    """Raised when a document cannot be converted without guessing or loss."""


@dataclass(frozen=True, order=True)
class ProtocolVersion:
    """A strict ``major.minor.patch`` protocol version."""

    major: int
    minor: int
    patch: int

    def __post_init__(self) -> None:
        for component in (self.major, self.minor, self.patch):
            if (
                isinstance(component, bool)
                or not isinstance(component, int)
                or component < 0
                or component > _MAX_VERSION_COMPONENT
            ):
                raise SchemaEvolutionError(
                    "schema version components must be cross-language safe "
                    "non-negative integers"
                )

    @classmethod
    def parse(cls, value: str) -> ProtocolVersion:
        if not isinstance(value, str):
            raise SchemaEvolutionError("schema version must be a string")
        parts = value.split(".")
        if (
            len(parts) != 3
            or any(not part.isascii() or not part.isdigit() for part in parts)
            or any(len(part) > 1 and part.startswith("0") for part in parts)
        ):
            raise SchemaEvolutionError(f"invalid schema version {value!r}; expected major.minor.patch")
        try:
            components = tuple(int(part) for part in parts)
        except (ValueError, OverflowError) as error:
            raise SchemaEvolutionError(f"invalid schema version {value!r}") from error
        if any(component > _MAX_VERSION_COMPONENT for component in components):
            raise SchemaEvolutionError(
                "schema version components must be cross-language safe integers"
            )
        return cls(*components)

    def __str__(self) -> str:
        return f"{self.major}.{self.minor}.{self.patch}"


def _versions(values: Iterable[str], label: str) -> tuple[str, ...]:
    if isinstance(values, (str, bytes)):
        raise SchemaEvolutionError(f"{label} must be a collection of versions")
    try:
        result = tuple(values)
    except TypeError as error:
        raise SchemaEvolutionError(f"{label} must be a collection of versions") from error
    if not result:
        raise SchemaEvolutionError(f"{label} must not be empty")
    if any(not isinstance(value, str) for value in result):
        raise SchemaEvolutionError(f"{label} must contain only strings")
    if len(result) != len(set(result)):
        raise SchemaEvolutionError(f"{label} must contain unique versions")
    for value in result:
        ProtocolVersion.parse(value)
    return result


def _namespaces(values: Iterable[str], label: str) -> frozenset[str]:
    if isinstance(values, (str, bytes)):
        raise SchemaEvolutionError(f"{label} must be a collection of namespace names")
    try:
        items = tuple(values)
    except TypeError as error:
        raise SchemaEvolutionError(
            f"{label} must be a collection of namespace names"
        ) from error
    if any(
        not isinstance(value, str)
        or not value
        or value[0] in " \t\n\r"
        or value[-1] in " \t\n\r"
        or ":" in value
        for value in items
    ):
        raise SchemaEvolutionError(f"{label} contains an invalid namespace")
    normalized = tuple(unicodedata.normalize("NFC", value) for value in items)
    result = frozenset(normalized)
    if len(normalized) != len(result):
        raise SchemaEvolutionError(
            f"{label} must contain unique namespace names after NFC normalization"
        )
    return result


@dataclass(frozen=True)
class SchemaSupport:
    """Versions and extension semantics understood by one protocol endpoint."""

    schema_id: str
    readable_versions: tuple[str, ...]
    writable_versions: tuple[str, ...]
    understood_extension_namespaces: frozenset[str] = frozenset()
    preserves_unknown_extensions: bool = True

    def __post_init__(self) -> None:
        if (
            not isinstance(self.schema_id, str)
            or not self.schema_id
            or self.schema_id[0] in " \t\n\r"
            or self.schema_id[-1] in " \t\n\r"
        ):
            raise SchemaEvolutionError("schema_id must be a non-empty string")
        if not isinstance(self.preserves_unknown_extensions, bool):
            raise SchemaEvolutionError("preserves_unknown_extensions must be a boolean")
        object.__setattr__(
            self,
            "readable_versions",
            _versions(self.readable_versions, "readable_versions"),
        )
        object.__setattr__(
            self,
            "writable_versions",
            _versions(self.writable_versions, "writable_versions"),
        )
        object.__setattr__(
            self,
            "understood_extension_namespaces",
            _namespaces(
                self.understood_extension_namespaces,
                "understood_extension_namespaces",
            ),
        )


@dataclass(frozen=True)
class NegotiatedSchema:
    """The exact wire contract selected for one producer-to-consumer direction."""

    schema_id: str
    version: str
    required_extension_namespaces: frozenset[str] = frozenset()

    def __post_init__(self) -> None:
        if (
            not isinstance(self.schema_id, str)
            or not self.schema_id
            or self.schema_id[0] in " \t\n\r"
            or self.schema_id[-1] in " \t\n\r"
        ):
            raise SchemaEvolutionError("schema_id must be a non-empty string")
        ProtocolVersion.parse(self.version)
        object.__setattr__(
            self,
            "required_extension_namespaces",
            _namespaces(
                self.required_extension_namespaces,
                "required_extension_namespaces",
            ),
        )


def negotiate_schema(
    producer: SchemaSupport,
    consumer: SchemaSupport,
    *,
    required_extension_namespaces: Iterable[str] = (),
) -> NegotiatedSchema:
    """Select the highest exact common version or fail closed.

    A shared major or a nearby minor version is not sufficient: both endpoints
    must explicitly advertise the selected version.  Extension namespaces whose
    meaning is required by the producer must also be understood by the consumer.
    """

    if not isinstance(producer, SchemaSupport) or not isinstance(consumer, SchemaSupport):
        raise SchemaNegotiationError(
            SchemaNegotiationReason.INVALID_SUPPORT,
            "producer and consumer must be SchemaSupport values",
        )
    if producer.schema_id != consumer.schema_id:
        raise SchemaNegotiationError(
            SchemaNegotiationReason.SCHEMA_MISMATCH,
            f"schema mismatch: producer {producer.schema_id!r}, "
            f"consumer {consumer.schema_id!r}",
        )
    try:
        required = _namespaces(
            required_extension_namespaces,
            "required_extension_namespaces",
        )
    except SchemaEvolutionError as error:
        raise SchemaNegotiationError(
            SchemaNegotiationReason.INVALID_SUPPORT,
            str(error),
        ) from error
    undeclared = required - producer.understood_extension_namespaces
    if undeclared:
        raise SchemaNegotiationError(
            SchemaNegotiationReason.PRODUCER_NAMESPACE_UNDECLARED,
            "producer did not declare required extension namespaces: "
            f"{sorted(undeclared)}",
        )
    unsupported = required - consumer.understood_extension_namespaces
    if unsupported:
        raise SchemaNegotiationError(
            SchemaNegotiationReason.CONSUMER_NAMESPACE_UNSUPPORTED,
            "consumer does not understand required extension namespaces: "
            f"{sorted(unsupported)}",
        )
    if not consumer.preserves_unknown_extensions:
        raise SchemaNegotiationError(
            SchemaNegotiationReason.CONSUMER_DOES_NOT_PRESERVE_EXTENSIONS,
            "consumer does not preserve unknown namespaced extensions",
        )
    common = set(producer.writable_versions) & set(consumer.readable_versions)
    if not common:
        raise SchemaNegotiationError(
            SchemaNegotiationReason.NO_EXACT_COMMON_VERSION,
            "no exact common schema version between producer writes and consumer reads",
        )
    selected = max(common, key=ProtocolVersion.parse)
    return NegotiatedSchema(
        schema_id=producer.schema_id,
        version=selected,
        required_extension_namespaces=required,
    )


def _field_names(values: Iterable[str], label: str) -> frozenset[str]:
    if isinstance(values, (str, bytes)):
        raise SchemaEvolutionError(f"{label} must be a collection of field names")
    try:
        result = frozenset(values)
    except TypeError as error:
        raise SchemaEvolutionError(
            f"{label} must be a collection of field names"
        ) from error
    if any(not isinstance(value, str) or not value for value in result):
        raise SchemaEvolutionError(f"{label} contains an invalid field name")
    if "schema_version" in result:
        raise SchemaEvolutionError(f"{label} must not redeclare schema_version")
    return result


@dataclass(frozen=True)
class SchemaVersion:
    """Strict top-level field contract for one canonical schema version."""

    schema_id: str
    version: str
    required_fields: frozenset[str]
    optional_fields: frozenset[str] = frozenset()
    extension_field: str | None = "extensions"
    extension_required: bool = False

    def __post_init__(self) -> None:
        if (
            not isinstance(self.schema_id, str)
            or not self.schema_id
            or self.schema_id.strip() != self.schema_id
        ):
            raise SchemaEvolutionError("schema_id must be a non-empty string")
        ProtocolVersion.parse(self.version)
        required = _field_names(self.required_fields, "required_fields")
        optional = _field_names(self.optional_fields, "optional_fields")
        if required & optional:
            raise SchemaEvolutionError("required_fields and optional_fields must not overlap")
        if self.extension_field is not None:
            if not isinstance(self.extension_field, str) or not self.extension_field:
                raise SchemaEvolutionError("extension_field must be a non-empty string or null")
            if self.extension_field == "schema_version":
                raise SchemaEvolutionError("extension_field must not be schema_version")
            if self.extension_field in required or self.extension_field in optional:
                raise SchemaEvolutionError("extension_field is declared separately from ordinary fields")
        if not isinstance(self.extension_required, bool):
            raise SchemaEvolutionError("extension_required must be a boolean")
        if self.extension_required and self.extension_field is None:
            raise SchemaEvolutionError(
                "extension_required cannot be true when extension_field is null"
            )
        object.__setattr__(self, "required_fields", required)
        object.__setattr__(self, "optional_fields", optional)

    def validate(self, document: Mapping[str, Any]) -> dict[str, Any]:
        """Return a normalized document after strict field and extension checks."""

        if not isinstance(document, Mapping):
            raise SchemaMigrationError("versioned document must be an object")
        try:
            normalized = canonical.normalize(document)
        except canonical.CanonicalizationError as error:
            raise SchemaMigrationError("versioned document is not canonical data") from error
        if not isinstance(normalized, dict):
            raise SchemaMigrationError("versioned document must be an object")
        if normalized.get("schema_version") != self.version:
            raise SchemaMigrationError(
                f"document schema_version must be {self.version!r}, got {normalized.get('schema_version')!r}"
            )
        allowed = set(self.required_fields | self.optional_fields)
        allowed.add("schema_version")
        if self.extension_field is not None:
            allowed.add(self.extension_field)
        required_fields = set(self.required_fields)
        if self.extension_required and self.extension_field is not None:
            required_fields.add(self.extension_field)
        missing = sorted(required_fields - normalized.keys())
        unknown = sorted(normalized.keys() - allowed)
        if missing:
            raise SchemaMigrationError(f"document is missing required fields: {missing}")
        if unknown:
            raise SchemaMigrationError(f"document has unknown non-namespaced fields: {unknown}")
        if self.extension_field is not None:
            _collect_extensions(normalized, extension_field=self.extension_field)
        return normalized


@dataclass(frozen=True)
class SchemaMigration:
    """A directed upgrade and, when supplied, its explicit inverse."""

    schema_id: str
    from_version: str
    to_version: str
    upgrade: Transform
    downgrade: Transform | None = None

    def __post_init__(self) -> None:
        if (
            not isinstance(self.schema_id, str)
            or not self.schema_id
            or self.schema_id.strip() != self.schema_id
        ):
            raise SchemaEvolutionError("migration schema_id must be a non-empty string")
        source = ProtocolVersion.parse(self.from_version)
        target = ProtocolVersion.parse(self.to_version)
        if source >= target:
            raise SchemaEvolutionError("migration to_version must be newer than from_version")
        if not callable(self.upgrade):
            raise SchemaEvolutionError("migration upgrade must be callable")
        if self.downgrade is not None and not callable(self.downgrade):
            raise SchemaEvolutionError("migration downgrade must be callable or null")


def _extension_key(value: str) -> bool:
    namespace, separator, name = value.partition(":")
    return bool(namespace and separator and name)


def _collect_extensions(
    value: Any,
    path: _Path = (),
    *,
    extension_field: str,
) -> dict[_Path, dict[str, Any]]:
    found: dict[_Path, dict[str, Any]] = {}
    if isinstance(value, dict):
        if extension_field in value:
            extensions = value[extension_field]
            if not isinstance(extensions, dict):
                raise SchemaMigrationError(
                    f"{extension_field} at {path or ('$',)} must be an object"
                )
            invalid = sorted(key for key in extensions if not _extension_key(key))
            if invalid:
                raise SchemaMigrationError(
                    f"{extension_field} at {path or ('$',)} contain "
                    f"non-namespaced keys: {invalid}"
                )
            found[path] = canonical.normalize(extensions)
        for key, item in value.items():
            if key != extension_field:
                found.update(
                    _collect_extensions(
                        item,
                        (*path, key),
                        extension_field=extension_field,
                    )
                )
    elif isinstance(value, list):
        for index, item in enumerate(value):
            found.update(
                _collect_extensions(
                    item,
                    (*path, index),
                    extension_field=extension_field,
                )
            )
    return found


def _container_at(value: Any, path: _Path) -> dict[str, Any]:
    current = value
    for part in path:
        if isinstance(part, str) and isinstance(current, dict) and part in current:
            current = current[part]
        elif isinstance(part, int) and isinstance(current, list) and 0 <= part < len(current):
            current = current[part]
        else:
            raise SchemaMigrationError(
                f"migration removed or relocated extension-bearing value at {path or ('$',)}"
            )
    if not isinstance(current, dict):
        raise SchemaMigrationError(
            f"migration changed extension-bearing value at {path or ('$',)} into a non-object"
        )
    return current


def _restore_extensions(
    document: dict[str, Any],
    preserved: Mapping[_Path, dict[str, Any]],
    *,
    extension_field: str,
) -> None:
    for path, original in preserved.items():
        container = _container_at(document, path)
        replacement = container.get(extension_field, {})
        if not isinstance(replacement, dict):
            raise SchemaMigrationError(
                f"migration produced non-object {extension_field} at {path or ('$',)}"
            )
        conflicts = sorted(
            key for key, value in original.items() if key in replacement and replacement[key] != value
        )
        if conflicts:
            raise SchemaMigrationError(
                f"migration changed opaque extension values at {path or ('$',)}: {conflicts}"
            )
        container[extension_field] = {**replacement, **original}


class SchemaEvolution:
    """Registry of strict schemas and explicit, auditable conversion edges."""

    def __init__(self, schemas: Iterable[SchemaVersion]) -> None:
        schema_values = tuple(schemas)
        if not schema_values:
            raise SchemaEvolutionError("at least one schema version is required")
        if any(not isinstance(schema, SchemaVersion) for schema in schema_values):
            raise SchemaEvolutionError("schemas must contain only SchemaVersion values")
        schema_ids = {schema.schema_id for schema in schema_values}
        if len(schema_ids) != 1:
            raise SchemaEvolutionError("all schema versions must use the same schema_id")
        versions = [schema.version for schema in schema_values]
        if len(versions) != len(set(versions)):
            raise SchemaEvolutionError("schema versions must be unique")
        self._validate_compatible_evolution(schema_values)
        self.schema_id = schema_values[0].schema_id
        self._schemas = {schema.version: schema for schema in schema_values}
        self._migrations: dict[tuple[str, str], Transform] = {}

    @property
    def supported_versions(self) -> tuple[str, ...]:
        return tuple(sorted(self._schemas, key=ProtocolVersion.parse))

    @staticmethod
    def _validate_compatible_evolution(schemas: tuple[SchemaVersion, ...]) -> None:
        """Reject same-major schemas that contradict the release policy."""

        ordered = sorted(schemas, key=lambda schema: ProtocolVersion.parse(schema.version))
        for index, older in enumerate(ordered):
            older_version = ProtocolVersion.parse(older.version)
            for newer in ordered[index + 1 :]:
                newer_version = ProtocolVersion.parse(newer.version)
                if older_version.major != newer_version.major:
                    continue
                if older.extension_field != newer.extension_field:
                    raise SchemaEvolutionError(
                        "same-major schemas must retain the extension field"
                    )
                if older.extension_required != newer.extension_required:
                    raise SchemaEvolutionError(
                        "same-major schemas must retain extension requiredness"
                    )
                if older_version.minor == newer_version.minor:
                    if (
                        older.required_fields != newer.required_fields
                        or older.optional_fields != newer.optional_fields
                    ):
                        raise SchemaEvolutionError(
                            "patch schema versions must accept the same fields"
                        )
                    continue
                if older.required_fields != newer.required_fields:
                    raise SchemaEvolutionError(
                        "minor schema versions cannot add, remove, or relax "
                        "required fields"
                    )
                if not older.optional_fields <= newer.optional_fields:
                    raise SchemaEvolutionError(
                        "minor schema versions cannot remove optional fields"
                    )

    def register(self, migration: SchemaMigration) -> None:
        if not isinstance(migration, SchemaMigration):
            raise SchemaEvolutionError("migration must be a SchemaMigration")
        if migration.schema_id != self.schema_id:
            raise SchemaEvolutionError("migration schema_id does not match registry")
        if migration.from_version not in self._schemas or migration.to_version not in self._schemas:
            raise SchemaEvolutionError("migration endpoints must be registered schema versions")
        forward = (migration.from_version, migration.to_version)
        if forward in self._migrations:
            raise SchemaEvolutionError(f"duplicate migration edge {forward}")
        self._migrations[forward] = migration.upgrade
        if migration.downgrade is not None:
            reverse = (migration.to_version, migration.from_version)
            if reverse in self._migrations:
                del self._migrations[forward]
                raise SchemaEvolutionError(f"duplicate migration edge {reverse}")
            self._migrations[reverse] = migration.downgrade

    def validate(self, document: Mapping[str, Any]) -> dict[str, Any]:
        if not isinstance(document, Mapping):
            raise SchemaMigrationError("versioned document must be an object")
        version = document.get("schema_version")
        if not isinstance(version, str) or version not in self._schemas:
            raise SchemaMigrationError(f"unsupported source schema version {version!r}")
        return self._schemas[version].validate(document)

    def convert(self, document: Mapping[str, Any], target_version: str) -> dict[str, Any]:
        """Convert through the shortest registered path without inferring a step."""

        current = self.validate(document)
        if not isinstance(target_version, str) or target_version not in self._schemas:
            raise SchemaMigrationError(f"unsupported target schema version {target_version!r}")
        source_version = current["schema_version"]
        if source_version == target_version:
            return current
        path = self._path(source_version, target_version)
        for next_version in path[1:]:
            current = self._apply(current, next_version)
        return current

    def upgrade(self, document: Mapping[str, Any], target_version: str) -> dict[str, Any]:
        source = self.validate(document)["schema_version"]
        if not isinstance(target_version, str) or target_version not in self._schemas:
            raise SchemaMigrationError(f"unsupported target schema version {target_version!r}")
        if ProtocolVersion.parse(target_version) <= ProtocolVersion.parse(source):
            raise SchemaMigrationError("upgrade target must be newer than the source")
        return self.convert(document, target_version)

    def downgrade(self, document: Mapping[str, Any], target_version: str) -> dict[str, Any]:
        source = self.validate(document)["schema_version"]
        if not isinstance(target_version, str) or target_version not in self._schemas:
            raise SchemaMigrationError(f"unsupported target schema version {target_version!r}")
        if ProtocolVersion.parse(target_version) >= ProtocolVersion.parse(source):
            raise SchemaMigrationError("downgrade target must be older than the source")
        return self.convert(document, target_version)

    def _path(self, source: str, target: str) -> tuple[str, ...]:
        queue: deque[tuple[str, tuple[str, ...]]] = deque([(source, (source,))])
        best_depth = {source: 0}
        solutions: list[tuple[str, ...]] = []
        solution_depth: int | None = None
        while queue:
            version, path = queue.popleft()
            depth = len(path) - 1
            if solution_depth is not None and depth >= solution_depth:
                continue
            neighbors = sorted(
                (next_version for current, next_version in self._migrations if current == version),
                key=ProtocolVersion.parse,
            )
            for neighbor in neighbors:
                if neighbor in path:
                    continue
                candidate = (*path, neighbor)
                if neighbor == target:
                    candidate_depth = len(candidate) - 1
                    if solution_depth is None:
                        solution_depth = candidate_depth
                    if candidate_depth == solution_depth:
                        solutions.append(candidate)
                    continue
                candidate_depth = len(candidate) - 1
                prior_depth = best_depth.get(neighbor)
                if prior_depth is None or candidate_depth <= prior_depth:
                    best_depth[neighbor] = candidate_depth
                    queue.append((neighbor, candidate))
        if len(solutions) == 1:
            return solutions[0]
        if len(solutions) > 1:
            raise SchemaMigrationError(
                f"ambiguous migration path from {source!r} to {target!r}; "
                f"{len(solutions)} shortest paths are registered"
            )
        raise SchemaMigrationError(f"no registered migration path from {source!r} to {target!r}")

    def _apply(self, document: dict[str, Any], target_version: str) -> dict[str, Any]:
        source_version = document["schema_version"]
        source_schema = self._schemas[source_version]
        target_schema = self._schemas[target_version]
        transform = self._migrations[(source_version, target_version)]
        payload = dict(document)
        del payload["schema_version"]
        preserved = (
            _collect_extensions(
                payload,
                extension_field=source_schema.extension_field,
            )
            if source_schema.extension_field is not None
            else {}
        )
        try:
            transformed = transform(payload)
        except SchemaEvolutionError:
            raise
        except Exception as error:
            raise SchemaMigrationError(
                f"migration {source_version!r} -> {target_version!r} failed"
            ) from error
        if not isinstance(transformed, Mapping):
            raise SchemaMigrationError("migration transform must return an object")
        if "schema_version" in transformed:
            raise SchemaMigrationError("migration transforms must not set schema_version")
        try:
            normalized = canonical.normalize(transformed)
        except canonical.CanonicalizationError as error:
            raise SchemaMigrationError("migration returned non-canonical data") from error
        if not isinstance(normalized, dict):
            raise SchemaMigrationError("migration transform must return an object")
        if preserved and target_schema.extension_field is None:
            raise SchemaMigrationError(
                "target schema cannot represent preserved namespaced extensions"
            )
        if target_schema.extension_field is not None:
            _restore_extensions(
                normalized,
                preserved,
                extension_field=target_schema.extension_field,
            )
        normalized["schema_version"] = target_version
        return target_schema.validate(normalized)
