"""Injected provider transport boundary.

Transport implementations receive an opaque secret handle and resolve it only
while constructing the authenticated request. Provider adapters never hold raw
credential strings.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any, Protocol, runtime_checkable

from imbra.ops.secrets import SecretHandle


@runtime_checkable
class RawProviderTransport(Protocol):
    def stream(
        self,
        endpoint: str,
        payload: Mapping[str, Any],
        *,
        credential: SecretHandle | None,
        timeout_seconds: float,
    ) -> Iterable[Mapping[str, Any]]: ...
