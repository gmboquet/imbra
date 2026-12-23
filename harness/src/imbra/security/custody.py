"""A durable, cross-process :class:`~imbra.security.enforcement.AuditAnchorStore`.

``imbra.security.enforcement.InMemoryAuditAnchorStore`` demonstrates the
*trust boundary* -- the checkpoint anchor is a separate object from the
mutable audit backend -- but its own docstring is explicit that it "does
not survive process loss or a compromise of both stores" because it is a
plain in-process dict guarded by a ``threading.RLock``. That guard is
invisible to a second operating-system process: nothing stops two processes
holding independent ``InMemoryAuditAnchorStore`` instances from each
believing it holds the true head.

:class:`FileAuditAnchorStore` provides durable local checkpoint custody:

* every successful :meth:`~FileAuditAnchorStore.advance` writes one new,
  individually immutable file per ``(tenant_id, architecture_epoch)``
  directory, named by a strictly increasing on-disk index, written via
  write-to-temp-then-atomic-rename and then chmod'd read-only;
* the read-check-write compare-and-swap in :meth:`advance` is guarded by a
  portable, filesystem-level mutex (an atomically created lock directory)
  that serializes real operating-system processes, not just threads in one
  interpreter -- two separate Python processes pointed at the same
  directory genuinely cannot race past each other; and
* :meth:`latest` is a lock-free read of whatever immutable file currently
  has the highest index, so another process can inspect the checkpoint
  without sharing memory, a socket, or an RPC with the writer.

A local process with filesystem permissions can still change or remove local
files. That limitation is part of the declared local-storage threat model; an
external custodian, WORM appliance, or transparency-log service is not a
requirement. A crashed lock holder leaves a stale lock directory behind for a
human or ops process to clear because lease/heartbeat takeover is not
implemented.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from imbra.language import canonical_json, semantic_hash
from imbra.security.core import SecurityError, SignatureEnvelope
from imbra.security.enforcement import AuditCheckpoint

_CHECKPOINT_GLOB = "checkpoint-*.json"
_CHECKPOINT_NAME = "checkpoint-{index:012d}.json"
_LOCK_NAME = ".anchor.lock"


def _parse_time(value: str) -> datetime:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise SecurityError("durable anchor timestamps must be UTC RFC3339 values")
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise SecurityError("durable anchor timestamps must be UTC RFC3339 values") from error
    if parsed.tzinfo != UTC:
        raise SecurityError("durable anchor timestamps must be UTC")
    return parsed


@contextmanager
def _directory_lock(lock_path: Path, *, timeout: float, poll_interval: float = 0.005) -> Iterator[None]:
    """A portable cross-process mutex using an atomically created directory.

    ``Path.mkdir()`` on an already-existing path raises ``FileExistsError``
    atomically at the filesystem/OS level on every platform this project
    targets, which makes it a reliable lock primitive without any
    platform-specific locking module. There is no staleness detection: a
    process that crashes while holding the lock leaves ``lock_path``
    behind, and every future caller blocks until it is removed by hand.
    """

    deadline = time.monotonic() + timeout
    while True:
        try:
            lock_path.mkdir()
            break
        except FileExistsError:
            if time.monotonic() >= deadline:
                raise SecurityError(
                    "timed out waiting for the durable audit anchor lock "
                    f"({lock_path}); a prior holder may have crashed while holding it"
                ) from None
            time.sleep(poll_interval)
    try:
        yield
    finally:
        try:
            lock_path.rmdir()
        except OSError:
            pass


def _checkpoint_to_json(checkpoint: AuditCheckpoint) -> str:
    return canonical_json(checkpoint)


def _checkpoint_from_json(data: str) -> AuditCheckpoint:
    try:
        parsed = json.loads(data)
        signature_fields = parsed["signature"]
        signature = SignatureEnvelope(
            subject_digest=signature_fields["subject_digest"],
            key_id=signature_fields["key_id"],
            tenant_id=signature_fields["tenant_id"],
            purpose=signature_fields["purpose"],
            architecture_epoch=signature_fields["architecture_epoch"],
            signed_at=signature_fields["signed_at"],
            signature_base64=signature_fields["signature_base64"],
        )
        return AuditCheckpoint(
            tenant_id=parsed["tenant_id"],
            architecture_epoch=parsed["architecture_epoch"],
            length=parsed["length"],
            head_digest=parsed["head_digest"],
            created_at=parsed["created_at"],
            signature=signature,
        )
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
        raise SecurityError("durable anchor checkpoint file is malformed") from error


class FileAuditAnchorStore:
    """Durable, cross-process ``AuditAnchorStore`` backed by immutable checkpoint files.

    Structurally satisfies
    :class:`~imbra.security.enforcement.AuditAnchorStore` (``latest``,
    ``advance``), so it is a drop-in replacement for
    ``InMemoryAuditAnchorStore`` wherever an
    :class:`~imbra.security.enforcement.AnchoredAuditLog` is constructed.
    """

    def __init__(self, root: str | Path, *, lock_timeout_seconds: float = 5.0) -> None:
        if lock_timeout_seconds <= 0:
            raise SecurityError("durable anchor lock timeout must be positive")
        self._root = Path(root)
        self._root.mkdir(parents=True, exist_ok=True)
        self._lock_timeout = lock_timeout_seconds

    def _directory(self, tenant_id: str, architecture_epoch: str) -> Path:
        token = semantic_hash({"tenant_id": tenant_id, "architecture_epoch": architecture_epoch})
        directory = self._root / token
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    @staticmethod
    def _existing_indices(directory: Path) -> list[int]:
        indices = []
        for path in directory.glob(_CHECKPOINT_GLOB):
            try:
                indices.append(int(path.stem.rsplit("-", 1)[1]))
            except (IndexError, ValueError):
                continue
        return sorted(indices)

    def _read(self, directory: Path) -> AuditCheckpoint | None:
        indices = self._existing_indices(directory)
        if not indices:
            return None
        path = directory / _CHECKPOINT_NAME.format(index=indices[-1])
        return _checkpoint_from_json(path.read_text())

    def latest(
        self,
        *,
        tenant_id: str,
        architecture_epoch: str,
    ) -> AuditCheckpoint | None:
        directory = self._directory(tenant_id, architecture_epoch)
        return self._read(directory)

    def advance(
        self,
        checkpoint: AuditCheckpoint,
        *,
        expected: AuditCheckpoint | None,
    ) -> None:
        if not isinstance(checkpoint, AuditCheckpoint):
            raise SecurityError("audit anchor requires a signed checkpoint")
        directory = self._directory(checkpoint.tenant_id, checkpoint.architecture_epoch)
        lock_path = directory / _LOCK_NAME
        with _directory_lock(lock_path, timeout=self._lock_timeout):
            current = self._read(directory)
            if (current is None) != (expected is None) or (
                current is not None
                and expected is not None
                and current.subject_digest != expected.subject_digest
            ):
                raise SecurityError("audit anchor changed concurrently")
            if current is not None:
                if _parse_time(checkpoint.created_at) <= _parse_time(current.created_at):
                    raise SecurityError("audit anchor time must advance monotonically")
                if checkpoint.length < current.length:
                    raise SecurityError("audit anchor length cannot move backwards")
                if checkpoint.length == current.length and checkpoint.head_digest != current.head_digest:
                    raise SecurityError("audit anchor cannot replace an anchored head")
            indices = self._existing_indices(directory)
            next_index = (indices[-1] + 1) if indices else 0
            self._write(directory, next_index, checkpoint)

    @staticmethod
    def _write(directory: Path, index: int, checkpoint: AuditCheckpoint) -> None:
        final_path = directory / _CHECKPOINT_NAME.format(index=index)
        tmp_path = directory / f".tmp-{index:012d}-{os.getpid()}"
        tmp_path.write_text(_checkpoint_to_json(checkpoint))
        os.replace(tmp_path, final_path)
        os.chmod(final_path, 0o444)


__all__ = ["FileAuditAnchorStore"]
