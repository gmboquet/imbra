"""Protocol conformance-fixture runner.

Validates every fixture in ``protocols/v1/fixtures/`` (and the top-level
``protocols/v1/quantitative-semantics-v1.json`` reference fixture) against
its published JSON Schema and, for the language- and semantics-owned value
types, against round-trip construction through ``imbra.language`` -- so the
fixture corpus can be checked against the Python reference implementation.

Two tests guard against schema and Python implementation drift:
``test_schema_shape_matches_dataclass_fields`` and the enum-parity tests
below fail the moment a dataclass field or enum member is added, renamed, or
removed on either side without updating the other.

The fixture format and portable runner are documented in ``protocols/v1/README.md``.
"""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path

import pytest

from imbra.language.conformance import PROTOCOL_DIR
from imbra.language.evolution import SchemaEvolution, SchemaMigrationError, SchemaVersion
from imbra.language.model import Effect, ResultStatus
from imbra.language.semantics import TransformKind, UncertaintyKind, ValueRole
from tests.language_conformance import contracts, registry
from tests.language_conformance.jsonschema_subset import SchemaStore, get_definition
from tests.language_conformance.jsonschema_subset import validate as schema_validate

PROTOCOLS = PROTOCOL_DIR
FIXTURES = PROTOCOLS / "fixtures"
STORE = SchemaStore(PROTOCOLS)

FIXTURE_FILES = sorted(FIXTURES.glob("*.json"))
assert FIXTURE_FILES, f"no fixtures found under {FIXTURES}"


# ---------------------------------------------------------------------------
# Layer 1: every fixture validates against its published schema exactly as
# its filename (raw_value) or wrapper convention (case_wrapper) says it should.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("path", FIXTURE_FILES, ids=lambda p: p.name)
def test_fixture_matches_its_published_schema(path: Path) -> None:
    kind, target = registry.resolve(path.name)
    document = json.loads(path.read_text())
    errors = schema_validate(document, schema_file=target.schema_file, pointer=target.pointer, store=STORE)

    if kind == "raw_value":
        expected_valid = registry.classify_raw_value_filename(path.name) != "invalid"
    else:
        # case_wrapper: the wrapper shape is always well-formed regardless of
        # whether the scenario it describes is accepted or rejected -- see
        # tests/language_conformance/registry.py's module docstring.
        expected_valid = True

    if expected_valid:
        assert not errors, f"{path.name} should be schema-valid against {target.pointer}: {errors}"
    else:
        assert errors, f"{path.name} should be schema-invalid against {target.pointer} but no errors were found"


@pytest.mark.parametrize("name", sorted(registry.REFERENCE_FIXTURES), ids=lambda n: n)
def test_reference_fixture_matches_its_published_schema(name: str) -> None:
    target = registry.REFERENCE_FIXTURES[name]
    document = json.loads((PROTOCOLS / name).read_text())
    errors = schema_validate(document, schema_file=target.schema_file, pointer=target.pointer, store=STORE)
    assert not errors, f"{name} should be schema-valid against {target.pointer}: {errors}"


def test_every_fixture_file_on_disk_is_registered() -> None:
    """A fixture nobody's registry entry claims is a silent gap, not a pass."""

    unregistered = []
    for path in FIXTURE_FILES:
        try:
            registry.resolve(path.name)
        except (KeyError, AssertionError) as error:
            unregistered.append(f"{path.name}: {error}")
    assert not unregistered, unregistered


# ---------------------------------------------------------------------------
# Layer 2: language- and semantics-owned raw_value fixtures round-trip
# through the Python reference implementation exactly as their filename says.
# ---------------------------------------------------------------------------


def _fixtures_with_contract_binding() -> list[Path]:
    selected = []
    for path in FIXTURE_FILES:
        kind, target = registry.resolve(path.name)
        if kind == "raw_value" and target.contract is not None:
            selected.append(path)
    return selected


@pytest.mark.parametrize("path", _fixtures_with_contract_binding(), ids=lambda p: p.name)
def test_fixture_matches_python_contract_round_trip(path: Path) -> None:
    _, target = registry.resolve(path.name)
    assert target.contract is not None
    classification = registry.classify_raw_value_filename(path.name)
    document = json.loads(path.read_text())

    if classification == "valid":
        value = contracts.build(target.contract, document)
        assert value is not None
    elif classification == "contract-invalid":
        with pytest.raises(Exception):  # noqa: B017 -- see contracts.py's module docstring
            contracts.build(target.contract, document)
    else:
        # classification == "invalid": schema-shape rejection is already
        # checked in test_fixture_matches_its_published_schema above. Some
        # types perform no independent runtime validation of their own for
        # the field a given ".invalid.json" fixture violates (for example
        # AuthorizationReceipt has no __post_init__ at all, and a handful of
        # leaf numeric fields in imbra.language.semantics are declared but
        # not runtime-checked), so a
        # schema-invalid fixture is not guaranteed to also raise in Python.
        # That gap is documented, not asserted away, here.
        pass


def test_reference_fixture_round_trips_through_semantics_from_record() -> None:
    from imbra.language import semantics as sm

    document = json.loads((PROTOCOLS / "quantitative-semantics-v1.json").read_text())
    value = sm.ValueSpec.from_record(document["value"])
    observation = sm.ObservationSpec.from_record(document["observation"])
    assert sm.to_record(value) == document["value"]
    assert sm.to_record(observation) == document["observation"]


# ---------------------------------------------------------------------------
# Layer 3: the new schema-evolution boundary/compatibility family reconstructs
# a real SchemaEvolution registry from its self-described versions and
# confirms SchemaEvolution.validate() matches the fixture's expected outcome.
# ---------------------------------------------------------------------------


def _schema_version_compat_cases() -> list[str]:
    return sorted(
        path.name
        for path in FIXTURE_FILES
        if path.name.startswith("schema-version-compat.")
    )


@pytest.mark.parametrize("name", _schema_version_compat_cases())
def test_schema_version_compat_case_matches_schema_evolution_behavior(name: str) -> None:
    case = json.loads((FIXTURES / name).read_text())
    registry_under_test = SchemaEvolution(
        SchemaVersion(
            schema_id=case["schema_id"],
            version=entry["version"],
            required_fields=frozenset(entry["required_fields"]),
            optional_fields=frozenset(entry["optional_fields"]),
            extension_field=entry["extension_field"],
            extension_required=entry["extension_required"],
        )
        for entry in case["versions"]
    )
    expected = case["expected"]
    if set(expected) == {"error"}:
        with pytest.raises(SchemaMigrationError):
            registry_under_test.validate(case["document"])
    else:
        assert registry_under_test.validate(case["document"]) == expected


# ---------------------------------------------------------------------------
# Drift guards: keep the schema-vs-Python audit (LAN-04 task 1) true going
# forward, not just at the moment this file was written.
# ---------------------------------------------------------------------------

#: contract name -> (schema_file, pointer), merged from every raw_value
#: family plus program_node (which has no fixture family of its own -- it is
#: exercised exclusively through nesting inside language-program fixtures).
_PARITY_TARGETS: dict[str, tuple[str, str]] = {
    target.contract: (target.schema_file, target.pointer)
    for target in registry.RAW_VALUE_FAMILIES.values()
    if target.contract is not None
}
_PARITY_TARGETS["program_node"] = ("language.schema.json", "#/$defs/program_node")


@pytest.mark.parametrize("contract", sorted(_PARITY_TARGETS))
def test_schema_shape_matches_dataclass_fields(contract: str) -> None:
    schema_file, pointer = _PARITY_TARGETS[contract]
    definition = get_definition(STORE, schema_file, pointer)
    cls = contracts.CONTRACT_CLASSES[contract]
    field_names = {field.name for field in dataclasses.fields(cls)}

    assert set(definition.get("required", ())) == field_names, (
        f"{schema_file}#{pointer} 'required' drifted from {cls.__name__}'s fields"
    )
    assert set(definition.get("properties", ())) == field_names, (
        f"{schema_file}#{pointer} 'properties' drifted from {cls.__name__}'s fields"
    )
    assert definition.get("additionalProperties") is False, (
        f"{schema_file}#{pointer} must set additionalProperties: false to close its shape"
    )


def test_every_contract_class_is_covered_by_the_parity_check() -> None:
    # Every entry in contracts.CONTRACT_CLASSES should have a schema target;
    # a class present in one dict but not the other is itself schema drift.
    assert set(contracts.CONTRACT_CLASSES) == set(_PARITY_TARGETS)


_EFFECT_ENUM_LOCATIONS = (
    ("common.schema.json", "#/$defs/authority", "allowed_effects"),
    ("language.schema.json", "#/$defs/capability_ref", "effects"),
    ("authority.schema.json", "#/$defs/execution_disclosure", "effects"),
    ("authority.schema.json", "#/$defs/authorization_receipt", "effects"),
)


@pytest.mark.parametrize(("schema_file", "pointer", "property_name"), _EFFECT_ENUM_LOCATIONS)
def test_effect_enum_matches_schema(schema_file: str, pointer: str, property_name: str) -> None:
    definition = get_definition(STORE, schema_file, pointer)
    property_schema = definition["properties"][property_name]
    enum_values = property_schema["items"]["enum"]
    assert sorted(enum_values) == sorted(effect.value for effect in Effect)


def test_effect_approval_effect_enum_matches_schema() -> None:
    definition = get_definition(STORE, "authority.schema.json", "#/$defs/effect_approval")
    assert sorted(definition["properties"]["effect"]["enum"]) == sorted(effect.value for effect in Effect)


def test_result_status_enum_matches_schema() -> None:
    definition = get_definition(STORE, "language.schema.json", "#/$defs/result")
    enum_values = definition["properties"]["status"]["enum"]
    assert sorted(enum_values) == sorted(status.value for status in ResultStatus)


_SEMANTICS_ENUM_DEFS = (
    (ValueRole, "value_role"),
    (TransformKind, "transform_kind"),
    (UncertaintyKind, "uncertainty_kind"),
)


@pytest.mark.parametrize(("enum_cls", "def_name"), _SEMANTICS_ENUM_DEFS, ids=lambda v: getattr(v, "__name__", v))
def test_semantics_enum_matches_schema(enum_cls: type, def_name: str) -> None:
    definition = get_definition(STORE, "quantitative-semantics.schema.json", f"#/$defs/{def_name}")
    assert sorted(definition["enum"]) == sorted(member.value for member in enum_cls)
