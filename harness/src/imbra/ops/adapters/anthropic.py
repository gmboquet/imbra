"""Messages wire adapter with an injected, credential-owning transport."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from imbra.ops.adapters.sse import json_object
from imbra.ops.adapters.transport import RawProviderTransport
from imbra.ops.provider_config import ProviderEndpoint, ProviderKind
from imbra.runtime.provider_protocol import (
    MessageRole,
    ProviderAdapter,
    ProviderErrorCode,
    ProviderErrorReceipt,
    ProviderEvent,
    ProviderEventKind,
    ProviderMessage,
    ProviderRequest,
    StopReason,
    TextBlock,
    ToolUseBlock,
    UsageReceipt,
)
from imbra.runtime.task.toolcall import ToolCall, ToolSpec


def map_anthropic_stop(value: str | None) -> StopReason:
    if value == "tool_use":
        return StopReason.TOOL_USE
    if value == "max_tokens":
        return StopReason.MAX_TOKENS
    if value in {"end_turn", "stop_sequence"}:
        return StopReason.END
    raise ValueError("unknown provider stop reason")


def _error_code(value: Mapping[str, Any]) -> ProviderErrorCode:
    status = int(value.get("status") or 0)
    code = str(value.get("type") or value.get("code") or "").lower()
    if status == 401 or "authentication" in code:
        return ProviderErrorCode.AUTHENTICATION
    if status == 403 or "permission" in code:
        return ProviderErrorCode.AUTHORIZATION
    if status == 429 or "rate" in code:
        return ProviderErrorCode.RATE_LIMITED
    if status in {408, 504} or "timeout" in code:
        return ProviderErrorCode.TIMEOUT
    if status >= 500 or "overloaded" in code:
        return ProviderErrorCode.UNAVAILABLE
    return ProviderErrorCode.INVALID_REQUEST


def _tool_schema(tool: ToolSpec) -> dict[str, Any]:
    return {
        "name": tool.name,
        "description": f"Imbra capability {tool.name}",
        "input_schema": {
            "type": "object",
            "properties": {name: {} for name in tool.args},
            "required": list(tool.required or ()),
            "additionalProperties": False,
        },
    }


def to_anthropic_messages(messages: tuple[ProviderMessage, ...]) -> tuple[str | None, list[dict[str, Any]]]:
    system: list[str] = []
    output: list[dict[str, Any]] = []
    for message in messages:
        if message.role == MessageRole.SYSTEM:
            system.extend(block.text for block in message.content if isinstance(block, TextBlock))
            continue
        role = "assistant" if message.role == MessageRole.ASSISTANT else "user"
        content: list[dict[str, Any]] = []
        for block in message.content:
            if isinstance(block, TextBlock):
                content.append({"type": "text", "text": block.text})
            elif isinstance(block, ToolUseBlock):
                content.append(
                    {
                        "type": "tool_use",
                        "id": block.call.call_id or block.call.identity,
                        "name": block.call.tool,
                        "input": block.call.args,
                    }
                )
            else:
                content.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": block.call_id,
                        "content": block.projection or f"[artifact:{block.output.artifact_id}]",  # type: ignore[union-attr]
                        "is_error": block.is_error,
                    }
                )
        if output and output[-1]["role"] == role:
            output[-1]["content"].extend(content)
        else:
            output.append({"role": role, "content": content})
    return ("\n\n".join(system) or None, output)


class AnthropicAdapter(ProviderAdapter):
    """Normalize Messages streaming events without importing an SDK."""

    def __init__(self, config: ProviderEndpoint, transport: RawProviderTransport) -> None:
        if config.kind != ProviderKind.ANTHROPIC:
            raise ValueError("The Messages adapter requires a matching endpoint")
        self.config = config
        self.transport = transport

    @property
    def provider_id(self) -> str:
        return self.config.provider_id

    def stream(self, request: ProviderRequest) -> tuple[ProviderEvent, ...]:
        if request.provider_id != self.provider_id:
            raise ValueError("provider request targets another adapter")
        system, messages = to_anthropic_messages(request.messages)
        payload: dict[str, Any] = {
            "model": request.model,
            "messages": messages,
            "tools": [_tool_schema(tool) for tool in request.tools],
            "max_tokens": min(request.max_output_tokens, self.config.max_output_tokens),
            "stream": True,
        }
        if system:
            payload["system"] = system
        if request.temperature is not None:
            payload["temperature"] = request.temperature
        events: list[ProviderEvent] = []
        blocks: dict[int, dict[str, Any]] = {}
        partial_json: dict[int, str] = {}
        usage = UsageReceipt()
        stop = None
        ended = False
        input_reported = output_reported = False

        def emit(kind: ProviderEventKind, **values: Any) -> None:
            events.append(ProviderEvent(request.request_id, len(events) + 1, kind, **values))

        try:
            raw_events = self.transport.stream(
                self.config.endpoint,
                payload,
                credential=self.config.credential,
                timeout_seconds=min(request.deadline_seconds, self.config.request_timeout_seconds),
            )
            for raw in raw_events:
                if ended:
                    raise ValueError("unexpected data after message_stop")
                kind = raw.get("type")
                if kind == "message_stop":
                    ended = True
                if kind == "error":
                    detail = raw.get("error")
                    message = detail.get("message") if isinstance(detail, Mapping) else None
                    error = detail if isinstance(detail, Mapping) else {}
                    code = _error_code(error)
                    emit(
                        ProviderEventKind.ERROR,
                        error=ProviderErrorReceipt(
                            code,
                            str(message or "provider error"),
                            retryable=code
                            in {
                                ProviderErrorCode.RATE_LIMITED,
                                ProviderErrorCode.TIMEOUT,
                                ProviderErrorCode.UNAVAILABLE,
                            },
                            status_code=int(error["status"]) if error.get("status") else None,
                            retry_after_seconds=(
                                float(error["retry_after_seconds"])
                                if error.get("retry_after_seconds") is not None
                                else None
                            ),
                            provider_code=str(error.get("type")) if error.get("type") else None,
                        ),
                    )
                    return tuple(events)
                if kind == "message_start":
                    message = raw.get("message")
                    raw_usage = message.get("usage") if isinstance(message, Mapping) else None
                    if isinstance(raw_usage, Mapping):
                        input_reported = "input_tokens" in raw_usage
                        usage = UsageReceipt(input_tokens=raw_usage.get("input_tokens", 0))
                elif kind == "content_block_start":
                    index = int(raw.get("index", 0))
                    block = raw.get("content_block")
                    if isinstance(block, Mapping):
                        blocks[index] = dict(block)
                        if block.get("type") == "tool_use":
                            partial_json[index] = ""
                elif kind == "content_block_delta":
                    index = int(raw.get("index", 0))
                    delta = raw.get("delta")
                    if isinstance(delta, Mapping) and delta.get("type") == "text_delta":
                        text = str(delta.get("text") or "")
                        if text:
                            emit(ProviderEventKind.TEXT_DELTA, text=text)
                    elif isinstance(delta, Mapping) and delta.get("type") == "input_json_delta":
                        partial_json[index] = partial_json.get(index, "") + str(delta.get("partial_json") or "")
                elif kind == "content_block_stop":
                    index = int(raw.get("index", 0))
                    block = blocks.get(index, {})
                    if block.get("type") == "tool_use":
                        try:
                            arguments = json_object((partial_json.get(index) or "{}").encode())
                        except ValueError as error:
                            emit(
                                ProviderEventKind.ERROR,
                                error=ProviderErrorReceipt(ProviderErrorCode.MALFORMED_RESPONSE, str(error)),
                            )
                            return tuple(events)
                        emit(
                            ProviderEventKind.TOOL_CALL,
                            tool_call=ToolCall(
                                str(block.get("name") or ""),
                                arguments,
                                call_id=str(block.get("id") or f"call:{index}"),
                            ),
                        )
                elif kind == "message_delta":
                    delta = raw.get("delta")
                    raw_usage = raw.get("usage")
                    if isinstance(delta, Mapping) and delta.get("stop_reason"):
                        stop = map_anthropic_stop(str(delta["stop_reason"]))
                    if isinstance(raw_usage, Mapping):
                        output_reported = "output_tokens" in raw_usage
                        usage = UsageReceipt(
                            input_tokens=usage.input_tokens,
                            output_tokens=raw_usage.get("output_tokens", 0),
                            tool_calls=sum(1 for block in blocks.values() if block.get("type") == "tool_use"),
                        )
            if request.budget.tokens and not (input_reported and output_reported):
                raise ValueError("provider did not report usage")
            if not ended or stop is None:
                raise ValueError("incomplete provider stream")
        except (ValueError, TypeError, KeyError, AttributeError, RecursionError, OverflowError):
            emit(
                ProviderEventKind.ERROR,
                error=ProviderErrorReceipt(
                    ProviderErrorCode.MALFORMED_RESPONSE, "Invalid or incomplete provider stream."
                ),
            )
            return tuple(events)
        except OSError:
            emit(
                ProviderEventKind.ERROR,
                error=ProviderErrorReceipt(
                    ProviderErrorCode.UNAVAILABLE, "Provider connection failed.", retryable=True
                ),
            )
            return tuple(events)
        emit(ProviderEventKind.USAGE, usage=usage)
        emit(ProviderEventKind.STOP, stop_reason=stop)
        return tuple(events)
