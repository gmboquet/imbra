"""Fail-closed authority checks for capability execution.

The core language model describes authority and resource limits.  This module
binds those limits to a specific capability invocation: the caller must
disclose every capability effect, remain within the parent scope and budget,
and provide a recognized approval for every consequential effect.
"""

from __future__ import annotations

from dataclasses import dataclass

from imbra.language.model import (
    Authority,
    CapabilityRef,
    ContractError,
    Effect,
    ResourceBudget,
    semantic_hash,
)

CONSEQUENTIAL_EFFECTS = frozenset((Effect.WRITE, Effect.EXTERNAL, Effect.PRIVILEGED))


def _approval_effect(approval_id: str) -> Effect:
    parts = approval_id.split(":", 2)
    if len(parts) != 3 or parts[0] != "approval" or not parts[2]:
        raise ContractError(
            "approval_id must use 'approval:<effect>:<issuer-opaque-id>'"
        )
    try:
        return Effect(parts[1])
    except ValueError as error:
        raise ContractError("approval_id contains an invalid bound effect") from error


def _effect_tuple(values: tuple[Effect, ...] | list[Effect], label: str) -> tuple[Effect, ...]:
    if not isinstance(values, (tuple, list)):
        raise ContractError(f"{label} must contain Effect values")
    try:
        effects = tuple(Effect(value) for value in values)
    except (TypeError, ValueError) as error:
        raise ContractError(f"{label} contains an invalid effect") from error
    if not effects:
        raise ContractError(f"{label} must not be empty")
    if len(effects) != len(set(effects)):
        raise ContractError(f"{label} must contain unique effects")
    return tuple(sorted(effects, key=lambda effect: effect.value))


def _canonical_authority(authority: Authority) -> Authority:
    """Normalize set-like authority fields for a stable authorization receipt."""

    return Authority(
        principals=tuple(sorted(authority.principals)),
        readable_scopes=tuple(sorted(authority.readable_scopes)),
        writable_scopes=tuple(sorted(authority.writable_scopes)),
        allowed_effects=tuple(sorted(authority.allowed_effects, key=lambda effect: effect.value)),
        approvals=tuple(sorted(authority.approvals)),
    )


@dataclass(frozen=True)
class EffectApproval:
    """An explicit approval identifier bound to one consequential effect."""

    effect: Effect
    approval_id: str

    def __post_init__(self) -> None:
        try:
            effect = Effect(self.effect)
        except (TypeError, ValueError) as error:
            raise ContractError("approval effect is invalid") from error
        object.__setattr__(self, "effect", effect)
        if not isinstance(self.approval_id, str) or not self.approval_id.strip():
            raise ContractError("approval_id must be a non-empty string")
        if _approval_effect(self.approval_id) is not effect:
            raise ContractError("approval_id is not bound to its declared effect")


@dataclass(frozen=True)
class ExecutionDisclosure:
    """The complete authority, resources, effects, and approvals for one call."""

    authority: Authority
    budget: ResourceBudget
    effects: tuple[Effect, ...]
    approvals: tuple[EffectApproval, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.authority, Authority):
            raise ContractError("disclosed authority must be an Authority")
        if not isinstance(self.budget, ResourceBudget):
            raise ContractError("disclosed budget must be a ResourceBudget")
        object.__setattr__(self, "authority", _canonical_authority(self.authority))
        object.__setattr__(self, "effects", _effect_tuple(self.effects, "disclosed effects"))
        if not isinstance(self.approvals, (tuple, list)) or any(
            not isinstance(approval, EffectApproval) for approval in self.approvals
        ):
            raise ContractError("disclosed approvals must contain EffectApproval values")
        approvals = tuple(sorted(self.approvals, key=lambda item: (item.effect.value, item.approval_id)))
        if len({approval.approval_id for approval in approvals}) != len(approvals):
            raise ContractError("an approval identifier cannot be reused")
        if len({approval.effect for approval in approvals}) != len(approvals):
            raise ContractError("each effect must have exactly one approval")
        object.__setattr__(self, "approvals", approvals)


@dataclass(frozen=True)
class AuthorizationReceipt:
    """Deterministic proof that a disclosed capability call passed all checks."""

    capability_id: str
    capability_version: str
    authority: Authority
    budget: ResourceBudget
    effects: tuple[Effect, ...]
    approvals: tuple[EffectApproval, ...]

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)


def authorize_capability(
    capability: CapabilityRef,
    disclosure: ExecutionDisclosure,
    *,
    parent_authority: Authority,
    parent_budget: ResourceBudget,
) -> AuthorizationReceipt:
    """Authorize one capability call or raise :class:`ContractError`.

    Validation is deliberately fail-closed.  A caller cannot omit an effect
    declared by the capability, elevate any part of its authority, exceed any
    resource dimension, or use an unrecognized or incorrectly bound approval.
    Only successful decisions produce receipts.
    """

    if not isinstance(capability, CapabilityRef):
        raise ContractError("capability must be a CapabilityRef")
    if not isinstance(disclosure, ExecutionDisclosure):
        raise ContractError("disclosure must be an ExecutionDisclosure")
    if not isinstance(parent_authority, Authority):
        raise ContractError("parent_authority must be an Authority")
    if not isinstance(parent_budget, ResourceBudget):
        raise ContractError("parent_budget must be a ResourceBudget")

    parent_authority = _canonical_authority(parent_authority)
    required_effects = _effect_tuple(capability.effects, "capability effects")
    if disclosure.effects != required_effects:
        missing = sorted(set(required_effects) - set(disclosure.effects))
        unexpected = sorted(set(disclosure.effects) - set(required_effects))
        details: list[str] = []
        if missing:
            details.append(f"missing effects {[effect.value for effect in missing]}")
        if unexpected:
            details.append(f"unexpected effects {[effect.value for effect in unexpected]}")
        raise ContractError(f"effect disclosure does not match capability: {', '.join(details)}")

    if not disclosure.authority.is_subset_of(parent_authority):
        raise ContractError("disclosed authority must be a subset of parent authority")
    if not set(disclosure.effects) <= set(disclosure.authority.allowed_effects):
        raise ContractError("disclosed effects exceed disclosed authority")
    if not set(disclosure.effects) <= set(parent_authority.allowed_effects):
        raise ContractError("disclosed effects exceed parent authority")
    if not disclosure.budget.is_subset_of(parent_budget):
        raise ContractError("disclosed budget must be a subset of parent budget")

    consequential = set(disclosure.effects) & CONSEQUENTIAL_EFFECTS
    approvals_by_effect = {approval.effect: approval for approval in disclosure.approvals}
    approved_effects = set(approvals_by_effect)
    if approved_effects != consequential:
        missing = sorted(consequential - approved_effects)
        unexpected = sorted(approved_effects - consequential)
        details = []
        if missing:
            details.append(f"missing approvals for {[effect.value for effect in missing]}")
        if unexpected:
            details.append(f"approvals for non-consequential effects {[effect.value for effect in unexpected]}")
        raise ContractError(f"invalid consequential-effect approvals: {', '.join(details)}")

    for effect in sorted(consequential):
        approval_id = approvals_by_effect[effect].approval_id
        if approval_id not in disclosure.authority.approvals:
            raise ContractError(f"approval {approval_id!r} is not in disclosed authority")
        if approval_id not in parent_authority.approvals:
            raise ContractError(f"approval {approval_id!r} is not recognized by parent authority")

    return AuthorizationReceipt(
        capability_id=capability.capability_id,
        capability_version=capability.version,
        authority=disclosure.authority,
        budget=disclosure.budget,
        effects=disclosure.effects,
        approvals=disclosure.approvals,
    )
