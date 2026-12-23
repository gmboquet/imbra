"""Provider-neutral coordination protocol objects."""

from __future__ import annotations

import dataclasses
import math
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from imbra.language import ArtifactRef, Authority, ResourceBudget, semantic_hash

PROTOCOL_VERSION = "1.0.0"


class CoordinationError(ValueError):
    """Raised when a coordination contract is invalid."""


class WorkState(StrEnum):
    QUEUED = "queued"
    LEASED = "leased"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    BLOCKED = "blocked"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class AgentDescriptor:
    agent_id: str
    system: str
    protocol_versions: tuple[str, ...]
    capabilities: tuple[str, ...]
    max_concurrency: int = 1
    labels: dict[str, str] = field(default_factory=dict)
    authority: Authority = field(default_factory=Authority)

    def __post_init__(self) -> None:
        if not self.agent_id or not self.system:
            raise CoordinationError("agent_id and system are required")
        if not self.protocol_versions or not self.capabilities:
            raise CoordinationError("agent protocol versions and capabilities are required")
        if self.max_concurrency < 1:
            raise CoordinationError("max_concurrency must be positive")
        if len(self.capabilities) != len(set(self.capabilities)):
            raise CoordinationError("capabilities must be unique")


@dataclass(frozen=True)
class WorkItem:
    work_id: str
    problem_ref: str
    program_ref: str
    node_id: str
    payload: dict[str, Any]
    required_capabilities: tuple[str, ...]
    dependencies: tuple[str, ...] = ()
    priority: int = 0
    shard: str = "default"
    idempotency_key: str = ""
    max_attempts: int = 3
    budget: ResourceBudget = field(default_factory=ResourceBudget)
    authority: Authority = field(default_factory=Authority)
    schema_version: str = PROTOCOL_VERSION

    def __post_init__(self) -> None:
        if not all((self.work_id, self.problem_ref, self.program_ref, self.node_id)):
            raise CoordinationError("work identity fields are required")
        if not self.required_capabilities:
            raise CoordinationError("work requires at least one capability")
        if len(self.required_capabilities) != len(set(self.required_capabilities)):
            raise CoordinationError("required capabilities must be unique")
        if len(self.dependencies) != len(set(self.dependencies)):
            raise CoordinationError("work dependencies must be unique")
        if self.work_id in self.dependencies:
            raise CoordinationError("work cannot depend on itself")
        if not self.shard:
            raise CoordinationError("work shard is required")
        if self.max_attempts < 1:
            raise CoordinationError("max_attempts must be positive")
        if self.schema_version != PROTOCOL_VERSION:
            raise CoordinationError(f"unsupported work schema version {self.schema_version}")
        if not self.idempotency_key:
            object.__setattr__(self, "idempotency_key", self.semantic_id)

    @property
    def semantic_id(self) -> str:
        values = dataclasses.asdict(self)
        values.pop("work_id", None)
        values.pop("idempotency_key", None)
        return semantic_hash(values)


@dataclass(frozen=True)
class WorkCheckpoint:
    """One immutable artifact checkpoint admitted for a work attempt."""

    work_id: str
    attempt: int
    revision: int
    artifact: ArtifactRef
    checkpoint_id: str = ""

    def __post_init__(self) -> None:
        if not self.work_id:
            raise CoordinationError("checkpoint work_id is required")
        for value, label in (
            (self.attempt, "attempt"),
            (self.revision, "revision"),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise CoordinationError(f"checkpoint {label} must be a positive integer")
        if not isinstance(self.artifact, ArtifactRef):
            raise CoordinationError("checkpoint artifact must be an ArtifactRef")
        expected = semantic_hash(
            {
                "work_id": self.work_id,
                "attempt": self.attempt,
                "revision": self.revision,
                "artifact": self.artifact,
            }
        )
        if self.checkpoint_id and self.checkpoint_id != expected:
            raise CoordinationError("checkpoint_id does not match checkpoint content")
        if not self.checkpoint_id:
            object.__setattr__(self, "checkpoint_id", expected)


@dataclass(frozen=True)
class Lease:
    lease_id: str
    work_id: str
    agent_id: str
    attempt: int
    acquired_at: float
    expires_at: float
    work: WorkItem
    checkpoint: WorkCheckpoint | None = None

    def __post_init__(self) -> None:
        if not all((self.lease_id, self.work_id, self.agent_id)):
            raise CoordinationError("lease identity fields are required")
        if (
            isinstance(self.attempt, bool)
            or not isinstance(self.attempt, int)
            or self.attempt < 1
        ):
            raise CoordinationError("lease attempt must be a positive integer")
        if not isinstance(self.work, WorkItem) or self.work.work_id != self.work_id:
            raise CoordinationError("lease work does not match work_id")
        for value in (self.acquired_at, self.expires_at):
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
                raise CoordinationError("lease times must be finite")
        if self.expires_at <= self.acquired_at:
            raise CoordinationError("lease expiration must follow acquisition")
        if self.checkpoint is not None:
            if not isinstance(self.checkpoint, WorkCheckpoint):
                raise CoordinationError("lease checkpoint is invalid")
            if self.checkpoint.work_id != self.work_id:
                raise CoordinationError("lease checkpoint belongs to different work")
            if self.checkpoint.attempt >= self.attempt:
                raise CoordinationError(
                    "resumed checkpoint must precede the current lease attempt"
                )


@dataclass(frozen=True)
class WorkSnapshot:
    """Coordinator state reconstructed from immutable public events."""

    work_id: str
    semantic_id: str
    work: WorkItem
    state: WorkState
    attempts: int
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    checkpoint: WorkCheckpoint | None = None

    def __post_init__(self) -> None:
        if not self.work_id:
            raise CoordinationError("snapshot work_id is required")
        if (
            not isinstance(self.work, WorkItem)
            or self.work.work_id != self.work_id
            or self.work.semantic_id != self.semantic_id
        ):
            raise CoordinationError(
                "snapshot work and semantic identity do not match"
            )
        if not isinstance(self.state, WorkState):
            raise CoordinationError("snapshot state is invalid")
        if (
            isinstance(self.attempts, bool)
            or not isinstance(self.attempts, int)
            or self.attempts < 0
        ):
            raise CoordinationError("snapshot attempts must be non-negative")
        if self.result is not None and not isinstance(self.result, dict):
            raise CoordinationError("snapshot result must be a mapping or null")
        if self.error is not None and not isinstance(self.error, dict):
            raise CoordinationError("snapshot error must be a mapping or null")
        if self.checkpoint is not None and self.checkpoint.work_id != self.work_id:
            raise CoordinationError("snapshot checkpoint belongs to different work")
