"""Dependency-free canonical Imbra language objects."""

from __future__ import annotations

import dataclasses
import math
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, TypeVar, cast

from imbra.language import canonical

SCHEMA_VERSION = "1.0.0"


class ContractError(ValueError):
    """Raised when an Imbra language contract is invalid."""


class Effect(StrEnum):
    PURE = "pure"
    READ = "read"
    WRITE = "write"
    EXTERNAL = "external"
    PRIVILEGED = "privileged"


class ResultStatus(StrEnum):
    SATISFIED = "satisfied"
    PARTIAL = "partial"
    UNSUPPORTED = "unsupported"
    INSUFFICIENT = "insufficient"
    CONFLICTED = "conflicted"
    NOT_IDENTIFIABLE = "not_identifiable"
    BUDGET_EXHAUSTED = "budget_exhausted"
    FAILED = "failed"
    CANCELLED = "cancelled"


_T = TypeVar("_T", bound="ArtifactRef | CapabilityRef | Problem | Program | Result")


def json_value(value: Any) -> Any:
    """Convert a canonical object to JSON-compatible primitives."""

    if isinstance(value, StrEnum):
        return value.value
    if dataclasses.is_dataclass(value):
        return {item.name: json_value(getattr(value, item.name)) for item in dataclasses.fields(value)}
    if isinstance(value, dict):
        if any(not isinstance(key, str) for key in value):
            raise ContractError("canonical object keys must be strings")
        return {key: json_value(item) for key, item in sorted(value.items())}
    if isinstance(value, (tuple, list)):
        return [json_value(item) for item in value]
    return value


def canonical_json(value: Any) -> str:
    """Return the canonical JSON representation used for semantic identity."""

    return canonical.encode_bytes(json_value(value)).decode("utf-8")


def semantic_hash(value: Any) -> str:
    """Return a domain-neutral SHA-256 semantic digest."""

    return canonical.canonical_digest(json_value(value))


def _canonical_text(value: str, label: str, *, nonempty: bool = True) -> str:
    if not isinstance(value, str) or (nonempty and not value.strip()):
        qualifier = "non-empty " if nonempty else ""
        raise ContractError(f"{label} must be a {qualifier}string")
    try:
        normalized = canonical.normalize(value)
    except canonical.CanonicalizationError as error:
        raise ContractError(f"{label} is not a canonical string") from error
    return cast(str, normalized)


def _optional_nonempty(value: str | None, label: str) -> str | None:
    if value is not None:
        return _canonical_text(value, label)
    return None


def _nonnegative(value: float | int, label: str) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ContractError(f"{label} must be finite and non-negative")


def _nonnegative_integer(value: int, label: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ContractError(f"{label} must be a non-negative integer")


def _positive_integer(value: int, label: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ContractError(f"{label} must be a positive integer")


def _sha256(value: str, label: str) -> None:
    if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
        raise ContractError(f"{label} must be a lowercase 64-character hexadecimal digest")


def _schema_version(value: str) -> None:
    if value != SCHEMA_VERSION:
        raise ContractError(f"schema_version must be {SCHEMA_VERSION!r}")


def _string_tuple(values: tuple[str, ...], label: str, *, nonempty: bool = False) -> tuple[str, ...]:
    if not isinstance(values, tuple) or any(not isinstance(value, str) for value in values):
        raise ContractError(f"{label} must be a tuple of strings")
    return tuple(_canonical_text(value, f"{label} item", nonempty=nonempty) for value in values)


def _is_namespaced_extension_key(value: str) -> bool:
    """True iff ``value`` is ``<namespace>:<name>`` with both parts non-empty.

    Mirrors :func:`imbra.language.evolution._extension_key` exactly (a
    namespace, a literal colon separator, and a non-empty name after the
    first colon). The two modules cannot share the helper directly without
    an import cycle -- :mod:`imbra.language.evolution` already imports from
    this module -- so the four-line check is intentionally duplicated rather
    than restructured.
    """

    namespace, separator, name = value.partition(":")
    return bool(namespace and separator and name)


@dataclass(frozen=True)
class ResourceBudget:
    wall_seconds: float = 0
    cpu_seconds: float = 0
    accelerator_seconds: float = 0
    memory_bytes: int = 0
    storage_bytes: int = 0
    network_bytes: int = 0
    tokens: int = 0
    cost: float = 0
    child_depth: int = 0

    def __post_init__(self) -> None:
        for name in ("wall_seconds", "cpu_seconds", "accelerator_seconds", "cost"):
            _nonnegative(getattr(self, name), name)
        for name in ("memory_bytes", "storage_bytes", "network_bytes", "tokens", "child_depth"):
            _nonnegative_integer(getattr(self, name), name)

    def is_subset_of(self, parent: ResourceBudget) -> bool:
        return all(getattr(self, item.name) <= getattr(parent, item.name) for item in dataclasses.fields(self))


@dataclass(frozen=True)
class Authority:
    principals: tuple[str, ...] = ()
    readable_scopes: tuple[str, ...] = ()
    writable_scopes: tuple[str, ...] = ()
    allowed_effects: tuple[Effect, ...] = (Effect.PURE,)
    approvals: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        for name in ("principals", "readable_scopes", "writable_scopes", "approvals"):
            values = getattr(self, name)
            if not isinstance(values, (tuple, list)) or any(not isinstance(value, str) for value in values):
                raise ContractError(f"{name} must contain only strings")
            normalized = tuple(_canonical_text(value, f"{name} item", nonempty=False) for value in values)
            object.__setattr__(self, name, normalized)
            if len(normalized) != len(set(normalized)):
                raise ContractError(f"{name} must contain unique values")
        if not isinstance(self.allowed_effects, (tuple, list)):
            raise ContractError("allowed_effects must contain Effect values")
        try:
            allowed_effects = tuple(Effect(effect) for effect in self.allowed_effects)
        except (TypeError, ValueError) as error:
            raise ContractError("allowed_effects contains an invalid effect") from error
        object.__setattr__(self, "allowed_effects", allowed_effects)
        if len(allowed_effects) != len(set(allowed_effects)):
            raise ContractError("allowed_effects must contain unique values")

    def is_subset_of(self, parent: Authority) -> bool:
        return (
            set(self.principals) <= set(parent.principals)
            and set(self.readable_scopes) <= set(parent.readable_scopes)
            and set(self.writable_scopes) <= set(parent.writable_scopes)
            and set(self.allowed_effects) <= set(parent.allowed_effects)
            and set(self.approvals) <= set(parent.approvals)
        )


@dataclass(frozen=True)
class ArtifactRef:
    artifact_id: str
    schema_id: str
    schema_version: str
    content_sha256: str
    media_type: str = "application/json"
    revision: int = 1
    size_bytes: int | None = None

    def __post_init__(self) -> None:
        for value, label in (
            (self.artifact_id, "artifact_id"),
            (self.schema_id, "schema_id"),
            (self.schema_version, "schema_version"),
            (self.media_type, "media_type"),
        ):
            object.__setattr__(self, label, _canonical_text(value, label))
        _sha256(self.content_sha256, "content_sha256")
        _positive_integer(self.revision, "revision")
        if self.size_bytes is not None:
            _nonnegative_integer(self.size_bytes, "size_bytes")


@dataclass(frozen=True)
class CapabilityRef:
    capability_id: str
    version: str
    input_schema: str
    output_schema: str
    effects: tuple[Effect, ...] = (Effect.PURE,)
    verifier: str | None = None

    def __post_init__(self) -> None:
        for value, label in (
            (self.capability_id, "capability_id"),
            (self.version, "version"),
            (self.input_schema, "input_schema"),
            (self.output_schema, "output_schema"),
        ):
            object.__setattr__(self, label, _canonical_text(value, label))
        if (
            not isinstance(self.effects, tuple)
            or not self.effects
            or any(not isinstance(effect, Effect) for effect in self.effects)
            or len(self.effects) != len(set(self.effects))
        ):
            raise ContractError("capability effects must be non-empty and unique")
        if self.verifier is not None and not isinstance(self.verifier, str):
            raise ContractError("verifier must be a string or null")
        if self.verifier is not None:
            object.__setattr__(self, "verifier", _canonical_text(self.verifier, "verifier", nonempty=False))


@dataclass(frozen=True)
class Problem:
    problem_id: str
    objective: str
    output_schema: str
    acceptance: dict[str, Any]
    evidence: tuple[str, ...] = ()
    inputs: tuple[ArtifactRef, ...] = ()
    authority: Authority = field(default_factory=Authority)
    budget: ResourceBudget = field(default_factory=ResourceBudget)
    parent_problem_id: str | None = None
    extensions: dict[str, Any] = field(default_factory=dict)
    schema_version: str = SCHEMA_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.problem_id, "problem_id"),
            (self.objective, "objective"),
            (self.output_schema, "output_schema"),
        ):
            object.__setattr__(self, label, _canonical_text(value, label))
        if not isinstance(self.acceptance, dict) or not self.acceptance:
            raise ContractError("acceptance must be explicit")
        try:
            acceptance = canonical.normalize(self.acceptance)
        except canonical.CanonicalizationError as error:
            raise ContractError("acceptance must be a canonical object") from error
        object.__setattr__(self, "acceptance", acceptance)
        object.__setattr__(self, "evidence", _string_tuple(self.evidence, "evidence"))
        if not isinstance(self.inputs, tuple) or any(not isinstance(item, ArtifactRef) for item in self.inputs):
            raise ContractError("inputs must be a tuple of ArtifactRef values")
        if not isinstance(self.authority, Authority):
            raise ContractError("authority must be an Authority")
        if not isinstance(self.budget, ResourceBudget):
            raise ContractError("budget must be a ResourceBudget")
        object.__setattr__(
            self,
            "parent_problem_id",
            _optional_nonempty(self.parent_problem_id, "parent_problem_id"),
        )
        if not isinstance(self.extensions, dict) or any(not isinstance(key, str) for key in self.extensions):
            raise ContractError("extensions must be a string-keyed object")
        if any(not _is_namespaced_extension_key(key) for key in self.extensions):
            raise ContractError("extension keys must be namespaced as '<namespace>:<name>'")
        try:
            extensions = canonical.normalize(self.extensions)
        except canonical.CanonicalizationError as error:
            raise ContractError("extensions must be a canonical object") from error
        object.__setattr__(self, "extensions", extensions)
        _schema_version(self.schema_version)

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)

    def validate_child(self, child: Problem) -> None:
        """Check that ``child`` is contained by this problem: parentage, authority, and budget.

        This is a *containment* check only. In particular it accepts a child that keeps its
        parent's ``budget.child_depth`` rather than requiring a strict decrease, and that is
        deliberate rather than an oversight -- two callers in this repository terminate delegation
        by different disciplines, and only one of them treats ``child_depth`` as a decreasing
        measure:

        * :mod:`imbra.runtime.interpreter` uses the budget *as* the measure. Right after calling
          this method it refuses a child whose ``child_depth`` exceeds the parent's minus one, so
          the allowance falls by at least one per level and the recursive walk terminates on it.
        * :class:`imbra.runtime.delegation.DelegationRequest` instead carries an explicit ``depth``
          counter and treats the parent's ``child_depth`` as a *ceiling on total depth*. There the
          child legitimately keeps the parent's allowance at every level -- a chain runs at depth
          1, 2, 3 under a parent budget of 3 -- and termination comes from the counter, which
          refuses depth 4.

        Requiring a strict decrease here would be wrong for the second discipline: it would refuse
        chains that provably terminate. So containment lives in this method and the termination
        measure belongs to whichever discipline the caller has chosen. A caller that needs
        ``child_depth`` to be well-founded must say so itself, as both callers above do.
        """
        if child.parent_problem_id != self.problem_id:
            raise ContractError("child must name its parent problem")
        if not child.authority.is_subset_of(self.authority):
            raise ContractError("child authority must be a subset of parent authority")
        if not child.budget.is_subset_of(self.budget):
            raise ContractError("child budget must be a subset of parent budget")


@dataclass(frozen=True)
class ProgramNode:
    node_id: str
    operation: str
    capability: CapabilityRef | None = None
    dependencies: tuple[str, ...] = ()
    input_refs: tuple[str, ...] = ()
    child_problem: Problem | None = None
    terminal: bool = False

    def __post_init__(self) -> None:
        object.__setattr__(self, "node_id", _canonical_text(self.node_id, "node_id"))
        object.__setattr__(self, "operation", _canonical_text(self.operation, "operation"))
        if self.capability is not None and not isinstance(self.capability, CapabilityRef):
            raise ContractError("capability must be a CapabilityRef or null")
        object.__setattr__(
            self,
            "dependencies",
            _string_tuple(self.dependencies, "dependencies", nonempty=True),
        )
        if len(self.dependencies) != len(set(self.dependencies)):
            raise ContractError("node dependencies must be unique")
        object.__setattr__(
            self,
            "input_refs",
            _string_tuple(self.input_refs, "input_refs", nonempty=True),
        )
        if self.child_problem is not None and not isinstance(self.child_problem, Problem):
            raise ContractError("child_problem must be a Problem or null")
        if not isinstance(self.terminal, bool):
            raise ContractError("terminal must be boolean")
        if self.operation == "delegate" and self.child_problem is None:
            raise ContractError("delegate nodes require a child problem")
        if self.operation == "call" and self.capability is None:
            raise ContractError("call nodes require a capability")


@dataclass(frozen=True)
class Program:
    program_id: str
    problem_id: str
    nodes: tuple[ProgramNode, ...]
    architecture_epoch: str
    revision: int = 1
    parent_program_sha256: str | None = None
    schema_version: str = SCHEMA_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.program_id, "program_id"),
            (self.problem_id, "problem_id"),
            (self.architecture_epoch, "architecture_epoch"),
        ):
            object.__setattr__(self, label, _canonical_text(value, label))
        if (
            not isinstance(self.nodes, tuple)
            or not self.nodes
            or any(not isinstance(node, ProgramNode) for node in self.nodes)
        ):
            raise ContractError("program requires at least one node")
        _positive_integer(self.revision, "revision")
        if self.parent_program_sha256 is not None:
            _sha256(self.parent_program_sha256, "parent_program_sha256")
        _schema_version(self.schema_version)
        ids = [node.node_id for node in self.nodes]
        if len(ids) != len(set(ids)):
            raise ContractError("program node ids must be unique")
        known: set[str] = set()
        for node in self.nodes:
            if not set(node.dependencies) <= known:
                raise ContractError(f"node {node.node_id} has missing or forward dependencies")
            known.add(node.node_id)
        if not any(node.terminal for node in self.nodes):
            raise ContractError("program requires a terminal node")

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True)
class Result:
    problem_id: str
    status: ResultStatus
    output: ArtifactRef | None
    evidence: tuple[ArtifactRef, ...] = ()
    limitations: tuple[str, ...] = ()
    unresolved: tuple[str, ...] = ()
    run_id: str | None = None
    schema_version: str = SCHEMA_VERSION

    def __post_init__(self) -> None:
        object.__setattr__(self, "problem_id", _canonical_text(self.problem_id, "problem_id"))
        if not isinstance(self.status, ResultStatus):
            raise ContractError("status must be a ResultStatus")
        if self.output is not None and not isinstance(self.output, ArtifactRef):
            raise ContractError("output must be an ArtifactRef or null")
        if not isinstance(self.evidence, tuple) or any(not isinstance(item, ArtifactRef) for item in self.evidence):
            raise ContractError("evidence must be a tuple of ArtifactRef values")
        object.__setattr__(
            self,
            "limitations",
            _string_tuple(self.limitations, "limitations", nonempty=True),
        )
        object.__setattr__(
            self,
            "unresolved",
            _string_tuple(self.unresolved, "unresolved", nonempty=True),
        )
        object.__setattr__(self, "run_id", _optional_nonempty(self.run_id, "run_id"))
        _schema_version(self.schema_version)
        if self.status == ResultStatus.SATISFIED and self.output is None:
            raise ContractError("satisfied results require an output")
        if self.status != ResultStatus.SATISFIED and not (self.limitations or self.unresolved):
            raise ContractError("non-satisfied results require a limitation or unresolved condition")


def _object(value: Any, label: str, fields: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise ContractError(f"{label} must be an object")
    expected = set(fields)
    actual = set(value)
    if actual != expected:
        missing = sorted(expected - actual)
        extra = sorted(actual - expected)
        details = []
        if missing:
            details.append(f"missing {missing}")
        if extra:
            details.append(f"unexpected {extra}")
        raise ContractError(f"{label} has invalid fields: {', '.join(details)}")
    return value


def _sequence(value: Any, label: str) -> list[Any]:
    if not isinstance(value, list):
        raise ContractError(f"{label} must be an array")
    return value


def _strings(value: Any, label: str) -> tuple[str, ...]:
    items = _sequence(value, label)
    if any(not isinstance(item, str) for item in items):
        raise ContractError(f"{label} must contain only strings")
    return tuple(items)


def _resource_budget_from_value(value: Any) -> ResourceBudget:
    fields = tuple(item.name for item in dataclasses.fields(ResourceBudget))
    payload = _object(value, "ResourceBudget", fields)
    return ResourceBudget(**payload)


def _authority_from_value(value: Any) -> Authority:
    fields = tuple(item.name for item in dataclasses.fields(Authority))
    payload = _object(value, "Authority", fields)
    try:
        effects = tuple(Effect(item) for item in _sequence(payload["allowed_effects"], "Authority.allowed_effects"))
    except (TypeError, ValueError) as error:
        raise ContractError("Authority.allowed_effects contains an invalid effect") from error
    return Authority(
        principals=_strings(payload["principals"], "Authority.principals"),
        readable_scopes=_strings(payload["readable_scopes"], "Authority.readable_scopes"),
        writable_scopes=_strings(payload["writable_scopes"], "Authority.writable_scopes"),
        allowed_effects=effects,
        approvals=_strings(payload["approvals"], "Authority.approvals"),
    )


def _artifact_ref_from_value(value: Any) -> ArtifactRef:
    fields = tuple(item.name for item in dataclasses.fields(ArtifactRef))
    return ArtifactRef(**_object(value, "ArtifactRef", fields))


def _capability_ref_from_value(value: Any) -> CapabilityRef:
    fields = tuple(item.name for item in dataclasses.fields(CapabilityRef))
    payload = _object(value, "CapabilityRef", fields)
    try:
        effects = tuple(Effect(item) for item in _sequence(payload["effects"], "CapabilityRef.effects"))
    except (TypeError, ValueError) as error:
        raise ContractError("CapabilityRef.effects contains an invalid effect") from error
    return CapabilityRef(
        capability_id=payload["capability_id"],
        version=payload["version"],
        input_schema=payload["input_schema"],
        output_schema=payload["output_schema"],
        effects=effects,
        verifier=payload["verifier"],
    )


def _problem_from_value(value: Any) -> Problem:
    fields = tuple(item.name for item in dataclasses.fields(Problem))
    payload = _object(value, "Problem", fields)
    return Problem(
        problem_id=payload["problem_id"],
        objective=payload["objective"],
        output_schema=payload["output_schema"],
        acceptance=payload["acceptance"],
        evidence=_strings(payload["evidence"], "Problem.evidence"),
        inputs=tuple(
            _artifact_ref_from_value(item) for item in _sequence(payload["inputs"], "Problem.inputs")
        ),
        authority=_authority_from_value(payload["authority"]),
        budget=_resource_budget_from_value(payload["budget"]),
        parent_problem_id=payload["parent_problem_id"],
        extensions=payload["extensions"],
        schema_version=payload["schema_version"],
    )


def _program_node_from_value(value: Any) -> ProgramNode:
    fields = tuple(item.name for item in dataclasses.fields(ProgramNode))
    payload = _object(value, "ProgramNode", fields)
    capability = payload["capability"]
    child_problem = payload["child_problem"]
    return ProgramNode(
        node_id=payload["node_id"],
        operation=payload["operation"],
        capability=None if capability is None else _capability_ref_from_value(capability),
        dependencies=_strings(payload["dependencies"], "ProgramNode.dependencies"),
        input_refs=_strings(payload["input_refs"], "ProgramNode.input_refs"),
        child_problem=None if child_problem is None else _problem_from_value(child_problem),
        terminal=payload["terminal"],
    )


def _program_from_value(value: Any) -> Program:
    fields = tuple(item.name for item in dataclasses.fields(Program))
    payload = _object(value, "Program", fields)
    return Program(
        program_id=payload["program_id"],
        problem_id=payload["problem_id"],
        nodes=tuple(_program_node_from_value(item) for item in _sequence(payload["nodes"], "Program.nodes")),
        architecture_epoch=payload["architecture_epoch"],
        revision=payload["revision"],
        parent_program_sha256=payload["parent_program_sha256"],
        schema_version=payload["schema_version"],
    )


def _result_from_value(value: Any) -> Result:
    fields = tuple(item.name for item in dataclasses.fields(Result))
    payload = _object(value, "Result", fields)
    try:
        status = ResultStatus(payload["status"])
    except (TypeError, ValueError) as error:
        raise ContractError("Result.status is invalid") from error
    output = payload["output"]
    return Result(
        problem_id=payload["problem_id"],
        status=status,
        output=None if output is None else _artifact_ref_from_value(output),
        evidence=tuple(
            _artifact_ref_from_value(item) for item in _sequence(payload["evidence"], "Result.evidence")
        ),
        limitations=_strings(payload["limitations"], "Result.limitations"),
        unresolved=_strings(payload["unresolved"], "Result.unresolved"),
        run_id=payload["run_id"],
        schema_version=payload["schema_version"],
    )


def decode_canonical_json(data: str | bytes, value_type: type[_T]) -> _T:
    """Decode canonical JSON into one of the trusted LAN-01 contract values.

    The decoder requires canonical-form bytes, exact fields, valid nested value
    types, and a supported contract type. It never guesses a type from untrusted
    input.
    """

    if isinstance(data, str):
        encoded = data.encode("utf-8")
    elif isinstance(data, bytes):
        encoded = data
    else:
        raise ContractError("canonical JSON must be str or bytes")
    try:
        value = canonical.decode_bytes(encoded, require_canonical_form=True)
    except canonical.CanonicalizationError as error:
        raise ContractError("invalid canonical JSON") from error

    decoders = {
        ArtifactRef: _artifact_ref_from_value,
        CapabilityRef: _capability_ref_from_value,
        Problem: _problem_from_value,
        Program: _program_from_value,
        Result: _result_from_value,
    }
    decoder = decoders.get(value_type)
    if decoder is None:
        raise ContractError("unsupported canonical contract type")
    return cast(_T, decoder(value))
