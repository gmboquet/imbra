"""Principal authority over tool calls, and admission of provider-proposed results.

RUN-04-A1 requires that replaceable planners and providers "can propose work but cannot bypass
validation, authority, or result admission". Validation is already one path:
:func:`~imbra.runtime.task.toolcall.execute_call` gates the direct route through
:func:`~imbra.runtime.task.toolcall.validate_call`, and ``orchestrate(..., tool_specs=...)`` gates
the planning loop through the same function. This module supplies the other two clauses and keeps
the composition explicit:

``authorize_call -> validate_call -> execute_call``
    :func:`authorized_execute` is the one path where authority precedes validation precedes
    execution. Authority is deny-by-default: a call is allowed only when the principal *declares*
    the capability, an explicit :class:`Grant` in the :class:`GrantRegistry` covers it, and the
    capability's declared effects stay at or below the principal's effect ceiling. Every decision
    -- allowed or refused -- is a frozen :class:`AuthorityDecision` recording exactly what was
    checked. A refused call is never validated and never executed.

``execute -> propose -> admit``
    Providers propose results; only :func:`admit_result` binds them. A :class:`ResultProposal`
    carries the executed call's identity, the provider's identity, and the raw output. Admission
    refuses when the proposal does not identify the executed call, when the output is not
    canonically encodable, or when the caller-supplied validator rejects it. An admitted result
    carries a deterministic receipt digest over ``(call identity, canonical output)``; a refusal
    carries the reason and no receipt.

Authority here is built on the capability declarations that already exist -- the checked effects
are ``ToolSpec.capability.effects``, the same :class:`~imbra.language.model.CapabilityRef` the
catalog and validation paths use -- rather than a second effect vocabulary. It complements
:mod:`imbra.language.authority`, which checks a *disclosure* (authority scopes, budgets, and
per-effect approvals) against a parent contract; this module is the runtime seam that binds a
named principal to one live invocation and one proposed result.

The effect ceiling uses the declaration order of :class:`~imbra.language.model.Effect` as the
escalation order: ``pure < read < write < external < privileged``. Everything above ``read`` is
what :mod:`imbra.language.authority` classifies as consequential.

Replaceability follows from the shapes: planners and providers enter as plain callables and data,
so swapping one for another cannot change what the gates decide -- decisions and receipts depend
only on the principal, the grants, the call, the specification, and the output.

Scope, honestly: this is in-process API enforcement. It makes bypass impossible *through these
functions* and observable everywhere else, but it is not an operating-system, container, or
network security boundary; code that holds the raw executor can still call it directly.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from imbra.language import Effect, semantic_hash
from imbra.language.canonical import encode_bytes
from imbra.language.model import json_value

from .toolcall import ToolCall, ToolSpec, execute_call

#: Escalation order for effect ceilings: the declaration order of :class:`Effect`.
_EFFECT_RANK: dict[Effect, int] = {effect: rank for rank, effect in enumerate(Effect)}

_RECEIPT_DOMAIN = "imbra.runtime.task.result-admission/v1"


def _nonempty(value: str, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} must be a non-empty string")
    return value


@dataclass(frozen=True)
class Principal:
    """A named caller with an explicit capability declaration and an optional effect ceiling.

    ``capabilities`` is what the principal *claims* it may invoke; a grant registry decides what
    it is actually allowed. Both must agree for :func:`authorize_call` to allow anything, so a
    principal cannot exercise a capability it never declared even if a grant exists for it.
    ``effect_ceiling`` is inclusive: ``Effect.READ`` admits ``pure`` and ``read`` effects and
    refuses everything stronger. ``None`` means no ceiling is imposed by the principal itself.
    """

    principal_id: str
    capabilities: tuple[str, ...] = ()
    effect_ceiling: Effect | None = None

    def __post_init__(self) -> None:
        _nonempty(self.principal_id, "principal_id")
        capabilities = tuple(self.capabilities)
        for name in capabilities:
            _nonempty(name, "capability name")
            if "*" in name:
                raise ValueError("principal capabilities must be enumerated explicitly, never wildcards")
        if len(capabilities) != len(set(capabilities)):
            raise ValueError("principal capabilities must be unique")
        object.__setattr__(self, "capabilities", capabilities)
        if self.effect_ceiling is not None:
            try:
                object.__setattr__(self, "effect_ceiling", Effect(self.effect_ceiling))
            except ValueError as error:
                raise ValueError(f"effect_ceiling must be an Effect, got {self.effect_ceiling!r}") from error


@dataclass(frozen=True)
class Grant:
    """One explicit permission: this principal may invoke this capability.

    A grant names exactly one concrete capability. The only wildcard form is
    :meth:`Grant.wildcard`, which must be constructed explicitly; the plain constructor refuses
    ``"*"`` so a wildcard can never appear by accident or by string interpolation.
    """

    principal_id: str
    capability: str
    all_capabilities: bool = False

    def __post_init__(self) -> None:
        _nonempty(self.principal_id, "grant principal_id")
        _nonempty(self.capability, "grant capability")
        if self.all_capabilities:
            if self.capability != "*":
                raise ValueError("an all-capabilities grant must use the '*' marker")
        elif "*" in self.capability:
            raise ValueError("wildcard grants must be constructed explicitly via Grant.wildcard")

    @classmethod
    def wildcard(cls, principal_id: str) -> Grant:
        """Explicitly construct the one grant form that covers every capability name."""

        return cls(principal_id=principal_id, capability="*", all_capabilities=True)

    def covers(self, principal_id: str, capability: str) -> bool:
        if self.principal_id != principal_id:
            return False
        return self.all_capabilities or self.capability == capability


@dataclass(frozen=True)
class GrantRegistry:
    """A deterministic, explicit set of grants; absence of a grant is a refusal.

    Construction normalizes the grants: duplicates collapse and ordering is canonical, so two
    registries built from the same grants in any input order are equal and hash identically.
    The registry holds no default and no implicit permissions -- deny-by-default lives in
    :func:`authorize_call` reading this registry, not in any fallback here.
    """

    grants: tuple[Grant, ...] = ()

    def __post_init__(self) -> None:
        entries = tuple(self.grants) if not isinstance(self.grants, Grant) else (self.grants,)
        for grant in entries:
            if not isinstance(grant, Grant):
                raise TypeError("grant registries accept Grant values")
        ordered = tuple(
            sorted(set(entries), key=lambda item: (item.principal_id, item.all_capabilities, item.capability))
        )
        object.__setattr__(self, "grants", ordered)

    @classmethod
    def of(cls, grants: Iterable[Grant]) -> GrantRegistry:
        return cls(grants=tuple(grants))

    def covering(self, principal_id: str, capability: str) -> Grant | None:
        """Return the grant that covers this invocation, preferring the exact one over a wildcard."""

        wildcard: Grant | None = None
        for grant in self.grants:
            if not grant.covers(principal_id, capability):
                continue
            if not grant.all_capabilities:
                return grant
            wildcard = grant
        return wildcard

    def for_principal(self, principal_id: str) -> tuple[Grant, ...]:
        return tuple(grant for grant in self.grants if grant.principal_id == principal_id)


@dataclass(frozen=True)
class AuthorityDecision:
    """The frozen record of one authority check: the verdict and exactly what was checked.

    ``effects_checked`` is the capability's declared effect tuple that the ceiling was compared
    against -- empty only when no specification was bound, so nothing could be consulted.
    """

    allowed: bool
    reason: str
    principal_id: str
    capability: str
    effects_checked: tuple[Effect, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.allowed, bool):
            raise ValueError("allowed must be a bool")
        _nonempty(self.reason, "decision reason")
        _nonempty(self.principal_id, "decision principal_id")
        _nonempty(self.capability, "decision capability")
        effects = tuple(self.effects_checked)
        if any(not isinstance(effect, Effect) for effect in effects):
            raise ValueError("effects_checked must contain Effect values")
        object.__setattr__(self, "effects_checked", effects)


def authorize_call(
    principal: Principal,
    call: ToolCall,
    spec: ToolSpec,
    grants: GrantRegistry,
) -> AuthorityDecision:
    """Decide whether this principal may make this call, deny-by-default.

    The decision is total -- every input yields an :class:`AuthorityDecision` rather than an
    exception -- because a refusal is a legitimate outcome the caller must be able to record.
    Exceptions are reserved for caller misuse (wrong types). The checks, in order: the call must
    target the bound capability; the principal must declare it; an explicit grant must cover it;
    and the capability's declared effects must not exceed the principal's ceiling.
    """

    if not isinstance(principal, Principal):
        raise TypeError("principal must be a Principal")
    if not isinstance(call, ToolCall):
        raise TypeError("call must be a ToolCall")
    if not isinstance(spec, ToolSpec):
        raise TypeError("spec must be a ToolSpec")
    if not isinstance(grants, GrantRegistry):
        raise TypeError("grants must be a GrantRegistry")

    capability = spec.capability
    effects = capability.effects

    def refused(reason: str) -> AuthorityDecision:
        return AuthorityDecision(False, reason, principal.principal_id, capability.capability_id, effects)

    if call.tool != capability.capability_id:
        return refused(f"call targets {call.tool!r}, not the bound capability {capability.capability_id!r}")
    if call.tool not in principal.capabilities:
        return refused(f"principal {principal.principal_id!r} does not declare capability {call.tool!r}")
    grant = grants.covering(principal.principal_id, call.tool)
    if grant is None:
        return refused(
            f"no grant covers principal {principal.principal_id!r} invoking {call.tool!r}; refused by default"
        )
    if principal.effect_ceiling is not None:
        ceiling = _EFFECT_RANK[principal.effect_ceiling]
        exceeding = tuple(effect for effect in effects if _EFFECT_RANK[effect] > ceiling)
        if exceeding:
            names = [effect.value for effect in exceeding]
            return refused(
                f"capability effects {names} exceed the principal's "
                f"{principal.effect_ceiling.value!r} effect ceiling"
            )
    return AuthorityDecision(
        True,
        f"grant {grant.capability!r} covers {call.tool!r} within the declared effects",
        principal.principal_id,
        capability.capability_id,
        effects,
    )


@dataclass(frozen=True)
class AuthorizedExecution:
    """The outcome of the single authorized execution path.

    Structurally honest: ``executed`` must equal the decision's verdict, and a refused call can
    carry no result, so an instance claiming "refused, but here is the output anyway" cannot be
    constructed.
    """

    decision: AuthorityDecision
    executed: bool
    result: Any = None

    def __post_init__(self) -> None:
        if not isinstance(self.decision, AuthorityDecision):
            raise TypeError("decision must be an AuthorityDecision")
        if self.executed != self.decision.allowed:
            raise ValueError("execution outcome must match its authority decision")
        if not self.executed and self.result is not None:
            raise ValueError("a refused call carries no result")


def authorized_execute(
    principal: Principal,
    call: ToolCall,
    specs: Mapping[str, ToolSpec],
    executors: Mapping[str, Callable[..., Any]],
    grants: GrantRegistry,
) -> AuthorizedExecution:
    """The one composed path: authority precedes validation precedes execution.

    An unbound tool or a refused principal returns a refusal before
    :func:`~imbra.runtime.task.toolcall.execute_call` is reached, so the executor is never
    consulted -- not invoked, not even looked up. Validation keeps its existing contract: once
    authority allows the call, ``execute_call`` runs ``validate_call`` and raises ``ValueError``
    on mismatched arguments, still before the executor runs.
    """

    if not isinstance(principal, Principal):
        raise TypeError("principal must be a Principal")
    if not isinstance(grants, GrantRegistry):
        raise TypeError("grants must be a GrantRegistry")
    spec = specs.get(call.tool)
    if spec is None:
        decision = AuthorityDecision(
            False,
            f"tool {call.tool!r} is not explicitly bound; refused by default",
            principal.principal_id,
            call.tool,
            (),
        )
        return AuthorizedExecution(decision, executed=False)
    decision = authorize_call(principal, call, spec, grants)
    if not decision.allowed:
        return AuthorizedExecution(decision, executed=False)
    return AuthorizedExecution(decision, executed=True, result=execute_call(call, specs, executors))


@dataclass(frozen=True)
class ResultProposal:
    """A provider's claim: for the call with this identity, I produced this raw output.

    A proposal binds nothing. It is inert data until :func:`admit_result` checks it, and it is
    frozen so admission provably never rewrites what the provider actually proposed.
    """

    call_identity: str
    provider_id: str
    output: Any = None

    def __post_init__(self) -> None:
        _nonempty(self.call_identity, "proposal call_identity")
        _nonempty(self.provider_id, "proposal provider_id")


@dataclass(frozen=True)
class ResultAdmission:
    """The frozen verdict on one proposal: admitted with a receipt, or refused without one.

    An admitted
    result must carry its receipt digest, and a refusal must not -- an instance carrying evidence
    for a refusal, or none for an admission, cannot be constructed.
    """

    admitted: bool
    reason: str
    call_identity: str
    provider_id: str
    receipt: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.admitted, bool):
            raise ValueError("admitted must be a bool")
        _nonempty(self.reason, "admission reason")
        _nonempty(self.call_identity, "admission call_identity")
        _nonempty(self.provider_id, "admission provider_id")
        if self.admitted and self.receipt is None:
            raise ValueError("an admitted result requires a receipt")
        if not self.admitted and self.receipt is not None:
            raise ValueError("a refusal is evidence-free and cannot carry a receipt")


def _receipt_digest(call_identity: str, canonical_output: Any) -> str:
    return semantic_hash({"domain": _RECEIPT_DOMAIN, "call": call_identity, "output": canonical_output})


def admit_result(
    proposal: ResultProposal,
    spec: ToolSpec,
    *,
    call: ToolCall,
    validator: Callable[[Any], bool],
) -> ResultAdmission:
    """Admit or refuse one proposed result; only admission binds it.

    ``call`` is the call that actually executed; the proposal must identify it exactly, which is
    what stops a provider from attaching an output to a different invocation than the one that
    ran. ``validator`` is the caller's schema or type check over the raw output: returning falsy
    refuses, and raising refuses too -- a provider must not be able to crash the admission
    boundary with adversarial output. The proposal itself is never mutated; the admission is a
    new value, and its receipt is a deterministic digest over the call identity and the output's
    canonical form, so identical ``(call, output)`` pairs always produce the identical receipt
    regardless of which provider proposed them.
    """

    if not isinstance(proposal, ResultProposal):
        raise TypeError("proposal must be a ResultProposal")
    if not isinstance(spec, ToolSpec):
        raise TypeError("spec must be a ToolSpec")
    if not isinstance(call, ToolCall):
        raise TypeError("call must be a ToolCall")
    if not callable(validator):
        raise TypeError("validator must be callable")

    def refused(reason: str) -> ResultAdmission:
        return ResultAdmission(False, reason, proposal.call_identity, proposal.provider_id, None)

    executed_identity = call.identity
    if proposal.call_identity != executed_identity:
        return refused(
            f"proposal identifies call {proposal.call_identity[:12]}..., "
            f"not the executed call {executed_identity[:12]}..."
        )
    if call.tool != spec.name:
        return refused(f"executed call targets {call.tool!r}, not specification {spec.name!r}")
    try:
        canonical_output = json_value(proposal.output)
        encode_bytes(canonical_output)
    except ValueError as error:
        return refused(f"output is not canonically encodable: {error}")
    try:
        verdict = bool(validator(proposal.output))
    except Exception as error:
        return refused(f"validator raised {type(error).__name__}: {error}")
    if not verdict:
        return refused("validator rejected the proposed output")
    return ResultAdmission(
        True,
        f"output for {call.tool!r} passed the caller-supplied validator",
        proposal.call_identity,
        proposal.provider_id,
        _receipt_digest(executed_identity, canonical_output),
    )


__all__ = [
    "AuthorityDecision",
    "AuthorizedExecution",
    "Grant",
    "GrantRegistry",
    "Principal",
    "ResultAdmission",
    "ResultProposal",
    "admit_result",
    "authorize_call",
    "authorized_execute",
]
