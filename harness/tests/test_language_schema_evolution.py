"""Cross-language schema-evolution conformance tests."""

from __future__ import annotations

import json
import re

import pytest

from imbra.language.conformance import PROTOCOL_DIR
from imbra.language.evolution import (
    ProtocolVersion,
    SchemaEvolution,
    SchemaEvolutionError,
    SchemaMigration,
    SchemaMigrationError,
    SchemaNegotiationError,
    SchemaSupport,
    SchemaVersion,
    negotiate_schema,
)

SCHEMA_ID = "https://imbra.ai/test/evolving-record"
FIXTURES = PROTOCOL_DIR / "fixtures"


def _support(value: dict[str, object]) -> SchemaSupport:
    return SchemaSupport(
        schema_id=str(value["schema_id"]),
        readable_versions=tuple(value["readable_versions"]),  # type: ignore[arg-type]
        writable_versions=tuple(value["writable_versions"]),  # type: ignore[arg-type]
        understood_extension_namespaces=frozenset(
            value["understood_extension_namespaces"]  # type: ignore[arg-type]
        ),
        preserves_unknown_extensions=bool(value["preserves_unknown_extensions"]),
    )


def _registry() -> SchemaEvolution:
    registry = SchemaEvolution(
        (
            SchemaVersion(
                schema_id=SCHEMA_ID,
                version="1.0.0",
                required_fields=frozenset({"record_id", "value"}),
            ),
            SchemaVersion(
                schema_id=SCHEMA_ID,
                version="1.1.0",
                required_fields=frozenset({"record_id", "value"}),
                optional_fields=frozenset({"confidence"}),
            ),
        )
    )

    def upgrade(payload: dict[str, object]) -> dict[str, object]:
        return {**payload, "confidence": 1.0}

    def downgrade(payload: dict[str, object]) -> dict[str, object]:
        if payload.get("confidence", 1.0) != 1.0:
            raise SchemaMigrationError("non-default confidence cannot be represented in v1.0.0")
        return {key: value for key, value in payload.items() if key != "confidence"}

    registry.register(
        SchemaMigration(
            schema_id=SCHEMA_ID,
            from_version="1.0.0",
            to_version="1.1.0",
            upgrade=upgrade,
            downgrade=downgrade,
        )
    )
    return registry


def _v1_document() -> dict[str, object]:
    return {
        "record_id": "record:one",
        "value": {"measurement": 12.5},
        "extensions": {
            "acme:trace": {"source": "instrument:7", "samples": [1, 2, 3]},
            "research:uncertainty": 0.125,
        },
        "schema_version": "1.0.0",
    }


def test_lan02_negotiates_highest_exact_common_version_and_required_extensions() -> None:
    producer = SchemaSupport(
        schema_id=SCHEMA_ID,
        readable_versions=("1.0.0", "1.1.0"),
        writable_versions=("1.0.0", "1.1.0"),
        understood_extension_namespaces=frozenset({"acme", "research"}),
    )
    consumer = SchemaSupport(
        schema_id=SCHEMA_ID,
        readable_versions=("1.0.0", "1.1.0"),
        writable_versions=("1.0.0",),
        understood_extension_namespaces=frozenset({"acme"}),
    )

    result = negotiate_schema(producer, consumer, required_extension_namespaces={"acme"})

    assert result.schema_id == SCHEMA_ID
    assert result.version == "1.1.0"

    unicode_result = negotiate_schema(
        SchemaSupport(
            SCHEMA_ID,
            ("1.0.0",),
            ("1.0.0",),
            ("cafe\u0301",),  # type: ignore[arg-type]
        ),
        SchemaSupport(
            SCHEMA_ID,
            ("1.0.0",),
            ("1.0.0",),
            ("café",),  # type: ignore[arg-type]
        ),
        required_extension_namespaces=("café",),
    )
    assert unicode_result.required_extension_namespaces == frozenset({"café"})
    for boundary in ("\u0085", "\ufeff", "\u200b"):
        support = SchemaSupport(
            SCHEMA_ID,
            ("1.0.0",),
            ("1.0.0",),
            (f"a{boundary}",),  # type: ignore[arg-type]
        )
        assert support.understood_extension_namespaces == frozenset(
            {f"a{boundary}"}
        )
        assert SchemaSupport(
            f"schema{boundary}",
            ("1.0.0",),
            ("1.0.0",),
        ).schema_id == f"schema{boundary}"


@pytest.mark.parametrize(
    ("producer", "consumer", "required"),
    (
        (
            SchemaSupport("schema:a", ("1.0.0",), ("1.0.0",)),
            SchemaSupport("schema:b", ("1.0.0",), ("1.0.0",)),
            (),
        ),
        (
            SchemaSupport(SCHEMA_ID, ("1.0.0",), ("2.0.0",)),
            SchemaSupport(SCHEMA_ID, ("1.0.0",), ("1.0.0",)),
            (),
        ),
        (
            SchemaSupport(SCHEMA_ID, ("1.0.0",), ("1.0.0",)),
            SchemaSupport(SCHEMA_ID, ("1.0.0",), ("1.0.0",)),
            ("unknown",),
        ),
    ),
)
def test_lan02_negotiation_rejects_incompatible_or_uninterpretable_contracts(
    producer: SchemaSupport,
    consumer: SchemaSupport,
    required: tuple[str, ...],
) -> None:
    with pytest.raises(SchemaNegotiationError):
        negotiate_schema(producer, consumer, required_extension_namespaces=required)


def test_lan02_upgrade_and_downgrade_preserve_opaque_namespaced_extensions() -> None:
    registry = _registry()
    original = _v1_document()

    upgraded = registry.upgrade(original, "1.1.0")
    restored = registry.downgrade(upgraded, "1.0.0")

    assert upgraded["confidence"] == 1.0
    assert upgraded["extensions"] == original["extensions"]
    assert restored == original
    assert original["schema_version"] == "1.0.0"


def test_lan02_downgrade_refuses_information_loss() -> None:
    document = {
        **_v1_document(),
        "confidence": 0.5,
        "schema_version": "1.1.0",
    }

    with pytest.raises(SchemaMigrationError, match="cannot be represented"):
        _registry().downgrade(document, "1.0.0")


def test_lan02_unknown_fields_versions_paths_and_extension_keys_fail_closed() -> None:
    registry = _registry()

    with pytest.raises(SchemaMigrationError, match="unknown non-namespaced"):
        registry.validate({**_v1_document(), "surprise": True})
    with pytest.raises(SchemaMigrationError, match="non-namespaced"):
        registry.validate({**_v1_document(), "extensions": {"not_namespaced": True}})
    with pytest.raises(SchemaMigrationError, match="unsupported source"):
        registry.validate({**_v1_document(), "schema_version": "1.2.0"})
    with pytest.raises(SchemaMigrationError, match="target must be newer"):
        registry.upgrade(_v1_document(), "1.0.0")


def test_lan02_migration_cannot_mutate_an_unknown_extension() -> None:
    registry = SchemaEvolution(
        (
            SchemaVersion(SCHEMA_ID, "1.0.0", frozenset({"record_id", "value"})),
            SchemaVersion(SCHEMA_ID, "1.1.0", frozenset({"record_id", "value"})),
        )
    )

    def corrupt(payload: dict[str, object]) -> dict[str, object]:
        return {**payload, "extensions": {"acme:trace": "rewritten"}}

    registry.register(SchemaMigration(SCHEMA_ID, "1.0.0", "1.1.0", corrupt))

    with pytest.raises(SchemaMigrationError, match="changed opaque extension"):
        registry.upgrade(_v1_document(), "1.1.0")


def test_lan02_ambiguous_migration_paths_fail_closed() -> None:
    schemas = tuple(
        SchemaVersion(SCHEMA_ID, version, frozenset({"record_id", "value"}))
        for version in ("1.0.0", "1.1.0", "1.2.0", "1.3.0")
    )
    registry = SchemaEvolution(schemas)

    def unchanged(payload: dict[str, object]) -> dict[str, object]:
        return payload

    registry.register(SchemaMigration(SCHEMA_ID, "1.0.0", "1.1.0", unchanged))
    registry.register(SchemaMigration(SCHEMA_ID, "1.0.0", "1.2.0", unchanged))
    registry.register(SchemaMigration(SCHEMA_ID, "1.1.0", "1.3.0", unchanged))
    registry.register(SchemaMigration(SCHEMA_ID, "1.2.0", "1.3.0", unchanged))

    with pytest.raises(SchemaMigrationError, match="ambiguous migration path"):
        registry.upgrade(_v1_document(), "1.3.0")


@pytest.mark.parametrize("version", ("1", "1.0", "01.0.0", "1.0.x", "1.0.0-beta"))
def test_lan02_versions_are_strict_and_cross_language_safe(version: str) -> None:
    with pytest.raises(SchemaEvolutionError):
        ProtocolVersion.parse(version)


def test_lan02_python_consumes_published_negotiation_fixtures() -> None:
    for name in (
        "schema-negotiation.valid.json",
        "schema-negotiation-internal-newline.valid.json",
    ):
        valid = json.loads((FIXTURES / name).read_text())
        result = negotiate_schema(
            _support(valid["producer"]),
            _support(valid["consumer"]),
            required_extension_namespaces=tuple(valid["required_extension_namespaces"]),
        )
        assert {
            "schema_id": result.schema_id,
            "version": result.version,
            "required_extension_namespaces": sorted(result.required_extension_namespaces),
        } == valid["expected"]

    schema = json.loads(
        (FIXTURES.parent / "schema-evolution.schema.json").read_text()
    )
    schema_id_pattern = schema["$defs"]["schema_support"]["properties"]["schema_id"][
        "pattern"
    ]
    assert re.fullmatch(
        schema_id_pattern,
        "https://imbra.ai/protocols/\nexample",
    )

    invalid_names = (
        "schema-negotiation.invalid.json",
        "schema-negotiation.consumer-namespace.invalid.json",
        "schema-negotiation.nfc-collision.invalid.json",
        "schema-negotiation.non-preserving.invalid.json",
        "schema-negotiation.unsupported-version.invalid.json",
    )
    for name in invalid_names:
        invalid = json.loads((FIXTURES / name).read_text())
        with pytest.raises(SchemaNegotiationError) as captured:
            negotiate_schema(
                _support(invalid["producer"]),
                _support(invalid["consumer"]),
                required_extension_namespaces=tuple(
                    invalid["required_extension_namespaces"]
                ),
            )
        assert captured.value.reason.value == invalid["expected"]["error"]


def test_lan02_python_consumes_published_extension_roundtrip_fixture() -> None:
    fixture = json.loads((FIXTURES / "schema-extension-roundtrip.valid.json").read_text())
    registry = SchemaEvolution(
        (
            SchemaVersion(
                schema_id="https://imbra.ai/protocols/fixture-record",
                version="1.0.0",
                required_fields=frozenset({"record_id"}),
                optional_fields=frozenset({"nested"}),
                extension_field=fixture["extension_field"],
            ),
        )
    )
    assert registry.validate(fixture["document"]) == fixture["expected"]


def test_lan02_python_consumes_hostile_extension_fixtures() -> None:
    registry = SchemaEvolution(
        (
            SchemaVersion(
                schema_id="https://imbra.ai/protocols/fixture-record",
                version="1.0.0",
                required_fields=frozenset({"record_id"}),
            ),
        )
    )
    for name in (
        "schema-extension-malformed.invalid.json",
        "schema-extension-nfc-collision.invalid.json",
        "schema-extension-unsafe-integer.invalid.json",
    ):
        fixture = json.loads((FIXTURES / name).read_text())
        with pytest.raises(SchemaMigrationError):
            registry.validate(fixture["document"])

    unicode_fixture = json.loads(
        (FIXTURES / "schema-extension-unicode.valid.json").read_text()
    )
    assert registry.validate(unicode_fixture["document"]) == unicode_fixture["expected"]


def test_lan02_python_rejects_shared_unsupported_client_version_fixture() -> None:
    fixture = json.loads(
        (FIXTURES / "schema-client-version.invalid.json").read_text()
    )
    with pytest.raises(SchemaMigrationError, match="unsupported source"):
        _registry().validate(fixture["document"])


def test_lan02_python_and_wire_reject_duplicate_namespaces_and_unsafe_versions() -> None:
    with pytest.raises(SchemaEvolutionError, match="unique namespace"):
        SchemaSupport(
            SCHEMA_ID,
            ("1.0.0",),
            ("1.0.0",),
            ("acme", "acme"),  # type: ignore[arg-type]
        )
    with pytest.raises(SchemaEvolutionError, match="NFC normalization"):
        SchemaSupport(
            SCHEMA_ID,
            ("1.0.0",),
            ("1.0.0",),
            ("café", "cafe\u0301"),  # type: ignore[arg-type]
        )
    assert str(ProtocolVersion.parse("999999999999999.0.0")) == "999999999999999.0.0"
    with pytest.raises(SchemaEvolutionError, match="safe integers"):
        ProtocolVersion.parse("1000000000000000.0.0")

    wire_schema = json.loads(
        (FIXTURES.parent / "schema-evolution.schema.json").read_text()
    )
    wire_pattern = wire_schema["$defs"]["protocol_version"]["pattern"]
    assert re.fullmatch(wire_pattern, "999999999999999.0.0")
    assert not re.fullmatch(wire_pattern, "1000000000000000.0.0")
