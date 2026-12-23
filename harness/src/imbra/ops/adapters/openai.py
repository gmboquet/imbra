"""Chat Completions wire adapter with an injected, credential-owning transport."""

from __future__ import annotations

import json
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
    ToolResultBlock,
    ToolUseBlock,
    UsageReceipt,
)
from imbra.runtime.task.toolcall import ToolCall, ToolSpec


def map_openai_stop(value: str | None) -> StopReason:
    if value in {"tool_calls", "function_call"}:
        return StopReason.TOOL_USE
    if value == "length":
        return StopReason.MAX_TOKENS
    if value == "stop":
        return StopReason.END
    raise ValueError("unrecognized provider stop reason")


def _error_code(value: Mapping[str, Any]) -> ProviderErrorCode:
    status = int(value.get("status") or 0)
    code = str(value.get("code") or "").lower()
    if status == 401 or "authenticat" in code:
        return ProviderErrorCode.AUTHENTICATION
    if status == 403 or "permission" in code:
        return ProviderErrorCode.AUTHORIZATION
    if status == 429 or "rate" in code:
        return ProviderErrorCode.RATE_LIMITED
    if status in {408, 504} or "timeout" in code:
        return ProviderErrorCode.TIMEOUT
    if status >= 500:
        return ProviderErrorCode.UNAVAILABLE
    return ProviderErrorCode.INVALID_REQUEST


def _tool_schema(tool: ToolSpec) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": tool.name,
            "description": f"Imbra capability {tool.name}",
            "parameters": {
                "type": "object",
                "properties": {name: {} for name in tool.args},
                "required": list(tool.required or ()),
                "additionalProperties": False,
            },
        },
    }


def to_openai_messages(messages: tuple[ProviderMessage, ...]) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for message in messages:
        if message.role == MessageRole.TOOL:
            for block in message.content:
                assert isinstance(block, ToolResultBlock)
                output.append(
                    {
                        "role": "tool",
                        "tool_call_id": block.call_id,
                        "content": block.projection or f"[artifact:{block.output.artifact_id}]",  # type: ignore[union-attr]
                    }
                )
            continue
        text = "".join(block.text for block in message.content if isinstance(block, TextBlock))
        calls = [
            {
                "id": block.call.call_id or block.call.identity,
                "type": "function",
                "function": {
                    "name": block.call.tool,
                    "arguments": json.dumps(block.call.args, sort_keys=True, separators=(",", ":")),
                },
            }
            for block in message.content
            if isinstance(block, ToolUseBlock)
        ]
        item: dict[str, Any] = {"role": message.role.value, "content": text or None}
        if calls:
            item["tool_calls"] = calls
        output.append(item)
    return output


class OpenAIAdapter(ProviderAdapter):
    """Normalize Chat Completions streaming chunks without importing an SDK."""

    def __init__(self, config: ProviderEndpoint, transport: RawProviderTransport) -> None:
        if config.kind != ProviderKind.OPENAI:
            raise ValueError("The Chat Completions adapter requires a matching endpoint")
        self.config = config
        self.transport = transport

    @property
    def provider_id(self) -> str:
        return self.config.provider_id

    def stream(self, request: ProviderRequest) -> tuple[ProviderEvent, ...]:
        if request.provider_id != self.provider_id:
            raise ValueError("provider request targets another adapter")
        payload = {
            "model": request.model,
            "messages": to_openai_messages(request.messages),
            "max_tokens": min(request.max_output_tokens, self.config.max_output_tokens),
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        if request.tools:
            payload["tools"] = [_tool_schema(tool) for tool in request.tools]
        if request.temperature is not None:
            payload["temperature"] = request.temperature
        events: list[ProviderEvent] = []
        tool_calls: dict[int, dict[str, str]] = {}
        usage = None
        stop = None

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
                if isinstance(raw.get("error"), Mapping):
                    error = raw["error"]
                    emit(
                        ProviderEventKind.ERROR,
                        error=ProviderErrorReceipt(
                            _error_code(error),
                            str(error.get("message") or "provider error"),
                            retryable=bool(error.get("retryable", False))
                            or _error_code(error)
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
                            provider_code=str(error.get("code")) if error.get("code") else None,
                        ),
                    )
                    return tuple(events)
                raw_usage = raw.get("usage")
                if isinstance(raw_usage, Mapping):
                    details = raw_usage.get("prompt_tokens_details") or {}
                    usage = UsageReceipt(
                        input_tokens=raw_usage.get("prompt_tokens", raw_usage.get("input_tokens")),
                        output_tokens=raw_usage.get("completion_tokens", raw_usage.get("output_tokens")),
                        cached_input_tokens=details.get("cached_tokens", raw_usage.get("cached_tokens", 0)),
                        tool_calls=len(tool_calls),
                    )
                choices = raw.get("choices")
                if choices == [] and raw_usage is not None:
                    continue
                if (
                    stop is not None
                    or not isinstance(choices, list)
                    or len(choices) != 1
                    or not isinstance(choices[0], Mapping)
                    or choices[0].get("index", 0) != 0
                ):
                    raise ValueError("expected a single unfinished stream")
                choice = choices[0]
                delta = choice.get("delta")
                if isinstance(delta, Mapping):
                    text = delta.get("content")
                    if isinstance(text, str) and text:
                        emit(ProviderEventKind.TEXT_DELTA, text=text)
                    raw_calls = delta.get("tool_calls")
                    if raw_calls is not None:
                        if not isinstance(raw_calls, list):
                            raise ValueError("invalid tool proposal")
                        for raw_call in raw_calls:
                            index = raw_call.get("index")
                            if type(index) is not int or not 0 <= index < 128:
                                raise ValueError("invalid tool call index")
                            partial = tool_calls.setdefault(index, {"id": "", "name": "", "arguments": ""})
                            function = raw_call.get("function") or {}
                            for key, value in (("id", raw_call.get("id")), ("name", function.get("name"))):
                                if value is not None:
                                    if not isinstance(value, str) or partial[key] not in ("", value):
                                        raise ValueError("tool identity changed during streaming")
                                    partial[key] = value
                            partial["arguments"] += function.get("arguments", "")
                if choice.get("finish_reason"):
                    stop = map_openai_stop(choice["finish_reason"])
            if stop is None or (usage is None and request.budget.tokens):
                raise ValueError("missing finish reason or required token accounting")
            if stop != StopReason.MAX_TOKENS:
                if bool(tool_calls) != (stop == StopReason.TOOL_USE) or not (tool_calls or events):
                    raise ValueError("inconsistent provider stop reason")
                for index, item in sorted(tool_calls.items()):
                    if not item["name"] or not item["id"]:
                        raise ValueError("tool identity missing")
                    arguments = json_object(item["arguments"].encode())
                    emit(ProviderEventKind.TOOL_CALL, tool_call=ToolCall(item["name"], arguments, call_id=item["id"]))
        except (ValueError, KeyError, AttributeError, TypeError, RecursionError, OverflowError):
            emit(
                ProviderEventKind.ERROR,
                error=ProviderErrorReceipt(
                    ProviderErrorCode.MALFORMED_RESPONSE, "Invalid or incomplete provider stream."
                ),
            )
            return tuple(events)
        except OSError as error:
            code = ProviderErrorCode.TIMEOUT if isinstance(error, TimeoutError) else ProviderErrorCode.UNAVAILABLE
            emit(
                ProviderEventKind.ERROR, error=ProviderErrorReceipt(code, "Provider connection failed.", retryable=True)
            )
            return tuple(events)
        usage = usage or UsageReceipt(estimated=True)
        emit(
            ProviderEventKind.USAGE,
            usage=UsageReceipt(
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cached_input_tokens=usage.cached_input_tokens,
                tool_calls=len(tool_calls),
                estimated=usage.estimated,
            ),
        )
        emit(ProviderEventKind.STOP, stop_reason=stop)
        return tuple(events)
