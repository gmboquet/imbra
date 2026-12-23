"""Opaque secret handles and short-lived secret leases.

Configuration stores handles. Only a transport or authenticator receives a
lease, and the reference lease clears its private byte buffer on close.
"""

from __future__ import annotations

import secrets
import threading
from dataclasses import dataclass
from typing import Protocol, runtime_checkable


class SecretError(RuntimeError):
    """A secret handle could not be resolved safely."""


def _zero(buffer: bytearray) -> None:
    """Overwrite ``buffer`` in place so a secret does not linger in memory."""

    for index in range(len(buffer)):
        buffer[index] = 0


@dataclass(frozen=True)
class SecretHandle:
    backend: str
    name: str
    revision: int

    def __post_init__(self) -> None:
        if not self.backend or not self.name or self.revision < 1:
            raise ValueError("secret handles require backend, name, and positive revision")


class SecretLease:
    """A bounded in-memory copy whose repr never contains secret material."""

    __slots__ = ("_value", "_closed")

    def __init__(self, value: bytes | bytearray) -> None:
        if not value:
            raise SecretError("secret values must be non-empty")
        # ``bytearray(value)`` always copies, whether ``value`` is ``bytes`` or
        # ``bytearray``, so this lease never aliases a caller's or store's buffer.
        self._value = bytearray(value)
        self._closed = False

    def __enter__(self) -> SecretLease:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def __repr__(self) -> str:
        return "SecretLease(<redacted>)"

    def reveal(self) -> bytes:
        if self._closed:
            raise SecretError("secret lease is closed")
        return bytes(self._value)

    def close(self) -> None:
        if not self._closed:
            _zero(self._value)
            self._closed = True


@runtime_checkable
class SecretStore(Protocol):
    @property
    def backend_id(self) -> str: ...

    def put(self, name: str, value: bytes) -> SecretHandle: ...

    def resolve(self, handle: SecretHandle) -> SecretLease: ...

    def delete(self, handle: SecretHandle) -> None: ...


class InMemorySecretStore:
    """Deterministic local secret-store backend.

    ``put``/``resolve``/``delete`` serialize on an internal lock. Without it, two
    concurrent ``put`` calls for the same name race a read-then-write revision bump:
    both can compute the same next revision, one write silently clobbers the other's
    entry, and the losing caller's already-returned ``SecretHandle`` then resolves to
    a *different* caller's secret bytes (or, if a rotation's zeroization interleaves
    with a resolve's read, to a torn mix of live and zeroed bytes). That is a secret
    cross-contamination bug, not just a lost update, so this store cannot skip the
    lock the way a purely advisory cache could.
    """

    backend_id = "memory"

    def __init__(self) -> None:
        self._values: dict[str, tuple[int, bytearray]] = {}
        self._lock = threading.Lock()

    def put(self, name: str, value: bytes) -> SecretHandle:
        if not name or not value:
            raise SecretError("secret name and value are required")
        with self._lock:
            previous = self._values.get(name)
            revision = (previous[0] if previous is not None else 0) + 1
            if previous is not None:
                _zero(previous[1])
            self._values[name] = (revision, bytearray(value))
            return SecretHandle(self.backend_id, name, revision)

    def resolve(self, handle: SecretHandle) -> SecretLease:
        if handle.backend != self.backend_id:
            raise SecretError("secret handle belongs to another backend")
        with self._lock:
            current = self._values.get(handle.name)
            if current is None or current[0] != handle.revision:
                raise SecretError("secret handle is missing or stale")
            # Pass the stored bytearray directly: SecretLease.__init__ copies it
            # under this same lock, so there is no window where a concurrent put's
            # zeroization could tear a read, and no extra un-zeroizable ``bytes``
            # intermediate left for the garbage collector to hold onto.
            return SecretLease(current[1])

    def delete(self, handle: SecretHandle) -> None:
        with self._lock:
            current = self._values.get(handle.name)
            if current is None:
                return
            if handle.backend != self.backend_id or current[0] != handle.revision:
                raise SecretError("refusing to delete through a stale or foreign handle")
            _zero(current[1])
            del self._values[handle.name]

    @staticmethod
    def random_name(prefix: str = "credential") -> str:
        return f"{prefix}:{secrets.token_hex(12)}"
