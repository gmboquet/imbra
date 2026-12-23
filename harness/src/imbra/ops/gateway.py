"""Reference application gateway with authorization, idempotency, and replay.

The in-memory backend fixes observable semantics for production HTTP, stream,
and queue adapters.  It is intentionally not an authentication provider or a
durable production event store.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from threading import RLock
from uuid import uuid4

from imbra.language import ArtifactRef, Authority, Effect
from imbra.runtime.client_protocol import (
    ClientSession,
    CommandEnvelope,
    EventEnvelope,
    EventPage,
)


class GatewayError(RuntimeError):
    """Base class for application gateway failures."""


class SessionUnavailable(GatewayError):
    """The session does not exist or has expired."""


class AuthorizationDenied(GatewayError):
    """The session does not authorize the requested intent or event."""


class IdempotencyConflict(GatewayError):
    """An idempotency key was reused for different semantic intent."""


class RevisionConflict(GatewayError):
    """A command or event was based on a stale subject revision."""


class ReplayCursorError(GatewayError):
    """A replay cursor is malformed, belongs to another stream, or is ahead."""


class MalformedArtifactError(GatewayError):
    """A published event referenced a value that is not a valid ArtifactRef."""


def _utc_text(value: datetime) -> str:
    if value.tzinfo is None:
        raise ValueError("gateway clocks must return timezone-aware datetimes")
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _parse_utc(value: str) -> datetime:
    if not value.endswith("Z"):
        raise ValueError("gateway timestamps must be RFC 3339 UTC values ending in Z")
    return datetime.fromisoformat(value[:-1] + "+00:00")


class InMemoryClientGateway:
    """Deterministic single-process reference for the application boundary.

    Service components publish domain events after performing their own
    validation. Client commands only produce ``command.accepted`` events here;
    accepting transport does not claim that the requested domain operation
    succeeded.
    """

    STREAM_ID = "client"

    def __init__(
        self,
        *,
        clock: Callable[[], datetime] | None = None,
        id_factory: Callable[[], str] | None = None,
    ) -> None:
        self._clock = clock or (lambda: datetime.now(UTC))
        self._id_factory = id_factory or (lambda: str(uuid4()))
        self._sessions: dict[str, ClientSession] = {}
        self._events: list[EventEnvelope] = []
        self._event_scopes: list[str | None] = []
        self._subject_revisions: dict[str, int] = {}
        self._commands: dict[tuple[str, str], tuple[str, EventEnvelope]] = {}
        self._lock = RLock()

    def open_session(
        self,
        *,
        principal_id: str,
        authority: Authority,
        ttl_seconds: int = 3600,
    ) -> ClientSession:
        """Open a bounded session after an external authenticator identifies a principal."""

        if principal_id not in authority.principals:
            raise AuthorizationDenied("session authority must explicitly name its principal")
        if ttl_seconds < 1:
            raise ValueError("ttl_seconds must be positive")
        with self._lock:
            now = self._clock()
            session = ClientSession(
                session_id=f"session:{self._id_factory()}",
                principal_id=principal_id,
                created_at=_utc_text(now),
                expires_at=_utc_text(now + timedelta(seconds=ttl_seconds)),
                authority=authority,
                event_cursor=self._cursor(len(self._events)),
            )
            self._sessions[session.session_id] = session
            return session

    def close_session(self, session_id: str) -> None:
        with self._lock:
            self._sessions.pop(session_id, None)

    def submit(self, session_id: str, command: CommandEnvelope) -> EventEnvelope:
        """Accept authorized intent exactly once and return its immutable receipt event."""

        with self._lock:
            session = self._active_session(session_id)
            now = self._clock()
            if _parse_utc(command.deadline) < now:
                raise GatewayError("command deadline has expired")
            if not command.authority.is_subset_of(session.authority):
                raise AuthorizationDenied("command authority exceeds session authority")
            key = (session.principal_id, command.idempotency_key)
            existing = self._commands.get(key)
            if existing is not None:
                semantic_id, event = existing
                if semantic_id != command.semantic_id:
                    raise IdempotencyConflict("idempotency key already represents different intent")
                return event
            # Authorization must be resolved before any check that reflects
            # subject state (for example the revision below). Otherwise a
            # caller with no authority over ``target_id`` could use a
            # RevisionConflict message as an oracle for a subject it cannot
            # even read.
            visible_scope = self._visible_scope(command.authority, command.scope)
            self._ensure_writable_target(command.authority, command.target_id)
            revision = self._subject_revisions.get(command.target_id, 0)
            if command.expected_revision is not None and command.expected_revision != revision:
                raise RevisionConflict(
                    f"expected revision {command.expected_revision}, current revision is {revision}"
                )
            event = self._append_event(
                event_type="command.accepted",
                subject_id=command.target_id,
                subject_revision=revision,
                payload={
                    "command_id": command.command_id,
                    "command_type": command.command_type,
                    "client_request_id": command.client_request_id,
                    "semantic_id": command.semantic_id,
                },
                occurred_at=now,
                causation_id=command.command_id,
                correlation_id=command.client_request_id,
                readable_scope=visible_scope,
            )
            self._commands[key] = (command.semantic_id, event)
            return event

    def publish(
        self,
        *,
        event_type: str,
        subject_id: str,
        payload: dict[str, object],
        expected_revision: int,
        readable_scope: str | None,
        artifacts: tuple[ArtifactRef, ...] = (),
        causation_id: str | None = None,
        correlation_id: str | None = None,
    ) -> EventEnvelope:
        """Append a domain event after an owning service has admitted the change."""

        with self._lock:
            self._ensure_valid_artifacts(artifacts)
            current = self._subject_revisions.get(subject_id, 0)
            if expected_revision != current:
                raise RevisionConflict(f"expected revision {expected_revision}, current revision is {current}")
            revision = current + 1
            event = self._append_event(
                event_type=event_type,
                subject_id=subject_id,
                subject_revision=revision,
                payload=payload,
                occurred_at=self._clock(),
                artifacts=artifacts,
                causation_id=causation_id,
                correlation_id=correlation_id,
                readable_scope=readable_scope,
            )
            self._subject_revisions[subject_id] = revision
            return event

    def events_after(
        self,
        session_id: str,
        cursor: str | None,
        *,
        limit: int = 100,
    ) -> EventPage:
        """Replay visible events while advancing over events hidden from the session."""

        if not 1 <= limit <= 1000:
            raise ValueError("event page limit must be between 1 and 1000")
        with self._lock:
            session = self._active_session(session_id)
            start = self._sequence(cursor)
            visible: list[EventEnvelope] = []
            scanned = start
            while scanned < len(self._events) and len(visible) < limit:
                event = self._events[scanned]
                scope = self._event_scopes[scanned]
                scanned += 1
                if scope is None or scope in session.authority.readable_scopes:
                    visible.append(event)
            return EventPage(
                events=tuple(visible),
                next_cursor=self._cursor(scanned),
                has_more=scanned < len(self._events),
            )

    def revision(self, subject_id: str) -> int:
        with self._lock:
            return self._subject_revisions.get(subject_id, 0)

    def _active_session(self, session_id: str) -> ClientSession:
        session = self._sessions.get(session_id)
        if session is None:
            raise SessionUnavailable("session is unavailable")
        if _parse_utc(session.expires_at) <= self._clock():
            del self._sessions[session_id]
            raise SessionUnavailable("session has expired")
        return session

    def _append_event(
        self,
        *,
        event_type: str,
        subject_id: str,
        subject_revision: int,
        payload: dict[str, object],
        occurred_at: datetime,
        readable_scope: str | None,
        artifacts: tuple[ArtifactRef, ...] = (),
        causation_id: str | None = None,
        correlation_id: str | None = None,
    ) -> EventEnvelope:
        event = EventEnvelope(
            event_id=f"event:{self._id_factory()}",
            stream_id=self.STREAM_ID,
            sequence=len(self._events) + 1,
            event_type=event_type,
            subject_id=subject_id,
            subject_revision=subject_revision,
            occurred_at=_utc_text(occurred_at),
            payload=payload,
            artifacts=artifacts,
            causation_id=causation_id,
            correlation_id=correlation_id,
        )
        self._events.append(event)
        self._event_scopes.append(readable_scope)
        return event

    def _sequence(self, cursor: str | None) -> int:
        if cursor is None:
            return 0
        prefix = f"{self.STREAM_ID}:"
        if not cursor.startswith(prefix):
            raise ReplayCursorError("cursor belongs to a different event stream")
        try:
            sequence = int(cursor[len(prefix) :])
        except ValueError as error:
            raise ReplayCursorError("cursor sequence is not an integer") from error
        if sequence < 0 or sequence > len(self._events):
            raise ReplayCursorError("cursor sequence is outside the retained stream")
        return sequence

    def _cursor(self, sequence: int) -> str:
        return f"{self.STREAM_ID}:{sequence}"

    @staticmethod
    def _visible_scope(authority: Authority, target_id: str) -> str | None:
        if target_id in authority.readable_scopes:
            return target_id
        raise AuthorizationDenied("command target must be readable under the requested authority")

    @staticmethod
    def _ensure_writable_target(authority: Authority, target_id: str) -> None:
        """Reject a command whose disclosed authority does not itself grant WRITE.

        ``Authority.is_subset_of`` only proves a command does not exceed its
        session; it does not prove the command's own authority covers the
        specific subject it mutates. A command may legally disclose an empty
        ``writable_scopes`` (for example a read-only probe), so mutation
        requires an explicit, positive grant over ``target_id`` rather than
        merely being unexceptional relative to the session.
        """

        if Effect.WRITE not in authority.allowed_effects or target_id not in authority.writable_scopes:
            raise AuthorizationDenied("command target must be writable under the requested authority")

    @staticmethod
    def _ensure_valid_artifacts(artifacts: tuple[ArtifactRef, ...]) -> None:
        if not isinstance(artifacts, tuple) or any(not isinstance(item, ArtifactRef) for item in artifacts):
            raise MalformedArtifactError("event artifacts must be a tuple of ArtifactRef values")
