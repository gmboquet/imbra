"""Released protocol-fixture runner and cross-language report verifier.

The runner consumes ``protocols/v1/conformance-manifest.json`` rather than a
test-only registry.  TypeScript and Swift consumers can use the same manifest,
fixtures, artifact-set digest, and report schema, then submit their reports to
``verify_consumer_report``.  This module is the Python reference implementation;
it does not claim those other implementations exist.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from imbra import __version__
from imbra.language import canonical, model, semantics
from imbra.language._jsonschema_subset import SchemaStore, validate
from imbra.language.authority import (
    AuthorizationReceipt,
    EffectApproval,
    ExecutionDisclosure,
)
from imbra.language.evolution import (
    SchemaEvolution,
    SchemaMigrationError,
    SchemaNegotiationError,
    SchemaSupport,
    SchemaVersion,
    negotiate_schema,
)
from imbra.language.model import Authority, Effect, ResourceBudget

PROTOCOL_DIR = Path(__file__).resolve().parents[1] / "protocols" / "v1"
MANIFEST_NAME = "conformance-manifest.json"
REPORT_SCHEMA = "conformance.schema.json"
REPORT_POINTER = "#/$defs/report"
SCHEMA_VERSION = "1.0.0"
PROTOCOL_VERSION = "v1"
_OUTCOMES = frozenset({"accept", "reject", "not_run"})


class ConformanceKitError(ValueError):
    """The released kit or a submitted report is incomplete or inconsistent."""


@dataclass(frozen=True)
class FixtureSpec:
    case_id: str
    fixture: str
    schema_file: str
    schema_pointer: str
    contract: str | None
    behavior: str | None
    expected_schema: str
    expected_contract: str
    expected_behavior: str


@dataclass(frozen=True)
class CaseResult:
    case_id: str
    fixture: str
    fixture_sha256: str
    expected_schema: str
    actual_schema: str
    expected_contract: str
    actual_contract: str
    expected_behavior: str
    actual_behavior: str
    passed: bool
    diagnostics: tuple[str, ...]


@dataclass(frozen=True)
class ConformanceReport:
    schema_version: str
    protocol_version: str
    kit_sha256: str
    manifest_sha256: str
    implementation: Mapping[str, str]
    passed: bool
    case_count: int
    passed_count: int
    failed_count: int
    cases: tuple[CaseResult, ...]

    def to_record(self) -> dict[str, Any]:
        record = asdict(self)
        case_records: list[dict[str, Any]] = []
        for case in self.cases:
            case_record = asdict(case)
            case_record["diagnostics"] = list(case.diagnostics)
            case_records.append(case_record)
        record["cases"] = case_records
        return record


def _load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ConformanceKitError(f"cannot load JSON artifact {path}") from error


def load_manifest(protocol_dir: Path) -> dict[str, Any]:
    """Load and minimally validate the protocol-owned manifest."""

    protocol_dir = Path(protocol_dir)
    manifest = _load_json(protocol_dir / MANIFEST_NAME)
    if not isinstance(manifest, dict):
        raise ConformanceKitError("conformance manifest must be an object")
    if manifest.get("schema_version") != SCHEMA_VERSION:
        raise ConformanceKitError("unsupported conformance manifest version")
    if manifest.get("protocol_version") != PROTOCOL_VERSION:
        raise ConformanceKitError("unexpected protocol version")
    schema_errors = validate(
        manifest,
        schema_file=REPORT_SCHEMA,
        pointer="#/$defs/manifest",
        store=SchemaStore(protocol_dir),
    )
    if schema_errors:
        raise ConformanceKitError(
            "conformance manifest does not match its published schema: "
            + "; ".join(schema_errors[:3])
        )
    required = {
        "artifact_set",
        "raw_expectations",
        "raw_families",
        "raw_files",
        "case_families",
        "reference_files",
        "report_schema",
    }
    missing = sorted(required - manifest.keys())
    if missing:
        raise ConformanceKitError(f"conformance manifest is missing {missing}")
    return manifest


def artifact_set_digest(protocol_dir: Path, manifest: Mapping[str, Any]) -> str:
    """Hash sorted path/content-digest pairs using the published kit algorithm."""

    artifact_set = manifest.get("artifact_set")
    if not isinstance(artifact_set, Mapping):
        raise ConformanceKitError("manifest artifact_set must be an object")
    if artifact_set.get("algorithm") != "sha256-path-nul-content-sha256-lf-v1":
        raise ConformanceKitError("unsupported conformance artifact-set algorithm")
    patterns = artifact_set.get("patterns")
    if (
        not isinstance(patterns, list)
        or not patterns
        or any(not isinstance(pattern, str) or not pattern for pattern in patterns)
    ):
        raise ConformanceKitError("artifact-set patterns must be non-empty strings")
    paths: set[Path] = set()
    for pattern in patterns:
        paths.update(path for path in protocol_dir.glob(pattern) if path.is_file())
    if not paths:
        raise ConformanceKitError("artifact-set patterns selected no files")
    digest = hashlib.sha256()
    for path in sorted(paths, key=lambda item: item.relative_to(protocol_dir).as_posix()):
        relative = path.relative_to(protocol_dir).as_posix()
        content_digest = hashlib.sha256(path.read_bytes()).hexdigest()
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        digest.update(content_digest.encode("ascii"))
        digest.update(b"\n")
    return digest.hexdigest()


def verify_artifact_set(protocol_dir: Path, manifest: Mapping[str, Any]) -> str:
    """Return the verified kit digest or fail before executing any fixture."""

    expected = manifest["artifact_set"].get("sha256")
    actual = artifact_set_digest(protocol_dir, manifest)
    if expected != actual:
        raise ConformanceKitError(
            f"conformance artifact-set digest mismatch: expected={expected}, actual={actual}"
        )
    return actual


def _suffix_expectation(
    filename: str,
    expectations: Mapping[str, Any],
) -> tuple[str, str]:
    matches = [
        (suffix, value)
        for suffix, value in expectations.items()
        if filename.endswith(suffix)
    ]
    if len(matches) != 1:
        raise ConformanceKitError(
            f"raw fixture {filename!r} matches {len(matches)} expectation suffixes"
        )
    value = matches[0][1]
    if not isinstance(value, Mapping):
        raise ConformanceKitError("raw fixture expectation must be an object")
    schema = value.get("schema")
    contract = value.get("contract")
    if schema not in _OUTCOMES or contract not in _OUTCOMES:
        raise ConformanceKitError("raw fixture expectation uses an unknown outcome")
    return schema, contract


def _prefix_matches(filename: str, entries: Sequence[Any]) -> list[Mapping[str, Any]]:
    return [
        entry
        for entry in entries
        if isinstance(entry, Mapping)
        and isinstance(entry.get("prefix"), str)
        and (
            filename.startswith(entry["prefix"] + ".")
            or filename.startswith(entry["prefix"] + "-")
        )
    ]


def _pointer_for(filename: str, entry: Mapping[str, Any]) -> str:
    pointer = entry.get("schema_pointer")
    if isinstance(pointer, str):
        return pointer
    by_suffix = entry.get("schema_pointer_by_suffix")
    if isinstance(by_suffix, Mapping):
        matches = [
            value
            for suffix, value in by_suffix.items()
            if isinstance(suffix, str)
            and isinstance(value, str)
            and filename.endswith(suffix)
        ]
        if len(matches) == 1:
            return matches[0]
    raise ConformanceKitError(f"no unambiguous schema pointer for {filename!r}")


def fixture_specs(protocol_dir: Path, manifest: Mapping[str, Any]) -> tuple[FixtureSpec, ...]:
    """Resolve every published fixture exactly once through the manifest."""

    fixture_dir = protocol_dir / "fixtures"
    raw_files = {
        entry.get("fixture"): entry
        for entry in manifest["raw_files"]
        if isinstance(entry, Mapping)
    }
    specs: list[FixtureSpec] = []
    for path in sorted(fixture_dir.glob("*.json")):
        filename = path.name
        raw_exact = raw_files.get(filename)
        raw_matches = _prefix_matches(filename, manifest["raw_families"])
        case_matches = _prefix_matches(filename, manifest["case_families"])
        matches = ([raw_exact] if raw_exact is not None else []) + raw_matches + case_matches
        if len(matches) != 1:
            raise ConformanceKitError(
                f"fixture {filename!r} has {len(matches)} manifest routes"
            )
        entry = matches[0]
        if entry in case_matches:
            specs.append(
                FixtureSpec(
                    case_id=filename.removesuffix(".json"),
                    fixture=f"fixtures/{filename}",
                    schema_file=entry["schema_file"],
                    schema_pointer=_pointer_for(filename, entry),
                    contract=None,
                    behavior=entry["behavior"],
                    expected_schema="accept",
                    expected_contract="not_run",
                    expected_behavior="accept",
                )
            )
        else:
            expected_schema, expected_contract = _suffix_expectation(
                filename,
                manifest["raw_expectations"],
            )
            contract = entry.get("contract")
            if contract is None:
                expected_contract = "not_run"
            specs.append(
                FixtureSpec(
                    case_id=filename.removesuffix(".json"),
                    fixture=f"fixtures/{filename}",
                    schema_file=entry["schema_file"],
                    schema_pointer=_pointer_for(filename, entry),
                    contract=contract,
                    behavior=None,
                    expected_schema=expected_schema,
                    expected_contract=expected_contract,
                    expected_behavior="not_run",
                )
            )
    for entry in manifest["reference_files"]:
        if not isinstance(entry, Mapping):
            raise ConformanceKitError("reference fixture entry must be an object")
        filename = entry["fixture"]
        specs.append(
            FixtureSpec(
                case_id=f"reference-{filename.removesuffix('.json')}",
                fixture=filename,
                schema_file=entry["schema_file"],
                schema_pointer=entry["schema_pointer"],
                contract=None,
                behavior="reference_fixture",
                expected_schema="accept",
                expected_contract="not_run",
                expected_behavior="accept",
            )
        )
    case_ids = [spec.case_id for spec in specs]
    if len(case_ids) != len(set(case_ids)):
        raise ConformanceKitError("conformance case identifiers must be unique")
    return tuple(sorted(specs, key=lambda spec: spec.case_id))


Builder = Callable[[Mapping[str, Any]], Any]


def _decode_canonical(cls: type[Any]) -> Builder:
    def build(payload: Mapping[str, Any]) -> Any:
        return model.decode_canonical_json(canonical.encode_bytes(dict(payload)), cls)

    return build


def _from_record(cls: type[Any]) -> Builder:
    def build(payload: Mapping[str, Any]) -> Any:
        return cls.from_record(payload)

    return build


def _authority(payload: Mapping[str, Any]) -> Authority:
    return Authority(
        principals=tuple(payload["principals"]),
        readable_scopes=tuple(payload["readable_scopes"]),
        writable_scopes=tuple(payload["writable_scopes"]),
        allowed_effects=tuple(Effect(value) for value in payload["allowed_effects"]),
        approvals=tuple(payload["approvals"]),
    )


def _budget(payload: Mapping[str, Any]) -> ResourceBudget:
    return ResourceBudget(**payload)


def _approval(payload: Mapping[str, Any]) -> EffectApproval:
    return EffectApproval(
        effect=Effect(payload["effect"]),
        approval_id=payload["approval_id"],
    )


def _disclosure(payload: Mapping[str, Any]) -> ExecutionDisclosure:
    return ExecutionDisclosure(
        authority=_authority(payload["authority"]),
        budget=_budget(payload["budget"]),
        effects=tuple(Effect(value) for value in payload["effects"]),
        approvals=tuple(_approval(value) for value in payload["approvals"]),
    )


def _receipt(payload: Mapping[str, Any]) -> AuthorizationReceipt:
    return AuthorizationReceipt(
        capability_id=payload["capability_id"],
        capability_version=payload["capability_version"],
        authority=_authority(payload["authority"]),
        budget=_budget(payload["budget"]),
        effects=tuple(Effect(value) for value in payload["effects"]),
        approvals=tuple(_approval(value) for value in payload["approvals"]),
    )


def _predictive(payload: Mapping[str, Any]) -> semantics.PredictiveArtifact:
    return semantics.PredictiveArtifact(
        **{
            **payload,
            "target_value_ids": tuple(payload["target_value_ids"]),
            "uncertainty": tuple(
                semantics.UncertaintyComponent.from_record(value)
                for value in payload["uncertainty"]
            ),
        }
    )


def _decision(payload: Mapping[str, Any]) -> semantics.DecisionArtifact:
    return semantics.DecisionArtifact(
        **{
            **payload,
            "alternatives": tuple(payload["alternatives"]),
            "assumptions": tuple(payload["assumptions"]),
        }
    )


_BUILDERS: dict[str, Builder] = {
    "artifact_ref": _decode_canonical(model.ArtifactRef),
    "capability_ref": _decode_canonical(model.CapabilityRef),
    "problem": _decode_canonical(model.Problem),
    "program": _decode_canonical(model.Program),
    "result": _decode_canonical(model.Result),
    "authority": _authority,
    "budget": _budget,
    "effect_approval": _approval,
    "execution_disclosure": _disclosure,
    "authorization_receipt": _receipt,
    "constraint_spec": _from_record(semantics.ConstraintSpec),
    "transform_spec": _from_record(semantics.TransformSpec),
    "prior_spec": _from_record(semantics.PriorSpec),
    "value_spec": _from_record(semantics.ValueSpec),
    "likelihood_spec": _from_record(semantics.LikelihoodSpec),
    "observation_spec": _from_record(semantics.ObservationSpec),
    "uncertainty_component": _from_record(semantics.UncertaintyComponent),
    "posterior_artifact": _from_record(semantics.PosteriorArtifact),
    "predictive_artifact": _predictive,
    "calibration_artifact": lambda payload: semantics.CalibrationArtifact(**payload),
    "decision_artifact": _decision,
    "capability_extension": lambda payload: semantics.CapabilityExtension(**payload),
    "trace_event": lambda payload: semantics.TraceEvent(**payload),
}


def _support(payload: Mapping[str, Any]) -> SchemaSupport:
    return SchemaSupport(
        schema_id=payload["schema_id"],
        readable_versions=tuple(payload["readable_versions"]),
        writable_versions=tuple(payload["writable_versions"]),
        understood_extension_namespaces=frozenset(
            payload["understood_extension_namespaces"]
        ),
        preserves_unknown_extensions=payload["preserves_unknown_extensions"],
    )


def _error_code(error: Exception) -> str:
    cause: BaseException | None = error
    while cause is not None:
        if isinstance(cause, canonical.DuplicateKeyError):
            return "nfc_key_collision"
        if isinstance(cause, canonical.UnsafeIntegerError):
            return "unsafe_integer"
        cause = cause.__cause__
    message = str(error)
    if "non-namespaced" in message:
        return "invalid_extension_namespace"
    if "unsupported source" in message:
        return "unsupported_schema_version"
    if "missing required" in message:
        return "missing_required_fields"
    return type(error).__name__


def _versioned_document(payload: Mapping[str, Any]) -> Any:
    evolution = SchemaEvolution(
        SchemaVersion(
            schema_id=payload["schema_id"],
            version=entry["version"],
            required_fields=frozenset(entry["required_fields"]),
            optional_fields=frozenset(entry["optional_fields"]),
            extension_field=entry["extension_field"],
            extension_required=entry["extension_required"],
        )
        for entry in payload["versions"]
    )
    return evolution.validate(payload["document"])


def _schema_negotiation(payload: Mapping[str, Any]) -> Any:
    negotiated = negotiate_schema(
        _support(payload["producer"]),
        _support(payload["consumer"]),
        required_extension_namespaces=payload["required_extension_namespaces"],
    )
    return {
        "schema_id": negotiated.schema_id,
        "version": negotiated.version,
        "required_extension_namespaces": sorted(
            negotiated.required_extension_namespaces
        ),
    }


def _extension_round_trip(payload: Mapping[str, Any]) -> Any:
    document = payload["document"]
    required = frozenset(
        key
        for key in document
        if key not in {"schema_version", payload["extension_field"], "nested"}
    )
    optional = frozenset({"nested"}) if "nested" in document else frozenset()
    evolution = SchemaEvolution(
        (
            SchemaVersion(
                schema_id="https://imbra.ai/protocols/fixture-record",
                version="1.0.0",
                required_fields=required,
                optional_fields=optional,
                extension_field=payload["extension_field"],
            ),
        )
    )
    return evolution.validate(document)


def _unsupported_version(payload: Mapping[str, Any]) -> Any:
    evolution = SchemaEvolution(
        (
            SchemaVersion(
                schema_id="https://imbra.ai/protocols/fixture-record",
                version="1.0.0",
                required_fields=frozenset({"record_id"}),
            ),
        )
    )
    return evolution.validate(payload["document"])


def _reference_fixture(payload: Mapping[str, Any]) -> Any:
    value = semantics.ValueSpec.from_record(payload["value"])
    observation = semantics.ObservationSpec.from_record(payload["observation"])
    return {
        **payload,
        "value": semantics.to_record(value),
        "observation": semantics.to_record(observation),
    }


_BEHAVIORS: dict[str, Callable[[Mapping[str, Any]], Any]] = {
    "versioned_document": _versioned_document,
    "schema_negotiation": _schema_negotiation,
    "extension_round_trip": _extension_round_trip,
    "unsupported_version": _unsupported_version,
    "reference_fixture": _reference_fixture,
}


def _behavior_matches(name: str, payload: Mapping[str, Any]) -> tuple[bool, str | None]:
    expected = payload if name == "reference_fixture" else payload["expected"]
    try:
        actual = _BEHAVIORS[name](payload)
    except (SchemaMigrationError, SchemaNegotiationError, ValueError) as error:
        if isinstance(expected, Mapping) and set(expected) == {"error"}:
            actual_code = (
                error.reason.value
                if isinstance(error, SchemaNegotiationError)
                else _error_code(error)
            )
            if actual_code == expected["error"]:
                return True, None
            return False, f"expected error {expected['error']!r}, got {actual_code!r}"
        return False, f"unexpected {type(error).__name__}: {error}"
    if isinstance(expected, Mapping) and set(expected) == {"error"}:
        return False, f"expected error {expected['error']!r}, behavior accepted"
    if canonical.normalize(actual) != canonical.normalize(expected):
        return False, "behavior output did not equal the published expected value"
    return True, None


def _run_case(
    protocol_dir: Path,
    store: SchemaStore,
    spec: FixtureSpec,
) -> CaseResult:
    fixture_path = protocol_dir / spec.fixture
    payload = _load_json(fixture_path)
    if not isinstance(payload, Mapping):
        payload_mapping: Mapping[str, Any] = {}
    else:
        payload_mapping = payload
    diagnostics: list[str] = []
    schema_errors = validate(
        payload,
        schema_file=spec.schema_file,
        pointer=spec.schema_pointer,
        store=store,
    )
    actual_schema = "reject" if schema_errors else "accept"
    if actual_schema != spec.expected_schema:
        diagnostics.append(
            f"schema expected {spec.expected_schema}, got {actual_schema}: "
            + "; ".join(schema_errors[:3])
        )

    actual_contract = "not_run"
    if spec.expected_contract != "not_run":
        try:
            _BUILDERS[spec.contract](payload_mapping)  # type: ignore[index]
        except Exception as error:  # contract surface intentionally spans stable error classes
            actual_contract = "reject"
            if spec.expected_contract != "reject":
                diagnostics.append(
                    f"contract expected accept, got {type(error).__name__}"
                )
        else:
            actual_contract = "accept"
            if spec.expected_contract != "accept":
                diagnostics.append("contract expected rejection, got acceptance")

    actual_behavior = "not_run"
    if spec.behavior is not None:
        matched, diagnostic = _behavior_matches(spec.behavior, payload_mapping)
        actual_behavior = "accept" if matched else "reject"
        if diagnostic is not None:
            diagnostics.append(diagnostic)
    passed = (
        actual_schema == spec.expected_schema
        and actual_contract == spec.expected_contract
        and actual_behavior == spec.expected_behavior
        and not diagnostics
    )
    return CaseResult(
        case_id=spec.case_id,
        fixture=spec.fixture,
        fixture_sha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
        expected_schema=spec.expected_schema,
        actual_schema=actual_schema,
        expected_contract=spec.expected_contract,
        actual_contract=actual_contract,
        expected_behavior=spec.expected_behavior,
        actual_behavior=actual_behavior,
        passed=passed,
        diagnostics=tuple(diagnostics),
    )


def run_reference_conformance(
    protocol_dir: Path = PROTOCOL_DIR,
    *,
    implementation_id: str = "imbra-python-reference",
    implementation_version: str = __version__,
) -> ConformanceReport:
    """Execute every published case against the installed Python contracts."""

    protocol_dir = Path(protocol_dir)
    manifest = load_manifest(protocol_dir)
    kit_digest = verify_artifact_set(protocol_dir, manifest)
    store = SchemaStore(protocol_dir)
    cases = tuple(
        _run_case(protocol_dir, store, spec)
        for spec in fixture_specs(protocol_dir, manifest)
    )
    passed_count = sum(case.passed for case in cases)
    return ConformanceReport(
        schema_version=SCHEMA_VERSION,
        protocol_version=PROTOCOL_VERSION,
        kit_sha256=kit_digest,
        manifest_sha256=hashlib.sha256(
            (protocol_dir / MANIFEST_NAME).read_bytes()
        ).hexdigest(),
        implementation={
            "language": "python",
            "implementation_id": implementation_id,
            "implementation_version": implementation_version,
        },
        passed=passed_count == len(cases),
        case_count=len(cases),
        passed_count=passed_count,
        failed_count=len(cases) - passed_count,
        cases=cases,
    )


def verify_consumer_report(
    protocol_dir: Path,
    report: Mapping[str, Any],
) -> tuple[str, ...]:
    """Validate a Python, TypeScript, or Swift report against this exact kit.

    This checks structure, kit identity, case coverage, immutable expectations,
    fixture digests, and summary arithmetic.  It does not authenticate who ran
    the implementation; release evidence must add an artifact-bound build and
    execution receipt.
    """

    protocol_dir = Path(protocol_dir)
    manifest = load_manifest(protocol_dir)
    kit_digest = verify_artifact_set(protocol_dir, manifest)
    store = SchemaStore(protocol_dir)
    reasons = list(
        validate(
            report,
            schema_file=REPORT_SCHEMA,
            pointer=REPORT_POINTER,
            store=store,
        )
    )
    if reasons:
        return tuple(reasons)
    if report["kit_sha256"] != kit_digest:
        reasons.append("report kit_sha256 does not identify this fixture kit")
    manifest_digest = hashlib.sha256(
        (protocol_dir / MANIFEST_NAME).read_bytes()
    ).hexdigest()
    if report["manifest_sha256"] != manifest_digest:
        reasons.append("report manifest_sha256 does not identify this manifest")
    specs = {spec.case_id: spec for spec in fixture_specs(protocol_dir, manifest)}
    submitted = {
        case["case_id"]: case
        for case in report["cases"]
        if isinstance(case, Mapping) and isinstance(case.get("case_id"), str)
    }
    if len(submitted) != len(report["cases"]):
        reasons.append("report case identifiers must be unique strings")
    missing = sorted(specs.keys() - submitted.keys())
    extra = sorted(submitted.keys() - specs.keys())
    if missing:
        reasons.append(f"report is missing cases: {missing}")
    if extra:
        reasons.append(f"report has unknown cases: {extra}")
    for case_id in sorted(specs.keys() & submitted.keys()):
        spec = specs[case_id]
        case = submitted[case_id]
        expected = {
            "fixture": spec.fixture,
            "expected_schema": spec.expected_schema,
            "expected_contract": spec.expected_contract,
            "expected_behavior": spec.expected_behavior,
        }
        for field, value in expected.items():
            if case[field] != value:
                reasons.append(f"{case_id}: immutable {field} mismatch")
        fixture_digest = hashlib.sha256(
            (protocol_dir / spec.fixture).read_bytes()
        ).hexdigest()
        if case["fixture_sha256"] != fixture_digest:
            reasons.append(f"{case_id}: fixture digest mismatch")
        actual_pass = (
            case["actual_schema"] == spec.expected_schema
            and case["actual_contract"] == spec.expected_contract
            and case["actual_behavior"] == spec.expected_behavior
            and not case["diagnostics"]
        )
        if case["passed"] != actual_pass:
            reasons.append(f"{case_id}: passed flag contradicts outcomes")
    passed_count = sum(bool(case.get("passed")) for case in report["cases"])
    if report["case_count"] != len(report["cases"]):
        reasons.append("case_count does not equal cases length")
    if report["passed_count"] != passed_count:
        reasons.append("passed_count does not equal passing cases")
    if report["failed_count"] != len(report["cases"]) - passed_count:
        reasons.append("failed_count does not equal failing cases")
    if report["passed"] != (passed_count == len(report["cases"])):
        reasons.append("report passed flag contradicts case outcomes")
    return tuple(dict.fromkeys(reasons))


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--protocol-dir",
        type=Path,
        default=PROTOCOL_DIR,
        help="released protocol-v1 directory (default: installed kit)",
    )
    parser.add_argument(
        "--verify-report",
        type=Path,
        help="validate an existing language-neutral report instead of running Python",
    )
    parser.add_argument("--implementation-id", default="imbra-python-reference")
    parser.add_argument("--implementation-version", default=__version__)
    parser.add_argument(
        "--json",
        action="store_true",
        help="emit the full canonical report instead of a one-line summary",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        if args.verify_report is not None:
            report = _load_json(args.verify_report)
            if not isinstance(report, Mapping):
                raise ConformanceKitError("submitted conformance report must be an object")
            reasons = verify_consumer_report(args.protocol_dir, report)
            if args.json:
                print(
                    json.dumps(
                        {"accepted": not reasons, "reasons": list(reasons)},
                        indent=2,
                        sort_keys=True,
                    )
                )
            else:
                print("accepted" if not reasons else f"rejected: {reasons[0]}")
            return 0 if not reasons else 1
        report = run_reference_conformance(
            args.protocol_dir,
            implementation_id=args.implementation_id,
            implementation_version=args.implementation_version,
        )
        if args.json:
            print(json.dumps(report.to_record(), indent=2, sort_keys=True))
        else:
            print(
                f"{report.passed_count}/{report.case_count} cases passed; "
                f"kit={report.kit_sha256}"
            )
        return 0 if report.passed else 1
    except ConformanceKitError as error:
        print(f"conformance kit error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = [
    "PROTOCOL_DIR",
    "CaseResult",
    "ConformanceKitError",
    "ConformanceReport",
    "FixtureSpec",
    "artifact_set_digest",
    "fixture_specs",
    "load_manifest",
    "main",
    "run_reference_conformance",
    "verify_artifact_set",
    "verify_consumer_report",
]
