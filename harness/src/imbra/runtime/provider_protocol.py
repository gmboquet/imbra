"""Provider-neutral model invocation, streaming, and receipt contracts.

Provider wire formats are an Ops concern. Runtime consumes this closed event
vocabulary so a session can change providers without changing its execution or
checkpoint semantics.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Protocol, runtime_checkable

from imbra.language import ArtifactRef, Authority, ResourceBudget, semantic_hash
from imbra.language.canonical import encode_bytes
from imbra.language.model import json_value
from imbra.runtime.task.toolcall import ToolCall, ToolSpec

PROVIDER_PROTOCOL_VERSION = "1.0.0"
MAX_PROJECTED_TEXT_CHARS = 1_000_000


class ProviderProtocolError(ValueError):
    """A provider request or event violated the normalized contract."""


class MessageRole(StrEnum):
    SYSTEM = "system"
    USER = "user"
    ASSISTANT = "assistant"
    TOOL = "tool"


class StopReason(StrEnum):
    END = "end"
    TOOL_USE = "tool_use"
    MAX_TOKENS = "max_tokens"
    CANCELLED = "cancelled"
    ERROR = "error"


class ProviderEventKind(StrEnum):
    TEXT_DELTA = "text_delta"
    TOOL_CALL = "tool_call"
    USAGE = "usage"
    STOP = "stop"
    ERROR = "error"


class ProviderErrorCode(StrEnum):
    AUTHENTICATION = "authentication"
    AUTHORIZATION = "authorization"
    INVALID_REQUEST = "invalid_request"
    RATE_LIMITED = "rate_limited"
    UNAVAILABLE = "unavailable"
    TIMEOUT = "timeout"
    CANCELLED = "cancelled"
    MALFORMED_RESPONSE = "malformed_response"
    INTERNAL = "internal"


def _required(value: str, label: str) -> None:
    if not value or not value.strip():
        raise ProviderProtocolError(f"{label} must be non-empty")


def _json(value: Any, label: str) -> None:
    try:
        encode_bytes(json_value(value))
    except (TypeError, ValueError) as error:
        raise ProviderProtocolError(f"{label} must be a canonical JSON value") from error


@dataclass(frozen=True)
class TextBlock:
    text: str

    def __post_init__(self) -> None:
        if not self.text:
            raise ProviderProtocolError("text blocks must be non-empty")
        if len(self.text) > MAX_PROJECTED_TEXT_CHARS:
            raise ProviderProtocolError("projected provider text exceeds the protocol limit")


@dataclass(frozen=True)
class ToolUseBlock:
    call: ToolCall


@dataclass(frozen=True)
class ToolResultBlock:
    call_id: str
    output: ArtifactRef | None = None
    projection: str = ""
    is_error: bool = False

    def __post_init__(self) -> None:
        _required(self.call_id, "tool result call_id")
        if self.output is None and not self.projection:
            raise ProviderProtocolError("tool results require an artifact or bounded projection")
        if len(self.projection) > MAX_PROJECTED_TEXT_CHARS:
            raise ProviderProtocolError("tool result projection exceeds the protocol limit")


ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock


@dataclass(frozen=True)
class ProviderMessage:
    role: MessageRole
    content: tuple[ContentBlock, ...]

    def __post_init__(self) -> None:
        if not self.content:
            raise ProviderProtocolError("provider messages must not be empty")
        if self.role == MessageRole.TOOL and any(not isinstance(item, ToolResultBlock) for item in self.content):
            raise ProviderProtocolError("tool messages may contain only tool results")


@dataclass(frozen=True)
class UsageReceipt:
    input_tokens: int = 0
    output_tokens: int = 0
    cached_input_tokens: int = 0
    tool_calls: int = 0
    cost: float = 0.0
    estimated: bool = False

    def __post_init__(self) -> None:
        for name in ("input_tokens", "output_tokens", "cached_input_tokens", "tool_calls"):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ProviderProtocolError(f"{name} must be a non-negative integer")
        if not math.isfinite(self.cost) or self.cost < 0:
            raise ProviderProtocolError("usage cost must be finite and non-negative")
        if self.cached_input_tokens > self.input_tokens:
            raise ProviderProtocolError("cached input tokens cannot exceed input tokens")

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.output_tokens

    def plus(self, other: UsageReceipt) -> UsageReceipt:
        return UsageReceipt(
            input_tokens=self.input_tokens + other.input_tokens,
            output_tokens=self.output_tokens + other.output_tokens,
            cached_input_tokens=self.cached_input_tokens + other.cached_input_tokens,
            tool_calls=self.tool_calls + other.tool_calls,
            cost=self.cost + other.cost,
            estimated=self.estimated or other.estimated,
        )


@dataclass(frozen=True)
class ProviderErrorReceipt:
    code: ProviderErrorCode
    message: str
    retryable: bool = False
    status_code: int | None = None
    retry_after_seconds: float | None = None
    provider_code: str | None = None

    def __post_init__(self) -> None:
        _required(self.message, "provider error message")
        if self.status_code is not None and not 100 <= self.status_code <= 599:
            raise ProviderProtocolError("provider status code is invalid")
        if self.retry_after_seconds is not None and (
            not math.isfinite(self.retry_after_seconds) or self.retry_after_seconds < 0
        ):
            raise ProviderProtocolError("retry_after_seconds must be finite and non-negative")


@dataclass(frozen=True)
class ProviderRequest:
    request_id: str
    provider_id: str
    model: str
    messages: tuple[ProviderMessage, ...]
    tools: tuple[ToolSpec, ...]
    authority: Authority
    budget: ResourceBudget
    context_artifacts: tuple[ArtifactRef, ...] = ()
    max_output_tokens: int = 1
    temperature: float | None = None
    deadline_seconds: float = 30.0
    schema_version: str = PROVIDER_PROTOCOL_VERSION

    def __post_init__(self) -> None:
        for value, label in (
            (self.request_id, "request_id"),
            (self.provider_id, "provider_id"),
            (self.model, "model"),
        ):
            _required(value, label)
        if not self.messages:
            raise ProviderProtocolError("provider requests require a context projection")
        if self.max_output_tokens < 1:
            raise ProviderProtocolError("max_output_tokens must be positive")
        if self.budget.tokens and self.max_output_tokens > self.budget.tokens:
            raise ProviderProtocolError("requested output tokens exceed the allocated token budget")
        if self.temperature is not None and (
            not math.isfinite(self.temperature) or not 0 <= self.temperature <= 2
        ):
            raise ProviderProtocolError("temperature must be finite and between zero and two")
        if not math.isfinite(self.deadline_seconds) or self.deadline_seconds <= 0:
            raise ProviderProtocolError("provider deadline must be finite and positive")
        if len({tool.name for tool in self.tools}) != len(self.tools):
            raise ProviderProtocolError("provider tool names must be unique")
        for tool in self.tools:
            if not set(tool.effects) <= set(self.authority.allowed_effects):
                raise ProviderProtocolError(f"tool {tool.name!r} exceeds request authority")
        if self.schema_version != PROVIDER_PROTOCOL_VERSION:
            raise ProviderProtocolError(f"unsupported provider protocol {self.schema_version}")

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True)
class ProviderEvent:
    request_id: str
    sequence: int
    kind: ProviderEventKind
    text: str | None = None
    tool_call: ToolCall | None = None
    usage: UsageReceipt | None = None
    stop_reason: StopReason | None = None
    error: ProviderErrorReceipt | None = None

    def __post_init__(self) -> None:
        _required(self.request_id, "event request_id")
        if self.sequence < 1:
            raise ProviderProtocolError("event sequence must be positive")
        values = {
            ProviderEventKind.TEXT_DELTA: self.text,
            ProviderEventKind.TOOL_CALL: self.tool_call,
            ProviderEventKind.USAGE: self.usage,
            ProviderEventKind.STOP: self.stop_reason,
            ProviderEventKind.ERROR: self.error,
        }
        if values[self.kind] is None or any(value is not None for kind, value in values.items() if kind != self.kind):
            raise ProviderProtocolError("provider event payload does not match its kind")
        if self.kind == ProviderEventKind.TEXT_DELTA and not self.text:
            raise ProviderProtocolError("text deltas must be non-empty")


@dataclass(frozen=True)
class ProviderCompletion:
    request_id: str
    content: tuple[ContentBlock, ...]
    stop_reason: StopReason
    usage: UsageReceipt
    error: ProviderErrorReceipt | None = None

    def __post_init__(self) -> None:
        _required(self.request_id, "completion request_id")
        if self.stop_reason == StopReason.ERROR and self.error is None:
            raise ProviderProtocolError("error completions require an error receipt")
        if self.error is not None and self.stop_reason != StopReason.ERROR:
            raise ProviderProtocolError("only error completions may contain an error receipt")


def assemble_events(request_id: str, events: tuple[ProviderEvent, ...]) -> ProviderCompletion:
    """Validate a stream and assemble its normalized terminal completion."""

    if not events:
        raise ProviderProtocolError("provider stream was empty")
    if any(event.request_id != request_id for event in events):
        raise ProviderProtocolError("provider stream changed request identity")
    if tuple(event.sequence for event in events) != tuple(range(1, len(events) + 1)):
        raise ProviderProtocolError("provider event sequence is not contiguous")
    terminal = [event for event in events if event.kind in {ProviderEventKind.STOP, ProviderEventKind.ERROR}]
    if len(terminal) != 1 or terminal[0] is not events[-1]:
        raise ProviderProtocolError("provider stream requires exactly one final terminal event")
    text = "".join(event.text or "" for event in events if event.kind == ProviderEventKind.TEXT_DELTA)
    calls = tuple(
        ToolUseBlock(event.tool_call)
        for event in events
        if event.kind == ProviderEventKind.TOOL_CALL and event.tool_call is not None
    )
    usage = UsageReceipt()
    for event in events:
        if event.usage is not None:
            usage = event.usage
    content: tuple[ContentBlock, ...] = ((TextBlock(text),) if text else ()) + calls
    last = events[-1]
    if last.kind == ProviderEventKind.ERROR:
        return ProviderCompletion(request_id, content, StopReason.ERROR, usage, last.error)
    return ProviderCompletion(request_id, content, last.stop_reason or StopReason.END, usage)


@runtime_checkable
class ProviderAdapter(Protocol):
    """A replaceable adapter whose only output is normalized provider events."""

    @property
    def provider_id(self) -> str: ...

    def stream(self, request: ProviderRequest) -> tuple[ProviderEvent, ...]: ...
