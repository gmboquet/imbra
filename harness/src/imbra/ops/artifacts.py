"""Atomic content-addressed artifact storage."""

from __future__ import annotations

import hashlib
import os
import tempfile
from pathlib import Path

from imbra.language import ArtifactRef


class ArtifactStore:
    """Filesystem reference backend; production object stores preserve this contract."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def put_bytes(
        self,
        data: bytes,
        *,
        schema_id: str,
        schema_version: str = "1.0.0",
        media_type: str = "application/octet-stream",
        artifact_id: str | None = None,
    ) -> ArtifactRef:
        digest = hashlib.sha256(data).hexdigest()
        destination = self._path(digest)
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            existing = destination.read_bytes()
            if hashlib.sha256(existing).hexdigest() != digest:
                raise OSError("content-addressed artifact is corrupt")
        else:
            handle, temporary = tempfile.mkstemp(prefix=".put-", dir=destination.parent)
            try:
                with os.fdopen(handle, "wb") as stream:
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, destination)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
        return ArtifactRef(
            artifact_id=artifact_id or f"sha256:{digest}",
            schema_id=schema_id,
            schema_version=schema_version,
            content_sha256=digest,
            media_type=media_type,
            size_bytes=len(data),
        )

    def get_bytes(self, reference: ArtifactRef) -> bytes:
        data = self._path(reference.content_sha256).read_bytes()
        if hashlib.sha256(data).hexdigest() != reference.content_sha256:
            raise OSError("artifact digest mismatch")
        if reference.size_bytes is not None and len(data) != reference.size_bytes:
            raise OSError("artifact size mismatch")
        return data

    def contains(self, reference: ArtifactRef) -> bool:
        """Return whether ``reference`` is admitted, raising rather than hiding tampering.

        A missing file is a legitimate "no" -- the object was simply never written.
        A file that exists under the digest's own path but whose bytes no longer
        hash to that digest is not a "no": it is on-disk corruption or tampering,
        the same condition :meth:`get_bytes` and :meth:`put_bytes` already refuse
        to trust silently. Folding that case into ``False`` would tell a caller an
        object needs (re-)writing when it actually needs investigating -- and a
        subsequent ``put_bytes`` for that same digest would then raise anyway, so
        the ``False`` here was never actionable, only misleading. Existence and
        integrity are different questions; only the first one may answer ``False``.
        """

        path = self._path(reference.content_sha256)
        if not path.is_file():
            return False
        if hashlib.sha256(path.read_bytes()).hexdigest() != reference.content_sha256:
            raise OSError("content-addressed artifact is corrupt")
        return True

    def _path(self, digest: str) -> Path:
        if len(digest) != 64 or any(character not in "0123456789abcdef" for character in digest):
            raise ValueError("artifact digest must be lowercase SHA-256")
        return self.root / digest[:2] / digest[2:4] / digest
