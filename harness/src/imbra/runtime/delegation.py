"""Typed delegation with strict authority, disclosure, and budget narrowing."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime

from imbra.language import ArtifactRef, Authority, Problem, ResourceBudget, semantic_hash
from imbra.security import AuthorityCredential, Principal, PrincipalRegistry, SignatureVerifier

_SHA256 = re.compile(r"^[0-9a-f]{64}$")


class DelegationError(ValueError):
    """A child request exceeded its parent's declared envelope."""


def _utc(value: str, label: str) -> datetime:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise DelegationError(f"{label} must be a UTC RFC3339 timestamp")
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise DelegationError(f"{label} must be a UTC RFC3339 timestamp") from error
    if parsed.tzinfo != UTC:
        raise DelegationError(f"{label} must be UTC")
    return parsed


@dataclass(frozen=True)
class DelegationProfile:
    """A role is capabilities and ceilings, not a privileged prompt persona."""

    profile_id: str
    required_capabilities: tuple[str, ...]
    allowed_tools: tuple[str, ...]
    authority_ceiling: Authority
    budget_ceiling: ResourceBudget
    instructions: ArtifactRef | None = None

    def __post_init__(self) -> None:
        if not self.profile_id or not self.required_capabilities:
            raise DelegationError("delegation profile identity and capabilities are required")
        if len(self.required_capabilities) != len(set(self.required_capabilities)):
            raise DelegationError("profile capabilities must be unique")
        if len(self.allowed_tools) != len(set(self.allowed_tools)):
            raise DelegationError("profile tools must be unique")


@dataclass(frozen=True)
class DelegationRequest:
    delegation_id: str
    parent_work_id: str
    parent_problem: Problem
    child_problem: Problem
    profile: DelegationProfile
    context_artifacts: tuple[ArtifactRef, ...]
    depth: int

    def __post_init__(self) -> None:
        if not self.delegation_id or not self.parent_work_id:
            raise DelegationError("delegation and parent work identities are required")
        if self.depth < 1:
            raise DelegationError("delegation depth must be positive")
        if self.parent_problem.budget.child_depth < self.depth:
            raise DelegationError("delegation exceeds the parent's child-depth budget")
        try:
            self.parent_problem.validate_child(self.child_problem)
        except ValueError as error:
            raise DelegationError(str(error)) from error
        if not self.child_problem.authority.is_subset_of(self.profile.authority_ceiling):
            raise DelegationError("child authority exceeds its profile ceiling")
        if not self.child_problem.budget.is_subset_of(self.profile.budget_ceiling):
            raise DelegationError("child budget exceeds its profile ceiling")
        disclosed = set(self.child_problem.authority.readable_scopes)
        if any(artifact.artifact_id not in disclosed for artifact in self.context_artifacts):
            raise DelegationError("delegated context contains an undisclosed artifact")

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True)
class DelegationGrant:
    """Delegation admission bound to a real, Security-authenticated principal.

    ``admitted_by`` used to be a bare ``str`` -- any caller-chosen text, with
    nothing checking it denoted a real, currently-enabled identity. It is
    now ``imbra.security.core.Principal``, and ``credential_digest`` records
    the identity of the signed ``AuthorityCredential`` that was actually
    checked to admit this delegation (see :func:`admit_delegation`).

    Construct instances through :func:`admit_delegation`, which performs
    real signature and registry verification. The bare dataclass
    constructor here only enforces *shape* -- a real ``Principal`` that is
    enabled, and a syntactically valid digest -- not cryptographic
    authenticity: nothing at the Python level stops a caller from
    hand-building a ``Principal`` and passing it directly.
    """

    request: DelegationRequest
    child_work_id: str
    admitted_by: Principal
    credential_digest: str

    def __post_init__(self) -> None:
        if not self.child_work_id:
            raise DelegationError("delegation grants require a child work identity")
        if not isinstance(self.admitted_by, Principal):
            raise DelegationError(
                "delegation admission requires an imbra.security Principal, not a bare string"
            )
        if not self.admitted_by.enabled:
            raise DelegationError("delegation admission principal must be enabled")
        if not isinstance(self.credential_digest, str) or not _SHA256.fullmatch(self.credential_digest):
            raise DelegationError("delegation admission requires a verified credential digest")


def admit_delegation(
    request: DelegationRequest,
    *,
    child_work_id: str,
    credential: AuthorityCredential,
    principal_registry: PrincipalRegistry,
    signing_keys: SignatureVerifier,
    trusted_authority_key_ids: frozenset[str],
    tenant_id: str,
    decided_at: str,
) -> DelegationGrant:
    """The one path that should construct a :class:`DelegationGrant`.

    Mirrors the trust primitives
    ``imbra.security.enforcement.PolicyEngine._validate_chain`` uses: a
    signed ``AuthorityCredential`` verified against ``signing_keys``
    restricted to ``trusted_authority_key_ids``, a tenant cross-check
    against the caller's own asserted ``tenant_id``, a validity-window
    check against ``decided_at``, and the admitting principal resolved
    from an authenticated ``principal_registry`` rather than trusted at
    face value. A forged, expired, wrong-tenant, unregistered, or disabled
    admitting identity is rejected before a ``DelegationGrant`` ever
    exists.

    This stops short of the full
    ``imbra.security.enforcement.PolicyEnforcementPoint`` transactional
    admit/audit path: that needs a durable receipt store keyed by
    credential digest that does not exist in Runtime or Ops yet.
    """

    if not trusted_authority_key_ids:
        raise DelegationError("delegation admission requires at least one trusted authority key")
    if (
        credential.signature.key_id not in trusted_authority_key_ids
        or not signing_keys.verify(credential.signature)
    ):
        raise DelegationError("delegation admission credential is not signed by a trusted authority key")
    if credential.grant.tenant_id != tenant_id:
        raise DelegationError("delegation admission credential tenant does not match")
    now = _utc(decided_at, "delegation admission time")
    if not _utc(credential.grant.issued_at, "credential issue time") <= now < _utc(
        credential.grant.expires_at, "credential expiry"
    ):
        raise DelegationError("delegation admission credential is not currently valid")
    try:
        principal = principal_registry.resolve(principal_id=credential.grant.subject_id, tenant_id=tenant_id)
    except ValueError as error:
        raise DelegationError(str(error)) from error
    if not principal.enabled:
        raise DelegationError("delegation admission principal is disabled or revoked")
    return DelegationGrant(
        request=request,
        child_work_id=child_work_id,
        admitted_by=principal,
        credential_digest=credential.identity,
    )
