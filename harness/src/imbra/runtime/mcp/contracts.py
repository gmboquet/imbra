"""Typed MCP discovery and invocation contracts."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from imbra.language import Authority, Effect, ResourceBudget, semantic_hash
from imbra.language.canonical import encode_bytes
from imbra.language.model import json_value
from imbra.runtime.task.toolcall import ToolCall, ToolSpec

_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


class MCPCallStatus(StrEnum):
    SUCCEEDED = "succeeded"
    TOOL_ERROR = "tool_error"
    DENIED = "denied"
    BUDGET_EXHAUSTED = "budget_exhausted"
    CIRCUIT_OPEN = "circuit_open"
    TRANSPORT_ERROR = "transport_error"
    CANCELLED = "cancelled"


def namespace_tool(server_id: str, tool_name: str) -> str:
    if not _NAME.fullmatch(server_id) or not _NAME.fullmatch(tool_name):
        raise ValueError("MCP server and tool names must be bounded portable identifiers")
    return f"{server_id}::{tool_name}"


@dataclass(frozen=True)
class MCPServerPolicy:
    server_id: str
    transport_id: str
    authority: Authority
    budget: ResourceBudget
    max_calls: int
    max_consecutive_failures: int = 3
    initialize_timeout_seconds: float = 10.0
    call_timeout_seconds: float = 30.0
    max_message_bytes: int = 4 * 1024 * 1024

    def __post_init__(self) -> None:
        namespace_tool(self.server_id, "probe")
        if not self.transport_id:
            raise ValueError("MCP transport identity is required")
        if self.max_calls < 0 or self.max_consecutive_failures < 1:
            raise ValueError("MCP call and failure budgets are invalid")
        for value in (self.initialize_timeout_seconds, self.call_timeout_seconds):
            if not math.isfinite(value) or value <= 0:
                raise ValueError("MCP timeouts must be finite and positive")
        if self.max_message_bytes < 1:
            raise ValueError("MCP message bound must be positive")


@dataclass(frozen=True)
class MCPToolDefinition:
    server_id: str
    name: str
    description: str
    input_schema: Mapping[str, Any]
    output_schema: Mapping[str, Any]
    effects: tuple[Effect, ...]

    def __post_init__(self) -> None:
        namespace_tool(self.server_id, self.name)
        if not self.description or not self.effects or len(self.effects) != len(set(self.effects)):
            raise ValueError("MCP tools require description and unique declared effects")
        encode_bytes(json_value(dict(self.input_schema)))
        encode_bytes(json_value(dict(self.output_schema)))

    @property
    def qualified_name(self) -> str:
        return namespace_tool(self.server_id, self.name)

    @property
    def tool_spec(self) -> ToolSpec:
        properties = self.input_schema.get("properties", {})
        args = tuple(sorted(str(key) for key in properties)) if isinstance(properties, Mapping) else ()
        raw_required = self.input_schema.get("required", ())
        required = tuple(sorted(str(item) for item in raw_required)) if isinstance(raw_required, (list, tuple)) else ()
        return ToolSpec(
            name=self.qualified_name,
            args=args,
            required=required,
            input_schema=f"inline:sha256:{semantic_hash(dict(self.input_schema))}",
            output_schema=f"inline:sha256:{semantic_hash(dict(self.output_schema))}",
            effects=self.effects,
        )


@dataclass(frozen=True)
class MCPDiscovery:
    server_id: str
    protocol_version: str
    tools: tuple[MCPToolDefinition, ...]
    discovered_at: float

    def __post_init__(self) -> None:
        if not self.protocol_version or not math.isfinite(self.discovered_at):
            raise ValueError("MCP discovery requires protocol version and finite timestamp")
        if any(tool.server_id != self.server_id for tool in self.tools):
            raise ValueError("MCP discovery cannot mix server namespaces")
        if len({tool.qualified_name for tool in self.tools}) != len(self.tools):
            raise ValueError("MCP discovery contains duplicate tools")


@dataclass(frozen=True)
class MCPCall:
    server_id: str
    tool: MCPToolDefinition
    call: ToolCall
    authority: Authority
    budget: ResourceBudget
    approval_id: str | None = None

    def __post_init__(self) -> None:
        if self.tool.server_id != self.server_id or self.call.tool != self.tool.qualified_name:
            raise ValueError("MCP call identity does not match the discovered tool")


@dataclass(frozen=True)
class MCPCallReceipt:
    call_id: str
    server_id: str
    tool: str
    status: MCPCallStatus
    output: Any = None
    output_bytes: int = 0
    elapsed_seconds: float = 0.0
    reason: str | None = None

    def __post_init__(self) -> None:
        if not self.call_id or not self.server_id or not self.tool:
            raise ValueError("MCP receipt identity is required")
        if self.output_bytes < 0 or not math.isfinite(self.elapsed_seconds) or self.elapsed_seconds < 0:
            raise ValueError("MCP receipt resource values are invalid")
        if self.status != MCPCallStatus.SUCCEEDED and not self.reason:
            raise ValueError("non-successful MCP receipts require a reason")
        if self.output is not None:
            encode_bytes(json_value(self.output))
