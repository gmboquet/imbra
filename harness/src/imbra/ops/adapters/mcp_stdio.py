"""MCP stdio semantics over an injected bounded JSON-RPC transport.

Process creation, environment construction, sandboxing, and byte framing stay
inside the transport implementation. This adapter cannot spawn a command.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from typing import Any, Protocol, runtime_checkable

from imbra.language import Effect
from imbra.language.canonical import encode_bytes
from imbra.runtime.mcp import (
    MCPCall,
    MCPCallGuard,
    MCPCallReceipt,
    MCPCallStatus,
    MCPDiscovery,
    MCPServerPolicy,
    MCPToolDefinition,
)


@runtime_checkable
class StdioJSONRPCTransport(Protocol):
    @property
    def transport_id(self) -> str: ...

    def request(self, method: str, params: Mapping[str, Any], *, timeout_seconds: float) -> Mapping[str, Any]: ...

    def notify(self, method: str, params: Mapping[str, Any]) -> None: ...

    def close(self) -> None: ...


class MCPStdioAdapter:
    """Discover and call one server with explicit effect classification."""

    def __init__(
        self,
        policy: MCPServerPolicy,
        transport: StdioJSONRPCTransport,
        *,
        effects_for: Callable[[str], tuple[Effect, ...]],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if transport.transport_id != policy.transport_id:
            raise ValueError("MCP transport identity does not match policy")
        self.policy = policy
        self.transport = transport
        self.effects_for = effects_for
        self.clock = clock
        self.guard = MCPCallGuard(policy)
        self._tools: dict[str, MCPToolDefinition] = {}

    def discover(self) -> MCPDiscovery:
        initialized = self.transport.request(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "imbra", "version": "1.0.0"},
            },
            timeout_seconds=self.policy.initialize_timeout_seconds,
        )
        protocol_version = str(initialized.get("protocolVersion") or "2024-11-05")
        self.transport.notify("notifications/initialized", {})
        response = self.transport.request(
            "tools/list",
            {},
            timeout_seconds=self.policy.initialize_timeout_seconds,
        )
        raw_tools = response.get("tools", ())
        if not isinstance(raw_tools, (list, tuple)):
            raise ValueError("MCP tools/list response is malformed")
        tools: list[MCPToolDefinition] = []
        for raw in raw_tools:
            if not isinstance(raw, Mapping):
                raise ValueError("MCP tool definition must be an object")
            name = str(raw.get("name", ""))
            effects = self.effects_for(name)
            if not effects:
                raise PermissionError(f"MCP tool {name!r} lacks an effect classification")
            tool = MCPToolDefinition(
                server_id=self.policy.server_id,
                name=name,
                description=str(raw.get("description") or f"MCP tool {name}"),
                input_schema=raw.get("inputSchema", {"type": "object", "properties": {}}),
                output_schema=raw.get("outputSchema", {}),
                effects=effects,
            )
            tools.append(tool)
        self._tools = {tool.qualified_name: tool for tool in tools}
        return MCPDiscovery(self.policy.server_id, protocol_version, tuple(tools), self.clock())

    def call(self, call: MCPCall) -> MCPCallReceipt:
        known = self._tools.get(call.tool.qualified_name)
        if known is None or known != call.tool:
            raise LookupError("MCP call targets a tool not admitted by the current discovery")
        refusal = self.guard.admit_and_reserve(call)
        if refusal is not None:
            return refusal
        started = self.clock()
        try:
            response = self.transport.request(
                "tools/call",
                {"name": call.tool.name, "arguments": call.call.args},
                timeout_seconds=min(self.policy.call_timeout_seconds, call.budget.wall_seconds or float("inf")),
            )
            encoded = encode_bytes(response)
            if len(encoded) > self.policy.max_message_bytes:
                raise ValueError("MCP output exceeds the bounded message size")
            is_error = bool(response.get("isError", False))
            status = MCPCallStatus.TOOL_ERROR if is_error else MCPCallStatus.SUCCEEDED
            receipt = MCPCallReceipt(
                call_id=call.call.call_id or call.call.identity,
                server_id=call.server_id,
                tool=call.tool.qualified_name,
                status=status,
                output=dict(response),
                output_bytes=len(encoded),
                elapsed_seconds=max(0.0, self.clock() - started),
                reason="remote tool reported an error" if is_error else None,
            )
        except Exception as error:
            receipt = MCPCallReceipt(
                call_id=call.call.call_id or call.call.identity,
                server_id=call.server_id,
                tool=call.tool.qualified_name,
                status=MCPCallStatus.TRANSPORT_ERROR,
                elapsed_seconds=max(0.0, self.clock() - started),
                reason=str(error),
            )
        self.guard.record(receipt.status)
        return receipt

    def close(self) -> None:
        self.transport.close()
