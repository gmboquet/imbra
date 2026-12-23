"""Reference security controls for identity, policy, signing, audit, and revocation."""

from __future__ import annotations

import base64
import dataclasses
import re
import secrets
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from enum import StrEnum
from threading import RLock, get_ident
from typing import Protocol, runtime_checkable

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from imbra.language import canonical_json, semantic_hash

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")


class SecurityError(ValueError):
    """A security contract or fail-closed control rejected an operation."""


class PrincipalKind(StrEnum):
    HUMAN = "human"
    WORKLOAD = "workload"
    SERVICE = "service"
    EVALUATOR = "evaluator"


class PolicyEffect(StrEnum):
    ALLOW = "allow"
    DENY = "deny"


class KeyStatus(StrEnum):
    ACTIVE = "active"
    RETIRED = "retired"
    REVOKED = "revoked"


def _id(value: str, label: str) -> None:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise SecurityError(f"{label} must be a portable identifier")


def _digest(value: str, label: str) -> None:
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise SecurityError(f"{label} must be a lowercase SHA-256 digest")


def _time(value: str, label: str) -> datetime:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise SecurityError(f"{label} must be a UTC RFC3339 timestamp")
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise SecurityError(f"{label} must be a UTC RFC3339 timestamp") from error
    if parsed.tzinfo != UTC:
        raise SecurityError(f"{label} must be UTC")
    return parsed


def _selectors(values: tuple[str, ...], label: str) -> None:
    if not values or len(values) != len(set(values)):
        raise SecurityError(f"{label} selectors must be unique and non-empty")
    for value in values:
        if not isinstance(value, str) or not value or ("*" in value and not value.endswith("*")):
            raise SecurityError(f"{label} selector supports only an optional trailing wildcard")


def _matches(selector: str, value: str) -> bool:
    return value.startswith(selector[:-1]) if selector.endswith("*") else value == selector


def _covered_by(child: str, parent: str) -> bool:
    if not parent.endswith("*"):
        return child == parent
    prefix = parent[:-1]
    return child.startswith(prefix)


@dataclass(frozen=True)
class Principal:
    id: str
    tenant_id: str
    kind: PrincipalKind
    attributes: tuple[str, ...] = ()
    enabled: bool = True

    def __post_init__(self) -> None:
        object.__setattr__(self, "attributes", tuple(self.attributes))
        _id(self.id, "principal id")
        _id(self.tenant_id, "principal tenant")
        if (
            any(not isinstance(value, str) or not value for value in self.attributes)
            or len(self.attributes) != len(set(self.attributes))
        ):
            raise SecurityError("principal attributes must be unique")
        if not isinstance(self.enabled, bool):
            raise SecurityError("principal enabled state must be boolean")


@dataclass(frozen=True)
class AuthorityGrant:
    id: str
    subject_id: str
    tenant_id: str
    actions: tuple[str, ...]
    resources: tuple[str, ...]
    policy_epoch: str
    architecture_epoch: str
    issued_at: str
    expires_at: str
    delegable: bool = False
    delegation_depth: int = 0
    parent_digest: str | None = None

    def __post_init__(self) -> None:
        for value, label in (
            (self.id, "grant id"),
            (self.subject_id, "grant subject"),
            (self.tenant_id, "grant tenant"),
            (self.policy_epoch, "grant policy epoch"),
            (self.architecture_epoch, "grant architecture epoch"),
        ):
            _id(value, label)
        _selectors(self.actions, "grant action")
        _selectors(self.resources, "grant resource")
        if _time(self.expires_at, "grant expiry") <= _time(self.issued_at, "grant issue time"):
            raise SecurityError("grant expiry must follow issue time")
        if isinstance(self.delegation_depth, bool) or self.delegation_depth < 0:
            raise SecurityError("grant delegation depth must be non-negative")
        if self.parent_digest is not None:
            _digest(self.parent_digest, "parent grant digest")
        if not isinstance(self.delegable, bool):
            raise SecurityError("grant delegable state must be boolean")

    @property
    def identity(self) -> str:
        return semantic_hash(self)

    def delegates(
        self,
        *,
        grant_id: str,
        subject_id: str,
        actions: tuple[str, ...],
        resources: tuple[str, ...],
        issued_at: str,
        expires_at: str,
        delegable: bool = False,
    ) -> AuthorityGrant:
        if not self.delegable:
            raise SecurityError("authority grant is not delegable")
        if _time(issued_at, "delegated grant issue time") < _time(self.issued_at, "parent issue time"):
            raise SecurityError("delegated grant cannot predate its parent")
        if _time(expires_at, "delegated grant expiry") > _time(self.expires_at, "parent expiry"):
            raise SecurityError("delegated grant cannot outlive its parent")
        if any(not any(_covered_by(child, parent) for parent in self.actions) for child in actions):
            raise SecurityError("delegated actions exceed parent authority")
        if any(not any(_covered_by(child, parent) for parent in self.resources) for child in resources):
            raise SecurityError("delegated resources exceed parent authority")
        return AuthorityGrant(
            id=grant_id,
            subject_id=subject_id,
            tenant_id=self.tenant_id,
            actions=actions,
            resources=resources,
            policy_epoch=self.policy_epoch,
            architecture_epoch=self.architecture_epoch,
            issued_at=issued_at,
            expires_at=expires_at,
            delegable=delegable,
            delegation_depth=self.delegation_depth + 1,
            parent_digest=self.identity,
        )


@dataclass(frozen=True)
class EffectRequest:
    id: str
    actor_id: str
    tenant_id: str
    action: str
    resource: str
    authority_digest: str
    policy_epoch: str
    architecture_epoch: str
    input_artifact_ids: tuple[str, ...]

    def __post_init__(self) -> None:
        for value, label in (
            (self.id, "effect request id"),
            (self.actor_id, "effect actor"),
            (self.tenant_id, "effect tenant"),
            (self.policy_epoch, "effect policy epoch"),
            (self.architecture_epoch, "effect architecture epoch"),
        ):
            _id(value, label)
        _digest(self.authority_digest, "effect authority digest")
        if not self.action or not self.resource:
            raise SecurityError("effect action and resource are required")
        if len(self.input_artifact_ids) != len(set(self.input_artifact_ids)):
            raise SecurityError("effect input artifact identities must be unique")

    @property
    def identity(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True)
class PolicyRule:
    id: str
    tenant_id: str
    effect: PolicyEffect
    actions: tuple[str, ...]
    resources: tuple[str, ...]
    principal_ids: tuple[str, ...] = ()
    required_attributes: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        _id(self.id, "policy rule id")
        _id(self.tenant_id, "policy rule tenant")
        _selectors(self.actions, "policy action")
        _selectors(self.resources, "policy resource")
        if len(self.principal_ids) != len(set(self.principal_ids)):
            raise SecurityError("policy principals must be unique")
        if len(self.required_attributes) != len(set(self.required_attributes)):
            raise SecurityError("policy attributes must be unique")

    def matches(self, principal: Principal, request: EffectRequest) -> bool:
        return (
            self.tenant_id == principal.tenant_id == request.tenant_id
            and (not self.principal_ids or principal.id in self.principal_ids)
            and set(self.required_attributes) <= set(principal.attributes)
            and any(_matches(selector, request.action) for selector in self.actions)
            and any(_matches(selector, request.resource) for selector in self.resources)
        )


@dataclass(frozen=True)
class PolicyDecision:
    request_digest: str
    actor_id: str
    authority_digest: str
    policy_epoch: str
    architecture_epoch: str
    policy_bundle_digest: str
    principal_registry_digest: str
    revocation_store_digest: str
    revocation_revision: int
    allowed: bool
    matched_rule_ids: tuple[str, ...]
    reason: str
    decided_at: str

    def __post_init__(self) -> None:
        for value, label in (
            (self.request_digest, "decision request digest"),
            (self.authority_digest, "decision authority digest"),
            (self.policy_bundle_digest, "decision policy bundle digest"),
            (self.principal_registry_digest, "decision principal registry digest"),
            (self.revocation_store_digest, "decision revocation store digest"),
        ):
            _digest(value, label)
        if (
            isinstance(self.revocation_revision, bool)
            or not isinstance(self.revocation_revision, int)
            or self.revocation_revision < 0
        ):
            raise SecurityError("decision revocation revision must be non-negative")
        _time(self.decided_at, "decision time")
        if not self.reason:
            raise SecurityError("policy decision requires a reason")

    @property
    def identity(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True)
class RevocationChange:
    """One ordered entry in a revocation store's change feed.

    This is the seed of durable revocation *distribution*: a remote
    enforcement point that only ever saw revision ``N`` can ask for
    ``changes_since(N)`` and replay just the delta instead of re-reading
    full category sets. The feed itself is still in-memory and
    process-local -- production durable distribution needs a real
    transport (an event log, pub/sub, or signed push) shipping these
    entries off-process. ``tenant_id`` is required so a
    follower serving multiple tenants can route each entry into the
    correct tenant-scoped bucket instead of a shared global one -- see
    ``Revocations`` for why that matters.
    """

    revision: int
    category: str
    tenant_id: str
    identity: str

    def __post_init__(self) -> None:
        if isinstance(self.revision, bool) or not isinstance(self.revision, int) or self.revision < 1:
            raise SecurityError("revocation change revision must be a positive integer")
        if not self.category or not isinstance(self.category, str):
            raise SecurityError("revocation change category is required")
        _id(self.tenant_id, "revocation change tenant")
        if not self.identity or not isinstance(self.identity, str):
            raise SecurityError("revocation change identity is required")


class Revocations:
    """Versioned, tenant-namespaced revocations with a fail-closed effect commit guard.

    Every revoked identity lives in its own ``(category, tenant_id)``
    bucket, never a bare ``category`` bucket shared by every tenant.
    Revoked identities are not always digests: ``principal_id`` and
    ``credential_id`` in particular are human- or system-chosen strings
    (for example "alice" or "cred-001") with no guarantee of uniqueness
    across tenants. A deployment that shares one ``Revocations`` instance
    across tenants (a plausible and even convenient topology, since
    nothing else about this class assumes single-tenant use) must not let
    one tenant's revocation of "alice" also revoke a different tenant's
    unrelated principal that merely happens to share that id. Every read
    and write below is therefore scoped to exactly one ``tenant_id``;
    there is no cross-tenant or "global" bucket. A caller that truly needs
    one identity revoked everywhere must revoke it once per tenant,
    explicitly.

    The commit guard is intentionally non-reentrant for mutation and
    remains store-wide rather than per-tenant: a transaction may read
    revocations while guarded, but attempting to revoke from its own
    prepare/commit/audit/receipt call chain is rejected instead of
    silently changing the authorization snapshot, regardless of which
    tenant either operation targets. A revocation racing an unrelated
    tenant's in-flight commit still aborts that commit conservatively;
    that is a liveness cost, not a safety bug, and narrowing the guard to
    per-tenant scope is not attempted here.
    """

    _CATEGORIES = ("principals", "grants", "credentials", "artifacts")

    def __init__(
        self,
        *,
        store_id: str,
        principals: Iterable[tuple[str, str]] = (),
        grants: Iterable[tuple[str, str]] = (),
        credentials: Iterable[tuple[str, str]] = (),
        artifacts: Iterable[tuple[str, str]] = (),
    ) -> None:
        _id(store_id, "revocation store id")
        self.store_id = store_id
        self._instance_nonce = secrets.token_hex(32)
        self._lock = RLock()
        self._values: dict[str, dict[str, set[str]]] = {
            "principals": {},
            "grants": {},
            "credentials": {},
            "artifacts": {},
        }
        self._history: list[RevocationChange] = []
        self._revision = 0
        self._guard_owner: int | None = None
        for category, seed in (
            ("principals", principals),
            ("grants", grants),
            ("credentials", credentials),
            ("artifacts", artifacts),
        ):
            for tenant_id, seed_identity in seed:
                self.revoke(category, seed_identity, tenant_id=tenant_id)

    @property
    def identity(self) -> str:
        return semantic_hash(
            {
                "record_type": "imbra.security.revocation-store",
                "store_id": self.store_id,
                "instance_nonce": self._instance_nonce,
            }
        )

    def _snapshot(self, category: str, tenant_id: str) -> frozenset[str]:
        _id(tenant_id, "revocation tenant")
        with self._lock:
            return frozenset(self._values[category].get(tenant_id, ()))

    def principals(self, tenant_id: str) -> frozenset[str]:
        return self._snapshot("principals", tenant_id)

    def grants(self, tenant_id: str) -> frozenset[str]:
        return self._snapshot("grants", tenant_id)

    def credentials(self, tenant_id: str) -> frozenset[str]:
        return self._snapshot("credentials", tenant_id)

    def artifacts(self, tenant_id: str) -> frozenset[str]:
        return self._snapshot("artifacts", tenant_id)

    @property
    def revision(self) -> int:
        with self._lock:
            return self._revision

    def revoke(self, category: str, identity: str, *, tenant_id: str) -> None:
        if category not in self._CATEGORIES:
            raise SecurityError("unknown revocation category")
        _id(tenant_id, "revocation tenant")
        if not identity:
            raise SecurityError("revocation identity is required")
        with self._lock:
            if self._guard_owner == get_ident():
                raise SecurityError("revocation cannot mutate reentrantly during effect commit")
            bucket = self._values[category].setdefault(tenant_id, set())
            if identity not in bucket:
                bucket.add(identity)
                self._revision += 1
                self._history.append(RevocationChange(self._revision, category, tenant_id, identity))

    def changes_since(self, revision: int) -> tuple[RevocationChange, ...]:
        """Ordered revocation changes strictly after ``revision``, across all tenants.

        A remote follower with no prior state calls ``changes_since(0)`` for
        full history. Each entry carries its own ``tenant_id``, so a
        follower serving multiple tenants can route every entry to the
        correct tenant-scoped bucket. This method is read-only and safe to
        call while the commit guard is held by another thread.
        """

        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0:
            raise SecurityError("revocation revision must be a non-negative integer")
        with self._lock:
            return tuple(change for change in self._history if change.revision > revision)

    @contextmanager
    def guard(self) -> Iterator[int]:
        """Lock one revocation revision across final authorization and commit."""

        with self._lock:
            if self._guard_owner is not None:
                raise SecurityError("revocation guard cannot be entered reentrantly")
            self._guard_owner = get_ident()
            revision = self._revision
            try:
                yield revision
                if self._revision != revision:
                    raise SecurityError("revocations changed during guarded effect commit")
            finally:
                self._guard_owner = None


class PolicyMatcher:
    """Default-deny reference policy decision point."""

    def __init__(self, rules: tuple[PolicyRule, ...], *, policy_epoch: str) -> None:
        _id(policy_epoch, "policy epoch")
        if len({rule.id for rule in rules}) != len(rules):
            raise SecurityError("policy rule ids must be unique")
        self.rules = rules
        self.policy_epoch = policy_epoch
        self.bundle_digest = semantic_hash({"policy_epoch": policy_epoch, "rules": rules})

    def decide(
        self,
        request: EffectRequest,
        *,
        principal: Principal,
        grant: AuthorityGrant,
        revocations: Revocations,
        principal_registry_digest: str,
        decided_at: str,
    ) -> PolicyDecision:
        reasons: list[str] = []
        if not principal.enabled or principal.id in revocations.principals(principal.tenant_id):
            reasons.append("principal is disabled or revoked")
        if principal.id != request.actor_id or grant.subject_id != request.actor_id:
            reasons.append("actor is not bound to principal and authority")
        if principal.tenant_id != request.tenant_id or grant.tenant_id != request.tenant_id:
            reasons.append("cross-tenant access is denied")
        if grant.identity != request.authority_digest or grant.identity in revocations.grants(grant.tenant_id):
            reasons.append("authority is mismatched or revoked")
        if request.policy_epoch != self.policy_epoch or grant.policy_epoch != self.policy_epoch:
            reasons.append("policy epoch is stale or mismatched")
        if request.architecture_epoch != grant.architecture_epoch:
            reasons.append("architecture epoch is mismatched")
        now = _time(decided_at, "decision time")
        if not _time(grant.issued_at, "grant issue time") <= now < _time(grant.expires_at, "grant expiry"):
            reasons.append("authority is not currently valid")
        if not any(_matches(selector, request.action) for selector in grant.actions):
            reasons.append("action exceeds granted authority")
        if not any(_matches(selector, request.resource) for selector in grant.resources):
            reasons.append("resource exceeds granted authority")

        matched = tuple(rule for rule in self.rules if rule.matches(principal, request))
        denied = tuple(rule.id for rule in matched if rule.effect is PolicyEffect.DENY)
        allowed = tuple(rule.id for rule in matched if rule.effect is PolicyEffect.ALLOW)
        if denied:
            reasons.append("an explicit deny rule matched")
        if not allowed:
            reasons.append("no allow rule matched")
        permit = not reasons
        return PolicyDecision(
            request_digest=request.identity,
            actor_id=request.actor_id,
            authority_digest=request.authority_digest,
            policy_epoch=request.policy_epoch,
            architecture_epoch=request.architecture_epoch,
            policy_bundle_digest=self.bundle_digest,
            principal_registry_digest=principal_registry_digest,
            revocation_store_digest=revocations.identity,
            revocation_revision=revocations.revision,
            allowed=permit,
            matched_rule_ids=tuple(rule.id for rule in matched),
            reason="authorized" if permit else "; ".join(reasons),
            decided_at=decided_at,
        )


@dataclass(frozen=True)
class KeyRecord:
    id: str
    tenant_id: str
    purpose: str
    public_key_base64: str
    valid_from: str
    valid_until: str
    status: KeyStatus = KeyStatus.ACTIVE

    def __post_init__(self) -> None:
        _id(self.id, "key id")
        _id(self.tenant_id, "key tenant")
        _id(self.purpose, "key purpose")
        if _time(self.valid_until, "key expiry") <= _time(self.valid_from, "key validity start"):
            raise SecurityError("key expiry must follow validity start")
        try:
            public = base64.b64decode(self.public_key_base64, validate=True)
        except ValueError as error:
            raise SecurityError("key public material must be base64") from error
        if len(public) != 32:
            raise SecurityError("Ed25519 public key must contain 32 bytes")


@dataclass(frozen=True)
class SignatureEnvelope:
    subject_digest: str
    key_id: str
    tenant_id: str
    purpose: str
    architecture_epoch: str
    signed_at: str
    signature_base64: str

    def __post_init__(self) -> None:
        _digest(self.subject_digest, "signed subject digest")
        for value, label in (
            (self.key_id, "signature key id"),
            (self.tenant_id, "signature tenant"),
            (self.purpose, "signature purpose"),
            (self.architecture_epoch, "signature architecture epoch"),
        ):
            _id(value, label)
        _time(self.signed_at, "signature time")
        if self.signature_base64:
            try:
                signature = base64.b64decode(self.signature_base64, validate=True)
            except ValueError as error:
                raise SecurityError("signature material must be base64") from error
            if len(signature) != 64:
                raise SecurityError("Ed25519 signature must contain 64 bytes")

    def statement(self) -> dict[str, str]:
        return {
            "subject_digest": self.subject_digest,
            "key_id": self.key_id,
            "tenant_id": self.tenant_id,
            "purpose": self.purpose,
            "architecture_epoch": self.architecture_epoch,
            "signed_at": self.signed_at,
        }


@runtime_checkable
class SignatureVerifier(Protocol):
    """Public-key verification boundary shared by local and managed signers."""

    def verify(self, envelope: SignatureEnvelope) -> bool: ...


@runtime_checkable
class SignatureSigner(SignatureVerifier, Protocol):
    """Least-privilege runtime signing boundary.

    An implementation maps the logical ``key_id`` to signing material while
    keeping runtime signing separate from administrative key lifecycle
    operations.
    """

    def require_signing_context(
        self,
        key_id: str,
        *,
        tenant_id: str,
        purpose: str,
        signed_at: str,
    ) -> None: ...

    def sign(
        self,
        subject_digest: str,
        *,
        key_id: str,
        tenant_id: str,
        purpose: str,
        architecture_epoch: str,
        signed_at: str,
    ) -> SignatureEnvelope: ...


@runtime_checkable
class SigningKeyAdministrator(Protocol):
    """Administrative key lifecycle kept separate from runtime signing."""

    @property
    def records(self) -> tuple[KeyRecord, ...]: ...

    def generate(
        self,
        key_id: str,
        *,
        tenant_id: str,
        purpose: str,
        valid_from: str,
        valid_until: str,
    ) -> KeyRecord: ...

    def rotate(
        self,
        old_key_id: str,
        new_key_id: str,
        *,
        valid_from: str,
        valid_until: str,
    ) -> KeyRecord: ...

    def revoke(self, key_id: str) -> None: ...


class SigningKeyRing:
    """In-memory signer and administrator.

    Runtime code may receive the narrower :class:`SignatureSigner` surface
    while key-management code uses :class:`SigningKeyAdministrator`. This
    local implementation is fully supported and requires no external
    key-management infrastructure.
    """

    def __init__(self) -> None:
        self._records: dict[str, KeyRecord] = {}
        self._private: dict[str, Ed25519PrivateKey] = {}
        self._lock = RLock()

    @property
    def records(self) -> tuple[KeyRecord, ...]:
        with self._lock:
            return tuple(self._records[key] for key in sorted(self._records))

    def generate(
        self,
        key_id: str,
        *,
        tenant_id: str,
        purpose: str,
        valid_from: str,
        valid_until: str,
    ) -> KeyRecord:
        with self._lock:
            if key_id in self._records:
                raise SecurityError("key id already exists")
            private = Ed25519PrivateKey.generate()
            public = private.public_key().public_bytes(
                encoding=serialization.Encoding.Raw,
                format=serialization.PublicFormat.Raw,
            )
            record = KeyRecord(
                key_id,
                tenant_id,
                purpose,
                base64.b64encode(public).decode("ascii"),
                valid_from,
                valid_until,
            )
            self._records[key_id] = record
            self._private[key_id] = private
            return record

    def rotate(
        self,
        old_key_id: str,
        new_key_id: str,
        *,
        valid_from: str,
        valid_until: str,
    ) -> KeyRecord:
        with self._lock:
            old = self._records.get(old_key_id)
            if old is None or old.status is not KeyStatus.ACTIVE:
                raise SecurityError("only an active key can rotate")
            new = self.generate(
                new_key_id,
                tenant_id=old.tenant_id,
                purpose=old.purpose,
                valid_from=valid_from,
                valid_until=valid_until,
            )
            self._records[old_key_id] = replace(old, status=KeyStatus.RETIRED)
            return new

    def revoke(self, key_id: str) -> None:
        with self._lock:
            record = self._records.get(key_id)
            if record is None:
                raise SecurityError("unknown signing key")
            self._records[key_id] = replace(record, status=KeyStatus.REVOKED)

    def require_signing_context(
        self,
        key_id: str,
        *,
        tenant_id: str,
        purpose: str,
        signed_at: str,
    ) -> None:
        """Fail before an effect if a key cannot sign its eventual receipt."""

        with self._lock:
            record = self._records.get(key_id)
            if record is None or record.status is not KeyStatus.ACTIVE:
                raise SecurityError("signing requires an active key")
            if record.tenant_id != tenant_id or record.purpose != purpose:
                raise SecurityError("key tenant or purpose does not match signature context")
            timestamp = _time(signed_at, "signature time")
            if not _time(record.valid_from, "key validity start") <= timestamp < _time(
                record.valid_until, "key expiry"
            ):
                raise SecurityError("key is not valid at signature time")

    def sign(
        self,
        subject_digest: str,
        *,
        key_id: str,
        tenant_id: str,
        purpose: str,
        architecture_epoch: str,
        signed_at: str,
    ) -> SignatureEnvelope:
        with self._lock:
            _digest(subject_digest, "signed subject digest")
            self.require_signing_context(
                key_id,
                tenant_id=tenant_id,
                purpose=purpose,
                signed_at=signed_at,
            )
            envelope = SignatureEnvelope(
                subject_digest,
                key_id,
                tenant_id,
                purpose,
                architecture_epoch,
                signed_at,
                "",
            )
            signature = self._private[key_id].sign(canonical_json(envelope.statement()).encode())
            return replace(envelope, signature_base64=base64.b64encode(signature).decode("ascii"))

    def verify(self, envelope: SignatureEnvelope) -> bool:
        with self._lock:
            record = self._records.get(envelope.key_id)
            if record is None or record.status is KeyStatus.REVOKED:
                return False
            if record.tenant_id != envelope.tenant_id or record.purpose != envelope.purpose:
                return False
            timestamp = _time(envelope.signed_at, "signature time")
            if not _time(record.valid_from, "key validity start") <= timestamp < _time(
                record.valid_until, "key expiry"
            ):
                return False
            try:
                signature = base64.b64decode(envelope.signature_base64, validate=True)
                public = Ed25519PublicKey.from_public_bytes(
                    base64.b64decode(record.public_key_base64)
                )
                public.verify(signature, canonical_json(envelope.statement()).encode())
            except (InvalidSignature, ValueError):
                return False
            return True


@dataclass(frozen=True)
class AuditEntry:
    sequence: int
    previous_digest: str | None
    actor_id: str
    tenant_id: str
    event_kind: str
    subject_digest: str
    decision_digest: str
    occurred_at: str

    def __post_init__(self) -> None:
        if isinstance(self.sequence, bool) or self.sequence < 0:
            raise SecurityError("audit sequence must be non-negative")
        if self.sequence == 0 and self.previous_digest is not None:
            raise SecurityError("first audit entry cannot have a predecessor")
        if self.sequence > 0:
            if self.previous_digest is None:
                raise SecurityError("non-first audit entry requires a predecessor")
            _digest(self.previous_digest, "audit predecessor")
        _id(self.actor_id, "audit actor")
        _id(self.tenant_id, "audit tenant")
        _id(self.event_kind, "audit event kind")
        _digest(self.subject_digest, "audit subject digest")
        _digest(self.decision_digest, "audit decision digest")
        _time(self.occurred_at, "audit event time")

    @property
    def identity(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True)
class SignedAuditEntry:
    entry: AuditEntry
    signature: SignatureEnvelope

    def __post_init__(self) -> None:
        if type(self.entry) is not AuditEntry or type(self.signature) is not SignatureEnvelope:
            raise SecurityError("signed audit entry requires an audit entry and signature")
        if (
            self.signature.subject_digest != self.entry.identity
            or self.signature.tenant_id != self.entry.tenant_id
            or self.signature.purpose != "audit"
            or self.signature.signed_at != self.entry.occurred_at
        ):
            raise SecurityError("audit signature does not bind the entry context")


class AuditLog:
    def __init__(self) -> None:
        self._entries: list[SignedAuditEntry] = []

    @property
    def entries(self) -> tuple[SignedAuditEntry, ...]:
        return tuple(self._entries)

    def append(
        self,
        *,
        actor_id: str,
        tenant_id: str,
        event_kind: str,
        subject_digest: str,
        decision_digest: str,
        occurred_at: str,
        architecture_epoch: str,
        signer: SignatureSigner,
        key_id: str,
    ) -> SignedAuditEntry:
        previous = self._entries[-1].entry.identity if self._entries else None
        entry = AuditEntry(
            len(self._entries),
            previous,
            actor_id,
            tenant_id,
            event_kind,
            subject_digest,
            decision_digest,
            occurred_at,
        )
        signature = signer.sign(
            entry.identity,
            key_id=key_id,
            tenant_id=tenant_id,
            purpose="audit",
            architecture_epoch=architecture_epoch,
            signed_at=occurred_at,
        )
        signed = SignedAuditEntry(entry, signature)
        self._entries.append(signed)
        return signed

    def verify(self, signer: SignatureVerifier) -> bool:
        previous: str | None = None
        for sequence, signed in enumerate(self._entries):
            if signed.entry.sequence != sequence or signed.entry.previous_digest != previous:
                return False
            if signed.signature.subject_digest != signed.entry.identity or not signer.verify(signed.signature):
                return False
            previous = signed.entry.identity
        return True


@dataclass(frozen=True)
class EffectReceipt:
    request_digest: str
    decision_digest: str
    actor_id: str
    authority_digest: str
    policy_epoch: str
    architecture_epoch: str
    input_artifact_ids: tuple[str, ...]
    output_artifact_ids: tuple[str, ...]
    audit_entry_digest: str
    status: str
    completed_at: str
    signature: SignatureEnvelope

    def __post_init__(self) -> None:
        for value, label in (
            (self.request_digest, "effect receipt request"),
            (self.decision_digest, "effect receipt decision"),
            (self.authority_digest, "effect receipt authority"),
            (self.audit_entry_digest, "effect receipt audit entry"),
        ):
            _digest(value, label)
        for value, label in (
            (self.actor_id, "effect receipt actor"),
            (self.policy_epoch, "effect receipt policy epoch"),
            (self.architecture_epoch, "effect receipt architecture epoch"),
        ):
            _id(value, label)
        if not isinstance(self.status, str) or not self.status.strip():
            raise SecurityError("effect receipt status is required")
        if not self.output_artifact_ids:
            raise SecurityError("successful effect receipt requires output artifact identities")
        if len(self.input_artifact_ids) != len(set(self.input_artifact_ids)) or len(
            self.output_artifact_ids
        ) != len(set(self.output_artifact_ids)):
            raise SecurityError("effect receipt artifact identities must be unique")
        _time(self.completed_at, "effect completion time")

    @property
    def unsigned_digest(self) -> str:
        value = {item.name: getattr(self, item.name) for item in dataclasses.fields(self) if item.name != "signature"}
        return semantic_hash(value)

    def verify(self, signer: SignatureVerifier) -> bool:
        return self.signature.subject_digest == self.unsigned_digest and signer.verify(self.signature)


__all__ = [
    "AuditEntry",
    "AuditLog",
    "AuthorityGrant",
    "EffectReceipt",
    "EffectRequest",
    "KeyRecord",
    "KeyStatus",
    "PolicyDecision",
    "PolicyEffect",
    "PolicyMatcher",
    "PolicyRule",
    "Principal",
    "PrincipalKind",
    "RevocationChange",
    "Revocations",
    "SecurityError",
    "SignatureEnvelope",
    "SignatureSigner",
    "SignatureVerifier",
    "SignedAuditEntry",
    "SigningKeyAdministrator",
    "SigningKeyRing",
]
