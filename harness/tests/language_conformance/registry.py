"""Maps protocols/v1/fixtures/*.json files to the schema pointer (and, where one
exists, the Python contract binding from :mod:`tests.language_conformance.contracts`)
each fixture exercises.

Two fixture conventions coexist in ``protocols/v1/fixtures/``:

``raw_value`` fixtures
    The fixture file *is* the wire value to validate (a ``Problem``, a
    ``client.schema.json`` ``command``, ...). Its filename suffix --
    ``.valid.json``, ``.invalid.json``, or ``.contract-invalid.json`` --
    states the expectation directly: schema-valid and contract-valid;
    schema-invalid; or schema-valid but rejected by the stricter reference
    implementation (a cross-field invariant JSON Schema cannot express).

``case_wrapper`` fixtures
    The fixture file describes a *scenario* for a Python function
    (``negotiate_schema``, ``SchemaEvolution.validate``) -- ``case_id``,
    inputs, and an ``expected`` outcome. The wrapper shape itself is always
    schema-valid regardless of whether the described scenario succeeds or
    is rejected; ``schema-negotiation.invalid.json`` is a well-formed
    ``negotiation_case`` whose *expected* field happens to be an error. The
    behavioral pass/fail assertions for these already live in
    ``tests/test_language_schema_evolution.py``; this package only adds the
    schema-shape check that file does not perform, plus (for the new
    ``schema-version-compat.*`` family) a self-contained registry/validate
    round trip in ``tests/test_language_protocol_conformance.py``.

New fixtures added for LAN-04 follow ``<family-prefix>.<discriminator?>.<suffix>.json``
where ``family-prefix`` uniquely determines the schema pointer (and, for
``raw_value`` families, the contract binding) via :data:`RAW_VALUE_FAMILIES`
below. Fixtures that predate LAN-04 do not follow that convention and are
listed individually in :data:`EXISTING_RAW_VALUE_FIXTURES` /
:data:`EXISTING_CASE_WRAPPER_FIXTURES` instead.
"""

from __future__ import annotations

from dataclasses import dataclass

SCHEMA_EVOLUTION = "schema-evolution.schema.json"


@dataclass(frozen=True)
class RawValueTarget:
    schema_file: str
    pointer: str
    contract: str | None  # a tests.language_conformance.contracts.BUILDERS key, or None


@dataclass(frozen=True)
class CaseWrapperTarget:
    schema_file: str
    pointer: str


# --- Fixtures that predate LAN-04 and do not follow the new naming convention. ---

EXISTING_RAW_VALUE_FIXTURES: dict[str, RawValueTarget] = {
    "client-command.invalid.json": RawValueTarget("client.schema.json", "#/$defs/command", None),
    "client-command.valid.json": RawValueTarget("client.schema.json", "#/$defs/command", None),
    "client-session.valid.json": RawValueTarget("client.schema.json", "#/$defs/session", None),
}

EXISTING_CASE_WRAPPER_FIXTURES: dict[str, CaseWrapperTarget] = {
    "schema-client-version.invalid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/versioned_document_rejection_case"
    ),
    "schema-extension-malformed.invalid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/extension_rejection_case"
    ),
    "schema-extension-nfc-collision.invalid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/extension_rejection_case"
    ),
    "schema-extension-roundtrip.valid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/extension_round_trip_case"
    ),
    "schema-extension-unicode.valid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/extension_round_trip_case"
    ),
    "schema-extension-unsafe-integer.invalid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/extension_rejection_case"
    ),
    "schema-negotiation-internal-newline.valid.json": CaseWrapperTarget(SCHEMA_EVOLUTION, "#/$defs/negotiation_case"),
    "schema-negotiation.consumer-namespace.invalid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/negotiation_case"
    ),
    "schema-negotiation.invalid.json": CaseWrapperTarget(SCHEMA_EVOLUTION, "#/$defs/negotiation_case"),
    "schema-negotiation.nfc-collision.invalid.json": CaseWrapperTarget(SCHEMA_EVOLUTION, "#/$defs/negotiation_case"),
    "schema-negotiation.non-preserving.invalid.json": CaseWrapperTarget(SCHEMA_EVOLUTION, "#/$defs/negotiation_case"),
    "schema-negotiation.unsupported-version.invalid.json": CaseWrapperTarget(
        SCHEMA_EVOLUTION, "#/$defs/negotiation_case"
    ),
    "schema-negotiation.valid.json": CaseWrapperTarget(SCHEMA_EVOLUTION, "#/$defs/negotiation_case"),
}

# --- New LAN-04 fixture families: <prefix>.<discriminator?>.<valid|invalid|contract-invalid>.json ---

_LANGUAGE = "language.schema.json"
_COMMON = "common.schema.json"
_AUTHORITY = "authority.schema.json"
_QUANTITATIVE = "quantitative-semantics.schema.json"

RAW_VALUE_FAMILIES: dict[str, RawValueTarget] = {
    "language-artifact-ref": RawValueTarget(_LANGUAGE, "#/$defs/artifact_ref", "artifact_ref"),
    "language-capability-ref": RawValueTarget(_LANGUAGE, "#/$defs/capability_ref", "capability_ref"),
    "language-problem": RawValueTarget(_LANGUAGE, "#/$defs/problem", "problem"),
    "language-program": RawValueTarget(_LANGUAGE, "#/$defs/program", "program"),
    "language-result": RawValueTarget(_LANGUAGE, "#/$defs/result", "result"),
    "common-authority": RawValueTarget(_COMMON, "#/$defs/authority", "authority"),
    "common-budget": RawValueTarget(_COMMON, "#/$defs/budget", "budget"),
    "authority-effect-approval": RawValueTarget(_AUTHORITY, "#/$defs/effect_approval", "effect_approval"),
    "authority-execution-disclosure": RawValueTarget(
        _AUTHORITY, "#/$defs/execution_disclosure", "execution_disclosure"
    ),
    "authority-authorization-receipt": RawValueTarget(
        _AUTHORITY, "#/$defs/authorization_receipt", "authorization_receipt"
    ),
    "quantitative-constraint-spec": RawValueTarget(_QUANTITATIVE, "#/$defs/constraint_spec", "constraint_spec"),
    "quantitative-transform-spec": RawValueTarget(_QUANTITATIVE, "#/$defs/transform_spec", "transform_spec"),
    "quantitative-prior-spec": RawValueTarget(_QUANTITATIVE, "#/$defs/prior_spec", "prior_spec"),
    "quantitative-value-spec": RawValueTarget(_QUANTITATIVE, "#/$defs/value_spec", "value_spec"),
    "quantitative-likelihood-spec": RawValueTarget(_QUANTITATIVE, "#/$defs/likelihood_spec", "likelihood_spec"),
    "quantitative-observation-spec": RawValueTarget(_QUANTITATIVE, "#/$defs/observation_spec", "observation_spec"),
    "quantitative-uncertainty-component": RawValueTarget(
        _QUANTITATIVE, "#/$defs/uncertainty_component", "uncertainty_component"
    ),
    "quantitative-posterior-artifact": RawValueTarget(
        _QUANTITATIVE, "#/$defs/posterior_artifact", "posterior_artifact"
    ),
    "quantitative-predictive-artifact": RawValueTarget(
        _QUANTITATIVE, "#/$defs/predictive_artifact", "predictive_artifact"
    ),
    "quantitative-calibration-artifact": RawValueTarget(
        _QUANTITATIVE, "#/$defs/calibration_artifact", "calibration_artifact"
    ),
    "quantitative-decision-artifact": RawValueTarget(_QUANTITATIVE, "#/$defs/decision_artifact", "decision_artifact"),
    "quantitative-capability-extension": RawValueTarget(
        _QUANTITATIVE, "#/$defs/capability_extension", "capability_extension"
    ),
    "quantitative-trace-event": RawValueTarget(_QUANTITATIVE, "#/$defs/trace_event", "trace_event"),
}

CASE_WRAPPER_FAMILIES: dict[str, CaseWrapperTarget] = {
    "schema-version-compat": CaseWrapperTarget(SCHEMA_EVOLUTION, "#/$defs/versioned_document_acceptance_case"),
}

# Fixtures outside protocols/v1/fixtures/ that are still part of the published
# LAN-04 kit: the cross-project reference fixture packaged with imbra.language.
REFERENCE_FIXTURES: dict[str, RawValueTarget] = {
    "quantitative-semantics-v1.json": RawValueTarget(_QUANTITATIVE, "#/$defs/reference_fixture", None),
}


def classify_raw_value_filename(filename: str) -> str:
    """Return "valid", "invalid", or "contract-invalid" from a raw_value filename."""

    for suffix, label in (
        (".contract-invalid.json", "contract-invalid"),
        (".invalid.json", "invalid"),
        (".valid.json", "valid"),
    ):
        if filename.endswith(suffix):
            return label
    raise ValueError(f"unrecognized fixture filename suffix: {filename!r}")


def _matching_prefixes(filename: str, families: dict[str, object]) -> list[str]:
    return [prefix for prefix in families if filename == prefix or filename.startswith(prefix + ".")]


def resolve(filename: str) -> tuple[str, RawValueTarget | CaseWrapperTarget]:
    """Return ``("raw_value" | "case_wrapper", target)`` for a fixture filename.

    Raises :class:`KeyError` for a filename this registry does not recognize
    and :class:`AssertionError` if a new family prefix was defined
    ambiguously (two prefixes matching the same filename).
    """

    if filename in EXISTING_RAW_VALUE_FIXTURES:
        return "raw_value", EXISTING_RAW_VALUE_FIXTURES[filename]
    if filename in EXISTING_CASE_WRAPPER_FIXTURES:
        return "case_wrapper", EXISTING_CASE_WRAPPER_FIXTURES[filename]

    raw_matches = _matching_prefixes(filename, RAW_VALUE_FAMILIES)
    case_matches = _matching_prefixes(filename, CASE_WRAPPER_FAMILIES)
    matches = raw_matches + case_matches
    if len(matches) > 1:
        raise AssertionError(f"{filename!r} matches more than one fixture family: {matches}")
    if raw_matches:
        return "raw_value", RAW_VALUE_FAMILIES[raw_matches[0]]
    if case_matches:
        return "case_wrapper", CASE_WRAPPER_FAMILIES[case_matches[0]]
    raise KeyError(f"no fixture family registered for {filename!r}")
