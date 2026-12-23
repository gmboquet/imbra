from __future__ import annotations

import sqlite3
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from imbra.language import ArtifactRef, Authority, Effect
from imbra.ops import ArtifactStore
from imbra.runtime import (
    AgentDescriptor,
    CoordinationError,
    SQLiteCoordinator,
    WorkCheckpoint,
    WorkItem,
    WorkState,
)


class CoordinationTest(unittest.TestCase):
    @staticmethod
    def _worker() -> AgentDescriptor:
        return AgentDescriptor(
            agent_id="worker",
            system="local-test",
            protocol_versions=("1.0.0",),
            capabilities=("task",),
        )

    @staticmethod
    def _work(work_id: str = "work", **changes: object) -> WorkItem:
        values = {
            "work_id": work_id,
            "problem_ref": "problem:1",
            "program_ref": "program:1",
            "node_id": "node:1",
            "payload": {"query": "answer"},
            "required_capabilities": ("task",),
            "idempotency_key": f"request:{work_id}",
        }
        values.update(changes)
        return WorkItem(**values)

    @staticmethod
    def _artifact(content_sha256: str = "a" * 64) -> ArtifactRef:
        return ArtifactRef(
            artifact_id="checkpoint",
            schema_id="test.checkpoint",
            schema_version="1.0.0",
            content_sha256=content_sha256,
        )

    def test_capability_matching_dependency_and_idempotency(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db")
            coordinator.register_agent(
                AgentDescriptor(
                    agent_id="math-agent",
                    system="local-test",
                    protocol_versions=("1.0.0",),
                    capabilities=("math.solve",),
                )
            )
            parent = WorkItem(
                work_id="parent",
                problem_ref="problem:1",
                program_ref="program:1",
                node_id="node:1",
                payload={"query": "1+1"},
                required_capabilities=("math.solve",),
            )
            child = WorkItem(
                work_id="child",
                problem_ref="problem:1",
                program_ref="program:1",
                node_id="node:2",
                payload={"verify": "parent"},
                required_capabilities=("math.solve",),
                dependencies=("parent",),
            )
            self.assertEqual(coordinator.submit(parent), "parent")
            self.assertEqual(coordinator.submit(parent), "parent")
            coordinator.submit(child)

            first = coordinator.acquire("math-agent")
            self.assertIsNotNone(first)
            assert first is not None
            self.assertEqual(first.work_id, "parent")
            coordinator.complete(first.lease_id, "math-agent", {"value": 2})

            second = coordinator.acquire("math-agent")
            self.assertIsNotNone(second)
            assert second is not None
            self.assertEqual(second.work_id, "child")
            coordinator.fail(second.lease_id, "math-agent", {"reason": "transient"}, retryable=True)
            self.assertEqual(coordinator.state("child"), WorkState.QUEUED)

    def test_rejects_dependency_cycle_and_authority_escalation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db")
            coordinator.register_agent(
                AgentDescriptor(
                    agent_id="read-only",
                    system="local-test",
                    protocol_versions=("1.0.0",),
                    capabilities=("code.change",),
                    authority=Authority(allowed_effects=(Effect.PURE, Effect.READ)),
                )
            )
            first = WorkItem(
                work_id="first",
                problem_ref="problem:1",
                program_ref="program:1",
                node_id="node:1",
                payload={},
                required_capabilities=("code.change",),
                dependencies=("second",),
            )
            coordinator.submit(first)
            with self.assertRaisesRegex(CoordinationError, "cycle"):
                coordinator.submit(
                    WorkItem(
                        work_id="second",
                        problem_ref="problem:1",
                        program_ref="program:1",
                        node_id="node:2",
                        payload={},
                        required_capabilities=("code.change",),
                        dependencies=("first",),
                    )
                )

            write = WorkItem(
                work_id="write",
                problem_ref="problem:2",
                program_ref="program:2",
                node_id="node:1",
                payload={},
                required_capabilities=("code.change",),
                authority=Authority(allowed_effects=(Effect.PURE, Effect.READ, Effect.WRITE)),
            )
            coordinator.submit(write)
            self.assertIsNone(coordinator.acquire("read-only"))

    def test_expired_final_attempt_becomes_failed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db", clock=lambda: now[0])
            coordinator.register_agent(
                AgentDescriptor(
                    agent_id="worker",
                    system="local-test",
                    protocol_versions=("1.0.0",),
                    capabilities=("task",),
                )
            )
            coordinator.submit(
                WorkItem(
                    work_id="once",
                    problem_ref="problem:1",
                    program_ref="program:1",
                    node_id="node:1",
                    payload={},
                    required_capabilities=("task",),
                    max_attempts=1,
                )
            )
            self.assertIsNotNone(coordinator.acquire("worker", lease_seconds=1.0))
            now[0] += 2.0
            self.assertIsNone(coordinator.acquire("worker"))
            self.assertEqual(coordinator.state("once"), WorkState.FAILED)

    def test_expiry_resume_and_replay_preserve_immutable_identity(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            coordinator = SQLiteCoordinator(
                Path(directory) / "coordination.db",
                clock=lambda: now[0],
            )
            coordinator.register_agent(self._worker())
            work = self._work()
            coordinator.submit(work)
            first = coordinator.acquire("worker", lease_seconds=1.0)
            assert first is not None
            checkpoint = coordinator.checkpoint(
                first.lease_id,
                "worker",
                revision=1,
                artifact=self._artifact(),
            )

            now[0] += 2.0
            resumed = coordinator.acquire("worker")
            assert resumed is not None
            self.assertEqual(resumed.attempt, 2)
            self.assertEqual(resumed.work, work)
            self.assertEqual(resumed.checkpoint, checkpoint)
            coordinator.complete(resumed.lease_id, "worker", {"answer": 42})

            snapshot = coordinator.replay(work.work_id)
            self.assertEqual(snapshot.work, work)
            self.assertEqual(snapshot.semantic_id, work.semantic_id)
            self.assertEqual(snapshot.state, WorkState.COMPLETED)
            self.assertEqual(snapshot.attempts, 2)
            self.assertEqual(snapshot.checkpoint, checkpoint)
            self.assertEqual(snapshot.result, {"answer": 42})

    def test_checkpoint_bytes_restore_by_content_identity_after_expiry(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            root = Path(directory)
            coordinator = SQLiteCoordinator(
                root / "coordination.db",
                clock=lambda: now[0],
            )
            store = ArtifactStore(root / "artifacts")
            payload = b'{"partial_result":[1,2,3],"revision":1}'
            artifact = store.put_bytes(
                payload,
                schema_id="test.checkpoint",
                artifact_id="checkpoint:work:1",
            )
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            first = coordinator.acquire("worker", lease_seconds=1.0)
            assert first is not None
            checkpoint = coordinator.checkpoint(
                first.lease_id,
                "worker",
                revision=1,
                artifact=artifact,
            )

            now[0] += 2.0
            resumed = coordinator.acquire("worker")
            assert resumed is not None and resumed.checkpoint is not None
            self.assertEqual(resumed.checkpoint, checkpoint)
            self.assertEqual(resumed.checkpoint.artifact, artifact)
            self.assertEqual(store.get_bytes(resumed.checkpoint.artifact), payload)

    def test_stale_completion_and_conflicting_deduplication_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            coordinator = SQLiteCoordinator(
                Path(directory) / "coordination.db",
                clock=lambda: now[0],
            )
            coordinator.register_agent(self._worker())
            work = self._work(idempotency_key="request:one")
            self.assertEqual(coordinator.submit(work), work.work_id)
            self.assertEqual(coordinator.submit(work), work.work_id)
            with self.assertRaisesRegex(
                CoordinationError,
                "idempotency key is already bound",
            ):
                coordinator.submit(
                    self._work(
                        "substitute",
                        idempotency_key="request:one",
                        payload={"query": "different"},
                    )
                )
            event_count = len(coordinator.events())
            with self.assertRaisesRegex(
                CoordinationError,
                "work_id is already bound",
            ):
                coordinator.submit(
                    self._work(
                        idempotency_key="request:two",
                        payload={"query": "different"},
                    )
                )
            self.assertEqual(len(coordinator.events()), event_count)
            self.assertEqual(coordinator.replay(work.work_id).state, WorkState.QUEUED)

            expired = coordinator.acquire("worker", lease_seconds=1.0)
            assert expired is not None
            now[0] += 2.0
            resumed = coordinator.acquire("worker")
            assert resumed is not None
            with self.assertRaisesRegex(CoordinationError, "lease"):
                coordinator.complete(
                    expired.lease_id,
                    "worker",
                    {"answer": "stale"},
                )
            coordinator.complete(resumed.lease_id, "worker", {"answer": "current"})
            with self.assertRaisesRegex(CoordinationError, "lease"):
                coordinator.complete(
                    resumed.lease_id,
                    "worker",
                    {"answer": "duplicate"},
                )

    def test_cancellation_replays_and_invalidates_active_lease(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db")
            coordinator.register_agent(self._worker())
            parent = self._work("parent")
            child = self._work("child", dependencies=("parent",))
            coordinator.submit(parent)
            coordinator.submit(child)
            lease = coordinator.acquire("worker")
            assert lease is not None

            coordinator.cancel("parent", "operator request")

            self.assertEqual(coordinator.replay("parent").state, WorkState.CANCELLED)
            self.assertEqual(coordinator.replay("child").state, WorkState.CANCELLED)
            with self.assertRaisesRegex(CoordinationError, "lease"):
                coordinator.complete(lease.lease_id, "worker", {"late": True})

    def test_events_and_checkpoint_rows_are_immutable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker")
            assert lease is not None
            coordinator.checkpoint(
                lease.lease_id,
                "worker",
                revision=1,
                artifact=self._artifact(),
            )

            with sqlite3.connect(path) as connection:
                with self.assertRaisesRegex(sqlite3.DatabaseError, "events are immutable"):
                    connection.execute(
                        "UPDATE events SET kind = 'forged' WHERE kind = 'work_submitted'"
                    )
                with self.assertRaisesRegex(
                    sqlite3.DatabaseError,
                    "checkpoints are immutable",
                ):
                    connection.execute(
                        "UPDATE checkpoints SET revision = 2 WHERE work_id = 'work'"
                    )

    def test_unevented_checkpoint_and_attempt_tamper_fail_before_mutation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker")
            assert lease is not None
            checkpoint = WorkCheckpoint(
                work_id="work",
                attempt=lease.attempt,
                revision=1,
                artifact=self._artifact(),
            )
            with sqlite3.connect(path) as connection:
                connection.execute(
                    """
                    INSERT INTO checkpoints(
                        checkpoint_id, work_id, attempt, revision, artifact, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        checkpoint.checkpoint_id,
                        checkpoint.work_id,
                        checkpoint.attempt,
                        checkpoint.revision,
                        coordinator._json(checkpoint),
                        1.0,
                    ),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "checkpoint table differs",
            ):
                coordinator.checkpoint(
                    lease.lease_id,
                    "worker",
                    revision=1,
                    artifact=checkpoint.artifact,
                )

        for operation in ("heartbeat", "complete", "fail"):
            with self.subTest(operation=operation), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "coordination.db"
                coordinator = SQLiteCoordinator(path)
                coordinator.register_agent(self._worker())
                coordinator.submit(self._work())
                lease = coordinator.acquire("worker")
                assert lease is not None
                with sqlite3.connect(path) as connection:
                    connection.execute(
                        "UPDATE work SET attempts = 99 WHERE work_id = 'work'"
                    )
                with self.assertRaisesRegex(
                    CoordinationError,
                    "replayed work state differs",
                ):
                    if operation == "heartbeat":
                        coordinator.heartbeat(lease.lease_id, "worker")
                    elif operation == "complete":
                        coordinator.complete(
                            lease.lease_id,
                            "worker",
                            {"answer": 42},
                        )
                    else:
                        coordinator.fail(
                            lease.lease_id,
                            "worker",
                            {"reason": "failed"},
                            retryable=False,
                        )

    def test_invalid_event_chain_blocks_submission_atomically(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.submit(self._work("first"))
            with sqlite3.connect(path) as connection:
                previous = connection.execute(
                    "SELECT sequence, event_sha256 FROM events ORDER BY sequence DESC"
                ).fetchone()
                assert previous is not None
                connection.execute(
                    """
                    INSERT INTO events(
                        sequence, event_id, work_id, agent_id, kind, occurred_at,
                        payload, parent_event_sha256, event_sha256
                    ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)
                    """,
                    (
                        int(previous[0]) + 1,
                        "f" * 64,
                        "forged",
                        1.0,
                        "{}",
                        previous[1],
                        "f" * 64,
                    ),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "event hash is invalid",
            ):
                coordinator.submit(self._work("second"))
            with sqlite3.connect(path) as connection:
                self.assertIsNone(
                    connection.execute(
                        "SELECT 1 FROM work WHERE work_id = 'second'"
                    ).fetchone()
                )

    def test_missing_or_forged_active_lease_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker")
            assert lease is not None
            with sqlite3.connect(path) as connection:
                connection.execute(
                    "DELETE FROM leases WHERE lease_id = ?",
                    (lease.lease_id,),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "lease table differs",
            ):
                coordinator.acquire("worker")

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            with sqlite3.connect(path) as connection:
                connection.execute(
                    """
                    INSERT INTO leases(
                        lease_id, work_id, agent_id, attempt,
                        acquired_at, expires_at, checkpoint
                    ) VALUES (?, ?, ?, ?, ?, ?, NULL)
                    """,
                    ("forged", "work", "worker", 1, 1.0, 1e20),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "lease table differs",
            ):
                coordinator.acquire("worker")

    def test_body_and_semantic_id_tamper_are_rejected_before_acquire(self) -> None:
        for tamper in ("body", "semantic_id"):
            with self.subTest(tamper=tamper), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "coordination.db"
                coordinator = SQLiteCoordinator(path)
                coordinator.register_agent(self._worker())
                work = self._work()
                coordinator.submit(work)
                with sqlite3.connect(path) as connection:
                    with self.assertRaisesRegex(
                        sqlite3.DatabaseError,
                        "work identity is immutable",
                    ):
                        connection.execute(
                            f"UPDATE work SET {tamper} = ? WHERE work_id = ?",
                            ("forged", work.work_id),
                        )
                    connection.execute("DROP TRIGGER work_identity_is_immutable")
                    if tamper == "body":
                        forged = replace(work, payload={"query": "injected"})
                        connection.execute(
                            "UPDATE work SET body = ? WHERE work_id = ?",
                            (coordinator._json(forged), work.work_id),
                        )
                    else:
                        connection.execute(
                            "UPDATE work SET semantic_id = ? WHERE work_id = ?",
                            ("f" * 64, work.work_id),
                        )

                with self.assertRaisesRegex(
                    CoordinationError,
                    "stored work projection differs",
                ):
                    coordinator.acquire("worker")

    def test_checkpoint_substitution_is_rejected_before_resume(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path, clock=lambda: now[0])
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker", lease_seconds=1.0)
            assert lease is not None
            original = coordinator.checkpoint(
                lease.lease_id,
                "worker",
                revision=1,
                artifact=self._artifact(),
            )
            forged = WorkCheckpoint(
                work_id=original.work_id,
                attempt=original.attempt,
                revision=original.revision,
                artifact=self._artifact("b" * 64),
            )
            with sqlite3.connect(path) as connection:
                connection.execute("DROP TRIGGER checkpoints_are_immutable_update")
                connection.execute(
                    """
                    UPDATE checkpoints
                    SET checkpoint_id = ?, artifact = ?
                    WHERE checkpoint_id = ?
                    """,
                    (
                        forged.checkpoint_id,
                        coordinator._json(forged),
                        original.checkpoint_id,
                    ),
                )

            now[0] += 2.0
            with self.assertRaisesRegex(
                CoordinationError,
                "stored checkpoint differs",
            ):
                coordinator.acquire("worker")

    def test_state_and_dependency_projection_tamper_block_acquisition(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            parent = self._work("parent")
            child = self._work("child", dependencies=("parent",))
            coordinator.submit(parent)
            coordinator.submit(child)

            with sqlite3.connect(path) as connection:
                connection.execute(
                    "UPDATE work SET state = ? WHERE work_id = ?",
                    (WorkState.COMPLETED.value, parent.work_id),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "replayed work state differs",
            ):
                coordinator.acquire("worker")

    def test_dependency_projection_tamper_blocks_cancellation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work("parent"))
            coordinator.submit(self._work("child", dependencies=("parent",)))

            with sqlite3.connect(path) as connection:
                with self.assertRaisesRegex(
                    sqlite3.DatabaseError,
                    "dependencies are immutable",
                ):
                    connection.execute(
                        """
                        DELETE FROM work_dependencies
                        WHERE work_id = 'child' AND dependency_id = 'parent'
                        """
                    )
                connection.execute(
                    "DROP TRIGGER work_dependencies_are_immutable_delete"
                )
                connection.execute(
                    """
                    DELETE FROM work_dependencies
                    WHERE work_id = 'child' AND dependency_id = 'parent'
                    """
                )

            with self.assertRaisesRegex(
                CoordinationError,
                "stored work projection differs",
            ):
                coordinator.cancel("parent", "operator request")
            with sqlite3.connect(path) as connection:
                states = dict(
                    connection.execute(
                        "SELECT work_id, state FROM work ORDER BY work_id"
                    ).fetchall()
                )
            self.assertEqual(
                states,
                {
                    "child": WorkState.QUEUED.value,
                    "parent": WorkState.QUEUED.value,
                },
            )

    def test_post_submission_dependency_and_capability_inserts_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())

            for table, column, value, message in (
                (
                    "work_dependencies",
                    "dependency_id",
                    "ghost",
                    "dependencies are immutable",
                ),
                (
                    "work_capabilities",
                    "capability",
                    "ghost",
                    "capabilities are immutable",
                ),
            ):
                with self.subTest(table=table), sqlite3.connect(path) as connection:
                    with self.assertRaisesRegex(sqlite3.DatabaseError, message):
                        connection.execute(
                            f"INSERT INTO {table}(work_id, {column}) VALUES (?, ?)",
                            ("work", value),
                        )

            with sqlite3.connect(path) as connection:
                connection.execute(
                    "DROP TRIGGER work_dependencies_are_immutable_insert"
                )
                connection.execute(
                    """
                    INSERT INTO work_dependencies(work_id, dependency_id)
                    VALUES ('work', 'ghost')
                    """
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "stored work projection differs",
            ):
                coordinator.acquire("worker")

    def test_hidden_state_and_raw_work_deletion_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            with sqlite3.connect(path) as connection:
                connection.execute(
                    "UPDATE work SET state = ? WHERE work_id = 'work'",
                    (WorkState.COMPLETED.value,),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "replayed work state differs",
            ):
                coordinator.acquire("worker")

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            with sqlite3.connect(path) as connection:
                with self.assertRaisesRegex(
                    sqlite3.DatabaseError,
                    "work is immutable",
                ):
                    connection.execute("DELETE FROM work WHERE work_id = 'work'")
            self.assertEqual(coordinator.replay("work").state, WorkState.QUEUED)

    def test_event_clock_is_canonical_and_nonfinite_values_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(
                Path(directory) / "coordination.db",
                clock=lambda: 1,
            )
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker")
            assert lease is not None
            coordinator.complete(lease.lease_id, "worker", {"answer": 42})
            self.assertEqual(coordinator.replay("work").state, WorkState.COMPLETED)

        for invalid in (float("nan"), float("inf"), float("-inf"), True):
            with self.subTest(clock_value=invalid), tempfile.TemporaryDirectory() as directory:
                coordinator = SQLiteCoordinator(
                    Path(directory) / "coordination.db",
                    clock=lambda value=invalid: value,
                )
                with self.assertRaisesRegex(
                    CoordinationError,
                    "finite number",
                ):
                    coordinator.register_agent(self._worker())

        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db")
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker")
            assert lease is not None
            for invalid in (
                float("nan"),
                float("inf"),
                float("-inf"),
                True,
                0,
                -1,
            ):
                with self.subTest(lease_seconds=invalid), self.assertRaisesRegex(
                    CoordinationError,
                    "finite positive",
                ):
                    coordinator.heartbeat(
                        lease.lease_id,
                        "worker",
                        lease_seconds=invalid,
                    )

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            work = self._work()
            coordinator.submit(work)
            lease = coordinator.acquire("worker")
            assert lease is not None
            coordinator.complete(lease.lease_id, "worker", {"answer": 42})
            with sqlite3.connect(path) as connection:
                connection.execute(
                    "UPDATE work SET state = ? WHERE work_id = ?",
                    (WorkState.QUEUED.value, work.work_id),
                )
            with self.assertRaisesRegex(
                CoordinationError,
                "replayed work state differs",
            ):
                coordinator.acquire("worker")

    def test_terminal_payloads_fail_before_mutation_and_empty_mapping_replays(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path)
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work())
            lease = coordinator.acquire("worker")
            assert lease is not None

            for invalid in ([], None, "result"):
                with self.subTest(result=invalid), self.assertRaisesRegex(
                    CoordinationError,
                    "completion result must be a mapping",
                ):
                    coordinator.complete(  # type: ignore[arg-type]
                        lease.lease_id,
                        "worker",
                        invalid,
                    )
                with sqlite3.connect(path) as connection:
                    self.assertEqual(
                        connection.execute(
                            "SELECT state FROM work WHERE work_id = 'work'"
                        ).fetchone()[0],
                        WorkState.LEASED.value,
                    )
                    self.assertEqual(
                        connection.execute("SELECT COUNT(*) FROM leases").fetchone()[0],
                        1,
                    )
                    self.assertEqual(
                        connection.execute("SELECT COUNT(*) FROM events").fetchone()[0],
                        3,
                    )

            coordinator.complete(lease.lease_id, "worker", {})
            snapshot = coordinator.replay("work")
            self.assertEqual(snapshot.state, WorkState.COMPLETED)
            self.assertEqual(snapshot.result, {})

        for invalid_error, invalid_retryable, message in (
            ([], True, "failure error must be a mapping"),
            (None, True, "failure error must be a mapping"),
            ("error", True, "failure error must be a mapping"),
            ({}, 1, "failure retryable flag must be boolean"),
            ({}, None, "failure retryable flag must be boolean"),
        ):
            with self.subTest(
                error=invalid_error,
                retryable=invalid_retryable,
            ), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "coordination.db"
                coordinator = SQLiteCoordinator(path)
                coordinator.register_agent(self._worker())
                coordinator.submit(self._work())
                lease = coordinator.acquire("worker")
                assert lease is not None
                with self.assertRaisesRegex(CoordinationError, message):
                    coordinator.fail(  # type: ignore[arg-type]
                        lease.lease_id,
                        "worker",
                        invalid_error,
                        retryable=invalid_retryable,
                    )
                with sqlite3.connect(path) as connection:
                    self.assertEqual(
                        connection.execute(
                            "SELECT state FROM work WHERE work_id = 'work'"
                        ).fetchone()[0],
                        WorkState.LEASED.value,
                    )
                    self.assertEqual(
                        connection.execute("SELECT COUNT(*) FROM leases").fetchone()[0],
                        1,
                    )
                    self.assertEqual(
                        connection.execute("SELECT COUNT(*) FROM events").fetchone()[0],
                        3,
                    )

    def test_expiry_event_order_is_independent_of_sqlite_scan_order(self) -> None:
        class ReverseScanCoordinator(SQLiteCoordinator):
            def _connect(self) -> sqlite3.Connection:
                connection = super()._connect()
                connection.execute("PRAGMA reverse_unordered_selects = ON")
                return connection

        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            path = Path(directory) / "coordination.db"
            coordinator = SQLiteCoordinator(path, clock=lambda: now[0])
            coordinator.register_agent(replace(self._worker(), max_concurrency=2))
            coordinator.submit(self._work("b"))
            coordinator.submit(self._work("a"))
            first = coordinator.acquire("worker", lease_seconds=1.0)
            second = coordinator.acquire("worker", lease_seconds=1.0)
            assert first is not None and second is not None
            self.assertEqual((first.work_id, second.work_id), ("a", "b"))

            now[0] += 2.0
            reverse = ReverseScanCoordinator(path, clock=lambda: now[0])
            self.assertIsNotNone(reverse.acquire("worker", lease_seconds=1.0))
            expired_work_ids = tuple(
                event["work_id"]
                for event in reverse.events()
                if event["kind"] == "lease_expired"
            )
            self.assertEqual(expired_work_ids, ("a", "b"))

    def test_dependency_readiness_blocks_priority_missing_and_failed_parents(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db")
            coordinator.register_agent(self._worker())
            coordinator.submit(self._work("parent", priority=0))
            coordinator.submit(
                self._work(
                    "child",
                    dependencies=("parent",),
                    priority=100,
                )
            )
            coordinator.submit(
                self._work(
                    "missing-child",
                    dependencies=("missing-parent",),
                    priority=200,
                )
            )

            lease = coordinator.acquire("worker")
            assert lease is not None
            self.assertEqual(lease.work_id, "parent")
            coordinator.complete(lease.lease_id, "worker", {})
            child = coordinator.acquire("worker")
            assert child is not None
            self.assertEqual(child.work_id, "child")
            coordinator.complete(child.lease_id, "worker", {})

            coordinator.submit(self._work("failed-parent", priority=0))
            coordinator.submit(
                self._work(
                    "failed-child",
                    dependencies=("failed-parent",),
                    priority=300,
                )
            )
            failed_parent = coordinator.acquire("worker")
            assert failed_parent is not None
            self.assertEqual(failed_parent.work_id, "failed-parent")
            coordinator.fail(
                failed_parent.lease_id,
                "worker",
                {"reason": "terminal"},
                retryable=False,
            )
            self.assertIsNone(coordinator.acquire("worker"))
            self.assertEqual(
                coordinator.replay("failed-child").state,
                WorkState.QUEUED,
            )
            self.assertEqual(
                coordinator.replay("missing-child").state,
                WorkState.QUEUED,
            )

    def test_retry_and_cancellation_terminal_matrix_is_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            coordinator = SQLiteCoordinator(Path(directory) / "coordination.db")
            coordinator.register_agent(self._worker())

            coordinator.submit(self._work("retry-final", max_attempts=1))
            final = coordinator.acquire("worker")
            assert final is not None
            coordinator.fail(
                final.lease_id,
                "worker",
                {"reason": "retry requested"},
                retryable=True,
            )
            self.assertEqual(
                coordinator.replay("retry-final").state,
                WorkState.FAILED,
            )

            coordinator.submit(self._work("non-retry", max_attempts=3))
            non_retry = coordinator.acquire("worker")
            assert non_retry is not None
            coordinator.fail(
                non_retry.lease_id,
                "worker",
                {"reason": "terminal"},
                retryable=False,
            )
            self.assertEqual(
                coordinator.replay("non-retry").state,
                WorkState.FAILED,
            )

            coordinator.submit(self._work("completed"))
            completed = coordinator.acquire("worker")
            assert completed is not None
            coordinator.complete(completed.lease_id, "worker", {})
            with self.assertRaisesRegex(
                CoordinationError,
                "completed work cannot be cancelled",
            ):
                coordinator.cancel("completed", "operator request")
            with self.assertRaisesRegex(
                CoordinationError,
                "failed work cannot be cancelled",
            ):
                coordinator.cancel("non-retry", "operator request")

            coordinator.submit(self._work("cancelled"))
            coordinator.cancel("cancelled", "operator request")
            coordinator.cancel("cancelled", "operator request")
            with self.assertRaisesRegex(
                CoordinationError,
                "different reason",
            ):
                coordinator.cancel("cancelled", "different request")

            coordinator.submit(self._work("invalid-cancel"))
            before = len(coordinator.events())
            for reason in ("", "   ", None):
                with self.subTest(reason=reason), self.assertRaisesRegex(
                    CoordinationError,
                    "cancellation reason is required",
                ):
                    coordinator.cancel(  # type: ignore[arg-type]
                        "invalid-cancel",
                        reason,
                    )
                self.assertEqual(len(coordinator.events()), before)
                self.assertEqual(
                    coordinator.replay("invalid-cancel").state,
                    WorkState.QUEUED,
                )


if __name__ == "__main__":
    unittest.main()
