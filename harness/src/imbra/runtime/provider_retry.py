"""Retry wrapping for provider adapters.

`ProviderErrorReceipt` already carries `retryable` and `retry_after_seconds`
signals -- every adapter in `imbra.ops.adapters` computes them on every error
path -- but nothing in the runtime ever reads those fields back. `ProviderSession`
turns any terminal `ERROR` event straight into a `PROVIDER_ERROR` session
result, retryable or not. This module closes that gap with a small decorator
that retries retryable failures before handing a stream back to a caller such
as `ProviderSession`.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass

from imbra.runtime.provider_protocol import (
    ProviderErrorReceipt,
    ProviderEvent,
    ProviderEventKind,
    ProviderRequest,
)

DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_BASE_DELAY_SECONDS = 1.0
DEFAULT_MAX_DELAY_SECONDS = 30.0


@dataclass(frozen=True)
class RetryPolicy:
    """Bounds retry attempts and the backoff applied between them."""

    max_attempts: int = DEFAULT_MAX_ATTEMPTS
    base_delay_seconds: float = DEFAULT_BASE_DELAY_SECONDS
    max_delay_seconds: float = DEFAULT_MAX_DELAY_SECONDS

    def __post_init__(self) -> None:
        if self.max_attempts < 1:
            raise ValueError("retry policy requires at least one attempt")
        if self.base_delay_seconds < 0 or self.max_delay_seconds < 0:
            raise ValueError("retry policy delays must be non-negative")
        if self.max_delay_seconds < self.base_delay_seconds:
            raise ValueError("retry policy max delay must be at least the base delay")

    def delay_seconds(self, attempt: int, error: ProviderErrorReceipt) -> float:
        """Delay to apply after a failed attempt.

        `attempt` is the 1-indexed count of the attempt that just failed. When
        the provider gave an explicit `retry_after_seconds`, that value wins
        (still capped at `max_delay_seconds`) rather than being overridden by
        a guessed backoff curve. Otherwise this falls back to exponential
        backoff from `base_delay_seconds`.
        """

        if error.retry_after_seconds is not None:
            return min(error.retry_after_seconds, self.max_delay_seconds)
        backoff = self.base_delay_seconds * (2 ** (attempt - 1))
        return min(backoff, self.max_delay_seconds)


def _terminal_error(events: tuple[ProviderEvent, ...]) -> ProviderErrorReceipt | None:
    if not events:
        return None
    last = events[-1]
    if last.kind == ProviderEventKind.ERROR:
        return last.error
    return None


class RetryingProviderAdapter:
    """Wraps a `ProviderAdapter`, retrying provider-reported retryable failures.

    Each call to the wrapped adapter's `stream` still produces a stream that
    conforms to the provider protocol (a single terminal event, `STOP` or
    `ERROR`). This wrapper never merges or mutates event sequences across
    attempts -- it simply reissues the identical request on a retryable
    `ERROR` terminal event, honoring `retry_after_seconds` when the provider
    supplied one, and returns whichever attempt's full event stream is final:
    the first success, or the last exhausted failure.
    """

    def __init__(
        self,
        adapter: object,
        *,
        policy: RetryPolicy | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if not hasattr(adapter, "stream") or not hasattr(adapter, "provider_id"):
            raise ValueError("RetryingProviderAdapter requires a ProviderAdapter")
        self._adapter = adapter
        self._policy = policy or RetryPolicy()
        self._sleep = sleep

    @property
    def provider_id(self) -> str:
        return self._adapter.provider_id

    def stream(self, request: ProviderRequest) -> tuple[ProviderEvent, ...]:
        attempt = 0
        while True:
            attempt += 1
            events = self._adapter.stream(request)
            error = _terminal_error(events)
            if error is None or not error.retryable or attempt >= self._policy.max_attempts:
                return events
            self._sleep(self._policy.delay_seconds(attempt, error))
