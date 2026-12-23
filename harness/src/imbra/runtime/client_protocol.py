"""Transport-neutral contracts shared by Imbra applications and gateways.

Clients express user intent and consume immutable events.  They never mutate
runtime, Knowledge, or authorization state directly.  The same values are used
by browser, desktop, and mobile clients and are safe to encode with
``imbra.language.canonical``.
"""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Any

from imbra.language import ArtifactRef, Authority, semantic_hash

CLIENT_PROTOCOL_VERSION = "1.0.0"


class ClientProtocolError(ValueError):
    """Raised when an application protocol value is invalid."""


class ApprovalState(StrEnum):
    APPROVED = "approved"
    DENIED = "denied"
    NARROWED = "narrowed"


class KnowledgeOperation(StrEnum):
    ADD = "add"
    AMEND = "amend"
    RETRACT = "retract"
    REVIEW = "review"


def _required(value: str, label: str) -> None:
    if not value or not value.strip():
        raise ClientProtocolError(f"{label} must be non-empty")


def _timestamp(value: str, label: str) -> datetime:
    _required(value, label)
    if not value.endswith("Z"):
        raise ClientProtocolError(f"{label} must be an RFC 3339 UTC timestamp ending in Z")
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise ClientProtocolError(f"{label} must be an RFC 3339 timestamp") from error


def _extensions(value: dict[str, Any]) -> None:
    if any(":" not in key for key in value):
        raise ClientProtocolError("extension keys must be namespaced")


def _payload(value: dict[str, Any], label: str) -> None:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise ClientProtocolError(f"{label} must be a dict with string keys")


@dataclass(frozen=True)
class ClientSession:
    """Negotiated, bounded client session returned by an authenticated gateway."""

    session_id: str
    principal_id: str
    created_at: str
    expires_at: str
    authority: Authority
    event_cursor: str | None = None
    extensions: dict[str, Any] = field(default_factory=dict)
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        _required(self.session_id, "session_id")
        _required(self.principal_id, "principal_id")
        created_at = _timestamp(self.created_at, "created_at")
        expires_at = _timestamp(self.expires_at, "expires_at")
        if expires_at <= created_at:
            raise ClientProtocolError("session expiration must follow creation")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")
        _extensions(self.extensions)


@dataclass(frozen=True)
class CommandEnvelope:
    """Idempotent user intent submitted to a gateway.

    ``expected_revision`` provides compare-and-swap behavior for mutations.
    Command handlers still validate the enclosed payload against its owning
    Language, Runtime, Knowledge, Ops, or Eval contract.
    """

    command_id: str
    client_request_id: str
    idempotency_key: str
    command_type: str
    target_id: str
    scope: str
    payload: dict[str, Any]
    authority: Authority
    issued_at: str
    deadline: str
    expected_revision: int | None = None
    extensions: dict[str, Any] = field(default_factory=dict)
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.command_id, "command_id"),
            (self.client_request_id, "client_request_id"),
            (self.idempotency_key, "idempotency_key"),
            (self.command_type, "command_type"),
            (self.target_id, "target_id"),
            (self.scope, "scope"),
        ):
            _required(value, label)
        issued_at = _timestamp(self.issued_at, "issued_at")
        deadline = _timestamp(self.deadline, "deadline")
        if deadline < issued_at:
            raise ClientProtocolError("command deadline cannot precede issue time")
        if self.expected_revision is not None and self.expected_revision < 0:
            raise ClientProtocolError("expected_revision must be non-negative")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")
        _payload(self.payload, "payload")
        _extensions(self.extensions)

    @property
    def semantic_id(self) -> str:
        values = dataclasses.asdict(self)
        values.pop("command_id")
        return semantic_hash(values)


@dataclass(frozen=True)
class EventEnvelope:
    """An immutable, cursor-addressable change visible to a client."""

    event_id: str
    stream_id: str
    sequence: int
    event_type: str
    subject_id: str
    subject_revision: int
    occurred_at: str
    payload: dict[str, Any]
    artifacts: tuple[ArtifactRef, ...] = ()
    causation_id: str | None = None
    correlation_id: str | None = None
    extensions: dict[str, Any] = field(default_factory=dict)
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.event_id, "event_id"),
            (self.stream_id, "stream_id"),
            (self.event_type, "event_type"),
            (self.subject_id, "subject_id"),
        ):
            _required(value, label)
        if self.sequence < 0 or self.subject_revision < 0:
            raise ClientProtocolError("event sequence and subject_revision must be non-negative")
        _timestamp(self.occurred_at, "occurred_at")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")
        _payload(self.payload, "payload")
        _extensions(self.extensions)

    @property
    def cursor(self) -> str:
        return f"{self.stream_id}:{self.sequence}"


@dataclass(frozen=True)
class EventPage:
    """A bounded replay page whose cursor advances across invisible events too."""

    events: tuple[EventEnvelope, ...]
    next_cursor: str
    has_more: bool
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        _required(self.next_cursor, "next_cursor")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")
        if any(left.sequence >= right.sequence for left, right in zip(self.events, self.events[1:])):
            raise ClientProtocolError("event pages must be strictly ordered")


@dataclass(frozen=True)
class ArtifactUpload:
    """A resumable, content-addressed artifact upload range."""

    upload_id: str
    artifact: ArtifactRef
    offset: int
    length: int
    total_length: int
    chunk_sha256: str
    idempotency_key: str
    expires_at: str
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        _required(self.upload_id, "upload_id")
        _required(self.idempotency_key, "idempotency_key")
        if self.offset < 0 or self.length < 1 or self.total_length < 1:
            raise ClientProtocolError("upload offsets and lengths are invalid")
        if self.offset + self.length > self.total_length:
            raise ClientProtocolError("upload range exceeds total_length")
        if self.artifact.size_bytes is not None and self.artifact.size_bytes != self.total_length:
            raise ClientProtocolError("upload total_length must match artifact size")
        if len(self.chunk_sha256) != 64 or any(character not in "0123456789abcdef" for character in self.chunk_sha256):
            raise ClientProtocolError("chunk_sha256 must be lowercase hexadecimal SHA-256")
        _timestamp(self.expires_at, "expires_at")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")


@dataclass(frozen=True)
class ApprovalRequest:
    """A bounded request for authority that the command does not yet possess."""

    approval_id: str
    command_id: str
    requested_authority: Authority
    action: str
    reason: str
    expires_at: str
    evidence: tuple[ArtifactRef, ...] = ()
    rollback: str | None = None
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.approval_id, "approval_id"),
            (self.command_id, "command_id"),
            (self.action, "action"),
            (self.reason, "reason"),
        ):
            _required(value, label)
        _timestamp(self.expires_at, "expires_at")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")


@dataclass(frozen=True)
class ApprovalDecision:
    """An immutable human or policy decision over one approval request."""

    decision_id: str
    approval_id: str
    principal_id: str
    state: ApprovalState
    decided_at: str
    effective_authority: Authority
    reason: str | None = None
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.decision_id, "decision_id"),
            (self.approval_id, "approval_id"),
            (self.principal_id, "principal_id"),
        ):
            _required(value, label)
        _timestamp(self.decided_at, "decided_at")
        if self.state == ApprovalState.DENIED and self.effective_authority != Authority():
            raise ClientProtocolError("denied approvals cannot grant authority")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")


@dataclass(frozen=True)
class KnowledgeMutation:
    """One offline-safe proposed Knowledge change."""

    mutation_id: str
    operation: KnowledgeOperation
    subject_id: str
    expected_revision: int | None
    payload: dict[str, Any]
    evidence: tuple[ArtifactRef, ...] = ()

    def __post_init__(self) -> None:
        _required(self.mutation_id, "mutation_id")
        _required(self.subject_id, "subject_id")
        if self.expected_revision is not None and self.expected_revision < 0:
            raise ClientProtocolError("expected_revision must be non-negative")
        _payload(self.payload, "payload")
        if self.operation in (KnowledgeOperation.ADD, KnowledgeOperation.AMEND) and not self.payload:
            raise ClientProtocolError("add and amend mutations require a payload")
        if self.operation == KnowledgeOperation.RETRACT and not self.evidence:
            raise ClientProtocolError("retractions require evidence")


@dataclass(frozen=True)
class KnowledgeSyncRequest:
    """A replayable batch of offline mutations based on a known snapshot."""

    sync_id: str
    client_request_id: str
    idempotency_key: str
    snapshot_id: str
    event_cursor: str | None
    mutations: tuple[KnowledgeMutation, ...]
    authority: Authority
    schema_version: str = CLIENT_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.sync_id, "sync_id"),
            (self.client_request_id, "client_request_id"),
            (self.idempotency_key, "idempotency_key"),
            (self.snapshot_id, "snapshot_id"),
        ):
            _required(value, label)
        if not self.mutations:
            raise ClientProtocolError("knowledge synchronization requires at least one mutation")
        mutation_ids = [mutation.mutation_id for mutation in self.mutations]
        if len(mutation_ids) != len(set(mutation_ids)):
            raise ClientProtocolError("knowledge mutation ids must be unique")
        if self.schema_version != CLIENT_PROTOCOL_VERSION:
            raise ClientProtocolError(f"unsupported client protocol version {self.schema_version}")
