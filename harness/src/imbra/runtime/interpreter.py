"""Deterministic interpretation and transcript-free replay of Language Programs."""

from __future__ import annotations

import dataclasses
import math
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol, cast

from imbra.language import (
    ArtifactRef,
    CapabilityRef,
    ContractError,
    Problem,
    Program,
    ProgramNode,
    ResourceBudget,
    Result,
    ResultStatus,
    canonical,
    canonical_json,
    json_value,
    semantic_hash,
)
from imbra.language.authority import ExecutionDisclosure, authorize_capability


class ProgramExecutionError(ContractError):
    """Raised when a Program cannot be interpreted without ambiguity."""


@dataclass(frozen=True)
class CapabilityOutcome:
    """The complete durable boundary result of one capability invocation."""

    output: ArtifactRef
    evidence: tuple[ArtifactRef, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.output, ArtifactRef):
            raise ProgramExecutionError("capability output must be an ArtifactRef")
        if not isinstance(self.evidence, tuple) or any(
            not isinstance(item, ArtifactRef) for item in self.evidence
        ):
            raise ProgramExecutionError("capability evidence must contain only ArtifactRef values")


class CapabilityExecutor(Protocol):
    """Replaceable boundary used only for admitted ``call`` nodes."""

    def execute(
        self,
        capability: CapabilityRef,
        inputs: tuple[ArtifactRef, ...],
    ) -> CapabilityOutcome:
        """Execute an exact capability version against immutable inputs."""


@dataclass(frozen=True)
class ProgramBinding:
    """Bind one exact Problem value to the exact Program that solves it."""

    problem: Problem
    program: Program

    def __post_init__(self) -> None:
        if not isinstance(self.problem, Problem) or not isinstance(self.program, Program):
            raise ProgramExecutionError("a binding requires a Problem and Program")
        if self.program.problem_id != self.problem.problem_id:
            raise ProgramExecutionError("bound Program must name the bound Problem")


@dataclass(frozen=True)
class CallDisclosure:
    """Bind one call node to its complete authority/resource/effect disclosure."""

    problem_sha256: str
    program_sha256: str
    node_id: str
    disclosure: ExecutionDisclosure

    def __post_init__(self) -> None:
        _validate_sha256(self.problem_sha256, "call disclosure problem_sha256")
        _validate_sha256(self.program_sha256, "call disclosure program_sha256")
        if not isinstance(self.node_id, str) or not self.node_id.strip():
            raise ProgramExecutionError("call disclosure node_id must be non-empty")
        if not isinstance(self.disclosure, ExecutionDisclosure):
            raise ProgramExecutionError(
                "call disclosure requires an ExecutionDisclosure"
            )

    @property
    def key(self) -> tuple[str, str, str]:
        return self.problem_sha256, self.program_sha256, self.node_id


@dataclass(frozen=True)
class ExecutionPolicy:
    """Closed admission policy for one recursive Program bundle."""

    max_depth: int
    call_disclosures: tuple[CallDisclosure, ...]

    def __post_init__(self) -> None:
        if (
            isinstance(self.max_depth, bool)
            or not isinstance(self.max_depth, int)
            or self.max_depth < 0
        ):
            raise ProgramExecutionError("execution max_depth must be non-negative")
        if not isinstance(self.call_disclosures, tuple) or any(
            not isinstance(item, CallDisclosure) for item in self.call_disclosures
        ):
            raise ProgramExecutionError(
                "execution call_disclosures must contain CallDisclosure values"
            )
        keys = [item.key for item in self.call_disclosures]
        if len(keys) != len(set(keys)):
            raise ProgramExecutionError("call disclosure identities must be unique")
        if keys != sorted(keys):
            raise ProgramExecutionError("call disclosures must be canonically sorted")


_ADDITIVE_BUDGET_FIELDS = (
    "wall_seconds",
    "cpu_seconds",
    "accelerator_seconds",
    "storage_bytes",
    "network_bytes",
    "tokens",
    "cost",
)


def _validate_aggregate_budget(
    parent: ResourceBudget,
    allocations: tuple[ResourceBudget, ...],
) -> None:
    """Reject a closed bundle whose declared allocations oversubscribe a Problem.

    The interpreter is sequential, so consumable resources are additive.
    Memory is a peak envelope and child depth is a structural path limit checked
    separately.  A delegated child's complete Problem budget is charged once at
    its parent; the child's own calls are then checked within that envelope.
    """

    for field_name in _ADDITIVE_BUDGET_FIELDS:
        values = [getattr(item, field_name) for item in allocations]
        used = math.fsum(values) if field_name in {
            "wall_seconds",
            "cpu_seconds",
            "accelerator_seconds",
            "cost",
        } else sum(values)
        if used > getattr(parent, field_name):
            raise ProgramExecutionError(
                f"aggregate {field_name} allocation exceeds the Problem budget"
            )
    peak_memory = max(
        (allocation.memory_bytes for allocation in allocations),
        default=0,
    )
    if peak_memory > parent.memory_bytes:
        raise ProgramExecutionError(
            "peak memory_bytes allocation exceeds the Problem budget"
        )


@dataclass(frozen=True)
class ProgramBundle:
    """A closed recursive Program graph with no planner or transcript dependency."""

    root: ProgramBinding
    policy: ExecutionPolicy
    children: tuple[ProgramBinding, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.root, ProgramBinding):
            raise ProgramExecutionError("root must be a ProgramBinding")
        if not isinstance(self.policy, ExecutionPolicy):
            raise ProgramExecutionError("bundle requires an ExecutionPolicy")
        if not isinstance(self.children, tuple) or any(
            not isinstance(item, ProgramBinding) for item in self.children
        ):
            raise ProgramExecutionError("children must contain only ProgramBinding values")
        bindings = (self.root, *self.children)
        problem_ids = [item.problem.semantic_id for item in bindings]
        program_ids = [item.program.semantic_id for item in bindings]
        if len(problem_ids) != len(set(problem_ids)):
            raise ProgramExecutionError("a Problem may have only one exact Program binding")
        if len(program_ids) != len(set(program_ids)):
            raise ProgramExecutionError("a Program may appear only once in a bundle")
        if self.root.program.parent_program_sha256 is not None:
            raise ProgramExecutionError("the root Program cannot name a parent Program")
        epochs = {item.program.architecture_epoch for item in bindings}
        if len(epochs) != 1:
            raise ProgramExecutionError("all Programs in a bundle must use one architecture epoch")
        if self.policy.max_depth > self.root.problem.budget.child_depth:
            raise ProgramExecutionError(
                "execution max_depth exceeds the root Problem child-depth budget"
            )

        by_problem = {item.problem.semantic_id: item for item in bindings}
        visited: set[str] = set()
        active: set[str] = set()
        required_disclosures: set[tuple[str, str, str]] = set()
        disclosure_by_key = {
            item.key: item.disclosure for item in self.policy.call_disclosures
        }

        def inspect(binding: ProgramBinding, depth: int) -> None:
            problem_key = binding.problem.semantic_id
            if problem_key in active:
                raise ProgramExecutionError("recursive Program bundle contains a cycle")
            if problem_key in visited:
                return
            if depth > self.policy.max_depth:
                raise ProgramExecutionError("recursive Program exceeds execution max_depth")
            active.add(problem_key)
            allocations: list[ResourceBudget] = []
            for node in binding.program.nodes:
                if node.operation == "call":
                    key = (
                        binding.problem.semantic_id,
                        binding.program.semantic_id,
                        node.node_id,
                    )
                    disclosure = disclosure_by_key.get(key)
                    if disclosure is None:
                        raise ProgramExecutionError(
                            f"call node {node.node_id!r} lacks an exact execution disclosure"
                        )
                    required_disclosures.add(key)
                    if disclosure.budget.child_depth != 0:
                        raise ProgramExecutionError(
                            f"call node {node.node_id!r} cannot allocate child depth"
                        )
                    try:
                        authorize_capability(
                            cast(CapabilityRef, node.capability),
                            disclosure,
                            parent_authority=binding.problem.authority,
                            parent_budget=binding.problem.budget,
                        )
                    except ContractError as error:
                        raise ProgramExecutionError(
                            f"call node {node.node_id!r} disclosure is not authorized"
                        ) from error
                    allocations.append(disclosure.budget)
                if node.operation != "delegate":
                    continue
                child = cast(Problem, node.child_problem)
                child_binding = by_problem.get(child.semantic_id)
                if child_binding is None:
                    raise ProgramExecutionError(
                        f"delegate node {node.node_id!r} has no exact child Program binding"
                    )
                binding.problem.validate_child(child)
                if binding.problem.budget.child_depth < 1:
                    raise ProgramExecutionError(
                        "delegating Problem has no remaining child-depth budget"
                    )
                if (
                    child.budget.child_depth
                    > binding.problem.budget.child_depth - 1
                ):
                    raise ProgramExecutionError(
                        "child Problem does not consume a child-depth budget level"
                    )
                if child_binding.program.parent_program_sha256 != binding.program.semantic_id:
                    raise ProgramExecutionError(
                        f"child Program for {node.node_id!r} is not bound to its parent digest"
                    )
                allocations.append(child.budget)
                inspect(child_binding, depth + 1)
            _validate_aggregate_budget(binding.problem.budget, tuple(allocations))
            active.remove(problem_key)
            visited.add(problem_key)

        inspect(self.root, 0)
        if visited != set(problem_ids):
            raise ProgramExecutionError("bundle contains an unreachable Program binding")
        if set(disclosure_by_key) != required_disclosures:
            raise ProgramExecutionError("bundle contains an unused call disclosure")

    def binding_for(self, problem: Problem) -> ProgramBinding:
        for binding in (self.root, *self.children):
            if binding.problem.semantic_id == problem.semantic_id:
                return binding
        raise ProgramExecutionError("no exact Program is bound to the child Problem")

    def disclosure_for(
        self,
        binding: ProgramBinding,
        node: ProgramNode,
    ) -> ExecutionDisclosure:
        key = (binding.problem.semantic_id, binding.program.semantic_id, node.node_id)
        for value in self.policy.call_disclosures:
            if value.key == key:
                return value.disclosure
        raise ProgramExecutionError("call node lacks its exact execution disclosure")

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)


class ProgramEventKind(StrEnum):
    PROGRAM_STARTED = "program_started"
    NODE_COMPLETED = "node_completed"
    PROGRAM_RESULT = "program_result"


@dataclass(frozen=True)
class ProgramEvent:
    """One hash-chained, transcript-free execution fact."""

    run_id: str
    bundle_sha256: str
    sequence: int
    kind: ProgramEventKind
    problem_id: str
    problem_sha256: str
    program_sha256: str
    parent_event_sha256: str | None
    node_id: str | None = None
    operation: str | None = None
    output: ArtifactRef | None = None
    evidence: tuple[ArtifactRef, ...] = ()
    status: ResultStatus | None = None
    limitations: tuple[str, ...] = ()
    unresolved: tuple[str, ...] = ()
    event_sha256: str = field(default="")

    def __post_init__(self) -> None:
        if not isinstance(self.run_id, str) or not self.run_id.strip():
            raise ProgramExecutionError("event run_id must be non-empty")
        _validate_sha256(self.bundle_sha256, "event bundle_sha256")
        if isinstance(self.sequence, bool) or not isinstance(self.sequence, int) or self.sequence < 0:
            raise ProgramExecutionError("event sequence must be a non-negative integer")
        if not isinstance(self.kind, ProgramEventKind):
            raise ProgramExecutionError("event kind is invalid")
        if not isinstance(self.problem_id, str) or not self.problem_id.strip():
            raise ProgramExecutionError("event problem_id must be non-empty")
        _validate_sha256(self.problem_sha256, "event problem_sha256")
        _validate_sha256(self.program_sha256, "event program_sha256")
        if self.parent_event_sha256 is not None:
            _validate_sha256(self.parent_event_sha256, "event parent_event_sha256")
        if self.node_id is not None and (not isinstance(self.node_id, str) or not self.node_id.strip()):
            raise ProgramExecutionError("event node_id must be non-empty or null")
        if self.operation is not None and (
            not isinstance(self.operation, str) or not self.operation.strip()
        ):
            raise ProgramExecutionError("event operation must be non-empty or null")
        if self.output is not None and not isinstance(self.output, ArtifactRef):
            raise ProgramExecutionError("event output must be an ArtifactRef or null")
        if not isinstance(self.evidence, tuple) or any(
            not isinstance(item, ArtifactRef) for item in self.evidence
        ):
            raise ProgramExecutionError("event evidence must contain ArtifactRef values")
        if self.status is not None and not isinstance(self.status, ResultStatus):
            raise ProgramExecutionError("event status is invalid")
        for values, label in (
            (self.limitations, "limitations"),
            (self.unresolved, "unresolved"),
        ):
            if not isinstance(values, tuple) or any(
                not isinstance(item, str) or not item.strip() for item in values
            ):
                raise ProgramExecutionError(f"event {label} must contain non-empty strings")
        if self.kind == ProgramEventKind.PROGRAM_STARTED:
            if any(
                value is not None
                for value in (self.node_id, self.operation, self.output, self.status)
            ) or self.evidence or self.limitations or self.unresolved:
                raise ProgramExecutionError("program_started event contains result state")
        elif self.kind == ProgramEventKind.NODE_COMPLETED:
            if self.node_id is None or self.operation is None or self.output is None:
                raise ProgramExecutionError("node_completed event requires node, operation, and output")
            if self.status is not None or self.limitations or self.unresolved:
                raise ProgramExecutionError("node_completed event cannot contain terminal status")
        elif self.kind == ProgramEventKind.PROGRAM_RESULT:
            if self.node_id is not None or self.operation is not None or self.status is None:
                raise ProgramExecutionError("program_result event has invalid node or status state")

        expected = semantic_hash(self._hash_body())
        if self.event_sha256:
            _validate_sha256(self.event_sha256, "event_sha256")
            if self.event_sha256 != expected:
                raise ProgramExecutionError("event digest does not match its content")
        else:
            object.__setattr__(self, "event_sha256", expected)

    def _hash_body(self) -> dict[str, Any]:
        return {
            item.name: json_value(getattr(self, item.name))
            for item in dataclasses.fields(self)
            if item.name != "event_sha256"
        }


@dataclass(frozen=True)
class ProgramExecution:
    bundle: ProgramBundle
    result: Result
    events: tuple[ProgramEvent, ...]

    def __post_init__(self) -> None:
        if not isinstance(self.bundle, ProgramBundle):
            raise ProgramExecutionError("ProgramExecution requires its exact ProgramBundle")
        if not isinstance(self.result, Result):
            raise ProgramExecutionError("ProgramExecution result must be a Result")
        if replay_program_events(self.bundle, self.events) != self.result:
            raise ProgramExecutionError("ProgramExecution result does not match its events")


def _validate_sha256(value: str, label: str) -> None:
    if not isinstance(value, str) or len(value) != 64 or any(
        character not in "0123456789abcdef" for character in value
    ):
        raise ProgramExecutionError(f"{label} must be a lowercase SHA-256 digest")


class _EventSink:
    def __init__(self, run_id: str, bundle_sha256: str) -> None:
        if not isinstance(run_id, str) or not run_id.strip():
            raise ProgramExecutionError("run_id must be a non-empty string")
        self.run_id = run_id
        self.bundle_sha256 = bundle_sha256
        self.events: list[ProgramEvent] = []

    def emit(self, **values: Any) -> ProgramEvent:
        event = ProgramEvent(
            run_id=self.run_id,
            bundle_sha256=self.bundle_sha256,
            sequence=len(self.events),
            parent_event_sha256=self.events[-1].event_sha256 if self.events else None,
            **values,
        )
        self.events.append(event)
        return event


class ProgramInterpreter:
    """Interpret the closed ``call``/``delegate``/``return`` Language subset."""

    def __init__(self, executor: CapabilityExecutor) -> None:
        if not hasattr(executor, "execute"):
            raise ProgramExecutionError("executor must implement execute()")
        self._executor = executor

    def execute(self, bundle: ProgramBundle, *, run_id: str) -> ProgramExecution:
        if not isinstance(bundle, ProgramBundle):
            raise ProgramExecutionError("bundle must be a ProgramBundle")
        sink = _EventSink(run_id, bundle.semantic_id)
        result = self._execute_binding(bundle, bundle.root, sink, active=set())
        events = tuple(sink.events)
        replayed = replay_program_events(bundle, events)
        if replayed != result:
            raise ProgramExecutionError("emitted events do not replay to the admitted Result")
        return ProgramExecution(bundle=bundle, result=result, events=events)

    def _execute_binding(
        self,
        bundle: ProgramBundle,
        binding: ProgramBinding,
        sink: _EventSink,
        *,
        active: set[str],
    ) -> Result:
        problem = binding.problem
        program = binding.program
        active_key = problem.semantic_id
        if active_key in active:
            raise ProgramExecutionError("active Program recursion contains a cycle")
        active.add(active_key)
        program_sha256 = program.semantic_id
        sink.emit(
            kind=ProgramEventKind.PROGRAM_STARTED,
            problem_id=problem.problem_id,
            problem_sha256=problem.semantic_id,
            program_sha256=program_sha256,
        )

        terminals = [node for node in program.nodes if node.terminal]
        if len(terminals) != 1:
            raise ProgramExecutionError("an executable Program requires exactly one terminal node")
        if terminals[0] is not program.nodes[-1]:
            raise ProgramExecutionError("the terminal node must be the final Program node")

        problem_inputs: dict[str, ArtifactRef] = {}
        for item in problem.inputs:
            if item.artifact_id in problem_inputs:
                raise ProgramExecutionError("Problem input artifact ids must be unique")
            problem_inputs[item.artifact_id] = item
        node_outputs: dict[str, ArtifactRef] = {}
        evidence: list[ArtifactRef] = []

        for node in program.nodes:
            self._validate_node_shape(node)
            resolved: list[ArtifactRef] = []
            for reference in node.input_refs:
                from_problem = problem_inputs.get(reference)
                from_node = node_outputs.get(reference)
                if from_problem is not None and from_node is not None:
                    raise ProgramExecutionError(f"ambiguous input reference {reference!r}")
                if from_node is not None and reference not in node.dependencies:
                    raise ProgramExecutionError(
                        f"node input {reference!r} must be declared as a dependency"
                    )
                value = from_problem if from_problem is not None else from_node
                if value is None:
                    raise ProgramExecutionError(f"unresolved input reference {reference!r}")
                resolved.append(value)
            if len({item.artifact_id for item in resolved}) != len(resolved):
                raise ProgramExecutionError("node input references must resolve uniquely")

            if node.operation == "call":
                capability = cast(CapabilityRef, node.capability)
                disclosure = bundle.disclosure_for(binding, node)
                try:
                    authorize_capability(
                        capability,
                        disclosure,
                        parent_authority=problem.authority,
                        parent_budget=problem.budget,
                    )
                except ContractError as error:
                    raise ProgramExecutionError(
                        f"capability {capability.capability_id!r} disclosure is not authorized"
                    ) from error
                if any(item.schema_id != capability.input_schema for item in resolved):
                    raise ProgramExecutionError(
                        f"capability {capability.capability_id!r} input schema mismatch"
                    )
                outcome = self._executor.execute(capability, tuple(resolved))
                if not isinstance(outcome, CapabilityOutcome):
                    raise ProgramExecutionError("executor returned an untyped capability outcome")
                if outcome.output.schema_id != capability.output_schema:
                    raise ProgramExecutionError(
                        f"capability {capability.capability_id!r} output schema mismatch"
                    )
                output = outcome.output
                node_evidence = outcome.evidence
            elif node.operation == "delegate":
                child = cast(Problem, node.child_problem)
                if tuple(resolved) != child.inputs:
                    raise ProgramExecutionError(
                        f"delegate node {node.node_id!r} inputs do not match the child Problem"
                    )
                child_binding = bundle.binding_for(child)
                child_result = self._execute_binding(bundle, child_binding, sink, active=active)
                if child_result.status != ResultStatus.SATISFIED or child_result.output is None:
                    raise ProgramExecutionError("delegate child did not produce a satisfied output")
                output = child_result.output
                node_evidence = child_result.evidence
            else:  # return
                if len(resolved) != 1:
                    raise ProgramExecutionError("return node requires exactly one input reference")
                output = resolved[0]
                node_evidence = ()

            node_outputs[node.node_id] = output
            evidence.extend(node_evidence)
            sink.emit(
                kind=ProgramEventKind.NODE_COMPLETED,
                problem_id=problem.problem_id,
                problem_sha256=problem.semantic_id,
                program_sha256=program_sha256,
                node_id=node.node_id,
                operation=node.operation,
                output=output,
                evidence=tuple(node_evidence),
            )

        terminal_output = node_outputs[terminals[0].node_id]
        if terminal_output.schema_id != problem.output_schema:
            raise ProgramExecutionError("terminal output does not satisfy the Problem output schema")
        unique_evidence = _unique_artifacts(evidence)
        result = Result(
            problem_id=problem.problem_id,
            status=ResultStatus.SATISFIED,
            output=terminal_output,
            evidence=unique_evidence,
            run_id=sink.run_id,
        )
        sink.emit(
            kind=ProgramEventKind.PROGRAM_RESULT,
            problem_id=problem.problem_id,
            problem_sha256=problem.semantic_id,
            program_sha256=program_sha256,
            output=result.output,
            evidence=result.evidence,
            status=result.status,
            limitations=result.limitations,
            unresolved=result.unresolved,
        )
        active.remove(active_key)
        return result

    @staticmethod
    def _validate_node_shape(node: ProgramNode) -> None:
        if node.operation not in {"call", "delegate", "return"}:
            raise ProgramExecutionError(f"unsupported Program operation {node.operation!r}")
        if node.operation == "call":
            if node.capability is None or node.child_problem is not None or node.terminal:
                raise ProgramExecutionError("call node has invalid capability, child, or terminal state")
        elif node.operation == "delegate":
            if node.capability is not None or node.child_problem is None or node.terminal:
                raise ProgramExecutionError(
                    "delegate node has invalid capability, child, or terminal state"
                )
        elif (
            node.capability is not None
            or node.child_problem is not None
            or not node.terminal
        ):
            raise ProgramExecutionError("return node must be terminal and have no capability or child")


def _unique_artifacts(values: list[ArtifactRef]) -> tuple[ArtifactRef, ...]:
    unique: list[ArtifactRef] = []
    seen: set[str] = set()
    for value in values:
        identity = semantic_hash(value)
        if identity not in seen:
            seen.add(identity)
            unique.append(value)
    return tuple(unique)


def encode_program_events(events: tuple[ProgramEvent, ...]) -> bytes:
    """Encode an immutable event log for storage or transfer."""

    if not isinstance(events, tuple) or any(not isinstance(item, ProgramEvent) for item in events):
        raise ProgramExecutionError("events must be a tuple of ProgramEvent values")
    return canonical_json(events).encode("utf-8")


def decode_program_events(data: str | bytes) -> tuple[ProgramEvent, ...]:
    """Strictly decode a canonical event log without a live runtime."""

    encoded = data.encode("utf-8") if isinstance(data, str) else data
    if not isinstance(encoded, bytes):
        raise ProgramExecutionError("encoded events must be str or bytes")
    try:
        values = canonical.decode_bytes(encoded, require_canonical_form=True)
    except canonical.CanonicalizationError as error:
        raise ProgramExecutionError("invalid canonical Program event log") from error
    if not isinstance(values, list):
        raise ProgramExecutionError("Program event log must be an array")
    fields = {item.name for item in dataclasses.fields(ProgramEvent)}
    events: list[ProgramEvent] = []
    for value in values:
        if not isinstance(value, dict) or set(value) != fields:
            raise ProgramExecutionError("Program event has missing or unexpected fields")
        try:
            events.append(
                ProgramEvent(
                    run_id=value["run_id"],
                    bundle_sha256=value["bundle_sha256"],
                    sequence=value["sequence"],
                    kind=ProgramEventKind(value["kind"]),
                    problem_id=value["problem_id"],
                    problem_sha256=value["problem_sha256"],
                    program_sha256=value["program_sha256"],
                    parent_event_sha256=value["parent_event_sha256"],
                    node_id=value["node_id"],
                    operation=value["operation"],
                    output=None
                    if value["output"] is None
                    else _artifact_from_value(value["output"]),
                    evidence=tuple(_artifact_from_value(item) for item in value["evidence"]),
                    status=None if value["status"] is None else ResultStatus(value["status"]),
                    limitations=tuple(value["limitations"]),
                    unresolved=tuple(value["unresolved"]),
                    event_sha256=value["event_sha256"],
                )
            )
        except ProgramExecutionError:
            raise
        except (KeyError, TypeError, ValueError) as error:
            raise ProgramExecutionError("invalid Program event value") from error
    return tuple(events)


def _artifact_from_value(value: Any) -> ArtifactRef:
    expected = {item.name for item in dataclasses.fields(ArtifactRef)}
    if not isinstance(value, dict) or set(value) != expected:
        raise ProgramExecutionError("invalid ArtifactRef in Program event")
    try:
        return ArtifactRef(**cast(dict[str, Any], value))
    except (TypeError, ValueError) as error:
        raise ProgramExecutionError("invalid ArtifactRef in Program event") from error


@dataclass
class _ReplayFrame:
    binding: ProgramBinding
    next_node: int = 0
    outputs: dict[str, ArtifactRef] = field(default_factory=dict)
    evidence: list[ArtifactRef] = field(default_factory=list)
    child_result: tuple[Problem, Result] | None = None


def _replay_inputs(frame: _ReplayFrame, node: ProgramNode) -> tuple[ArtifactRef, ...]:
    problem_inputs: dict[str, ArtifactRef] = {}
    for item in frame.binding.problem.inputs:
        if item.artifact_id in problem_inputs:
            raise ProgramExecutionError("Problem input artifact ids must be unique")
        problem_inputs[item.artifact_id] = item
    resolved: list[ArtifactRef] = []
    for reference in node.input_refs:
        from_problem = problem_inputs.get(reference)
        from_node = frame.outputs.get(reference)
        if from_problem is not None and from_node is not None:
            raise ProgramExecutionError(f"ambiguous replay input reference {reference!r}")
        if from_node is not None and reference not in node.dependencies:
            raise ProgramExecutionError(
                f"replay input {reference!r} is not a declared dependency"
            )
        value = from_problem if from_problem is not None else from_node
        if value is None:
            raise ProgramExecutionError(f"unresolved replay input reference {reference!r}")
        resolved.append(value)
    if len({item.artifact_id for item in resolved}) != len(resolved):
        raise ProgramExecutionError("replay inputs do not resolve uniquely")
    return tuple(resolved)


def replay_program_events(
    bundle: ProgramBundle,
    events: tuple[ProgramEvent, ...] | str | bytes,
) -> Result:
    """Verify and reconstruct a Result from a public bundle and durable event log."""

    if not isinstance(bundle, ProgramBundle):
        raise ProgramExecutionError("verified replay requires the exact ProgramBundle")
    if isinstance(events, (str, bytes)):
        event_values = decode_program_events(events)
    else:
        event_values = events
    if not isinstance(event_values, tuple) or not event_values:
        raise ProgramExecutionError("Program replay requires a non-empty event tuple")
    if any(not isinstance(item, ProgramEvent) for item in event_values):
        raise ProgramExecutionError("Program replay received a non-event value")

    run_id = event_values[0].run_id
    parent: str | None = None
    stack: list[_ReplayFrame] = []
    root_started = False
    root_result: Result | None = None
    for sequence, event in enumerate(event_values):
        if event.sequence != sequence:
            raise ProgramExecutionError("Program event sequence is missing or reordered")
        if event.run_id != run_id:
            raise ProgramExecutionError("Program event log mixes run ids")
        if event.bundle_sha256 != bundle.semantic_id:
            raise ProgramExecutionError("Program event does not match the exact execution bundle")
        if event.parent_event_sha256 != parent:
            raise ProgramExecutionError("Program event hash chain is broken")
        if semantic_hash(event._hash_body()) != event.event_sha256:
            raise ProgramExecutionError("Program event digest is invalid")
        parent = event.event_sha256

        if event.kind == ProgramEventKind.PROGRAM_STARTED:
            if not stack:
                if root_started:
                    raise ProgramExecutionError("Program event log contains multiple roots")
                binding = bundle.root
                root_started = True
            else:
                parent_frame = stack[-1]
                if parent_frame.next_node >= len(parent_frame.binding.program.nodes):
                    raise ProgramExecutionError("child Program starts after its parent completed")
                parent_node = parent_frame.binding.program.nodes[parent_frame.next_node]
                if parent_node.operation != "delegate" or parent_node.child_problem is None:
                    raise ProgramExecutionError(
                        "child Program may start only at an expected delegate node"
                    )
                if parent_frame.child_result is not None:
                    raise ProgramExecutionError("delegate node has multiple child executions")
                binding = bundle.binding_for(parent_node.child_problem)
            if (
                event.problem_id != binding.problem.problem_id
                or event.problem_sha256 != binding.problem.semantic_id
                or event.program_sha256 != binding.program.semantic_id
            ):
                raise ProgramExecutionError("Program start does not match its exact bundle binding")
            stack.append(_ReplayFrame(binding))
        elif event.kind == ProgramEventKind.NODE_COMPLETED:
            if not stack:
                raise ProgramExecutionError("node event is outside its active Program")
            frame = stack[-1]
            binding = frame.binding
            if (
                event.problem_id != binding.problem.problem_id
                or event.problem_sha256 != binding.problem.semantic_id
                or event.program_sha256 != binding.program.semantic_id
            ):
                raise ProgramExecutionError("node event does not match its active Program binding")
            if frame.next_node >= len(binding.program.nodes):
                raise ProgramExecutionError("Program event log contains an extra node")
            node = binding.program.nodes[frame.next_node]
            ProgramInterpreter._validate_node_shape(node)
            if event.node_id != node.node_id or event.operation != node.operation:
                raise ProgramExecutionError("Program node is skipped, reordered, or substituted")
            if node.operation not in {"call", "delegate", "return"}:
                raise ProgramExecutionError("Program event names an unsupported operation")
            resolved = _replay_inputs(frame, node)
            if node.operation == "call":
                capability = cast(CapabilityRef, node.capability)
                disclosure = bundle.disclosure_for(binding, node)
                try:
                    authorize_capability(
                        capability,
                        disclosure,
                        parent_authority=binding.problem.authority,
                        parent_budget=binding.problem.budget,
                    )
                except ContractError as error:
                    raise ProgramExecutionError(
                        "replayed capability disclosure is not authorized"
                    ) from error
                if any(item.schema_id != capability.input_schema for item in resolved):
                    raise ProgramExecutionError(
                        "replayed capability input schema is invalid"
                    )
                if event.output is None or event.output.schema_id != capability.output_schema:
                    raise ProgramExecutionError("replayed capability output schema is invalid")
            elif node.operation == "delegate":
                child = cast(Problem, node.child_problem)
                if tuple(resolved) != child.inputs:
                    raise ProgramExecutionError("replayed delegate inputs do not match its child")
                if frame.child_result is None or frame.child_result[0].semantic_id != child.semantic_id:
                    raise ProgramExecutionError("delegate completion has no matching child Result")
                child_result = frame.child_result[1]
                if (
                    event.output != child_result.output
                    or event.evidence != child_result.evidence
                ):
                    raise ProgramExecutionError(
                        "delegate completion differs from its child Result"
                    )
                frame.child_result = None
            else:
                if len(resolved) != 1 or event.output != resolved[0] or event.evidence:
                    raise ProgramExecutionError(
                        "terminal return differs from its declared input"
                    )
            frame.outputs[node.node_id] = cast(ArtifactRef, event.output)
            frame.evidence.extend(event.evidence)
            frame.next_node += 1
        else:
            if not stack:
                raise ProgramExecutionError("Program result does not close the active Program")
            frame = stack[-1]
            binding = frame.binding
            if (
                event.problem_id != binding.problem.problem_id
                or event.problem_sha256 != binding.problem.semantic_id
                or event.program_sha256 != binding.program.semantic_id
            ):
                raise ProgramExecutionError("Program result does not match its active binding")
            if frame.next_node != len(binding.program.nodes):
                raise ProgramExecutionError("Program result skips one or more declared nodes")
            if frame.child_result is not None:
                raise ProgramExecutionError("Program result leaves a child completion unconsumed")
            terminals = [node for node in binding.program.nodes if node.terminal]
            if len(terminals) != 1 or terminals[0] is not binding.program.nodes[-1]:
                raise ProgramExecutionError("replayed Program has an invalid terminal structure")
            output = frame.outputs.get(terminals[0].node_id)
            evidence = _unique_artifacts(frame.evidence)
            if (
                event.status != ResultStatus.SATISFIED
                or event.output != output
                or event.evidence != evidence
                or event.limitations
                or event.unresolved
            ):
                raise ProgramExecutionError(
                    "Program Result differs from replayed node outputs or evidence"
                )
            result = Result(
                problem_id=event.problem_id,
                status=cast(ResultStatus, event.status),
                output=event.output,
                evidence=event.evidence,
                limitations=event.limitations,
                unresolved=event.unresolved,
                run_id=run_id,
            )
            stack.pop()
            if stack:
                parent_frame = stack[-1]
                if parent_frame.child_result is not None:
                    raise ProgramExecutionError("parent already has an unconsumed child Result")
                parent_frame.child_result = (binding.problem, result)
            else:
                root_result = result
    if stack or root_result is None:
        raise ProgramExecutionError("Program event log is truncated")
    if event_values[-1].kind != ProgramEventKind.PROGRAM_RESULT:
        raise ProgramExecutionError("Program event log has facts after its root Result")
    return root_result


__all__ = [
    "CapabilityExecutor",
    "CapabilityOutcome",
    "CallDisclosure",
    "ExecutionPolicy",
    "ProgramBinding",
    "ProgramBundle",
    "ProgramEvent",
    "ProgramEventKind",
    "ProgramExecution",
    "ProgramExecutionError",
    "ProgramInterpreter",
    "decode_program_events",
    "encode_program_events",
    "replay_program_events",
]
