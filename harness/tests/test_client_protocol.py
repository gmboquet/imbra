from __future__ import annotations

import json
import unittest

from imbra.language import ArtifactRef, Authority, Effect
from imbra.language.conformance import PROTOCOL_DIR
from imbra.runtime.client_protocol import (
    ApprovalDecision,
    ApprovalRequest,
    ApprovalState,
    ArtifactUpload,
    ClientProtocolError,
    ClientSession,
    CommandEnvelope,
    EventEnvelope,
    EventPage,
    KnowledgeMutation,
    KnowledgeOperation,
    KnowledgeSyncRequest,
)


def authority() -> Authority:
    return Authority(
        principals=("user:grant",),
        readable_scopes=("project:example",),
        writable_scopes=("project:example",),
        allowed_effects=(Effect.PURE, Effect.READ, Effect.WRITE),
    )


def artifact(size: int = 4) -> ArtifactRef:
    return ArtifactRef(
        artifact_id="artifact-01",
        schema_id="imbra://schema/example/1",
        schema_version="1.0.0",
        content_sha256="a" * 64,
        size_bytes=size,
    )


class ClientProtocolTests(unittest.TestCase):
    def test_valid_fixtures_construct_reference_values(self) -> None:
        session = json.loads((PROTOCOL_DIR / "fixtures/client-session.valid.json").read_text())
        session["authority"] = Authority(**session["authority"])
        value = ClientSession(**session)
        self.assertEqual(value.event_cursor, "run:example:41")

        command = json.loads((PROTOCOL_DIR / "fixtures/client-command.valid.json").read_text())
        command["authority"] = Authority(**command["authority"])
        value = CommandEnvelope(**command)
        self.assertEqual(len(value.semantic_id), 64)

    def test_invalid_command_fields_fail_closed(self) -> None:
        invalid = json.loads((PROTOCOL_DIR / "fixtures/client-command.invalid.json").read_text())
        invalid["authority"] = Authority(**invalid["authority"])
        with self.assertRaises(ClientProtocolError):
            CommandEnvelope(**invalid)
        with self.assertRaises(ClientProtocolError):
            CommandEnvelope(
                command_id="c",
                client_request_id="r",
                idempotency_key="",
                command_type="problem.submit",
                target_id="project:example",
                scope="project:example",
                payload={},
                authority=authority(),
                issued_at="2026-07-17T08:00:00Z",
                deadline="2026-07-17T08:01:00Z",
            )

    def test_event_has_stable_cursor(self) -> None:
        value = EventEnvelope(
            event_id="event-1",
            stream_id="run:example",
            sequence=42,
            event_type="work.completed",
            subject_id="work-1",
            subject_revision=3,
            occurred_at="2026-07-17T08:01:00Z",
            payload={},
            artifacts=(artifact(),),
        )
        self.assertEqual(value.cursor, "run:example:42")
        page = EventPage(events=(value,), next_cursor=value.cursor, has_more=False)
        self.assertEqual(page.events[0], value)

    def test_upload_range_and_digest_are_checked(self) -> None:
        valid = ArtifactUpload(
            upload_id="upload-1",
            artifact=artifact(),
            offset=0,
            length=4,
            total_length=4,
            chunk_sha256="b" * 64,
            idempotency_key="upload:artifact-01:0",
            expires_at="2026-07-17T09:00:00Z",
        )
        self.assertEqual(valid.total_length, 4)
        with self.assertRaises(ClientProtocolError):
            ArtifactUpload(
                upload_id="upload-1",
                artifact=artifact(),
                offset=3,
                length=2,
                total_length=4,
                chunk_sha256="b" * 64,
                idempotency_key="upload:artifact-01:3",
                expires_at="2026-07-17T09:00:00Z",
            )

    def test_denial_grants_no_authority(self) -> None:
        with self.assertRaises(ClientProtocolError):
            ApprovalDecision(
                decision_id="decision-1",
                approval_id="approval-1",
                principal_id="user:grant",
                state=ApprovalState.DENIED,
                decided_at="2026-07-17T08:02:00Z",
                effective_authority=authority(),
            )

    def test_approval_request_accepts_a_bounded_request_for_missing_authority(self) -> None:
        value = ApprovalRequest(
            approval_id="approval-1",
            command_id="command-1",
            requested_authority=authority(),
            action="write project:example",
            reason="command declared a WRITE effect it does not yet hold",
            expires_at="2026-07-17T08:05:00Z",
            evidence=(artifact(),),
            rollback="revert the write via the command's own undo log",
        )
        self.assertEqual(value.action, "write project:example")
        self.assertEqual(value.evidence, (artifact(),))

    def test_approval_request_rejects_blank_required_fields(self) -> None:
        base = dict(
            approval_id="approval-1",
            command_id="command-1",
            requested_authority=authority(),
            action="write project:example",
            reason="needs write authority",
            expires_at="2026-07-17T08:05:00Z",
        )
        for field_name in ("approval_id", "command_id", "action", "reason"):
            with self.subTest(field=field_name):
                with self.assertRaises(ClientProtocolError):
                    ApprovalRequest(**{**base, field_name: ""})

    def test_approval_request_rejects_a_non_utc_expires_at(self) -> None:
        with self.assertRaises(ClientProtocolError):
            ApprovalRequest(
                approval_id="approval-1",
                command_id="command-1",
                requested_authority=authority(),
                action="write project:example",
                reason="needs write authority",
                expires_at="2026-07-17T08:05:00",  # missing the trailing Z
            )

    def test_approval_request_rejects_an_unsupported_schema_version(self) -> None:
        with self.assertRaises(ClientProtocolError):
            ApprovalRequest(
                approval_id="approval-1",
                command_id="command-1",
                requested_authority=authority(),
                action="write project:example",
                reason="needs write authority",
                expires_at="2026-07-17T08:05:00Z",
                schema_version="0.0.1",
            )

    def test_command_payload_must_be_a_dict_with_string_keys(self) -> None:
        base = dict(
            command_id="c",
            client_request_id="r",
            idempotency_key="k",
            command_type="problem.submit",
            target_id="project:example",
            scope="project:example",
            authority=authority(),
            issued_at="2026-07-17T08:00:00Z",
            deadline="2026-07-17T08:01:00Z",
        )
        with self.assertRaises(ClientProtocolError):
            CommandEnvelope(payload=["not", "a", "dict"], **base)  # type: ignore[arg-type]
        with self.assertRaises(ClientProtocolError):
            CommandEnvelope(payload={1: "non-string key"}, **base)  # type: ignore[dict-item]

    def test_event_payload_must_be_a_dict_with_string_keys(self) -> None:
        base = dict(
            event_id="event-1",
            stream_id="run:example",
            sequence=42,
            event_type="work.completed",
            subject_id="work-1",
            subject_revision=3,
            occurred_at="2026-07-17T08:01:00Z",
        )
        with self.assertRaises(ClientProtocolError):
            EventEnvelope(payload="not-a-dict", **base)  # type: ignore[arg-type]
        with self.assertRaises(ClientProtocolError):
            EventEnvelope(payload={2: "non-string key"}, **base)  # type: ignore[dict-item]

    def test_knowledge_mutation_payload_must_be_a_dict_with_string_keys(self) -> None:
        with self.assertRaises(ClientProtocolError):
            KnowledgeMutation(
                mutation_id="mutation-1",
                operation=KnowledgeOperation.REVIEW,
                subject_id="claim-1",
                expected_revision=None,
                payload={3: "non-string key"},  # type: ignore[dict-item]
            )

    def test_offline_sync_rejects_duplicate_mutations(self) -> None:
        mutation = KnowledgeMutation(
            mutation_id="mutation-1",
            operation=KnowledgeOperation.ADD,
            subject_id="claim-1",
            expected_revision=None,
            payload={"statement": "example"},
        )
        with self.assertRaises(ClientProtocolError):
            KnowledgeSyncRequest(
                sync_id="sync-1",
                client_request_id="ios:1",
                idempotency_key="sync:1",
                snapshot_id="snapshot-1",
                event_cursor=None,
                mutations=(mutation, mutation),
                authority=authority(),
            )
