from __future__ import annotations

import threading
import unittest
from datetime import UTC, datetime, timedelta

from imbra.language import ArtifactRef, Authority, Effect
from imbra.ops.gateway import (
    AuthorizationDenied,
    IdempotencyConflict,
    InMemoryClientGateway,
    MalformedArtifactError,
    ReplayCursorError,
    RevisionConflict,
    SessionUnavailable,
    _parse_utc,
)
from imbra.runtime.client_protocol import CommandEnvelope


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 7, 17, 8, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now


def authority(*, project: str = "project:visible") -> Authority:
    return Authority(
        principals=("user:one",),
        readable_scopes=(project,),
        writable_scopes=(project,),
        allowed_effects=(Effect.PURE, Effect.READ, Effect.WRITE),
    )


def command(
    *,
    key: str = "key-1",
    target: str = "project:visible",
    expected_revision: int | None = 0,
    payload: dict[str, object] | None = None,
) -> CommandEnvelope:
    return CommandEnvelope(
        command_id=f"command:{key}",
        client_request_id=f"client:{key}",
        idempotency_key=key,
        command_type="problem.submit",
        target_id=target,
        scope=target,
        payload=payload or {"problem_ref": "sha256:example"},
        authority=authority(project=target),
        issued_at="2026-07-17T08:00:00Z",
        deadline="2026-07-17T08:05:00Z",
        expected_revision=expected_revision,
    )


class GatewayTests(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock()
        identifiers = (str(index) for index in range(100))
        self.gateway = InMemoryClientGateway(clock=self.clock, id_factory=lambda: next(identifiers))
        self.session = self.gateway.open_session(principal_id="user:one", authority=authority())

    def test_idempotent_submission_returns_same_event(self) -> None:
        first = self.gateway.submit(self.session.session_id, command())
        second = self.gateway.submit(self.session.session_id, command())
        self.assertIs(first, second)
        self.assertEqual(first.event_type, "command.accepted")

    def test_idempotency_key_cannot_change_meaning(self) -> None:
        self.gateway.submit(self.session.session_id, command())
        with self.assertRaises(IdempotencyConflict):
            self.gateway.submit(self.session.session_id, command(payload={"different": True}))

    def test_stale_revision_and_excess_authority_fail(self) -> None:
        self.gateway.publish(
            event_type="problem.updated",
            subject_id="project:visible",
            payload={},
            expected_revision=0,
            readable_scope="project:visible",
        )
        with self.assertRaises(RevisionConflict):
            self.gateway.submit(self.session.session_id, command(expected_revision=0))
        with self.assertRaises(AuthorizationDenied):
            self.gateway.submit(self.session.session_id, command(target="project:hidden"))
        write_only = CommandEnvelope(
            command_id="write-only",
            client_request_id="write-only",
            idempotency_key="write-only",
            command_type="problem.submit",
            target_id="project:visible",
            scope="project:visible",
            payload={},
            authority=Authority(
                principals=("user:one",),
                readable_scopes=(),
                writable_scopes=("project:visible",),
                allowed_effects=(Effect.WRITE,),
            ),
            issued_at="2026-07-17T08:00:00Z",
            deadline="2026-07-17T08:05:00Z",
        )
        with self.assertRaises(AuthorizationDenied):
            self.gateway.submit(self.session.session_id, write_only)

    def test_replay_filters_scope_and_advances_cursor(self) -> None:
        self.gateway.publish(
            event_type="visible",
            subject_id="visible",
            payload={},
            expected_revision=0,
            readable_scope="project:visible",
        )
        self.gateway.publish(
            event_type="hidden",
            subject_id="hidden",
            payload={},
            expected_revision=0,
            readable_scope="project:hidden",
        )
        page = self.gateway.events_after(self.session.session_id, "client:0")
        self.assertEqual([event.event_type for event in page.events], ["visible"])
        self.assertEqual(page.next_cursor, "client:2")
        self.assertFalse(page.has_more)
        with self.assertRaises(ReplayCursorError):
            self.gateway.events_after(self.session.session_id, "client:99")

    def test_expired_session_is_removed(self) -> None:
        self.clock.now += timedelta(hours=2)
        with self.assertRaises(SessionUnavailable):
            self.gateway.events_after(self.session.session_id, None)

    def test_invalid_domain_event_does_not_advance_revision(self) -> None:
        with self.assertRaises(ValueError):
            self.gateway.publish(
                event_type="",
                subject_id="project:visible",
                payload={},
                expected_revision=0,
                readable_scope="project:visible",
            )
        self.assertEqual(self.gateway.revision("project:visible"), 0)

    # -- unauthorized effect -------------------------------------------------

    def test_command_without_write_authority_over_target_is_denied(self) -> None:
        """A command may legally disclose no write authority (a read-only
        probe); the gateway must not treat "not excessive relative to the
        session" as equivalent to "authorized to mutate this target".
        """

        read_only = CommandEnvelope(
            command_id="command:read-only",
            client_request_id="client:read-only",
            idempotency_key="read-only",
            command_type="problem.submit",
            target_id="project:visible",
            scope="project:visible",
            payload={"problem_ref": "sha256:example"},
            authority=Authority(
                principals=("user:one",),
                readable_scopes=("project:visible",),
                writable_scopes=(),
                allowed_effects=(Effect.PURE, Effect.READ),
            ),
            issued_at="2026-07-17T08:00:00Z",
            deadline="2026-07-17T08:05:00Z",
            expected_revision=0,
        )
        with self.assertRaises(AuthorizationDenied):
            self.gateway.submit(self.session.session_id, read_only)
        # The rejected command must not have left a receipt or moved state.
        page = self.gateway.events_after(self.session.session_id, None)
        self.assertEqual(page.events, ())
        self.assertEqual(self.gateway.revision("project:visible"), 0)

    def test_unauthorized_target_is_denied_before_revision_is_disclosed(self) -> None:
        """Authorization must fail before any check that reflects subject
        state. A caller with no authority at all over a subject must not be
        able to use RevisionConflict as an oracle for that subject's revision.
        """

        self.gateway.publish(
            event_type="problem.updated",
            subject_id="project:hidden",
            payload={},
            expected_revision=0,
            readable_scope="project:hidden",
        )
        probe = CommandEnvelope(
            command_id="command:probe",
            client_request_id="client:probe",
            idempotency_key="probe",
            command_type="problem.submit",
            target_id="project:hidden",
            scope="project:hidden",
            payload={"problem_ref": "sha256:example"},
            authority=Authority(
                principals=("user:one",),
                readable_scopes=(),
                writable_scopes=(),
                allowed_effects=(Effect.PURE,),
            ),
            issued_at="2026-07-17T08:00:00Z",
            deadline="2026-07-17T08:05:00Z",
            expected_revision=0,
        )
        # This must raise AuthorizationDenied, never RevisionConflict: the
        # command's own authority does not even claim to read "project:hidden",
        # so the gateway must not compare its expected_revision against the
        # true revision (which is now 1) before rejecting it.
        with self.assertRaises(AuthorizationDenied):
            self.gateway.submit(self.session.session_id, probe)

    # -- malformed artifact ---------------------------------------------------

    def test_publish_accepts_well_formed_artifacts(self) -> None:
        artifact = ArtifactRef(
            artifact_id="artifact:example",
            schema_id="imbra.result",
            schema_version="1.0.0",
            content_sha256="0" * 64,
        )
        event = self.gateway.publish(
            event_type="artifact.attached",
            subject_id="project:visible",
            payload={},
            expected_revision=0,
            readable_scope="project:visible",
            artifacts=(artifact,),
        )
        self.assertEqual(event.artifacts, (artifact,))
        page = self.gateway.events_after(self.session.session_id, None)
        self.assertEqual(page.events[0].artifacts, (artifact,))

    def test_publish_rejects_malformed_artifacts(self) -> None:
        with self.assertRaises(MalformedArtifactError):
            self.gateway.publish(
                event_type="artifact.attached",
                subject_id="project:visible",
                payload={},
                expected_revision=0,
                readable_scope="project:visible",
                artifacts=("not-an-artifact-ref",),  # type: ignore[arg-type]
            )
        valid_artifact = ArtifactRef(
            artifact_id="artifact:example",
            schema_id="imbra.result",
            schema_version="1.0.0",
            content_sha256="0" * 64,
        )
        with self.assertRaises(MalformedArtifactError):
            self.gateway.publish(
                event_type="artifact.attached",
                subject_id="project:visible",
                payload={},
                expected_revision=0,
                readable_scope="project:visible",
                artifacts=[valid_artifact],  # type: ignore[arg-type]
            )
        self.assertEqual(self.gateway.revision("project:visible"), 0)

    # -- stale revision (direct publish path) ---------------------------------

    def test_publish_rejects_stale_revision(self) -> None:
        self.gateway.publish(
            event_type="problem.updated",
            subject_id="project:visible",
            payload={"step": 1},
            expected_revision=0,
            readable_scope="project:visible",
        )
        with self.assertRaises(RevisionConflict):
            self.gateway.publish(
                event_type="problem.updated",
                subject_id="project:visible",
                payload={"step": 2},
                expected_revision=0,
                readable_scope="project:visible",
            )
        self.assertEqual(self.gateway.revision("project:visible"), 1)

    # -- disconnect / reconnect ------------------------------------------------

    def test_closed_session_rejects_submit_and_replay(self) -> None:
        self.gateway.close_session(self.session.session_id)
        with self.assertRaises(SessionUnavailable):
            self.gateway.submit(self.session.session_id, command())
        with self.assertRaises(SessionUnavailable):
            self.gateway.events_after(self.session.session_id, None)

    def test_reconnect_replays_events_missed_while_disconnected(self) -> None:
        receipt = self.gateway.submit(self.session.session_id, command())
        cursor = receipt.cursor
        self.gateway.close_session(self.session.session_id)
        # A domain event is admitted while the client is disconnected.
        self.gateway.publish(
            event_type="problem.updated",
            subject_id="project:visible",
            payload={},
            expected_revision=0,
            readable_scope="project:visible",
        )
        reconnected = self.gateway.open_session(principal_id="user:one", authority=authority())
        page = self.gateway.events_after(reconnected.session_id, cursor)
        self.assertEqual([event.event_type for event in page.events], ["problem.updated"])
        self.assertFalse(page.has_more)

    def test_idempotency_key_survives_reconnect_for_same_principal(self) -> None:
        """Idempotency is keyed by principal, not by the ephemeral session, so
        a client that disconnects and retries after reconnecting must not
        double-submit.
        """

        duplicate = command(key="durable")
        first = self.gateway.submit(self.session.session_id, duplicate)
        self.gateway.close_session(self.session.session_id)
        reconnected = self.gateway.open_session(principal_id="user:one", authority=authority())
        second = self.gateway.submit(reconnected.session_id, duplicate)
        self.assertIs(first, second)

    # -- cancellation ------------------------------------------------------

    def test_cancellation_command_is_idempotent_and_rejects_stale_revision(self) -> None:
        cancel = CommandEnvelope(
            command_id="command:cancel-1",
            client_request_id="client:cancel-1",
            idempotency_key="cancel-1",
            command_type="problem.cancel",
            target_id="project:visible",
            scope="project:visible",
            payload={"reason": "user requested cancellation"},
            authority=authority(),
            issued_at="2026-07-17T08:00:00Z",
            deadline="2026-07-17T08:05:00Z",
            expected_revision=0,
        )
        first = self.gateway.submit(self.session.session_id, cancel)
        self.assertEqual(first.payload["command_type"], "problem.cancel")
        # A retried cancellation with the same idempotency key is a no-op.
        second = self.gateway.submit(self.session.session_id, cancel)
        self.assertIs(first, second)

        # The owning service admits the cancellation, advancing the revision.
        self.gateway.publish(
            event_type="problem.cancelled",
            subject_id="project:visible",
            payload={},
            expected_revision=0,
            readable_scope="project:visible",
        )
        stale_cancel = CommandEnvelope(
            command_id="command:cancel-2",
            client_request_id="client:cancel-2",
            idempotency_key="cancel-2",
            command_type="problem.cancel",
            target_id="project:visible",
            scope="project:visible",
            payload={"reason": "retry after client timeout"},
            authority=authority(),
            issued_at="2026-07-17T08:00:00Z",
            deadline="2026-07-17T08:05:00Z",
            expected_revision=0,
        )
        with self.assertRaises(RevisionConflict):
            self.gateway.submit(self.session.session_id, stale_cancel)

    # -- replay -----------------------------------------------------------

    def test_replay_rejects_cursor_from_a_different_stream(self) -> None:
        with self.assertRaises(ReplayCursorError):
            self.gateway.events_after(self.session.session_id, "other-stream:0")

    def test_replay_rejects_non_integer_cursor_sequence(self) -> None:
        with self.assertRaises(ReplayCursorError):
            self.gateway.events_after(self.session.session_id, "client:not-a-number")

    # -- duplicate command under real concurrency ---------------------------

    def test_concurrent_duplicate_submissions_produce_exactly_one_event(self) -> None:
        duplicate = command(key="race")
        results: list[object] = []
        errors: list[BaseException] = []
        worker_count = 8
        barrier = threading.Barrier(worker_count)

        def worker() -> None:
            barrier.wait()
            try:
                results.append(self.gateway.submit(self.session.session_id, duplicate))
            except BaseException as error:  # noqa: BLE001 - captured for the main thread
                errors.append(error)

        threads = [threading.Thread(target=worker) for _ in range(worker_count)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(errors, [])
        self.assertEqual(len(results), worker_count)
        self.assertTrue(all(event is results[0] for event in results))
        page = self.gateway.events_after(self.session.session_id, None)
        accepted = [event for event in page.events if event.event_type == "command.accepted"]
        self.assertEqual(len(accepted), 1)


class GatewayTimestampHelperTests(unittest.TestCase):
    def test_parse_utc_rejects_missing_z_suffix(self) -> None:
        # A parser that just drops the last character and appends "+00:00"
        # would silently manufacture a plausible-looking but wrong datetime
        # from a corrupted or non-conforming value instead of failing, since
        # dropping the trailing "X" here yields an otherwise well-formed
        # string. Every other timestamp in this module (issued_at, deadline,
        # expires_at, occurred_at) is validated to end in "Z" before it
        # reaches here; _parse_utc must not silently accept one that does not.
        with self.assertRaises(ValueError):
            _parse_utc("2026-07-17T08:00:00X")
