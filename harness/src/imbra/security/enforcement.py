"""Fail-closed security enforcement over the dependency-light control contracts."""

from __future__ import annotations

import dataclasses
import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from threading import RLock
from typing import Protocol

from imbra.language import semantic_hash
from imbra.security.core import (
    AuditEntry,
    AuthorityGrant,
    EffectRequest,
    PolicyDecision,
    PolicyMatcher,
    PolicyRule,
    Principal,
    Revocations,
    SecurityError,
    SignatureEnvelope,
    SignatureSigner,
    SignatureVerifier,
    SignedAuditEntry,
)

_SHA256 = re.compile(r"^[0-9a-f]{64}$")


def _text(value: str, label: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise SecurityError(f"{label} must be non-blank")


def _digest(value: str, label: str) -> None:
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise SecurityError(f"{label} must be a lowercase SHA-256 digest")


def _time(value: str) -> datetime:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise SecurityError("security timestamps must be UTC RFC3339 values")
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise SecurityError("security timestamps must be UTC RFC3339 values") from error


def _covered(child: str, parent: str) -> bool:
    return child.startswith(parent[:-1]) if parent.endswith("*") else child == parent


def _default_resource_tenant(resource: str) -> str | None:
    tenant, separator, _ = resource.partition(":")
    return tenant if separator and tenant else None


class EffectTransaction(Protocol):
    """Reversible, two-phase boundary for an external effect.

    ``prepare`` may reserve resources and declares the eventual output
    identities, but must not publish the effect. ``commit`` publishes it, and
    ``rollback`` must undo either prepared reservations or a completed commit.
    Production adapters must provide real transactional or compensating
    semantics; a raw callable is deliberately not accepted.
    """

    def prepare(self) -> tuple[str, ...]: ...

    def commit(self) -> None: ...

    def rollback(self) -> None: ...


def _transaction(value: EffectTransaction) -> EffectTransaction:
    if any(
        not callable(getattr(value, method, None))
        for method in ("prepare", "commit", "rollback")
    ):
        raise SecurityError("effect requires a prepare/commit/rollback transaction")
    return value


class PrincipalRegistry(Protocol):
    """Authenticated source of principal identity and policy attributes."""

    @property
    def identity(self) -> str: ...

    def resolve(self, *, principal_id: str, tenant_id: str) -> Principal: ...


class InMemoryPrincipalRegistry:
    """Immutable trusted reference registry configured by the enforcement owner."""

    def __init__(self, registry_id: str, principals: tuple[Principal, ...]) -> None:
        _text(registry_id, "principal registry id")
        if not principals or any(not isinstance(item, Principal) for item in principals):
            raise SecurityError("principal registry requires Principal records")
        identities = [(item.tenant_id, item.id) for item in principals]
        if len(identities) != len(set(identities)):
            raise SecurityError("principal registry identities must be unique")
        self.registry_id = registry_id
        self._principals = {
            (item.tenant_id, item.id): item
            for item in principals
        }
        self._identity = semantic_hash(
            {
                "record_type": "imbra.security.principal-registry",
                "registry_id": registry_id,
                "principals": principals,
            }
        )

    @property
    def identity(self) -> str:
        return self._identity

    def resolve(self, *, principal_id: str, tenant_id: str) -> Principal:
        principal = self._principals.get((tenant_id, principal_id))
        if principal is None:
            raise SecurityError("principal is not authenticated by the configured registry")
        return principal


@dataclass(frozen=True)
class AuthorityCredential:
    """A grant signed by a configured authority issuer."""

    id: str
    issuer_id: str
    grant: AuthorityGrant
    signature: SignatureEnvelope

    def __post_init__(self) -> None:
        _text(self.id, "credential id")
        _text(self.issuer_id, "credential issuer")
        if not isinstance(self.grant, AuthorityGrant):
            raise SecurityError("credential grant is invalid")
        if not isinstance(self.signature, SignatureEnvelope):
            raise SecurityError("credential signature is invalid")
        if self.signature.subject_digest != self.claims_digest:
            raise SecurityError("credential signature does not bind its claims")
        if (
            self.signature.tenant_id != self.grant.tenant_id
            or self.signature.purpose != "authority"
            or self.signature.architecture_epoch != self.grant.architecture_epoch
        ):
            raise SecurityError("credential signature context is mismatched")

    @property
    def claims_digest(self) -> str:
        return semantic_hash(
            {
                "credential_id": self.id,
                "issuer_id": self.issuer_id,
                "grant": self.grant,
            }
        )

    @property
    def identity(self) -> str:
        return semantic_hash(self)


def issue_root_credential(
    grant: AuthorityGrant,
    *,
    credential_id: str,
    issuer_id: str,
    signer: SignatureSigner,
    key_id: str,
) -> AuthorityCredential:
    if grant.parent_digest is not None or grant.delegation_depth != 0:
        raise SecurityError("root credential requires a root grant")
    claims_digest = semantic_hash(
        {
            "credential_id": credential_id,
            "issuer_id": issuer_id,
            "grant": grant,
        }
    )
    signature = signer.sign(
        claims_digest,
        key_id=key_id,
        tenant_id=grant.tenant_id,
        purpose="authority",
        architecture_epoch=grant.architecture_epoch,
        signed_at=grant.issued_at,
    )
    return AuthorityCredential(credential_id, issuer_id, grant, signature)


def issue_delegated_credential(
    parent: AuthorityCredential,
    *,
    credential_id: str,
    grant_id: str,
    subject_id: str,
    actions: tuple[str, ...],
    resources: tuple[str, ...],
    issued_at: str,
    expires_at: str,
    signer: SignatureSigner,
    key_id: str,
    delegable: bool = False,
) -> AuthorityCredential:
    grant = parent.grant.delegates(
        grant_id=grant_id,
        subject_id=subject_id,
        actions=actions,
        resources=resources,
        issued_at=issued_at,
        expires_at=expires_at,
        delegable=delegable,
    )
    claims_digest = semantic_hash(
        {
            "credential_id": credential_id,
            "issuer_id": parent.grant.subject_id,
            "grant": grant,
        }
    )
    signature = signer.sign(
        claims_digest,
        key_id=key_id,
        tenant_id=grant.tenant_id,
        purpose="authority",
        architecture_epoch=grant.architecture_epoch,
        signed_at=issued_at,
    )
    return AuthorityCredential(
        credential_id,
        parent.grant.subject_id,
        grant,
        signature,
    )


@dataclass(frozen=True)
class SignedPolicyDecision:
    decision: PolicyDecision
    tenant_id: str
    signature: SignatureEnvelope

    def __post_init__(self) -> None:
        if not isinstance(self.decision, PolicyDecision):
            raise SecurityError("signed policy decision is invalid")
        if (
            self.signature.subject_digest != self.decision.identity
            or self.signature.tenant_id != self.tenant_id
            or self.signature.purpose != "policy-decision"
            or self.signature.architecture_epoch != self.decision.architecture_epoch
            or self.signature.signed_at != self.decision.decided_at
        ):
            raise SecurityError("policy signature does not bind the decision context")

    @property
    def identity(self) -> str:
        return semantic_hash(self)

    def verify(
        self,
        keys: SignatureVerifier,
        *,
        trusted_key_ids: frozenset[str],
    ) -> bool:
        return self.signature.key_id in trusted_key_ids and keys.verify(self.signature)


class PolicyEngine:
    """Authenticated policy decision point with trusted tenant and epoch inputs."""

    def __init__(
        self,
        rules: tuple[PolicyRule, ...],
        *,
        policy_epoch: str,
        architecture_epoch: str,
        authority_keys: SignatureVerifier,
        trusted_authority_key_ids: frozenset[str],
        decision_keys: SignatureSigner,
        decision_key_id: str,
        principal_registry: PrincipalRegistry,
        revocations: Revocations,
        resource_tenant: Callable[[str], str | None] = _default_resource_tenant,
        max_delegation_depth: int = 8,
    ) -> None:
        if not trusted_authority_key_ids:
            raise SecurityError("at least one trusted authority key is required")
        if (
            isinstance(max_delegation_depth, bool)
            or not isinstance(max_delegation_depth, int)
            or max_delegation_depth < 0
        ):
            raise SecurityError("maximum delegation depth must be a non-negative integer")
        self._matcher = PolicyMatcher(rules, policy_epoch=policy_epoch)
        self.policy_epoch = policy_epoch
        self.architecture_epoch = architecture_epoch
        self.authority_keys = authority_keys
        self.trusted_authority_key_ids = trusted_authority_key_ids
        self.decision_keys = decision_keys
        self.decision_key_id = decision_key_id
        if not callable(getattr(principal_registry, "resolve", None)):
            raise SecurityError("policy engine requires an authenticated principal registry")
        if not isinstance(revocations, Revocations):
            raise SecurityError("policy engine requires an authoritative revocation store")
        self.principal_registry = principal_registry
        self.revocations = revocations
        self.resource_tenant = resource_tenant
        self.max_delegation_depth = max_delegation_depth

    def _validate_chain(
        self,
        credentials: tuple[AuthorityCredential, ...],
        *,
        request: EffectRequest,
        revocations: Revocations,
    ) -> AuthorityGrant:
        if not credentials:
            raise SecurityError("authorization requires a signed credential chain")
        previous: AuthorityCredential | None = None
        for credential in credentials:
            if not isinstance(credential, AuthorityCredential):
                raise SecurityError("credential chain contains an invalid value")
            grant = credential.grant
            if grant.delegation_depth > self.max_delegation_depth:
                raise SecurityError("credential exceeds maximum delegation depth")
            if (
                credential.signature.key_id not in self.trusted_authority_key_ids
                or not self.authority_keys.verify(credential.signature)
            ):
                raise SecurityError("credential signature is not trusted")
            if (
                credential.id in revocations.credentials(grant.tenant_id)
                or grant.identity in revocations.grants(grant.tenant_id)
            ):
                raise SecurityError("credential chain contains a revoked identity")
            if grant.policy_epoch != self.policy_epoch or grant.architecture_epoch != self.architecture_epoch:
                raise SecurityError("credential chain uses a stale policy or architecture epoch")
            if previous is None:
                if grant.parent_digest is not None or grant.delegation_depth != 0:
                    raise SecurityError("credential chain does not start at a root grant")
            else:
                parent = previous.grant
                if (
                    not parent.delegable
                    or credential.issuer_id != parent.subject_id
                    or grant.parent_digest != parent.identity
                    or grant.delegation_depth != parent.delegation_depth + 1
                    or grant.tenant_id != parent.tenant_id
                    or grant.policy_epoch != parent.policy_epoch
                    or grant.architecture_epoch != parent.architecture_epoch
                    or _time(grant.issued_at) < _time(parent.issued_at)
                    or _time(grant.expires_at) > _time(parent.expires_at)
                ):
                    raise SecurityError("delegated credential chain is invalid")
                if any(not any(_covered(child, item) for item in parent.actions) for child in grant.actions):
                    raise SecurityError("delegated credential escalates actions")
                if any(not any(_covered(child, item) for item in parent.resources) for child in grant.resources):
                    raise SecurityError("delegated credential escalates resources")
            previous = credential
        leaf = credentials[-1].grant
        if leaf.identity != request.authority_digest:
            raise SecurityError("request does not bind the leaf credential")
        return leaf

    def decide(
        self,
        request: EffectRequest,
        *,
        credentials: tuple[AuthorityCredential, ...],
        decided_at: str,
    ) -> SignedPolicyDecision:
        if request.architecture_epoch != self.architecture_epoch:
            raise SecurityError("request architecture epoch is not current")
        resource_tenant = self.resource_tenant(request.resource)
        if resource_tenant is None or resource_tenant != request.tenant_id:
            raise SecurityError("resource tenant does not match the authenticated request tenant")
        principal = self.principal_registry.resolve(
            principal_id=request.actor_id,
            tenant_id=request.tenant_id,
        )
        leaf = self._validate_chain(
            credentials,
            request=request,
            revocations=self.revocations,
        )
        decision = self._matcher.decide(
            request,
            principal=principal,
            grant=leaf,
            revocations=self.revocations,
            principal_registry_digest=self.principal_registry.identity,
            decided_at=decided_at,
        )
        signature = self.decision_keys.sign(
            decision.identity,
            key_id=self.decision_key_id,
            tenant_id=request.tenant_id,
            purpose="policy-decision",
            architecture_epoch=self.architecture_epoch,
            signed_at=decided_at,
        )
        return SignedPolicyDecision(decision, request.tenant_id, signature)


@dataclass(frozen=True)
class AuditCheckpoint:
    tenant_id: str
    architecture_epoch: str
    length: int
    head_digest: str | None
    created_at: str
    signature: SignatureEnvelope

    @property
    def subject_digest(self) -> str:
        return semantic_hash(
            {
                "tenant_id": self.tenant_id,
                "architecture_epoch": self.architecture_epoch,
                "length": self.length,
                "head_digest": self.head_digest,
                "created_at": self.created_at,
            }
        )

    def __post_init__(self) -> None:
        if isinstance(self.length, bool) or not isinstance(self.length, int) or self.length < 0:
            raise SecurityError("audit checkpoint length must be a non-negative integer")
        if (
            self.signature.subject_digest != self.subject_digest
            or self.signature.tenant_id != self.tenant_id
            or self.signature.architecture_epoch != self.architecture_epoch
            or self.signature.purpose != "audit-head"
            or self.signature.signed_at != self.created_at
        ):
            raise SecurityError("audit checkpoint signature context is mismatched")


class AuditAnchorStore(Protocol):
    """Monotonic storage boundary for the latest audit checkpoint."""

    def latest(
        self,
        *,
        tenant_id: str,
        architecture_epoch: str,
    ) -> AuditCheckpoint | None: ...

    def advance(
        self,
        checkpoint: AuditCheckpoint,
        *,
        expected: AuditCheckpoint | None,
    ) -> None: ...


class InMemoryAuditAnchorStore:
    """Locked process-local checkpoint store.

    Use :class:`imbra.security.custody.FileAuditAnchorStore` when checkpoints
    must survive process restarts. External administration or specialized
    immutable-storage infrastructure is not required.
    """

    def __init__(self) -> None:
        self._anchors: dict[tuple[str, str], AuditCheckpoint] = {}
        self._lock = RLock()

    def latest(
        self,
        *,
        tenant_id: str,
        architecture_epoch: str,
    ) -> AuditCheckpoint | None:
        with self._lock:
            return self._anchors.get((tenant_id, architecture_epoch))

    def advance(
        self,
        checkpoint: AuditCheckpoint,
        *,
        expected: AuditCheckpoint | None,
    ) -> None:
        if not isinstance(checkpoint, AuditCheckpoint):
            raise SecurityError("audit anchor requires a signed checkpoint")
        key = (checkpoint.tenant_id, checkpoint.architecture_epoch)
        with self._lock:
            current = self._anchors.get(key)
            if (
                (current is None) != (expected is None)
                or (
                    current is not None
                    and expected is not None
                    and current.subject_digest != expected.subject_digest
                )
            ):
                raise SecurityError("audit anchor changed concurrently")
            if current is not None:
                if _time(checkpoint.created_at) <= _time(current.created_at):
                    raise SecurityError("audit anchor time must advance monotonically")
                if checkpoint.length < current.length:
                    raise SecurityError("audit anchor length cannot move backwards")
                if (
                    checkpoint.length == current.length
                    and checkpoint.head_digest != current.head_digest
                ):
                    raise SecurityError("audit anchor cannot replace an anchored head")
            self._anchors[key] = checkpoint


class AnchoredAuditLog:
    """Hash-chained audit whose signed head makes tail truncation observable."""

    def __init__(
        self,
        *,
        tenant_id: str,
        architecture_epoch: str,
        anchor_store: AuditAnchorStore,
    ) -> None:
        _text(tenant_id, "audit tenant")
        _text(architecture_epoch, "audit architecture epoch")
        if not callable(getattr(anchor_store, "latest", None)) or not callable(
            getattr(anchor_store, "advance", None)
        ):
            raise SecurityError("audit log requires a compatible checkpoint store")
        self.tenant_id = tenant_id
        self.architecture_epoch = architecture_epoch
        self.anchor_store = anchor_store
        self._entries: list[SignedAuditEntry] = []
        self._lock = RLock()

    @property
    def entries(self) -> tuple[SignedAuditEntry, ...]:
        with self._lock:
            return tuple(self._entries)

    @contextmanager
    def effect_commit(self) -> Iterator[None]:
        """Serialize one effect and remove its audit tail if completion fails."""

        with self._lock:
            initial_length = len(self._entries)
            try:
                yield
            except BaseException:
                del self._entries[initial_length:]
                raise

    def append(
        self,
        *,
        actor_id: str,
        event_kind: str,
        subject_digest: str,
        decision_digest: str,
        occurred_at: str,
        signer: SignatureSigner,
        key_id: str,
    ) -> SignedAuditEntry:
        with self._lock:
            _text(actor_id, "audit actor")
            _text(event_kind, "audit event kind")
            if self._entries and _time(occurred_at) < _time(
                self._entries[-1].entry.occurred_at
            ):
                raise SecurityError("audit timestamps must be monotonic")
            previous = self._entries[-1].entry.identity if self._entries else None
            entry = AuditEntry(
                len(self._entries),
                previous,
                actor_id,
                self.tenant_id,
                event_kind,
                subject_digest,
                decision_digest,
                occurred_at,
            )
            signature = signer.sign(
                entry.identity,
                key_id=key_id,
                tenant_id=self.tenant_id,
                purpose="audit",
                architecture_epoch=self.architecture_epoch,
                signed_at=occurred_at,
            )
            signed = SignedAuditEntry(entry, signature)
            self._entries.append(signed)
            return signed

    def checkpoint(
        self,
        *,
        created_at: str,
        signer: SignatureSigner,
        key_id: str,
    ) -> AuditCheckpoint:
        checkpoint, current = self.prepare_checkpoint(
            created_at=created_at,
            signer=signer,
            key_id=key_id,
        )
        self.advance_checkpoint(checkpoint, expected=current)
        return checkpoint

    def prepare_checkpoint(
        self,
        *,
        created_at: str,
        signer: SignatureSigner,
        key_id: str,
    ) -> tuple[AuditCheckpoint, AuditCheckpoint | None]:
        """Sign but do not advance a checkpoint for transactional publication."""

        with self._lock:
            current = self.anchor_store.latest(
                tenant_id=self.tenant_id,
                architecture_epoch=self.architecture_epoch,
            )
            if current is not None:
                if len(self._entries) < current.length:
                    raise SecurityError("audit backend is behind its independent anchor")
                anchored_head = (
                    self._entries[current.length - 1].entry.identity
                    if current.length
                    else None
                )
                if anchored_head != current.head_digest:
                    raise SecurityError("audit backend diverges from its independent anchor")
                if _time(created_at) <= _time(current.created_at):
                    raise SecurityError("audit checkpoints must advance monotonically")
            head = self._entries[-1].entry.identity if self._entries else None
            subject = semantic_hash(
                {
                    "tenant_id": self.tenant_id,
                    "architecture_epoch": self.architecture_epoch,
                    "length": len(self._entries),
                    "head_digest": head,
                    "created_at": created_at,
                }
            )
            signature = signer.sign(
                subject,
                key_id=key_id,
                tenant_id=self.tenant_id,
                purpose="audit-head",
                architecture_epoch=self.architecture_epoch,
                signed_at=created_at,
            )
            checkpoint = AuditCheckpoint(
                self.tenant_id,
                self.architecture_epoch,
                len(self._entries),
                head,
                created_at,
                signature,
            )
            return checkpoint, current

    def advance_checkpoint(
        self,
        checkpoint: AuditCheckpoint,
        *,
        expected: AuditCheckpoint | None,
    ) -> None:
        """Make a prepared checkpoint the monotonic audit head."""

        with self._lock:
            self.anchor_store.advance(checkpoint, expected=expected)

    def verify(
        self,
        signer: SignatureVerifier,
        checkpoint: AuditCheckpoint,
        *,
        trusted_audit_key_ids: frozenset[str],
        trusted_head_key_ids: frozenset[str],
    ) -> bool:
        with self._lock:
            latest = self.anchor_store.latest(
                tenant_id=self.tenant_id,
                architecture_epoch=self.architecture_epoch,
            )
            if (
                latest is None
                or checkpoint.subject_digest != latest.subject_digest
                or checkpoint.tenant_id != self.tenant_id
                or checkpoint.architecture_epoch != self.architecture_epoch
                or checkpoint.length != len(self._entries)
                or checkpoint.head_digest
                != (self._entries[-1].entry.identity if self._entries else None)
                or checkpoint.signature.key_id not in trusted_head_key_ids
                or not signer.verify(checkpoint.signature)
            ):
                return False
            previous: str | None = None
            previous_time: datetime | None = None
            for sequence, signed in enumerate(self._entries):
                entry = signed.entry
                current_time = _time(entry.occurred_at)
                if (
                    entry.sequence != sequence
                    or entry.previous_digest != previous
                    or entry.tenant_id != self.tenant_id
                    or signed.signature.subject_digest != entry.identity
                    or signed.signature.key_id not in trusted_audit_key_ids
                    or signed.signature.tenant_id != self.tenant_id
                    or signed.signature.architecture_epoch != self.architecture_epoch
                    or signed.signature.purpose != "audit"
                    or signed.signature.signed_at != entry.occurred_at
                    or not signer.verify(signed.signature)
                    or (previous_time is not None and current_time < previous_time)
                ):
                    return False
                previous = entry.identity
                previous_time = current_time
            return True

    def verify_checkpoint_in_history(
        self,
        audit_signer: SignatureVerifier,
        head_signer: SignatureVerifier,
        checkpoint: AuditCheckpoint,
        *,
        trusted_audit_key_ids: frozenset[str],
        trusted_head_key_ids: frozenset[str],
    ) -> bool:
        """Verify a receipt checkpoint remains included in the latest anchor."""

        with self._lock:
            latest = self.anchor_store.latest(
                tenant_id=self.tenant_id,
                architecture_epoch=self.architecture_epoch,
            )
            if (
                latest is None
                or checkpoint.tenant_id != self.tenant_id
                or checkpoint.architecture_epoch != self.architecture_epoch
                or checkpoint.length > latest.length
                or latest.length != len(self._entries)
                or checkpoint.head_digest
                != (
                    self._entries[checkpoint.length - 1].entry.identity
                    if checkpoint.length
                    else None
                )
                or latest.head_digest
                != (self._entries[-1].entry.identity if self._entries else None)
                or checkpoint.signature.key_id not in trusted_head_key_ids
                or latest.signature.key_id not in trusted_head_key_ids
                or not head_signer.verify(checkpoint.signature)
                or not head_signer.verify(latest.signature)
            ):
                return False
            previous: str | None = None
            previous_time: datetime | None = None
            for sequence, signed in enumerate(self._entries):
                entry = signed.entry
                current_time = _time(entry.occurred_at)
                if (
                    entry.sequence != sequence
                    or entry.previous_digest != previous
                    or entry.tenant_id != self.tenant_id
                    or signed.signature.subject_digest != entry.identity
                    or signed.signature.key_id not in trusted_audit_key_ids
                    or signed.signature.tenant_id != self.tenant_id
                    or signed.signature.architecture_epoch != self.architecture_epoch
                    or signed.signature.purpose != "audit"
                    or signed.signature.signed_at != entry.occurred_at
                    or not audit_signer.verify(signed.signature)
                    or (previous_time is not None and current_time < previous_time)
                ):
                    return False
                previous = entry.identity
                previous_time = current_time
            return True


class EffectStatus(StrEnum):
    COMPLETED = "completed"
    PARTIAL = "partial"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class EffectReceipt:
    request_digest: str
    decision_digest: str
    actor_id: str
    tenant_id: str
    action: str
    resource: str
    authority_digest: str
    credential_ids: tuple[str, ...]
    policy_epoch: str
    architecture_epoch: str
    principal_registry_digest: str
    revocation_store_digest: str
    revocation_revision: int
    input_artifact_ids: tuple[str, ...]
    output_artifact_ids: tuple[str, ...]
    audit_entry_digest: str
    audit_checkpoint_digest: str
    status: EffectStatus
    completed_at: str
    signature: SignatureEnvelope

    @property
    def unsigned_digest(self) -> str:
        return semantic_hash(
            {
                item.name: getattr(self, item.name)
                for item in dataclasses.fields(self)
                if item.name != "signature"
            }
        )

    def __post_init__(self) -> None:
        if not isinstance(self.status, EffectStatus):
            raise SecurityError("effect receipt status is invalid")
        for value, label in (
            (self.request_digest, "effect receipt request"),
            (self.decision_digest, "effect receipt decision"),
            (self.authority_digest, "effect receipt authority"),
            (self.principal_registry_digest, "effect receipt principal registry"),
            (self.revocation_store_digest, "effect receipt revocation store"),
            (self.audit_entry_digest, "effect receipt audit entry"),
            (self.audit_checkpoint_digest, "effect receipt audit checkpoint"),
        ):
            _digest(value, label)
        for value, label in (
            (self.actor_id, "effect receipt actor"),
            (self.tenant_id, "effect receipt tenant"),
            (self.policy_epoch, "effect receipt policy epoch"),
            (self.architecture_epoch, "effect receipt architecture epoch"),
        ):
            _text(value, label)
        if not self.action or not self.resource:
            raise SecurityError("effect receipt action and resource are required")
        _time(self.completed_at)
        if (
            isinstance(self.revocation_revision, bool)
            or not isinstance(self.revocation_revision, int)
            or self.revocation_revision < 0
        ):
            raise SecurityError("effect receipt revocation revision must be non-negative")
        for label, values in (
            ("credential", self.credential_ids),
            ("input artifact", self.input_artifact_ids),
            ("output artifact", self.output_artifact_ids),
        ):
            if len(values) != len(set(values)) or any(not value for value in values):
                raise SecurityError(f"{label} identities must be unique and non-blank")
        if self.status is EffectStatus.COMPLETED and not self.output_artifact_ids:
            raise SecurityError("completed effect requires output artifacts")
        if self.status is not EffectStatus.COMPLETED and self.output_artifact_ids:
            raise SecurityError("non-completed effect cannot claim admitted output artifacts")
        if (
            self.signature.subject_digest != self.unsigned_digest
            or self.signature.tenant_id != self.tenant_id
            or self.signature.purpose != "effect-receipt"
            or self.signature.architecture_epoch != self.architecture_epoch
            or self.signature.signed_at != self.completed_at
        ):
            raise SecurityError("effect signature does not bind the receipt context")

    def verify(
        self,
        *,
        request: EffectRequest,
        decision: SignedPolicyDecision,
        audit_entry: SignedAuditEntry,
        audit_checkpoint: AuditCheckpoint,
        audit_log: AnchoredAuditLog,
        principal_registry: PrincipalRegistry,
        effect_keys: SignatureVerifier,
        trusted_effect_key_ids: frozenset[str],
        decision_keys: SignatureVerifier,
        trusted_decision_key_ids: frozenset[str],
        audit_keys: SignatureVerifier,
        audit_head_keys: SignatureVerifier,
        trusted_audit_key_ids: frozenset[str],
        trusted_audit_head_key_ids: frozenset[str],
        revocations: Revocations,
        architecture_epoch: str,
    ) -> bool:
        expected_audit_subject = semantic_hash(
            {
                "request_digest": request.identity,
                "decision_digest": decision.decision.identity,
                "output_artifact_ids": self.output_artifact_ids,
                "revocation_revision": self.revocation_revision,
                "completed_at": self.completed_at,
            }
        )
        return (
            decision.decision.allowed
            and decision.verify(decision_keys, trusted_key_ids=trusted_decision_key_ids)
            and self.signature.key_id in trusted_effect_key_ids
            and effect_keys.verify(self.signature)
            and self.request_digest == request.identity
            and self.decision_digest == decision.decision.identity
            and decision.decision.request_digest == request.identity
            and self.actor_id == request.actor_id == decision.decision.actor_id
            and self.tenant_id == request.tenant_id == decision.tenant_id
            and self.action == request.action
            and self.resource == request.resource
            and self.authority_digest == request.authority_digest == decision.decision.authority_digest
            and self.policy_epoch == request.policy_epoch == decision.decision.policy_epoch
            and self.architecture_epoch
            == request.architecture_epoch
            == decision.decision.architecture_epoch
            == architecture_epoch
            and self.principal_registry_digest
            == decision.decision.principal_registry_digest
            == principal_registry.identity
            and self.revocation_store_digest
            == decision.decision.revocation_store_digest
            == revocations.identity
            and self.revocation_revision == decision.decision.revocation_revision
            and self.revocation_revision <= revocations.revision
            and self.input_artifact_ids == request.input_artifact_ids
            and self.audit_entry_digest == audit_entry.entry.identity
            and self.audit_checkpoint_digest == audit_checkpoint.subject_digest
            and audit_log.verify_checkpoint_in_history(
                audit_keys,
                audit_head_keys,
                audit_checkpoint,
                trusted_audit_key_ids=trusted_audit_key_ids,
                trusted_head_key_ids=trusted_audit_head_key_ids,
            )
            and audit_entry.entry.actor_id == request.actor_id
            and audit_entry.entry.tenant_id == request.tenant_id
            and audit_entry.entry.event_kind == "effect-completed"
            and audit_entry.entry.decision_digest == decision.decision.identity
            and audit_entry.entry.subject_digest == expected_audit_subject
            and audit_entry.entry.occurred_at == self.completed_at
            and audit_entry.signature.subject_digest == audit_entry.entry.identity
            and audit_entry.signature.key_id in trusted_audit_key_ids
            and audit_entry.signature.tenant_id == request.tenant_id
            and audit_entry.signature.purpose == "audit"
            and audit_entry.signature.architecture_epoch == architecture_epoch
            and audit_keys.verify(audit_entry.signature)
            and self.actor_id not in revocations.principals(self.tenant_id)
            and not set(self.credential_ids) & revocations.credentials(self.tenant_id)
            and self.authority_digest not in revocations.grants(self.tenant_id)
            and not set(self.input_artifact_ids) & revocations.artifacts(self.tenant_id)
            and not set(self.output_artifact_ids) & revocations.artifacts(self.tenant_id)
        )


@dataclass(frozen=True)
class EnforcedEffect:
    decision: SignedPolicyDecision
    audit_entry: SignedAuditEntry
    audit_checkpoint: AuditCheckpoint
    receipt: EffectReceipt

    def __post_init__(self) -> None:
        if (
            type(self.decision) is not SignedPolicyDecision
            or type(self.audit_entry) is not SignedAuditEntry
            or type(self.audit_checkpoint) is not AuditCheckpoint
            or type(self.receipt) is not EffectReceipt
        ):
            raise SecurityError(
                "enforced effect requires a signed decision, audit entry, "
                "checkpoint, and receipt"
            )
        decision = self.decision.decision
        entry = self.audit_entry.entry
        if (
            not decision.allowed
            or self.receipt.decision_digest != decision.identity
            or self.receipt.tenant_id != self.decision.tenant_id
            or self.receipt.tenant_id != entry.tenant_id
            or self.receipt.tenant_id != self.audit_checkpoint.tenant_id
            or self.receipt.actor_id != decision.actor_id
            or self.receipt.actor_id != entry.actor_id
            or self.receipt.authority_digest != decision.authority_digest
            or self.receipt.policy_epoch != decision.policy_epoch
            or self.receipt.architecture_epoch != decision.architecture_epoch
            or self.receipt.architecture_epoch != self.audit_checkpoint.architecture_epoch
            or self.receipt.audit_entry_digest != entry.identity
            or self.receipt.audit_checkpoint_digest != self.audit_checkpoint.subject_digest
            or entry.decision_digest != decision.identity
            or entry.event_kind != "effect-completed"
            or entry.occurred_at != self.receipt.completed_at
            or self.audit_checkpoint.head_digest != entry.identity
            or self.audit_checkpoint.length != entry.sequence + 1
        ):
            raise SecurityError(
                "enforced effect components do not bind the same request, "
                "decision, audit entry, and checkpoint"
            )


@dataclass(frozen=True)
class AdmissionRequest:
    id: str
    actor_id: str
    tenant_id: str
    target_state: str
    artifact_ids: tuple[str, ...]
    authority_digest: str
    policy_epoch: str
    architecture_epoch: str

    def __post_init__(self) -> None:
        for value, label in (
            (self.id, "admission request id"),
            (self.actor_id, "admission actor"),
            (self.tenant_id, "admission tenant"),
            (self.target_state, "admission target state"),
            (self.policy_epoch, "admission policy epoch"),
            (self.architecture_epoch, "admission architecture epoch"),
        ):
            _text(value, label)
        if (
            not isinstance(self.artifact_ids, tuple)
            or not self.artifact_ids
            or len(self.artifact_ids) != len(set(self.artifact_ids))
            or any(
                not isinstance(identity, str) or not identity
                for identity in self.artifact_ids
            )
        ):
            raise SecurityError(
                "admission artifact identities must be an immutable, unique, non-blank tuple"
            )
        self.as_effect()

    def as_effect(self) -> EffectRequest:
        return EffectRequest(
            self.id,
            self.actor_id,
            self.tenant_id,
            "admission:write",
            f"{self.tenant_id}:admission:{self.target_state}",
            self.authority_digest,
            self.policy_epoch,
            self.architecture_epoch,
            self.artifact_ids,
        )


@dataclass(frozen=True)
class AdmissionReceipt:
    request: AdmissionRequest
    effect: EnforcedEffect

    def __post_init__(self) -> None:
        if (
            type(self.request) is not AdmissionRequest
            or type(self.effect) is not EnforcedEffect
        ):
            raise SecurityError(
                "admission receipt requires an AdmissionRequest and EnforcedEffect"
            )
        expected = self.request.as_effect()
        receipt = self.effect.receipt
        decision = self.effect.decision
        audit_entry = self.effect.audit_entry
        checkpoint = self.effect.audit_checkpoint
        expected_audit_subject = semantic_hash(
            {
                "request_digest": expected.identity,
                "decision_digest": decision.decision.identity,
                "output_artifact_ids": receipt.output_artifact_ids,
                "revocation_revision": receipt.revocation_revision,
                "completed_at": receipt.completed_at,
            }
        )
        if (
            receipt.request_digest != expected.identity
            or decision.decision.request_digest != expected.identity
            or receipt.decision_digest != decision.decision.identity
            or not (
                receipt.actor_id
                == expected.actor_id
                == decision.decision.actor_id
            )
            or not (
                receipt.tenant_id
                == expected.tenant_id
                == decision.tenant_id
            )
            or receipt.action != expected.action
            or receipt.resource != expected.resource
            or not (
                receipt.authority_digest
                == expected.authority_digest
                == decision.decision.authority_digest
            )
            or not (
                receipt.policy_epoch
                == expected.policy_epoch
                == decision.decision.policy_epoch
            )
            or not (
                receipt.architecture_epoch
                == expected.architecture_epoch
                == decision.decision.architecture_epoch
            )
            or receipt.input_artifact_ids != expected.input_artifact_ids
            or receipt.audit_entry_digest != audit_entry.entry.identity
            or receipt.audit_checkpoint_digest != checkpoint.subject_digest
            or audit_entry.entry.actor_id != expected.actor_id
            or audit_entry.entry.tenant_id != expected.tenant_id
            or audit_entry.entry.event_kind != "effect-completed"
            or audit_entry.entry.decision_digest != decision.decision.identity
            or audit_entry.entry.subject_digest != expected_audit_subject
            or audit_entry.entry.occurred_at != receipt.completed_at
            or checkpoint.tenant_id != expected.tenant_id
            or checkpoint.architecture_epoch != expected.architecture_epoch
            or checkpoint.length != audit_entry.entry.sequence + 1
            or checkpoint.head_digest != audit_entry.entry.identity
        ):
            raise SecurityError(
                "admission receipt does not bind the exact request, decision, "
                "artifacts, audit entry, and checkpoint"
            )


class PolicyEnforcementPoint:
    """The only reference path that executes an authorized effect or admission."""

    def __init__(
        self,
        engine: PolicyEngine,
        *,
        audit: AnchoredAuditLog,
        audit_keys: SignatureSigner,
        audit_key_id: str,
        effect_keys: SignatureSigner,
        effect_key_id: str,
        audit_head_keys: SignatureSigner | None = None,
        audit_head_key_id: str = "audit-head-key",
    ) -> None:
        if audit.architecture_epoch != engine.architecture_epoch:
            raise SecurityError("audit and policy architecture epochs must match")
        self.engine = engine
        self.audit = audit
        self.audit_keys = audit_keys
        self.audit_key_id = audit_key_id
        self.audit_head_keys = audit_head_keys or audit_keys
        self.audit_head_key_id = audit_head_key_id
        self.effect_keys = effect_keys
        self.effect_key_id = effect_key_id
        self.principal_registry = engine.principal_registry
        self.revocations = engine.revocations

    def verify_receipt(
        self,
        effect: EnforcedEffect,
        *,
        request: EffectRequest,
    ) -> bool:
        """Revalidate a receipt against the current authoritative state.

        A successful return records a committed effect; it is not an
        irrevocable authorization. This method checks the currently configured
        principal registry, revocation instance, and independently anchored
        audit history on every use.
        """

        return effect.receipt.verify(
            request=request,
            decision=effect.decision,
            audit_entry=effect.audit_entry,
            audit_checkpoint=effect.audit_checkpoint,
            audit_log=self.audit,
            principal_registry=self.principal_registry,
            effect_keys=self.effect_keys,
            trusted_effect_key_ids=frozenset({self.effect_key_id}),
            decision_keys=self.engine.decision_keys,
            trusted_decision_key_ids=frozenset({self.engine.decision_key_id}),
            audit_keys=self.audit_keys,
            audit_head_keys=self.audit_head_keys,
            trusted_audit_key_ids=frozenset({self.audit_key_id}),
            trusted_audit_head_key_ids=frozenset({self.audit_head_key_id}),
            revocations=self.revocations,
            architecture_epoch=self.engine.architecture_epoch,
        )

    def verify_admission_receipt(self, admission: AdmissionReceipt) -> bool:
        """Recheck the admission wrapper plus cryptographic/current authority."""

        if type(admission) is not AdmissionReceipt:
            return False
        try:
            AdmissionReceipt.__post_init__(admission)
            request = admission.request.as_effect()
        except (AttributeError, SecurityError, TypeError, ValueError):
            return False
        return self.verify_receipt(admission.effect, request=request)

    def execute(
        self,
        request: EffectRequest,
        *,
        credentials: tuple[AuthorityCredential, ...],
        transaction: EffectTransaction,
        decided_at: str,
        completed_at: str,
    ) -> EnforcedEffect:
        transaction = _transaction(transaction)
        if (
            request.tenant_id != self.audit.tenant_id
            or request.architecture_epoch != self.audit.architecture_epoch
        ):
            raise SecurityError("effect and audit security contexts must match")
        if _time(completed_at) < _time(decided_at):
            raise SecurityError("effect completion cannot predate its decision")
        self.audit_keys.require_signing_context(
            self.audit_key_id,
            tenant_id=request.tenant_id,
            purpose="audit",
            signed_at=completed_at,
        )
        self.effect_keys.require_signing_context(
            self.effect_key_id,
            tenant_id=request.tenant_id,
            purpose="effect-receipt",
            signed_at=completed_at,
        )
        self.audit_head_keys.require_signing_context(
            self.audit_head_key_id,
            tenant_id=request.tenant_id,
            purpose="audit-head",
            signed_at=completed_at,
        )
        decision = self.engine.decide(
            request,
            credentials=credentials,
            decided_at=decided_at,
        )
        if not decision.decision.allowed:
            raise SecurityError(f"effect denied: {decision.decision.reason}")
        if set(request.input_artifact_ids) & self.revocations.artifacts(request.tenant_id):
            raise SecurityError("effect input contains a revoked artifact")
        prepared = True
        try:
            outputs = transaction.prepare()
            if (
                not isinstance(outputs, tuple)
                or not outputs
                or len(outputs) != len(set(outputs))
                or any(not isinstance(identity, str) or not identity for identity in outputs)
            ):
                raise SecurityError(
                    "effect prepare must declare unique, non-blank output identities"
                )
            with self.audit.effect_commit():
                try:
                    with self.revocations.guard() as revocation_revision:
                        if (
                            set(request.input_artifact_ids) & self.revocations.artifacts(request.tenant_id)
                            or set(outputs) & self.revocations.artifacts(request.tenant_id)
                        ):
                            raise SecurityError(
                                "effect input or output contains a revoked artifact"
                            )
                        decision = self.engine.decide(
                            request,
                            credentials=credentials,
                            decided_at=completed_at,
                        )
                        if not decision.decision.allowed:
                            raise SecurityError(
                                f"effect completion denied: {decision.decision.reason}"
                            )
                        transaction.commit()
                        subject = semantic_hash(
                            {
                                "request_digest": request.identity,
                                "decision_digest": decision.decision.identity,
                                "output_artifact_ids": outputs,
                                "revocation_revision": revocation_revision,
                                "completed_at": completed_at,
                            }
                        )
                        audit_entry = self.audit.append(
                            actor_id=request.actor_id,
                            event_kind="effect-completed",
                            subject_digest=subject,
                            decision_digest=decision.decision.identity,
                            occurred_at=completed_at,
                            signer=self.audit_keys,
                            key_id=self.audit_key_id,
                        )
                        audit_checkpoint, prior_checkpoint = self.audit.prepare_checkpoint(
                            created_at=completed_at,
                            signer=self.audit_head_keys,
                            key_id=self.audit_head_key_id,
                        )
                        values = {
                            "request_digest": request.identity,
                            "decision_digest": decision.decision.identity,
                            "actor_id": request.actor_id,
                            "tenant_id": request.tenant_id,
                            "action": request.action,
                            "resource": request.resource,
                            "authority_digest": request.authority_digest,
                            "credential_ids": tuple(item.id for item in credentials),
                            "policy_epoch": request.policy_epoch,
                            "architecture_epoch": request.architecture_epoch,
                            "principal_registry_digest": self.principal_registry.identity,
                            "revocation_store_digest": self.revocations.identity,
                            "revocation_revision": revocation_revision,
                            "input_artifact_ids": request.input_artifact_ids,
                            "output_artifact_ids": outputs,
                            "audit_entry_digest": audit_entry.entry.identity,
                            "audit_checkpoint_digest": audit_checkpoint.subject_digest,
                            "status": EffectStatus.COMPLETED,
                            "completed_at": completed_at,
                        }
                        unsigned_digest = semantic_hash(values)
                        signature = self.effect_keys.sign(
                            unsigned_digest,
                            key_id=self.effect_key_id,
                            tenant_id=request.tenant_id,
                            purpose="effect-receipt",
                            architecture_epoch=request.architecture_epoch,
                            signed_at=completed_at,
                        )
                        receipt = EffectReceipt(**values, signature=signature)
                        result = EnforcedEffect(
                            decision,
                            audit_entry,
                            audit_checkpoint,
                            receipt,
                        )
                        self.audit.advance_checkpoint(
                            audit_checkpoint,
                            expected=prior_checkpoint,
                        )
                except BaseException:
                    prepared = False
                    try:
                        transaction.rollback()
                    except BaseException as rollback_error:
                        raise SecurityError(
                            "effect failed and transaction rollback also failed"
                        ) from rollback_error
                    raise
            prepared = False
            return result
        except BaseException:
            if prepared:
                try:
                    transaction.rollback()
                except BaseException as rollback_error:
                    raise SecurityError(
                        "effect failed and transaction rollback also failed"
                    ) from rollback_error
            raise

    def admit(
        self,
        request: AdmissionRequest,
        *,
        credentials: tuple[AuthorityCredential, ...],
        transaction: EffectTransaction,
        decided_at: str,
        completed_at: str,
    ) -> AdmissionReceipt:
        effect = self.execute(
            request.as_effect(),
            credentials=credentials,
            transaction=transaction,
            decided_at=decided_at,
            completed_at=completed_at,
        )
        return AdmissionReceipt(request, effect)


__all__ = [
    "AdmissionReceipt",
    "AdmissionRequest",
    "AnchoredAuditLog",
    "AuditAnchorStore",
    "AuditCheckpoint",
    "AuthorityCredential",
    "EffectReceipt",
    "EffectStatus",
    "EffectTransaction",
    "EnforcedEffect",
    "InMemoryAuditAnchorStore",
    "InMemoryPrincipalRegistry",
    "PrincipalRegistry",
    "PolicyEnforcementPoint",
    "PolicyEngine",
    "SignedPolicyDecision",
    "issue_delegated_credential",
    "issue_root_credential",
]
