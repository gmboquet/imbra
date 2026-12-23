"""Admission, call-budget, and circuit-breaker rails for MCP."""

from __future__ import annotations

import threading
from dataclasses import dataclass

from imbra.language import Effect
from imbra.runtime.mcp.contracts import MCPCall, MCPCallReceipt, MCPCallStatus, MCPServerPolicy, MCPToolDefinition
from imbra.runtime.task.toolcall import validate_call


@dataclass(frozen=True)
class MCPGuardSnapshot:
    calls_reserved: int
    consecutive_failures: int
    circuit_open: bool


def admit_tool(tool: MCPToolDefinition, policy: MCPServerPolicy) -> None:
    if tool.server_id != policy.server_id:
        raise ValueError("MCP tool belongs to another server")
    if not set(tool.effects) <= set(policy.authority.allowed_effects):
        raise PermissionError("MCP tool effects exceed the server authority")
    if Effect.PRIVILEGED in tool.effects and not policy.authority.approvals:
        raise PermissionError("privileged MCP tools require an approval class")


class MCPCallGuard:
    """Mutable session-local rails with immutable snapshots and typed refusals."""

    def __init__(self, policy: MCPServerPolicy) -> None:
        self.policy = policy
        self._calls = 0
        self._failures = 0
        # admit_and_reserve() and record() each do a check-then-mutate on
        # _calls/_failures. A single adapter instance can be shared across
        # concurrent callers (e.g. an agent issuing overlapping tool calls
        # to the same MCP server), so without a lock two threads can both
        # observe _calls < max_calls before either increments, letting the
        # call budget (and equally the failure-triggered circuit breaker)
        # be oversubscribed. The lock only wraps the state check-and-mutate,
        # never the network round trip in MCPStdioAdapter.call().
        self._lock = threading.Lock()

    @property
    def snapshot(self) -> MCPGuardSnapshot:
        with self._lock:
            return MCPGuardSnapshot(
                calls_reserved=self._calls,
                consecutive_failures=self._failures,
                circuit_open=self._failures >= self.policy.max_consecutive_failures,
            )

    def admit_and_reserve(self, call: MCPCall) -> MCPCallReceipt | None:
        if call.server_id != self.policy.server_id:
            raise ValueError("MCP call belongs to another server")
        try:
            admit_tool(call.tool, self.policy)
            validate_call(call.call, call.tool.tool_spec)
        except (ValueError, PermissionError) as error:
            return self._refusal(call, MCPCallStatus.DENIED, str(error))
        if not call.authority.is_subset_of(self.policy.authority):
            return self._refusal(call, MCPCallStatus.DENIED, "call authority exceeds the server envelope")
        if not call.budget.is_subset_of(self.policy.budget):
            return self._refusal(call, MCPCallStatus.DENIED, "call budget exceeds the server envelope")
        if any(effect in {Effect.WRITE, Effect.EXTERNAL, Effect.PRIVILEGED} for effect in call.tool.effects):
            if call.approval_id is None or call.approval_id not in call.authority.approvals:
                return self._refusal(call, MCPCallStatus.DENIED, "side-effecting MCP call lacks a valid approval")
        with self._lock:
            if self._failures >= self.policy.max_consecutive_failures:
                return self._refusal(
                    call,
                    MCPCallStatus.CIRCUIT_OPEN,
                    f"circuit open after {self._failures} consecutive failures",
                )
            if self._calls >= self.policy.max_calls:
                return self._refusal(
                    call,
                    MCPCallStatus.BUDGET_EXHAUSTED,
                    f"call budget exhausted ({self._calls}/{self.policy.max_calls})",
                )
            self._calls += 1
            return None

    def record(self, status: MCPCallStatus) -> None:
        with self._lock:
            if status == MCPCallStatus.SUCCEEDED:
                self._failures = 0
            elif status in {MCPCallStatus.TOOL_ERROR, MCPCallStatus.TRANSPORT_ERROR}:
                self._failures += 1

    @staticmethod
    def _refusal(call: MCPCall, status: MCPCallStatus, reason: str) -> MCPCallReceipt:
        return MCPCallReceipt(
            call_id=call.call.call_id or call.call.identity,
            server_id=call.server_id,
            tool=call.tool.qualified_name,
            status=status,
            reason=reason,
        )
