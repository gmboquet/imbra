"""Tests for imbra.runtime.provider_retry."""

from __future__ import annotations

import pytest

from imbra.runtime.provider_protocol import (
    ProviderErrorCode,
    ProviderErrorReceipt,
    ProviderEvent,
    ProviderEventKind,
    StopReason,
)
from imbra.runtime.provider_retry import (
    DEFAULT_MAX_ATTEMPTS,
    RetryingProviderAdapter,
    RetryPolicy,
)


def _stop_event(request_id: str = "r1", sequence: int = 1) -> ProviderEvent:
    return ProviderEvent(
        request_id=request_id, sequence=sequence, kind=ProviderEventKind.STOP, stop_reason=StopReason.END
    )


def _error_event(
    request_id: str = "r1", sequence: int = 1, *, retryable: bool, retry_after_seconds: float | None = None
) -> ProviderEvent:
    error = ProviderErrorReceipt(
        code=ProviderErrorCode.UNAVAILABLE,
        message="unavailable",
        retryable=retryable,
        retry_after_seconds=retry_after_seconds,
    )
    return ProviderEvent(request_id=request_id, sequence=sequence, kind=ProviderEventKind.ERROR, error=error)


class _FakeAdapter:
    def __init__(self, responses: list[tuple[ProviderEvent, ...]]) -> None:
        self._responses = list(responses)
        self.calls: list[object] = []

    @property
    def provider_id(self) -> str:
        return "fake-provider"

    def stream(self, request: object) -> tuple[ProviderEvent, ...]:
        self.calls.append(request)
        return self._responses[len(self.calls) - 1]


def _no_sleep(_: float) -> None:
    return None


def test_retries_a_retryable_error_and_returns_the_eventual_success() -> None:
    adapter = _FakeAdapter([(_error_event(retryable=True),), (_stop_event(),)])
    wrapper = RetryingProviderAdapter(adapter, sleep=_no_sleep)
    events = wrapper.stream(object())
    assert events == (_stop_event(),)
    assert len(adapter.calls) == 2


def test_never_retries_a_non_retryable_error() -> None:
    adapter = _FakeAdapter([(_error_event(retryable=False),)])
    wrapper = RetryingProviderAdapter(adapter, sleep=_no_sleep)
    events = wrapper.stream(object())
    assert events[0].kind is ProviderEventKind.ERROR
    assert len(adapter.calls) == 1


def test_stops_retrying_once_max_attempts_is_reached_and_returns_the_last_failure() -> None:
    responses = [(_error_event(retryable=True),) for _ in range(DEFAULT_MAX_ATTEMPTS)]
    adapter = _FakeAdapter(responses)
    wrapper = RetryingProviderAdapter(adapter, sleep=_no_sleep)
    events = wrapper.stream(object())
    assert events[0].kind is ProviderEventKind.ERROR
    assert len(adapter.calls) == DEFAULT_MAX_ATTEMPTS


def test_custom_policy_max_attempts_is_honored() -> None:
    responses = [(_error_event(retryable=True),) for _ in range(5)]
    adapter = _FakeAdapter(responses)
    wrapper = RetryingProviderAdapter(adapter, policy=RetryPolicy(max_attempts=2), sleep=_no_sleep)
    wrapper.stream(object())
    assert len(adapter.calls) == 2


def test_empty_event_stream_is_returned_without_retry() -> None:
    adapter = _FakeAdapter([()])
    wrapper = RetryingProviderAdapter(adapter, sleep=_no_sleep)
    events = wrapper.stream(object())
    assert events == ()
    assert len(adapter.calls) == 1


def test_success_on_first_attempt_never_sleeps_or_retries() -> None:
    sleep_calls: list[float] = []
    adapter = _FakeAdapter([(_stop_event(),)])
    wrapper = RetryingProviderAdapter(adapter, sleep=sleep_calls.append)
    events = wrapper.stream(object())
    assert events == (_stop_event(),)
    assert sleep_calls == []


def test_provider_id_is_delegated_to_the_wrapped_adapter() -> None:
    adapter = _FakeAdapter([(_stop_event(),)])
    wrapper = RetryingProviderAdapter(adapter)
    assert wrapper.provider_id == "fake-provider"


def test_requires_a_provider_adapter_shaped_object() -> None:
    with pytest.raises(ValueError, match="requires a ProviderAdapter"):
        RetryingProviderAdapter(object())


class TestRetryPolicy:
    def test_rejects_fewer_than_one_attempt(self) -> None:
        with pytest.raises(ValueError, match="at least one attempt"):
            RetryPolicy(max_attempts=0)

    def test_rejects_negative_delays(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            RetryPolicy(base_delay_seconds=-1)
        with pytest.raises(ValueError, match="non-negative"):
            RetryPolicy(max_delay_seconds=-1)

    def test_rejects_max_delay_below_base_delay(self) -> None:
        with pytest.raises(ValueError, match="max delay must be at least"):
            RetryPolicy(base_delay_seconds=5, max_delay_seconds=1)

    def test_provider_retry_after_seconds_wins_over_backoff_curve(self) -> None:
        policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=100.0)
        error = _error_event(retryable=True, retry_after_seconds=42.0).error
        assert policy.delay_seconds(1, error) == 42.0

    def test_provider_retry_after_seconds_is_capped_at_max_delay(self) -> None:
        policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=10.0)
        error = _error_event(retryable=True, retry_after_seconds=999.0).error
        assert policy.delay_seconds(1, error) == 10.0

    def test_exponential_backoff_when_no_retry_after_seconds_given(self) -> None:
        policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=100.0)
        error = _error_event(retryable=True).error
        assert policy.delay_seconds(1, error) == 1.0
        assert policy.delay_seconds(2, error) == 2.0
        assert policy.delay_seconds(3, error) == 4.0

    def test_exponential_backoff_is_capped_at_max_delay(self) -> None:
        policy = RetryPolicy(base_delay_seconds=1.0, max_delay_seconds=3.0)
        error = _error_event(retryable=True).error
        assert policy.delay_seconds(10, error) == 3.0
