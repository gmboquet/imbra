from __future__ import annotations

import dataclasses
import json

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
    canonical,
)
from imbra.language.authority import ExecutionDisclosure
from imbra.runtime import (
    CallDisclosure,
    CapabilityOutcome,
    ExecutionPolicy,
    ProgramBinding,
    ProgramBundle,
    ProgramExecution,
    ProgramExecutionError,
    ProgramInterpreter,
    decode_program_events,
    encode_program_events,
    replay_program_events,
)


def artifact(artifact_id: str, schema_id: str, content: str) -> ArtifactRef:
    return ArtifactRef(
        artifact_id=artifact_id,
        schema_id=schema_id,
        schema_version="1.0.0",
        content_sha256=canonical.canonical_digest(content),
    )


class ExactExecutor:
    def __init__(self, outputs: dict[str, CapabilityOutcome]) -> None:
        self.outputs = outputs
        self.calls: list[tuple[str, tuple[str, ...]]] = []

    def execute(
        self,
        capability: CapabilityRef,
        inputs: tuple[ArtifactRef, ...],
    ) -> CapabilityOutcome:
        self.calls.append((capability.capability_id, tuple(item.artifact_id for item in inputs)))
        return self.outputs[capability.capability_id]


def policy_for(
    root: ProgramBinding,
    children: tuple[ProgramBinding, ...],
    *,
    max_depth: int = 1,
) -> ExecutionPolicy:
    disclosures = []
    for binding in (root, *children):
        delegated = tuple(
            node.child_problem.budget
            for node in binding.program.nodes
            if node.operation == "delegate" and node.child_problem is not None
        )
        call_count = sum(
            node.operation == "call" for node in binding.program.nodes
        )
        additive = (
            "wall_seconds",
            "cpu_seconds",
            "accelerator_seconds",
            "storage_bytes",
            "network_bytes",
            "tokens",
            "cost",
        )
        remaining = {
            name: (
                getattr(binding.problem.budget, name)
                - sum(getattr(item, name) for item in delegated)
            )
            / call_count
            if call_count and name
            in {"wall_seconds", "cpu_seconds", "accelerator_seconds", "cost"}
            else (
                getattr(binding.problem.budget, name)
                - sum(getattr(item, name) for item in delegated)
            )
            // call_count
            if call_count
            else 0
            for name in additive
        }
        for node in binding.program.nodes:
            if node.operation != "call":
                continue
            assert node.capability is not None
            disclosures.append(
                CallDisclosure(
                    problem_sha256=binding.problem.semantic_id,
                    program_sha256=binding.program.semantic_id,
                    node_id=node.node_id,
                    disclosure=ExecutionDisclosure(
                        authority=binding.problem.authority,
                        budget=ResourceBudget(
                            **remaining,
                            memory_bytes=binding.problem.budget.memory_bytes,
                            child_depth=0,
                        ),
                        effects=node.capability.effects,
                    ),
                )
            )
    return ExecutionPolicy(
        max_depth=max_depth,
        call_disclosures=tuple(sorted(disclosures, key=lambda item: item.key)),
    )


def recursive_fixture() -> tuple[ProgramBundle, ExactExecutor]:
    source = artifact("artifact:source", "schema:text", "observation")
    child_output = artifact("artifact:child-output", "schema:analysis", "analysis")
    final_output = artifact("artifact:final", "schema:answer", "answer")
    evidence = artifact("artifact:evidence", "schema:evidence", "citation")
    authority = Authority(allowed_effects=(Effect.PURE,))
    budget = ResourceBudget(wall_seconds=10, child_depth=2)
    parent_problem = Problem(
        problem_id="problem:parent",
        objective="Produce a verified answer",
        output_schema="schema:answer",
        acceptance={"verified": True},
        inputs=(source,),
        authority=authority,
        budget=budget,
    )
    child_problem = Problem(
        problem_id="problem:child",
        objective="Analyze the source",
        output_schema="schema:analysis",
        acceptance={"grounded": True},
        inputs=(source,),
        authority=authority,
        budget=ResourceBudget(wall_seconds=5, child_depth=1),
        parent_problem_id=parent_problem.problem_id,
    )
    analyze = CapabilityRef(
        capability_id="capability:analyze",
        version="1.0.0",
        input_schema="schema:text",
        output_schema="schema:analysis",
    )
    synthesize = CapabilityRef(
        capability_id="capability:synthesize",
        version="1.0.0",
        input_schema="schema:analysis",
        output_schema="schema:answer",
    )
    parent_seed = Program(
        program_id="program:parent",
        problem_id=parent_problem.problem_id,
        architecture_epoch="epoch:1",
        nodes=(
            ProgramNode(
                node_id="delegate",
                operation="delegate",
                input_refs=(source.artifact_id,),
                child_problem=child_problem,
            ),
            ProgramNode(
                node_id="synthesize",
                operation="call",
                capability=synthesize,
                dependencies=("delegate",),
                input_refs=("delegate",),
            ),
            ProgramNode(
                node_id="return",
                operation="return",
                dependencies=("synthesize",),
                input_refs=("synthesize",),
                terminal=True,
            ),
        ),
    )
    child_program = Program(
        program_id="program:child",
        problem_id=child_problem.problem_id,
        architecture_epoch="epoch:1",
        parent_program_sha256=parent_seed.semantic_id,
        nodes=(
            ProgramNode(
                node_id="analyze",
                operation="call",
                capability=analyze,
                input_refs=(source.artifact_id,),
            ),
            ProgramNode(
                node_id="return",
                operation="return",
                dependencies=("analyze",),
                input_refs=("analyze",),
                terminal=True,
            ),
        ),
    )
    root_binding = ProgramBinding(parent_problem, parent_seed)
    child_bindings = (ProgramBinding(child_problem, child_program),)
    bundle = ProgramBundle(
        root=root_binding,
        policy=policy_for(root_binding, child_bindings),
        children=child_bindings,
    )
    executor = ExactExecutor(
        {
            "capability:analyze": CapabilityOutcome(child_output, (evidence,)),
            "capability:synthesize": CapabilityOutcome(final_output, (evidence,)),
        }
    )
    return bundle, executor


def rechain(events):
    chained = []
    parent = None
    for sequence, event in enumerate(events):
        current = dataclasses.replace(
            event,
            sequence=sequence,
            parent_event_sha256=parent,
            event_sha256="",
        )
        chained.append(current)
        parent = current.event_sha256
    return tuple(chained)


def test_manual_recursive_program_executes_and_replays_without_executor_or_transcript() -> None:
    bundle, executor = recursive_fixture()
    execution = ProgramInterpreter(executor).execute(bundle, run_id="run:recursive")

    assert execution.result.output is not None
    assert execution.result.output.artifact_id == "artifact:final"
    assert [call[0] for call in executor.calls] == [
        "capability:analyze",
        "capability:synthesize",
    ]
    assert len(execution.result.evidence) == 1

    encoded = encode_program_events(execution.events)
    assert b"message" not in encoded
    assert b"prompt" not in encoded
    assert b"transcript" not in encoded
    decoded = decode_program_events(encoded)
    assert replay_program_events(bundle, decoded) == execution.result
    assert replay_program_events(bundle, encoded) == execution.result


def test_bundle_rejects_missing_wrong_parent_and_unreachable_child_bindings() -> None:
    bundle, _ = recursive_fixture()
    with pytest.raises(ProgramExecutionError, match="no exact child"):
        ProgramBundle(root=bundle.root, policy=bundle.policy)

    child = bundle.children[0]
    wrong_parent = dataclasses.replace(child.program, parent_program_sha256="0" * 64)
    with pytest.raises(ProgramExecutionError, match="parent digest"):
        ProgramBundle(
            bundle.root,
            bundle.policy,
            (ProgramBinding(child.problem, wrong_parent),),
        )

    unused_problem = dataclasses.replace(
        child.problem,
        problem_id="problem:unused",
        parent_problem_id=bundle.root.problem.problem_id,
    )
    unused_program = dataclasses.replace(
        child.program,
        program_id="program:unused",
        problem_id=unused_problem.problem_id,
    )
    with pytest.raises(ProgramExecutionError, match="unreachable"):
        ProgramBundle(
            bundle.root,
            bundle.policy,
            (*bundle.children, ProgramBinding(unused_problem, unused_program)),
        )


def test_interpreter_rejects_unsupported_ambiguous_and_schema_invalid_execution() -> None:
    bundle, executor = recursive_fixture()
    child = bundle.children[0]
    invalid_node = dataclasses.replace(child.program.nodes[0], operation="mystery")
    invalid_child = dataclasses.replace(
        child.program,
        nodes=(invalid_node, *child.program.nodes[1:]),
    )
    invalid_bundle = ProgramBundle(
        bundle.root,
        policy_for(
            bundle.root,
            (ProgramBinding(child.problem, invalid_child),),
        ),
        (ProgramBinding(child.problem, invalid_child),),
    )
    with pytest.raises(ProgramExecutionError, match="unsupported"):
        ProgramInterpreter(executor).execute(invalid_bundle, run_id="run:invalid")

    bad_outcome = CapabilityOutcome(
        artifact("artifact:wrong", "schema:wrong", "wrong")
    )
    bad_executor = ExactExecutor(
        {
            "capability:analyze": bad_outcome,
            "capability:synthesize": bad_outcome,
        }
    )
    with pytest.raises(ProgramExecutionError, match="output schema"):
        ProgramInterpreter(bad_executor).execute(bundle, run_id="run:schema")


def test_replay_rejects_tamper_reorder_and_truncation() -> None:
    bundle, executor = recursive_fixture()
    events = ProgramInterpreter(executor).execute(bundle, run_id="run:replay").events

    payload = json.loads(encode_program_events(events))
    payload[1]["problem_id"] = "problem:tampered"
    tampered = canonical.encode_bytes(payload)
    with pytest.raises(ProgramExecutionError, match="digest"):
        replay_program_events(bundle, tampered)

    reordered = (events[1], events[0], *events[2:])
    with pytest.raises(ProgramExecutionError, match="sequence"):
        replay_program_events(bundle, reordered)

    with pytest.raises(ProgramExecutionError, match="truncated"):
        replay_program_events(bundle, events[:-1])


def test_verified_replay_rejects_forged_structure_outputs_and_evidence() -> None:
    bundle, executor = recursive_fixture()
    execution = ProgramInterpreter(executor).execute(bundle, run_id="run:adversarial")
    events = execution.events

    zero_node = rechain((events[0], events[-1]))
    with pytest.raises(ProgramExecutionError, match="skips"):
        replay_program_events(bundle, zero_node)

    call_index = next(
        index
        for index, event in enumerate(events)
        if event.node_id == "analyze"
    )
    unknown = list(events)
    unknown[call_index] = dataclasses.replace(
        unknown[call_index],
        operation="mystery",
        event_sha256="",
    )
    with pytest.raises(ProgramExecutionError, match="substituted"):
        replay_program_events(bundle, rechain(tuple(unknown)))

    delegate_index = next(
        index
        for index, event in enumerate(events)
        if event.node_id == "delegate"
    )
    mismatched_delegate = list(events)
    mismatched_delegate[delegate_index] = dataclasses.replace(
        mismatched_delegate[delegate_index],
        output=artifact("artifact:other", "schema:analysis", "other"),
        event_sha256="",
    )
    with pytest.raises(ProgramExecutionError, match="differs from its child"):
        replay_program_events(bundle, rechain(tuple(mismatched_delegate)))

    invented_evidence = list(events)
    invented_evidence[-1] = dataclasses.replace(
        invented_evidence[-1],
        evidence=(
            *invented_evidence[-1].evidence,
            artifact("artifact:invented", "schema:evidence", "invented"),
        ),
        event_sha256="",
    )
    with pytest.raises(ProgramExecutionError, match="outputs or evidence"):
        replay_program_events(bundle, rechain(tuple(invented_evidence)))

    with pytest.raises(ProgramExecutionError, match="does not match"):
        ProgramExecution(
            bundle=bundle,
            result=dataclasses.replace(
                execution.result,
                output=artifact("artifact:fake", "schema:answer", "fake"),
            ),
            events=events,
        )


def test_replay_is_bound_to_problem_semantics_and_rechecks_call_admission() -> None:
    bundle, executor = recursive_fixture()
    execution = ProgramInterpreter(executor).execute(bundle, run_id="run:admission")

    changed_problem = dataclasses.replace(
        bundle.root.problem,
        objective="A materially different objective",
    )
    changed_bundle = ProgramBundle(
        ProgramBinding(changed_problem, bundle.root.program),
        policy_for(
            ProgramBinding(changed_problem, bundle.root.program),
            bundle.children,
        ),
        bundle.children,
    )
    with pytest.raises(ProgramExecutionError, match="exact execution bundle"):
        replay_program_events(changed_bundle, execution.events)

    root_nodes = list(bundle.root.program.nodes)
    root_nodes[1] = dataclasses.replace(
        root_nodes[1],
        capability=dataclasses.replace(
            root_nodes[1].capability,
            effects=(Effect.EXTERNAL,),
        ),
    )
    external_program = dataclasses.replace(
        bundle.root.program,
        nodes=tuple(root_nodes),
    )
    child = bundle.children[0]
    rebound_child = dataclasses.replace(
        child.program,
        parent_program_sha256=external_program.semantic_id,
    )
    external_root = ProgramBinding(bundle.root.problem, external_program)
    external_children = (ProgramBinding(child.problem, rebound_child),)
    with pytest.raises(ProgramExecutionError, match="disclosure is not authorized"):
        ProgramBundle(
            external_root,
            policy_for(external_root, external_children),
            external_children,
        )


def test_recursion_policy_rejects_depth_budget_authority_and_disclosure_before_execution() -> None:
    bundle, executor = recursive_fixture()

    with pytest.raises(ProgramExecutionError, match="exceeds execution max_depth"):
        ProgramBundle(
            bundle.root,
            dataclasses.replace(bundle.policy, max_depth=0),
            bundle.children,
        )
    with pytest.raises(ProgramExecutionError, match="root Problem child-depth"):
        ProgramBundle(
            bundle.root,
            dataclasses.replace(bundle.policy, max_depth=3),
            bundle.children,
        )

    child = bundle.children[0]
    depth_child_problem = dataclasses.replace(
        child.problem,
        budget=dataclasses.replace(
            child.problem.budget,
            child_depth=bundle.root.problem.budget.child_depth,
        ),
    )
    depth_root_nodes = list(bundle.root.program.nodes)
    depth_root_nodes[0] = dataclasses.replace(
        depth_root_nodes[0],
        child_problem=depth_child_problem,
    )
    depth_root_program = dataclasses.replace(
        bundle.root.program,
        nodes=tuple(depth_root_nodes),
    )
    depth_child_program = dataclasses.replace(
        child.program,
        parent_program_sha256=depth_root_program.semantic_id,
    )
    depth_root = ProgramBinding(bundle.root.problem, depth_root_program)
    depth_children = (ProgramBinding(depth_child_problem, depth_child_program),)
    with pytest.raises(ProgramExecutionError, match="consume a child-depth"):
        ProgramBundle(
            depth_root,
            policy_for(depth_root, depth_children),
            depth_children,
        )

    escalated_child_problem = dataclasses.replace(
        child.problem,
        authority=Authority(allowed_effects=(Effect.PURE, Effect.EXTERNAL)),
    )
    authority_root_nodes = list(bundle.root.program.nodes)
    authority_root_nodes[0] = dataclasses.replace(
        authority_root_nodes[0],
        child_problem=escalated_child_problem,
    )
    authority_root_program = dataclasses.replace(
        bundle.root.program,
        nodes=tuple(authority_root_nodes),
    )
    authority_child_program = dataclasses.replace(
        child.program,
        parent_program_sha256=authority_root_program.semantic_id,
    )
    authority_root = ProgramBinding(bundle.root.problem, authority_root_program)
    authority_children = (
        ProgramBinding(escalated_child_problem, authority_child_program),
    )
    with pytest.raises(ContractError, match="child authority"):
        ProgramBundle(
            authority_root,
            policy_for(authority_root, authority_children),
            authority_children,
        )

    first = bundle.policy.call_disclosures[0]
    wrong_effect = dataclasses.replace(
        first,
        disclosure=ExecutionDisclosure(
            authority=first.disclosure.authority,
            budget=first.disclosure.budget,
            effects=(Effect.READ,),
        ),
    )
    wrong_policy = ExecutionPolicy(
        max_depth=bundle.policy.max_depth,
        call_disclosures=tuple(
            sorted(
                (wrong_effect, *bundle.policy.call_disclosures[1:]),
                key=lambda item: item.key,
            )
        ),
    )
    with pytest.raises(ProgramExecutionError, match="disclosure is not authorized"):
        ProgramBundle(bundle.root, wrong_policy, bundle.children)

    excessive_budget = dataclasses.replace(
        first,
        disclosure=ExecutionDisclosure(
            authority=first.disclosure.authority,
            budget=dataclasses.replace(
                first.disclosure.budget,
                cpu_seconds=first.disclosure.budget.cpu_seconds + 1,
            ),
            effects=first.disclosure.effects,
        ),
    )
    budget_policy = ExecutionPolicy(
        max_depth=bundle.policy.max_depth,
        call_disclosures=tuple(
            sorted(
                (excessive_budget, *bundle.policy.call_disclosures[1:]),
                key=lambda item: item.key,
            )
        ),
    )
    with pytest.raises(ProgramExecutionError, match="disclosure is not authorized"):
        ProgramBundle(bundle.root, budget_policy, bundle.children)

    assert executor.calls == []


def test_bundle_rejects_aggregate_budget_oversubscription_before_execution() -> None:
    bundle, executor = recursive_fixture()
    root_disclosure = next(
        item
        for item in bundle.policy.call_disclosures
        if item.problem_sha256 == bundle.root.problem.semantic_id
    )
    oversubscribed = dataclasses.replace(
        root_disclosure,
        disclosure=dataclasses.replace(
            root_disclosure.disclosure,
            budget=dataclasses.replace(
                root_disclosure.disclosure.budget,
                wall_seconds=bundle.root.problem.budget.wall_seconds,
            ),
        ),
    )
    policy = ExecutionPolicy(
        max_depth=bundle.policy.max_depth,
        call_disclosures=tuple(
            sorted(
                (
                    oversubscribed,
                    *(
                        item
                        for item in bundle.policy.call_disclosures
                        if item.key != root_disclosure.key
                    ),
                ),
                key=lambda item: item.key,
            )
        ),
    )

    with pytest.raises(ProgramExecutionError, match="aggregate wall_seconds"):
        ProgramBundle(bundle.root, policy, bundle.children)
    assert executor.calls == []


def test_interpreter_rejects_a_call_node_smuggling_a_child_problem() -> None:
    """A well-formed operation string ("call") with a contradictory shape --
    here, a call node that also carries a child_problem, as a delegate node
    would -- is not caught by ProgramNode's own construction (the Language
    layer only requires a call node to have a capability, it does not
    forbid an extra child_problem) nor by ProgramBundle admission (bundle
    validation only inspects delegate nodes for child bindings). The
    interpreter's own per-node shape check must still catch it before any
    operation dispatch, both on first execution and on replay -- an
    untrusted/model-proposed Program cannot use a shape-confused node to
    reach code paths gated on the "wrong" operation."""

    bundle, executor = recursive_fixture()
    child = bundle.children[0]
    malformed_analyze = dataclasses.replace(child.program.nodes[0], child_problem=child.problem)
    malformed_child_program = dataclasses.replace(
        child.program, nodes=(malformed_analyze, child.program.nodes[1])
    )
    malformed_children = (ProgramBinding(child.problem, malformed_child_program),)

    # Bundle admission does not (and structurally cannot, without executing)
    # catch this: it only walks delegate nodes to verify child bindings.
    malformed_bundle = ProgramBundle(
        bundle.root, policy_for(bundle.root, malformed_children), malformed_children
    )

    with pytest.raises(ProgramExecutionError, match="invalid capability, child, or terminal state"):
        ProgramInterpreter(executor).execute(malformed_bundle, run_id="run:malformed-shape")
    assert executor.calls == []


def test_bundle_rejects_a_child_program_that_delegates_back_to_itself() -> None:
    """A delegate node whose child_problem names an already-active Problem
    (here, the simplest case: a Problem's own program tries to delegate to
    itself) must be rejected rather than admitted into an executable bundle.

    A true multi-hop cycle cannot even be constructed honestly: every
    non-root Program carries a fixed parent_program_sha256, and admission
    requires child_binding.program.parent_program_sha256 to equal the
    delegating program's own hash -- so the delegation graph is a tree by
    construction, and forming a back-edge to a real ancestor would require
    a program whose parent digest simultaneously names two different
    parents (impossible, it is one fixed field) or hits a SHA-256 preimage
    (infeasible). Self-delegation is the direct, honestly-constructible
    edge of that same structural guarantee, and it is exactly what a
    naive attempt to encode "delegate back to an ancestor" produces.
    """

    bundle, _ = recursive_fixture()
    child = bundle.children[0]
    self_delegate = ProgramNode(
        node_id="self-delegate",
        operation="delegate",
        input_refs=(child.problem.inputs[0].artifact_id,),
        child_problem=child.problem,
    )
    cyclic_program = dataclasses.replace(child.program, nodes=(self_delegate, *child.program.nodes))
    cyclic_children = (ProgramBinding(child.problem, cyclic_program),)

    with pytest.raises(ContractError, match="child must name its parent problem"):
        ProgramBundle(bundle.root, policy_for(bundle.root, cyclic_children), cyclic_children)


def test_bundle_rejects_a_consequential_effect_call_with_no_recognized_approval() -> None:
    """A capability that declares a consequential effect (WRITE, EXTERNAL,
    or PRIVILEGED) requires an explicit, recognized approval bound to that
    exact effect -- granting the effect at the authority level is not
    enough by itself. A disclosure with the effect authorized but no
    approval at all must be rejected at bundle admission, before any
    execution is attempted, so an untrusted Program cannot smuggle a
    side-effecting call through on authority alone."""

    bundle, executor = recursive_fixture()
    root_nodes = list(bundle.root.program.nodes)
    external_capability = dataclasses.replace(root_nodes[1].capability, effects=(Effect.EXTERNAL,))
    root_nodes[1] = dataclasses.replace(root_nodes[1], capability=external_capability)
    external_program = dataclasses.replace(bundle.root.program, nodes=tuple(root_nodes))

    # Grant the effect at the authority level so a plain effect/authority
    # mismatch cannot be the cause of the rejection below -- isolating the
    # missing-approval check specifically.
    permissive_problem = dataclasses.replace(
        bundle.root.problem,
        authority=Authority(allowed_effects=(Effect.PURE, Effect.EXTERNAL)),
    )
    child = bundle.children[0]
    rebound_child = dataclasses.replace(child.program, parent_program_sha256=external_program.semantic_id)
    external_root = ProgramBinding(permissive_problem, external_program)
    external_children = (ProgramBinding(child.problem, rebound_child),)

    with pytest.raises(ProgramExecutionError, match="disclosure is not authorized"):
        ProgramBundle(
            external_root,
            policy_for(external_root, external_children),
            external_children,
        )
    assert executor.calls == []
