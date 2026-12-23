"""A deterministic SQLite reference backend for Imbra coordination."""

from __future__ import annotations

import dataclasses
import json
import math
import sqlite3
import time
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any, Protocol

from imbra.language import ArtifactRef, Authority, Effect, ResourceBudget, semantic_hash
from imbra.runtime.protocol import (
    AgentDescriptor,
    CoordinationError,
    Lease,
    WorkCheckpoint,
    WorkItem,
    WorkSnapshot,
    WorkState,
)


class CoordinatorBackend(Protocol):
    """Protocol implemented by local and distributed coordinator backends."""

    def register_agent(self, agent: AgentDescriptor) -> None: ...

    def submit(self, work: WorkItem) -> str: ...

    def acquire(self, agent_id: str, *, lease_seconds: float = 60.0) -> Lease | None: ...

    def heartbeat(self, lease_id: str, agent_id: str, *, lease_seconds: float = 60.0) -> float: ...

    def checkpoint(
        self,
        lease_id: str,
        agent_id: str,
        artifact: ArtifactRef,
        *,
        revision: int,
    ) -> WorkCheckpoint: ...

    def complete(self, lease_id: str, agent_id: str, result: dict[str, Any]) -> None: ...

    def fail(self, lease_id: str, agent_id: str, error: dict[str, Any], *, retryable: bool) -> None: ...

    def cancel(self, work_id: str, reason: str) -> None: ...

    def replay(self, work_id: str) -> WorkSnapshot: ...


class SQLiteCoordinator:
    """Local reference implementation.

    SQLite is deliberately not the claimed 1000-agent production backend. This implementation fixes transactional
    semantics, idempotency, lease ownership, dependency readiness, replayable events, and failure behavior. A
    distributed backend must pass the same contract.
    """

    def __init__(self, path: str | Path, *, clock: Callable[[], float] = time.time) -> None:
        self.path = str(path)
        self._clock = clock
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA journal_mode = WAL")
        return connection

    def _now(self) -> float:
        value = self._clock()
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            raise CoordinationError("coordinator clock must return a finite number")
        return float(value)

    @staticmethod
    def _duration(value: float) -> float:
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
            or value <= 0
        ):
            raise CoordinationError("lease_seconds must be a finite positive number")
        return float(value)

    def _initialize(self) -> None:
        with closing(self._connect()) as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS agents (
                    agent_id TEXT PRIMARY KEY,
                    descriptor TEXT NOT NULL,
                    max_concurrency INTEGER NOT NULL,
                    registered_at REAL NOT NULL,
                    last_seen REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_capabilities (
                    agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
                    capability TEXT NOT NULL,
                    PRIMARY KEY (agent_id, capability)
                );
                CREATE TABLE IF NOT EXISTS work (
                    work_id TEXT PRIMARY KEY,
                    semantic_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL UNIQUE,
                    body TEXT NOT NULL,
                    state TEXT NOT NULL,
                    priority INTEGER NOT NULL,
                    shard TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    max_attempts INTEGER NOT NULL,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    result TEXT,
                    error TEXT
                );
                CREATE INDEX IF NOT EXISTS work_ready ON work(state, priority DESC, created_at, shard);
                CREATE TABLE IF NOT EXISTS work_dependencies (
                    work_id TEXT NOT NULL REFERENCES work(work_id) ON DELETE CASCADE,
                    dependency_id TEXT NOT NULL,
                    PRIMARY KEY (work_id, dependency_id)
                );
                CREATE TABLE IF NOT EXISTS work_capabilities (
                    work_id TEXT NOT NULL REFERENCES work(work_id) ON DELETE CASCADE,
                    capability TEXT NOT NULL,
                    PRIMARY KEY (work_id, capability)
                );
                CREATE TABLE IF NOT EXISTS leases (
                    lease_id TEXT PRIMARY KEY,
                    work_id TEXT NOT NULL UNIQUE REFERENCES work(work_id) ON DELETE CASCADE,
                    agent_id TEXT NOT NULL REFERENCES agents(agent_id),
                    attempt INTEGER NOT NULL,
                    acquired_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    checkpoint TEXT
                );
                CREATE INDEX IF NOT EXISTS leases_expiration ON leases(expires_at);
                CREATE TABLE IF NOT EXISTS checkpoints (
                    checkpoint_id TEXT PRIMARY KEY,
                    work_id TEXT NOT NULL REFERENCES work(work_id) ON DELETE CASCADE,
                    attempt INTEGER NOT NULL,
                    revision INTEGER NOT NULL,
                    artifact TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    UNIQUE(work_id, revision)
                );
                CREATE TABLE IF NOT EXISTS events (
                    sequence INTEGER PRIMARY KEY,
                    event_id TEXT NOT NULL UNIQUE,
                    work_id TEXT,
                    agent_id TEXT,
                    kind TEXT NOT NULL,
                    occurred_at REAL NOT NULL,
                    payload TEXT NOT NULL,
                    parent_event_sha256 TEXT,
                    event_sha256 TEXT NOT NULL UNIQUE
                );
                """
            )
            columns = {
                row["name"]
                for row in connection.execute("PRAGMA table_info(events)").fetchall()
            }
            if "parent_event_sha256" not in columns:
                connection.execute(
                    "ALTER TABLE events ADD COLUMN parent_event_sha256 TEXT"
                )
            if "event_sha256" not in columns:
                connection.execute("ALTER TABLE events ADD COLUMN event_sha256 TEXT")
            missing_digests = connection.execute(
                "SELECT 1 FROM events WHERE event_sha256 IS NULL LIMIT 1"
            ).fetchone()
            if missing_digests is not None:
                connection.execute(
                    "DROP TRIGGER IF EXISTS events_are_immutable_update"
                )
                connection.execute(
                    "DROP TRIGGER IF EXISTS events_are_immutable_delete"
                )
                parent: str | None = None
                rows = connection.execute(
                    "SELECT * FROM events ORDER BY sequence"
                ).fetchall()
                for row in rows:
                    body = {
                        "sequence": int(row["sequence"]),
                        "work_id": row["work_id"],
                        "agent_id": row["agent_id"],
                        "kind": row["kind"],
                        "occurred_at": float(row["occurred_at"]),
                        "payload": json.loads(row["payload"]),
                        "parent_event_sha256": parent,
                    }
                    digest = semantic_hash(body)
                    connection.execute(
                        """
                        UPDATE events
                        SET parent_event_sha256 = ?, event_sha256 = ?
                        WHERE sequence = ?
                        """,
                        (parent, digest, row["sequence"]),
                    )
                    parent = digest
            connection.executescript(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS events_digest
                ON events(event_sha256);
                CREATE TRIGGER IF NOT EXISTS events_are_immutable_update
                BEFORE UPDATE ON events
                BEGIN
                    SELECT RAISE(ABORT, 'coordination events are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS events_are_immutable_delete
                BEFORE DELETE ON events
                BEGIN
                    SELECT RAISE(ABORT, 'coordination events are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_identity_is_immutable
                BEFORE UPDATE OF semantic_id, idempotency_key, body, priority,
                    shard, max_attempts ON work
                BEGIN
                    SELECT RAISE(ABORT, 'coordination work identity is immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_is_immutable_delete
                BEFORE DELETE ON work
                BEGIN
                    SELECT RAISE(ABORT, 'coordination work is immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_dependencies_are_immutable_update
                BEFORE UPDATE ON work_dependencies
                BEGIN
                    SELECT RAISE(ABORT, 'coordination dependencies are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_dependencies_are_immutable_delete
                BEFORE DELETE ON work_dependencies
                BEGIN
                    SELECT RAISE(ABORT, 'coordination dependencies are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_dependencies_are_immutable_insert
                BEFORE INSERT ON work_dependencies
                WHEN EXISTS (
                    SELECT 1 FROM events
                    WHERE work_id = NEW.work_id AND kind = 'work_submitted'
                )
                BEGIN
                    SELECT RAISE(ABORT, 'coordination dependencies are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_capabilities_are_immutable_update
                BEFORE UPDATE ON work_capabilities
                BEGIN
                    SELECT RAISE(ABORT, 'coordination capabilities are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_capabilities_are_immutable_delete
                BEFORE DELETE ON work_capabilities
                BEGIN
                    SELECT RAISE(ABORT, 'coordination capabilities are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS work_capabilities_are_immutable_insert
                BEFORE INSERT ON work_capabilities
                WHEN EXISTS (
                    SELECT 1 FROM events
                    WHERE work_id = NEW.work_id AND kind = 'work_submitted'
                )
                BEGIN
                    SELECT RAISE(ABORT, 'coordination capabilities are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS checkpoints_are_immutable_update
                BEFORE UPDATE ON checkpoints
                BEGIN
                    SELECT RAISE(ABORT, 'coordination checkpoints are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS checkpoints_are_immutable_delete
                BEFORE DELETE ON checkpoints
                BEGIN
                    SELECT RAISE(ABORT, 'coordination checkpoints are immutable');
                END;
                """
            )

    @staticmethod
    def _authority(value: dict[str, Any]) -> Authority:
        return Authority(
            principals=tuple(value.get("principals", ())),
            readable_scopes=tuple(value.get("readable_scopes", ())),
            writable_scopes=tuple(value.get("writable_scopes", ())),
            allowed_effects=tuple(Effect(item) for item in value.get("allowed_effects", ("pure",))),
            approvals=tuple(value.get("approvals", ())),
        )

    @classmethod
    def _work_from_json(cls, value: str) -> WorkItem:
        body = json.loads(value)
        body["required_capabilities"] = tuple(body["required_capabilities"])
        body["dependencies"] = tuple(body["dependencies"])
        body["budget"] = ResourceBudget(**body["budget"])
        body["authority"] = cls._authority(body["authority"])
        return WorkItem(**body)

    @classmethod
    def _agent_from_json(cls, value: str) -> AgentDescriptor:
        body = json.loads(value)
        body["protocol_versions"] = tuple(body["protocol_versions"])
        body["capabilities"] = tuple(body["capabilities"])
        body["authority"] = cls._authority(body["authority"])
        return AgentDescriptor(**body)

    @staticmethod
    def _checkpoint_from_json(value: str) -> WorkCheckpoint:
        body = json.loads(value)
        body["artifact"] = ArtifactRef(**body["artifact"])
        return WorkCheckpoint(**body)

    @staticmethod
    def _json(value: Any) -> str:
        def default(item: Any) -> Any:
            if dataclasses.is_dataclass(item):
                return dataclasses.asdict(item)
            if hasattr(item, "value"):
                return item.value
            raise TypeError(type(item).__name__)

        return json.dumps(value, default=default, sort_keys=True, separators=(",", ":"))

    def _event(
        self,
        connection: sqlite3.Connection,
        kind: str,
        *,
        work_id: str | None = None,
        agent_id: str | None = None,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        verified_events = self._verified_events(connection)
        previous = verified_events[-1] if verified_events else None
        sequence = 1 if previous is None else int(previous["sequence"]) + 1
        parent_event_sha256 = (
            None if previous is None else str(previous["event_sha256"])
        )
        occurred_at = self._now()
        event_payload = {} if payload is None else payload
        body = {
            "sequence": sequence,
            "work_id": work_id,
            "agent_id": agent_id,
            "kind": kind,
            "occurred_at": occurred_at,
            "payload": event_payload,
            "parent_event_sha256": parent_event_sha256,
        }
        event_sha256 = semantic_hash(body)
        connection.execute(
            """
            INSERT INTO events(
                sequence, event_id, work_id, agent_id, kind, occurred_at,
                payload, parent_event_sha256, event_sha256
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sequence,
                event_sha256,
                work_id,
                agent_id,
                kind,
                occurred_at,
                self._json(event_payload),
                parent_event_sha256,
                event_sha256,
            ),
        )
        return {**body, "event_id": event_sha256, "event_sha256": event_sha256}

    def register_agent(self, agent: AgentDescriptor) -> None:
        now = self._now()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                """
                INSERT INTO agents(agent_id, descriptor, max_concurrency, registered_at, last_seen)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(agent_id) DO UPDATE SET
                    descriptor=excluded.descriptor,
                    max_concurrency=excluded.max_concurrency,
                    last_seen=excluded.last_seen
                """,
                (agent.agent_id, self._json(agent), agent.max_concurrency, now, now),
            )
            connection.execute("DELETE FROM agent_capabilities WHERE agent_id = ?", (agent.agent_id,))
            connection.executemany(
                "INSERT INTO agent_capabilities(agent_id, capability) VALUES (?, ?)",
                ((agent.agent_id, capability) for capability in agent.capabilities),
            )
            self._event(connection, "agent_registered", agent_id=agent.agent_id)
            connection.commit()

    def submit(self, work: WorkItem) -> str:
        now = self._now()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            verified_events = self._verified_events(connection)
            existing = connection.execute(
                "SELECT work_id, semantic_id FROM work WHERE idempotency_key = ?", (work.idempotency_key,)
            ).fetchone()
            if existing:
                snapshot = self._verified_snapshot_projection(
                    connection,
                    str(existing["work_id"]),
                    events=verified_events,
                )
                self._verify_lease_cardinality(
                    connection,
                    snapshot,
                    events=verified_events,
                )
                if existing["semantic_id"] != work.semantic_id:
                    raise CoordinationError("idempotency key is already bound to different work")
                connection.rollback()
                return str(existing["work_id"])
            existing_work_id = connection.execute(
                "SELECT semantic_id FROM work WHERE work_id = ?",
                (work.work_id,),
            ).fetchone()
            if existing_work_id is not None:
                snapshot = self._verified_snapshot_projection(
                    connection,
                    work.work_id,
                    events=verified_events,
                )
                self._verify_lease_cardinality(
                    connection,
                    snapshot,
                    events=verified_events,
                )
                if existing_work_id["semantic_id"] != work.semantic_id:
                    raise CoordinationError(
                        "work_id is already bound to different work"
                    )
                connection.rollback()
                return work.work_id
            connection.execute(
                """
                INSERT INTO work(
                    work_id, semantic_id, idempotency_key, body, state, priority, shard,
                    max_attempts, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    work.work_id,
                    work.semantic_id,
                    work.idempotency_key,
                    self._json(work),
                    WorkState.QUEUED.value,
                    work.priority,
                    work.shard,
                    work.max_attempts,
                    now,
                    now,
                ),
            )
            connection.executemany(
                "INSERT INTO work_dependencies(work_id, dependency_id) VALUES (?, ?)",
                ((work.work_id, dependency) for dependency in work.dependencies),
            )
            cycle = connection.execute(
                """
                WITH RECURSIVE reachable(work_id) AS (
                    SELECT dependency_id FROM work_dependencies WHERE work_id = ?
                    UNION
                    SELECT edge.dependency_id
                    FROM work_dependencies edge
                    JOIN reachable parent ON edge.work_id = parent.work_id
                )
                SELECT 1 FROM reachable WHERE work_id = ? LIMIT 1
                """,
                (work.work_id, work.work_id),
            ).fetchone()
            if cycle is not None:
                connection.rollback()
                raise CoordinationError("work dependency cycle detected")
            connection.executemany(
                "INSERT INTO work_capabilities(work_id, capability) VALUES (?, ?)",
                ((work.work_id, capability) for capability in work.required_capabilities),
            )
            self._event(
                connection,
                "work_submitted",
                work_id=work.work_id,
                payload={
                    "semantic_id": work.semantic_id,
                    "work": dataclasses.asdict(work),
                },
            )
            connection.commit()
        return work.work_id

    def _expire(self, connection: sqlite3.Connection, now: float) -> None:
        expired = connection.execute(
            """
            SELECT lease.lease_id, lease.work_id, lease.agent_id, work.attempts, work.max_attempts
            FROM leases lease
            JOIN work ON work.work_id = lease.work_id
            WHERE lease.expires_at <= ?
            ORDER BY lease.expires_at, lease.work_id, lease.lease_id
            """,
            (now,),
        ).fetchall()
        for lease in expired:
            state = WorkState.FAILED if lease["attempts"] >= lease["max_attempts"] else WorkState.QUEUED
            connection.execute(
                "UPDATE work SET state = ?, updated_at = ? WHERE work_id = ? AND state IN (?, ?)",
                (
                    state.value,
                    now,
                    lease["work_id"],
                    WorkState.LEASED.value,
                    WorkState.RUNNING.value,
                ),
            )
            connection.execute("DELETE FROM leases WHERE lease_id = ?", (lease["lease_id"],))
            self._event(
                connection,
                "lease_expired",
                work_id=lease["work_id"],
                agent_id=lease["agent_id"],
                payload={"lease_id": lease["lease_id"], "terminal_state": state.value},
            )

    def acquire(self, agent_id: str, *, lease_seconds: float = 60.0) -> Lease | None:
        lease_seconds = self._duration(lease_seconds)
        now = self._now()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._verified_all_projections(connection)
            self._expire(connection, now)
            agent = connection.execute(
                "SELECT descriptor, max_concurrency FROM agents WHERE agent_id = ?", (agent_id,)
            ).fetchone()
            if agent is None:
                raise CoordinationError(f"unknown agent {agent_id}")
            verified_events, _ = self._verified_all_projections(connection)
            active = connection.execute(
                "SELECT COUNT(*) FROM leases WHERE agent_id = ? AND expires_at > ?", (agent_id, now)
            ).fetchone()[0]
            if active >= agent["max_concurrency"]:
                connection.commit()
                return None
            rows = connection.execute(
                """
                SELECT w.*
                FROM work w
                WHERE w.state = ?
                  AND w.attempts < w.max_attempts
                  AND NOT EXISTS (
                    SELECT 1 FROM work_dependencies d
                    LEFT JOIN work parent ON parent.work_id = d.dependency_id
                    WHERE d.work_id = w.work_id
                      AND (parent.work_id IS NULL OR parent.state != ?)
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM work_capabilities required
                    LEFT JOIN agent_capabilities offered
                      ON offered.agent_id = ? AND offered.capability = required.capability
                    WHERE required.work_id = w.work_id AND offered.capability IS NULL
                )
                ORDER BY w.priority DESC, w.created_at, w.work_id
                """,
                (WorkState.QUEUED.value, WorkState.COMPLETED.value, agent_id),
            ).fetchall()
            agent_descriptor = self._agent_from_json(agent["descriptor"])
            selected: tuple[sqlite3.Row, WorkSnapshot] | None = None
            for candidate in rows:
                candidate_snapshot = self._verified_snapshot_projection(
                    connection,
                    str(candidate["work_id"]),
                    events=verified_events,
                )
                if candidate_snapshot.state is not WorkState.QUEUED:
                    raise CoordinationError(
                        "eligible work differs from immutable event state"
                    )
                for dependency_id in candidate_snapshot.work.dependencies:
                    dependency = self._verified_snapshot_projection(
                        connection,
                        dependency_id,
                        events=verified_events,
                    )
                    if dependency.state is not WorkState.COMPLETED:
                        raise CoordinationError(
                            "dependency readiness differs from immutable event state"
                        )
                if candidate_snapshot.work.authority.is_subset_of(
                    agent_descriptor.authority
                ):
                    selected = (candidate, candidate_snapshot)
                    break
            if selected is None:
                connection.commit()
                return None
            row, verified_snapshot = selected
            attempt = int(row["attempts"]) + 1
            lease_id = semantic_hash(
                {
                    "work_id": row["work_id"],
                    "agent_id": agent_id,
                    "attempt": attempt,
                    "acquired_at": now,
                }
            )
            expires_at = now + lease_seconds
            connection.execute(
                "UPDATE work SET state = ?, attempts = ?, updated_at = ? WHERE work_id = ?",
                (WorkState.LEASED.value, attempt, now, row["work_id"]),
            )
            connection.execute(
                "INSERT INTO leases VALUES (?, ?, ?, ?, ?, ?, NULL)",
                (lease_id, row["work_id"], agent_id, attempt, now, expires_at),
            )
            connection.execute("UPDATE agents SET last_seen = ? WHERE agent_id = ?", (now, agent_id))
            self._event(
                connection,
                "work_leased",
                work_id=row["work_id"],
                agent_id=agent_id,
                payload={
                    "lease_id": lease_id,
                    "attempt": attempt,
                    "acquired_at": now,
                    "expires_at": expires_at,
                },
            )
            connection.commit()
            return Lease(
                lease_id=lease_id,
                work_id=row["work_id"],
                agent_id=agent_id,
                attempt=attempt,
                acquired_at=now,
                expires_at=expires_at,
                work=verified_snapshot.work,
                checkpoint=verified_snapshot.checkpoint,
            )

    def _verified_lease_projection(
        self,
        connection: sqlite3.Connection,
        lease: sqlite3.Row,
        *,
        events: list[dict[str, Any]] | None = None,
        snapshot: WorkSnapshot | None = None,
    ) -> None:
        verified_events = (
            self._verified_events(connection) if events is None else events
        )
        work_snapshot = (
            self._verified_snapshot_projection(
                connection,
                str(lease["work_id"]),
                events=verified_events,
            )
            if snapshot is None
            else snapshot
        )
        if work_snapshot.state not in {WorkState.LEASED, WorkState.RUNNING}:
            raise CoordinationError(
                "active lease differs from immutable work event state"
            )
        if work_snapshot.attempts != int(lease["attempt"]):
            raise CoordinationError(
                "active lease attempt differs from immutable work event state"
            )
        admissions = [
            event
            for event in verified_events
            if event["kind"] == "work_leased"
            and event["work_id"] == lease["work_id"]
            and event["payload"].get("lease_id") == lease["lease_id"]
        ]
        if len(admissions) != 1:
            raise CoordinationError(
                "active lease must have one immutable admission event"
            )
        admission = admissions[0]
        payload = admission["payload"]
        expected_expiry = payload.get("expires_at")
        if (
            admission["agent_id"] != lease["agent_id"]
            or payload.get("attempt") != int(lease["attempt"])
            or payload.get("acquired_at") != float(lease["acquired_at"])
        ):
            raise CoordinationError(
                "active lease differs from immutable admission event"
            )
        for event in verified_events:
            heartbeat = event["payload"]
            if (
                event["kind"] == "lease_heartbeat"
                and event["work_id"] == lease["work_id"]
                and heartbeat.get("lease_id") == lease["lease_id"]
            ):
                if (
                    event["agent_id"] != lease["agent_id"]
                    or heartbeat.get("attempt") != int(lease["attempt"])
                ):
                    raise CoordinationError(
                        "lease heartbeat differs from immutable lease identity"
                    )
                expected_expiry = heartbeat.get("expires_at")
        if expected_expiry != float(lease["expires_at"]):
            raise CoordinationError(
                "active lease expiry differs from immutable event state"
            )

    def _verify_lease_cardinality(
        self,
        connection: sqlite3.Connection,
        snapshot: WorkSnapshot,
        *,
        events: list[dict[str, Any]],
    ) -> None:
        leases = connection.execute(
            "SELECT * FROM leases WHERE work_id = ? ORDER BY lease_id",
            (snapshot.work_id,),
        ).fetchall()
        active = snapshot.state in {WorkState.LEASED, WorkState.RUNNING}
        if (active and len(leases) != 1) or (not active and leases):
            raise CoordinationError(
                "lease table differs from immutable work event state"
            )
        if active:
            self._verified_lease_projection(
                connection,
                leases[0],
                events=events,
                snapshot=snapshot,
            )

    def _verified_all_projections(
        self,
        connection: sqlite3.Connection,
    ) -> tuple[list[dict[str, Any]], dict[str, WorkSnapshot]]:
        events = self._verified_events(connection)
        snapshots = {
            str(row["work_id"]): self._verified_snapshot_projection(
                connection,
                str(row["work_id"]),
                events=events,
            )
            for row in connection.execute(
                "SELECT work_id FROM work ORDER BY work_id"
            ).fetchall()
        }
        for snapshot in snapshots.values():
            self._verify_lease_cardinality(
                connection,
                snapshot,
                events=events,
            )
        return events, snapshots

    def _owned_lease(
        self,
        connection: sqlite3.Connection,
        lease_id: str,
        agent_id: str,
    ) -> sqlite3.Row:
        lease = connection.execute(
            "SELECT * FROM leases WHERE lease_id = ? AND agent_id = ?", (lease_id, agent_id)
        ).fetchone()
        if lease is None:
            raise CoordinationError("lease is absent or owned by another agent")
        if lease["expires_at"] <= self._now():
            raise CoordinationError("lease has expired")
        self._verified_lease_projection(connection, lease)
        return lease

    def heartbeat(self, lease_id: str, agent_id: str, *, lease_seconds: float = 60.0) -> float:
        lease_seconds = self._duration(lease_seconds)
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            lease = self._owned_lease(connection, lease_id, agent_id)
            now = self._now()
            expires_at = now + lease_seconds
            connection.execute("UPDATE leases SET expires_at = ? WHERE lease_id = ?", (expires_at, lease_id))
            connection.execute(
                "UPDATE work SET state = ?, updated_at = ? WHERE work_id = ?",
                (WorkState.RUNNING.value, now, lease["work_id"]),
            )
            connection.execute("UPDATE agents SET last_seen = ? WHERE agent_id = ?", (now, agent_id))
            self._event(
                connection,
                "lease_heartbeat",
                work_id=lease["work_id"],
                agent_id=agent_id,
                payload={
                    "lease_id": lease_id,
                    "attempt": int(lease["attempt"]),
                    "expires_at": expires_at,
                },
            )
            connection.commit()
            return expires_at

    def checkpoint(
        self,
        lease_id: str,
        agent_id: str,
        artifact: ArtifactRef,
        *,
        revision: int,
    ) -> WorkCheckpoint:
        """Admit an immutable, artifact-addressed checkpoint for an active lease."""

        if not isinstance(artifact, ArtifactRef):
            raise CoordinationError("checkpoint artifact must be an ArtifactRef")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            raise CoordinationError("checkpoint revision must be a positive integer")
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            lease = self._owned_lease(connection, lease_id, agent_id)
            candidate = WorkCheckpoint(
                work_id=str(lease["work_id"]),
                attempt=int(lease["attempt"]),
                revision=revision,
                artifact=artifact,
            )
            same_revision = connection.execute(
                "SELECT artifact FROM checkpoints WHERE work_id = ? AND revision = ?",
                (lease["work_id"], revision),
            ).fetchone()
            if same_revision is not None:
                existing = self._checkpoint_from_json(same_revision["artifact"])
                if existing != candidate:
                    raise CoordinationError(
                        "checkpoint revision is already bound to different content"
                    )
                connection.rollback()
                return existing
            latest = connection.execute(
                "SELECT MAX(revision) FROM checkpoints WHERE work_id = ?",
                (lease["work_id"],),
            ).fetchone()[0]
            if latest is not None and revision <= int(latest):
                raise CoordinationError("checkpoint revision is stale")
            now = self._now()
            body = self._json(candidate)
            connection.execute(
                """
                INSERT INTO checkpoints(
                    checkpoint_id, work_id, attempt, revision, artifact, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    candidate.checkpoint_id,
                    candidate.work_id,
                    candidate.attempt,
                    candidate.revision,
                    body,
                    now,
                ),
            )
            connection.execute(
                "UPDATE leases SET checkpoint = ? WHERE lease_id = ?",
                (body, lease_id),
            )
            self._event(
                connection,
                "checkpoint_saved",
                work_id=candidate.work_id,
                agent_id=agent_id,
                payload={
                    "checkpoint_id": candidate.checkpoint_id,
                    "checkpoint": dataclasses.asdict(candidate),
                    "checkpoint_body_digest": semantic_hash(json.loads(body)),
                },
            )
            connection.commit()
            return candidate

    def complete(self, lease_id: str, agent_id: str, result: dict[str, Any]) -> None:
        if not isinstance(result, dict):
            raise CoordinationError("completion result must be a mapping")
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            lease = self._owned_lease(connection, lease_id, agent_id)
            now = self._now()
            connection.execute(
                "UPDATE work SET state = ?, result = ?, error = NULL, updated_at = ? WHERE work_id = ?",
                (WorkState.COMPLETED.value, self._json(result), now, lease["work_id"]),
            )
            connection.execute("DELETE FROM leases WHERE lease_id = ?", (lease_id,))
            self._event(connection, "work_completed", work_id=lease["work_id"], agent_id=agent_id, payload=result)
            connection.commit()

    def fail(self, lease_id: str, agent_id: str, error: dict[str, Any], *, retryable: bool) -> None:
        if not isinstance(error, dict):
            raise CoordinationError("failure error must be a mapping")
        if not isinstance(retryable, bool):
            raise CoordinationError("failure retryable flag must be boolean")
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            lease = self._owned_lease(connection, lease_id, agent_id)
            work = connection.execute(
                "SELECT attempts, max_attempts FROM work WHERE work_id = ?", (lease["work_id"],)
            ).fetchone()
            state = (
                WorkState.QUEUED
                if retryable and work["attempts"] < work["max_attempts"]
                else WorkState.FAILED
            )
            connection.execute(
                "UPDATE work SET state = ?, error = ?, updated_at = ? WHERE work_id = ?",
                (state.value, self._json(error), self._now(), lease["work_id"]),
            )
            connection.execute("DELETE FROM leases WHERE lease_id = ?", (lease_id,))
            self._event(
                connection,
                "work_failed",
                work_id=lease["work_id"],
                agent_id=agent_id,
                payload={"retryable": retryable, "terminal_state": state.value, "error": error},
            )
            connection.commit()

    def cancel(self, work_id: str, reason: str) -> None:
        if not isinstance(reason, str) or not reason.strip():
            raise CoordinationError("cancellation reason is required")
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            _, snapshots = self._verified_all_projections(connection)
            row = connection.execute(
                "SELECT state, error FROM work WHERE work_id = ?", (work_id,)
            ).fetchone()
            if row is None:
                raise CoordinationError(f"unknown work {work_id}")
            if WorkState(row["state"]) is not snapshots[work_id].state:
                raise CoordinationError(
                    "cancellation state differs from immutable event state"
                )
            if row["state"] == WorkState.COMPLETED.value:
                raise CoordinationError("completed work cannot be cancelled")
            if row["state"] == WorkState.FAILED.value:
                raise CoordinationError("failed work cannot be cancelled")
            if row["state"] == WorkState.CANCELLED.value:
                existing_error = json.loads(row["error"]) if row["error"] else {}
                if existing_error.get("reason") != reason:
                    raise CoordinationError(
                        "cancelled work is already bound to a different reason"
                    )
                connection.rollback()
                return
            descendants = connection.execute(
                """
                WITH RECURSIVE cancellation_tree(work_id, depth) AS (
                    SELECT ?, 0
                    UNION
                    SELECT edge.work_id, parent.depth + 1
                    FROM work_dependencies edge
                    JOIN cancellation_tree parent
                      ON edge.dependency_id = parent.work_id
                )
                SELECT work.work_id, work.state, cancellation_tree.depth
                FROM cancellation_tree
                JOIN work ON work.work_id = cancellation_tree.work_id
                ORDER BY cancellation_tree.depth, work.work_id
                """,
                (work_id,),
            ).fetchall()
            now = self._now()
            for item in descendants:
                if item["state"] in {
                    WorkState.COMPLETED.value,
                    WorkState.FAILED.value,
                    WorkState.CANCELLED.value,
                }:
                    continue
                error = {"reason": reason, "root_work_id": work_id}
                connection.execute(
                    "UPDATE work SET state = ?, error = ?, updated_at = ? WHERE work_id = ?",
                    (
                        WorkState.CANCELLED.value,
                        self._json(error),
                        now,
                        item["work_id"],
                    ),
                )
                connection.execute(
                    "DELETE FROM leases WHERE work_id = ?", (item["work_id"],)
                )
                self._event(
                    connection,
                    "work_cancelled",
                    work_id=item["work_id"],
                    payload=error,
                )
            connection.commit()

    def state(self, work_id: str) -> WorkState:
        return self.replay(work_id).state

    def events(self, *, after_sequence: int = 0) -> list[dict[str, Any]]:
        if (
            isinstance(after_sequence, bool)
            or not isinstance(after_sequence, int)
            or after_sequence < 0
        ):
            raise CoordinationError("after_sequence must be a non-negative integer")
        with closing(self._connect()) as connection:
            events = self._verified_events(connection)
            return [
                event for event in events if event["sequence"] > after_sequence
            ]

    def _verified_events(
        self, connection: sqlite3.Connection
    ) -> list[dict[str, Any]]:
        rows = connection.execute("SELECT * FROM events ORDER BY sequence").fetchall()
        verified: list[dict[str, Any]] = []
        parent: str | None = None
        for expected_sequence, row in enumerate(rows, start=1):
            event = {**dict(row), "payload": json.loads(row["payload"])}
            if event["sequence"] != expected_sequence:
                raise CoordinationError("coordination event sequence is not contiguous")
            if event["parent_event_sha256"] != parent:
                raise CoordinationError("coordination event parent hash is invalid")
            body = {
                "sequence": event["sequence"],
                "work_id": event["work_id"],
                "agent_id": event["agent_id"],
                "kind": event["kind"],
                "occurred_at": event["occurred_at"],
                "payload": event["payload"],
                "parent_event_sha256": event["parent_event_sha256"],
            }
            expected_hash = semantic_hash(body)
            if event["event_sha256"] != expected_hash:
                raise CoordinationError("coordination event hash is invalid")
            verified.append(event)
            parent = expected_hash
        return verified

    def _verified_work_projection(
        self,
        connection: sqlite3.Connection,
        work_id: str,
        *,
        events: list[dict[str, Any]] | None = None,
    ) -> WorkItem:
        verified_events = (
            self._verified_events(connection) if events is None else events
        )
        submissions = [
            event
            for event in verified_events
            if event["work_id"] == work_id and event["kind"] == "work_submitted"
        ]
        if len(submissions) != 1:
            raise CoordinationError(
                "work must have exactly one immutable submission event"
            )
        payload = submissions[0]["payload"]
        if not isinstance(payload.get("work"), dict):
            raise CoordinationError("submission event lacks canonical work body")
        event_work = self._work_from_json(self._json(payload["work"]))
        row = connection.execute(
            "SELECT * FROM work WHERE work_id = ?",
            (work_id,),
        ).fetchone()
        if row is None:
            raise CoordinationError(f"unknown work {work_id}")
        stored_work = self._work_from_json(str(row["body"]))
        dependencies = tuple(
            item["dependency_id"]
            for item in connection.execute(
                """
                SELECT dependency_id FROM work_dependencies
                WHERE work_id = ? ORDER BY dependency_id
                """,
                (work_id,),
            ).fetchall()
        )
        capabilities = tuple(
            item["capability"]
            for item in connection.execute(
                """
                SELECT capability FROM work_capabilities
                WHERE work_id = ? ORDER BY capability
                """,
                (work_id,),
            ).fetchall()
        )
        if (
            event_work != stored_work
            or event_work.work_id != work_id
            or payload.get("semantic_id") != event_work.semantic_id
            or row["semantic_id"] != event_work.semantic_id
            or row["idempotency_key"] != event_work.idempotency_key
            or int(row["priority"]) != event_work.priority
            or row["shard"] != event_work.shard
            or int(row["max_attempts"]) != event_work.max_attempts
            or set(dependencies) != set(event_work.dependencies)
            or set(capabilities) != set(event_work.required_capabilities)
        ):
            raise CoordinationError(
                "stored work projection differs from immutable submission event"
            )
        return event_work

    def _verified_checkpoint_projection(
        self,
        connection: sqlite3.Connection,
        work_id: str,
        *,
        events: list[dict[str, Any]] | None = None,
    ) -> WorkCheckpoint | None:
        verified_events = (
            self._verified_events(connection) if events is None else events
        )
        checkpoint_events = [
            event
            for event in verified_events
            if event["work_id"] == work_id and event["kind"] == "checkpoint_saved"
        ]
        rows = connection.execute(
            """
            SELECT checkpoint_id, work_id, attempt, revision, artifact
            FROM checkpoints WHERE work_id = ? ORDER BY revision
            """,
            (work_id,),
        ).fetchall()
        if len(rows) != len(checkpoint_events):
            raise CoordinationError(
                "checkpoint table differs from immutable checkpoint events"
            )
        checkpoints: list[WorkCheckpoint] = []
        for row, event in zip(rows, checkpoint_events, strict=True):
            checkpoint = self._checkpoint_from_json(str(row["artifact"]))
            payload = event["payload"]
            if not isinstance(payload.get("checkpoint"), dict):
                raise CoordinationError(
                    "checkpoint event lacks canonical checkpoint body"
                )
            event_checkpoint = self._checkpoint_from_json(
                self._json(payload["checkpoint"])
            )
            body_digest = semantic_hash(json.loads(str(row["artifact"])))
            if (
                checkpoint != event_checkpoint
                or row["checkpoint_id"] != checkpoint.checkpoint_id
                or row["work_id"] != checkpoint.work_id
                or int(row["attempt"]) != checkpoint.attempt
                or int(row["revision"]) != checkpoint.revision
                or payload.get("checkpoint_id") != checkpoint.checkpoint_id
                or payload.get("checkpoint_body_digest") != body_digest
            ):
                raise CoordinationError(
                    "stored checkpoint differs from immutable checkpoint event"
                )
            checkpoints.append(checkpoint)
        return checkpoints[-1] if checkpoints else None

    def _verified_snapshot_projection(
        self,
        connection: sqlite3.Connection,
        work_id: str,
        *,
        events: list[dict[str, Any]] | None = None,
    ) -> WorkSnapshot:
        """Reduce immutable events and compare them with the mutable state projection."""

        row = connection.execute(
            "SELECT state, attempts, result, error FROM work WHERE work_id = ?",
            (work_id,),
        ).fetchone()
        if row is None:
            raise CoordinationError(f"unknown work {work_id}")
        verified_events = (
            self._verified_events(connection) if events is None else events
        )
        immutable_work = self._verified_work_projection(
            connection,
            work_id,
            events=verified_events,
        )
        verified_checkpoint = self._verified_checkpoint_projection(
            connection,
            work_id,
            events=verified_events,
        )
        state: WorkState | None = None
        attempts = 0
        result: dict[str, Any] | None = None
        error: dict[str, Any] | None = None
        checkpoint: WorkCheckpoint | None = None
        for event in verified_events:
            if event["work_id"] != work_id:
                continue
            kind = event["kind"]
            payload = event["payload"]
            if kind == "work_submitted":
                state = WorkState.QUEUED
            elif kind == "work_leased":
                state = WorkState.LEASED
                attempts = int(payload["attempt"])
            elif kind == "lease_heartbeat":
                state = WorkState.RUNNING
            elif kind == "checkpoint_saved":
                checkpoint = self._checkpoint_from_json(
                    self._json(payload["checkpoint"])
                )
            elif kind == "lease_expired":
                state = WorkState(payload["terminal_state"])
            elif kind == "work_failed":
                state = WorkState(payload["terminal_state"])
                error = payload["error"]
            elif kind == "work_completed":
                state = WorkState.COMPLETED
                result = payload
                error = None
            elif kind == "work_cancelled":
                state = WorkState.CANCELLED
                error = payload
        if state is None:
            raise CoordinationError("work has no immutable submission event")
        snapshot = WorkSnapshot(
            work_id=work_id,
            semantic_id=immutable_work.semantic_id,
            work=immutable_work,
            state=state,
            attempts=attempts,
            result=result,
            error=error,
            checkpoint=checkpoint,
        )
        admitted = WorkSnapshot(
            work_id=work_id,
            semantic_id=immutable_work.semantic_id,
            work=immutable_work,
            state=WorkState(row["state"]),
            attempts=int(row["attempts"]),
            result=None if row["result"] is None else json.loads(row["result"]),
            error=None if row["error"] is None else json.loads(row["error"]),
            checkpoint=verified_checkpoint,
        )
        if snapshot != admitted:
            raise CoordinationError(
                "replayed work state differs from admitted coordinator state"
            )
        return snapshot

    def replay(self, work_id: str) -> WorkSnapshot:
        """Reconstruct and verify admitted work state from the immutable event stream."""

        with closing(self._connect()) as connection:
            verified_events = self._verified_events(connection)
            snapshot = self._verified_snapshot_projection(
                connection,
                work_id,
                events=verified_events,
            )
            self._verify_lease_cardinality(
                connection,
                snapshot,
                events=verified_events,
            )
            return snapshot
