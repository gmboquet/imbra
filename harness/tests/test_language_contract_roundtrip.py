from __future__ import annotations

import dataclasses

import pytest

from imbra.language import (
    ArtifactRef,
    Authority,
    CapabilityRef,
    ContractError,
    Effect,
    Problem,
    Program,
    ProgramNode,
    ResourceBudget,
    Result,
    ResultStatus,
    canonical_json,
    decode_canonical_json,
    semantic_hash,
)


def _contracts() -> tuple[ArtifactRef, CapabilityRef, Problem, Program, Result]:
    artifact = ArtifactRef(
        artifact_id="artifact:answer",
        schema_id="schema:answer",
        schema_version="1.0.0",
        content_sha256="a" * 64,
        media_type="application/vnd.imbra.answer+json",
        revision=2,
        size_bytes=41,
    )
    capability = CapabilityRef(
        capability_id="capability:verified-answer",
        version="1.2.0",
        input_schema="schema:question",
        output_schema="schema:answer",
        effects=(Effect.PURE, Effect.READ),
        verifier="capability:answer-verifier@1",
    )
    problem = Problem(
        problem_id="problem:root",
        objective="Produce a verified answer.",
        output_schema="schema:answer",
        acceptance={"minimum_evidence": 1, "verified": True},
        evidence=("evidence:policy",),
        inputs=(artifact,),
        authority=Authority(
            principals=("principal:operator",),
            readable_scopes=("scope:public",),
            allowed_effects=(Effect.PURE, Effect.READ),
            approvals=("approval:read",),
        ),
        budget=ResourceBudget(
            wall_seconds=30,
            cpu_seconds=10,
            memory_bytes=1_000_000,
            storage_bytes=100_000,
            network_bytes=5_000,
            tokens=2_000,
            cost=1.5,
            child_depth=1,
        ),
        extensions={"example:priority": "high"},
    )
    program = Program(
        program_id="program:root",
        problem_id=problem.problem_id,
        nodes=(
            ProgramNode(
                node_id="node:call",
                operation="call",
                capability=capability,
                input_refs=(artifact.artifact_id,),
            ),
            ProgramNode(
                node_id="node:return",
                operation="return",
                dependencies=("node:call",),
                terminal=True,
            ),
        ),
        architecture_epoch="imbra-architecture-v1",
        revision=2,
        parent_program_sha256="b" * 64,
    )
    result = Result(
        problem_id=problem.problem_id,
        status=ResultStatus.SATISFIED,
        output=artifact,
        evidence=(artifact,),
        run_id="run:01",
    )
    return artifact, capability, problem, program, result


@pytest.mark.parametrize("value", _contracts())
def test_lan01_contract_values_round_trip_identically(value: object) -> None:
    encoded = canonical_json(value)

    restored = decode_canonical_json(encoded, type(value))

    assert restored == value
    assert canonical_json(restored) == encoded
    assert semantic_hash(restored) == semantic_hash(value)


@pytest.mark.parametrize(
    ("value", "changes"),
    (
        (_contracts()[0], {"artifact_id": "  "}),
        (_contracts()[0], {"content_sha256": "A" * 64}),
        (_contracts()[0], {"revision": True}),
        (_contracts()[1], {"capability_id": ""}),
        (_contracts()[2], {"parent_problem_id": ""}),
        (_contracts()[2], {"acceptance": {1: "ambiguous"}}),
        (_contracts()[2], {"extensions": {"unnamespaced": True}}),
        (_contracts()[2], {"extensions": {":": True}}),
        (_contracts()[2], {"extensions": {"a:": True}}),
        (_contracts()[2], {"extensions": {":a": True}}),
        (_contracts()[3], {"parent_program_sha256": "not-a-digest"}),
        (_contracts()[3], {"schema_version": "2.0.0"}),
    ),
)
def test_lan01_invalid_identity_states_fail_closed(value: object, changes: dict[str, object]) -> None:
    with pytest.raises(ContractError):
        dataclasses.replace(value, **changes)


@pytest.mark.parametrize(
    "changes",
    (
        {"status": "invented", "limitations": ("not valid",)},
        {"status": ResultStatus.SATISFIED, "output": None},
        {"status": ResultStatus.PARTIAL, "output": None},
        {"status": ResultStatus.FAILED, "limitations": ("",)},
        {"status": ResultStatus.SATISFIED, "output": "artifact:untyped"},
        {"status": ResultStatus.SATISFIED, "run_id": ""},
    ),
)
def test_lan01_invalid_result_states_fail_closed(changes: dict[str, object]) -> None:
    result = _contracts()[-1]

    with pytest.raises(ContractError):
        dataclasses.replace(result, **changes)


def test_lan01_decoder_rejects_noncanonical_or_ambiguous_input() -> None:
    artifact = _contracts()[0]
    noncanonical = canonical_json(artifact).replace('{"artifact_id":', '{"artifact_id" :', 1)
    unexpected = canonical_json({**dataclasses.asdict(artifact), "identity": "forged"})

    with pytest.raises(ContractError):
        decode_canonical_json(noncanonical, ArtifactRef)
    with pytest.raises(ContractError):
        decode_canonical_json(unexpected, ArtifactRef)


def test_lan01_identity_text_is_normalized_before_round_trip() -> None:
    artifact = dataclasses.replace(_contracts()[0], artifact_id="artifact:cafe\u0301")

    assert artifact.artifact_id == "artifact:café"
    assert decode_canonical_json(canonical_json(artifact), ArtifactRef) == artifact
