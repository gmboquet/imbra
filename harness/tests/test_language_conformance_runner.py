from __future__ import annotations

from copy import deepcopy

import pytest

from imbra.language.conformance import (
    PROTOCOL_DIR,
    ConformanceKitError,
    load_manifest,
    run_reference_conformance,
    verify_artifact_set,
    verify_consumer_report,
)

PROTOCOLS = PROTOCOL_DIR


def test_released_runner_covers_positive_negative_contract_and_compatibility() -> None:
    report = run_reference_conformance(PROTOCOLS)
    cases = {case.case_id: case for case in report.cases}

    assert report.passed is True
    assert report.failed_count == 0
    assert cases["language-problem.valid"].actual_schema == "accept"
    assert cases["language-problem.valid"].actual_contract == "accept"
    assert (
        cases["language-problem.empty-acceptance.invalid"].actual_schema
        == "reject"
    )
    assert (
        cases["language-program.duplicate-node-id.contract-invalid"].actual_contract
        == "reject"
    )
    assert (
        cases[
            "schema-version-compat.older-minor-with-extension"
        ].actual_behavior
        == "accept"
    )
    assert verify_consumer_report(PROTOCOLS, report.to_record()) == ()


def test_report_verifier_rejects_changed_expectations_and_fixture_identity() -> None:
    report = run_reference_conformance(PROTOCOLS).to_record()
    case = next(
        item
        for item in report["cases"]
        if item["case_id"] == "language-problem.valid"
    )
    case["expected_schema"] = "reject"
    case["fixture_sha256"] = "0" * 64
    report["manifest_sha256"] = "0" * 64

    reasons = verify_consumer_report(PROTOCOLS, report)

    assert any("manifest_sha256" in reason for reason in reasons)
    assert any("immutable expected_schema mismatch" in reason for reason in reasons)
    assert any("fixture digest mismatch" in reason for reason in reasons)


def test_artifact_set_digest_fails_closed_before_fixture_execution() -> None:
    manifest = deepcopy(load_manifest(PROTOCOLS))
    manifest["artifact_set"]["sha256"] = "0" * 64

    with pytest.raises(ConformanceKitError, match="artifact-set digest mismatch"):
        verify_artifact_set(PROTOCOLS, manifest)


def test_installed_kit_uses_the_harness_version_for_the_implementation():
    from imbra import __version__

    report = run_reference_conformance()
    assert report.schema_version == "1.0.0"
    assert report.implementation["implementation_version"] == __version__
