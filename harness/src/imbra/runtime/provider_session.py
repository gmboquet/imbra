"""Transcript-free-checkpoint execution over normalized provider events."""

from __future__ import annotations

import dataclasses
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import Protocol, runtime_checkable

from imbra.language import ArtifactRef, Authority, ResourceBudget, semantic_hash
from imbra.runtime.provider_protocol import (
    ContentBlock,
    MessageRole,
    ProviderAdapter,
    ProviderCompletion,
    ProviderEvent,
    ProviderMessage,
    ProviderRequest,
    StopReason,
    ToolResultBlock,
    ToolUseBlock,
    UsageReceipt,
    assemble_events,
)
from imbra.runtime.task.toolcall import ToolCall, validate_call

MAX_SESSION_TOOL_CALLS = 32


class SessionStatus(StrEnum):
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    BUDGET_EXHAUSTED = "budget_exhausted"
    STEP_LIMIT = "step_limit"
    PROVIDER_ERROR = "provider_error"


@dataclass(frozen=True)
class ToolOutcome:
    call_id: str
    receipt: ArtifactRef
    output: ArtifactRef | None
    projection: str
    is_error: bool = False

    def __post_init__(self) -> None:
        if not self.call_id or (self.output is None and not self.projection):
            raise ValueError("tool outcomes require call identity and an output or projection")


@runtime_checkable
class SessionToolExecutor(Protocol):
    def execute(
        self,
        call: ToolCall,
        *,
        authority: Authority,
        budget: ResourceBudget,
    ) -> ToolOutcome: ...


@runtime_checkable
class ProviderReceiptRecorder(Protocol):
    def __call__(self, completion: ProviderCompletion) -> ArtifactRef: ...


@runtime_checkable
class CancellationToken(Protocol):
    @property
    def cancelled(self) -> bool: ...


@dataclass(frozen=True)
class NeverCancelled:
    @property
    def cancelled(self) -> bool:
        return False


@dataclass(frozen=True)
class SessionCheckpoint:
    """Resume state containing identities, artifacts, cursors, and resource receipts only."""

    session_id: str
    provider_id: str
    model: str
    next_step: int
    context_projection_sha256: str
    context_artifacts: tuple[ArtifactRef, ...]
    receipt_artifacts: tuple[ArtifactRef, ...]
    usage: UsageReceipt
    pending_calls: tuple[ToolCall, ...] = ()
    event_cursor: str | None = None

    def __post_init__(self) -> None:
        if not self.session_id or not self.provider_id or not self.model:
            raise ValueError("session checkpoint identities are required")
        if self.next_step < 1:
            raise ValueError("session checkpoint next_step must be positive")
        if len(self.context_projection_sha256) != 64:
            raise ValueError("session checkpoint projection digest must be SHA-256")
        ids = [item.artifact_id for item in self.receipt_artifacts]
        if len(ids) != len(set(ids)):
            raise ValueError("session checkpoint receipt artifacts must be unique")


@dataclass(frozen=True)
class SessionEvent:
    session_id: str
    sequence: int
    provider_event: ProviderEvent | None = None
    tool_outcome: ToolOutcome | None = None
    checkpoint: SessionCheckpoint | None = None

    def __post_init__(self) -> None:
        if not self.session_id or self.sequence < 1:
            raise ValueError("session event identity and sequence are required")
        if sum(value is not None for value in (self.provider_event, self.tool_outcome, self.checkpoint)) != 1:
            raise ValueError("session events contain exactly one payload")


@dataclass(frozen=True)
class SessionResult:
    session_id: str
    status: SessionStatus
    content: tuple[ContentBlock, ...]
    usage: UsageReceipt
    receipts: tuple[ArtifactRef, ...]
    checkpoint: SessionCheckpoint
    reason: str | None = None

    def __post_init__(self) -> None:
        if not self.session_id:
            raise ValueError("session result identity is required")
        if self.status != SessionStatus.COMPLETED and not self.reason:
            raise ValueError("non-completed session results require a reason")


class ProviderSession:
    """Bounded model/tool loop with deterministic admission and checkpointing."""

    def __init__(
        self,
        session_id: str,
        provider: ProviderAdapter,
        tools: SessionToolExecutor,
        record_provider: ProviderReceiptRecorder,
        *,
        max_steps: int = 32,
    ) -> None:
        if not session_id or max_steps < 1:
            raise ValueError("session identity and a positive step limit are required")
        self.session_id = session_id
        self.provider = provider
        self.tools = tools
        self.record_provider = record_provider
        self.max_steps = max_steps

    def run(
        self,
        request: ProviderRequest,
        *,
        checkpoint: SessionCheckpoint | None = None,
        cancellation: CancellationToken | None = None,
        on_event: Callable[[SessionEvent], None] | None = None,
    ) -> SessionResult:
        if request.provider_id != self.provider.provider_id:
            raise ValueError("provider request targets another session adapter")
        cancellation = cancellation or NeverCancelled()
        messages = list(request.messages)
        start_step = 1
        total_usage = UsageReceipt()
        context = list(request.context_artifacts)
        receipts: list[ArtifactRef] = []
        pending_calls: tuple[ToolCall, ...] = ()
        if checkpoint is not None:
            if (
                checkpoint.session_id != self.session_id
                or checkpoint.provider_id != request.provider_id
                or checkpoint.model != request.model
            ):
                raise ValueError("checkpoint belongs to another session or provider")
            if checkpoint.context_projection_sha256 != semantic_hash(tuple(messages)):
                raise ValueError("resume context projection does not match its checkpoint digest")
            proposal = messages[-1]
            if proposal.role == MessageRole.ASSISTANT:
                pending_calls = tuple(block.call for block in proposal.content if isinstance(block, ToolUseBlock))
            if semantic_hash(pending_calls) != semantic_hash(checkpoint.pending_calls):
                raise ValueError("pending calls do not match the checkpointed model proposal")
            start_step = checkpoint.next_step
            total_usage = checkpoint.usage
            context = list(checkpoint.context_artifacts)
            receipts = list(checkpoint.receipt_artifacts)
        sequence = 0

        def emit(**payload: object) -> None:
            nonlocal sequence
            sequence += 1
            event = SessionEvent(self.session_id, sequence, **payload)  # type: ignore[arg-type]
            if on_event is not None:
                on_event(event)

        def snapshot(
            next_step: int,
            *,
            pending_calls: tuple[ToolCall, ...] = (),
        ) -> SessionCheckpoint:
            value = SessionCheckpoint(
                session_id=self.session_id,
                provider_id=request.provider_id,
                model=request.model,
                next_step=next_step,
                context_projection_sha256=semantic_hash(tuple(messages)),
                context_artifacts=tuple(dict.fromkeys(context)),
                receipt_artifacts=tuple(dict.fromkeys(receipts)),
                usage=total_usage,
                pending_calls=pending_calls,
            )
            emit(checkpoint=value)
            return value

        def execute_batch(calls: tuple[ToolCall, ...], next_step: int) -> None:
            # Preflight the entire proposal before the first tool can have effects.
            specs = {tool.name: tool for tool in request.tools}
            seen = {
                block.call.call_id
                for message in messages[:-1]
                for block in message.content
                if isinstance(block, ToolUseBlock)
            }
            if len(seen) + len(calls) > MAX_SESSION_TOOL_CALLS:
                raise ValueError("session tool call limit exceeded")
            for call in calls:
                if not isinstance(call.call_id, str) or not call.call_id.strip() or call.call_id in seen:
                    raise ValueError("tool call IDs must be non-empty and unique")
                seen.add(call.call_id)
                if call.tool not in specs:
                    raise ValueError(f"provider requested undeclared tool {call.tool!r}")
                if not isinstance(call.args, dict):
                    raise ValueError("tool arguments must be an object")
                validate_call(call, specs[call.tool])

            results: list[ToolResultBlock] = []
            for call in calls:
                outcome = self.tools.execute(call, authority=request.authority, budget=request.budget)
                if outcome.call_id != call.call_id:
                    raise ValueError("tool outcome does not match its call ID")
                emit(tool_outcome=outcome)
                receipts.append(outcome.receipt)
                context.append(outcome.receipt)
                if outcome.output is not None:
                    context.append(outcome.output)
                results.append(
                    ToolResultBlock(
                        call_id=outcome.call_id,
                        output=outcome.output,
                        projection=outcome.projection,
                        is_error=outcome.is_error,
                    )
                )
            messages.append(ProviderMessage(MessageRole.TOOL, tuple(results)))
            snapshot(next_step)

        if checkpoint is not None and pending_calls:
            if cancellation.cancelled:
                return SessionResult(
                    self.session_id,
                    SessionStatus.CANCELLED,
                    (),
                    total_usage,
                    tuple(receipts),
                    checkpoint,
                    "cancellation requested",
                )
            execute_batch(pending_calls, start_step)

        last_content: tuple[ContentBlock, ...] = ()
        for step in range(start_step, self.max_steps + 1):
            if cancellation.cancelled:
                state = snapshot(step)
                return SessionResult(
                    self.session_id,
                    SessionStatus.CANCELLED,
                    last_content,
                    total_usage,
                    tuple(receipts),
                    state,
                    "cancellation requested",
                )
            budget = request.budget
            max_output_tokens = request.max_output_tokens
            if budget.tokens:
                remaining = budget.tokens - total_usage.total_tokens
                if remaining <= 0:
                    return SessionResult(
                        self.session_id,
                        SessionStatus.BUDGET_EXHAUSTED,
                        last_content,
                        total_usage,
                        tuple(receipts),
                        snapshot(step),
                        "session token budget exhausted",
                    )
                budget = dataclasses.replace(budget, tokens=remaining)
                max_output_tokens = min(max_output_tokens, remaining)
            step_request = dataclasses.replace(
                request,
                budget=budget,
                max_output_tokens=max_output_tokens,
                request_id=f"{request.request_id}:{step}",
                messages=tuple(messages),
                context_artifacts=tuple(dict.fromkeys(context)),
            )
            provider_events = self.provider.stream(step_request)
            for provider_event in provider_events:
                emit(provider_event=provider_event)
            completion: ProviderCompletion = assemble_events(step_request.request_id, provider_events)
            provider_receipt = self.record_provider(completion)
            receipts.append(provider_receipt)
            context.append(provider_receipt)
            total_usage = total_usage.plus(completion.usage)
            last_content = completion.content
            if request.budget.tokens and total_usage.total_tokens > request.budget.tokens:
                state = snapshot(step + 1)
                return SessionResult(
                    self.session_id,
                    SessionStatus.BUDGET_EXHAUSTED,
                    completion.content,
                    total_usage,
                    tuple(receipts),
                    state,
                    "provider token use exceeded the session budget",
                )
            if completion.stop_reason in (StopReason.CANCELLED, StopReason.MAX_TOKENS):
                cancelled = completion.stop_reason == StopReason.CANCELLED
                return SessionResult(
                    self.session_id,
                    SessionStatus.CANCELLED if cancelled else SessionStatus.BUDGET_EXHAUSTED,
                    completion.content,
                    total_usage,
                    tuple(receipts),
                    snapshot(step + 1),
                    "provider cancelled generation" if cancelled else "provider reached its output token limit",
                )
            if completion.stop_reason == StopReason.ERROR:
                state = snapshot(step + 1)
                return SessionResult(
                    self.session_id,
                    SessionStatus.PROVIDER_ERROR,
                    completion.content,
                    total_usage,
                    tuple(receipts),
                    state,
                    completion.error.message if completion.error else "provider error",
                )
            if completion.content:
                messages.append(ProviderMessage(MessageRole.ASSISTANT, completion.content))
            calls = tuple(
                block.call for block in completion.content if isinstance(block, ToolUseBlock)
            )
            if bool(calls) != (completion.stop_reason == StopReason.TOOL_USE):
                raise ValueError("provider stop reason does not match tool proposal")
            if not calls:
                state = snapshot(step + 1)
                return SessionResult(
                    self.session_id,
                    SessionStatus.COMPLETED,
                    completion.content,
                    total_usage,
                    tuple(receipts),
                    state,
                )
            if cancellation.cancelled:
                state = snapshot(step + 1, pending_calls=calls)
                return SessionResult(
                    self.session_id,
                    SessionStatus.CANCELLED,
                    completion.content,
                    total_usage,
                    tuple(receipts),
                    state,
                    "cancellation requested before the admitted tool batch",
                )
            execute_batch(calls, step + 1)
        state = snapshot(self.max_steps + 1)
        return SessionResult(
            self.session_id,
            SessionStatus.STEP_LIMIT,
            last_content,
            total_usage,
            tuple(receipts),
            state,
            f"session reached its {self.max_steps}-step limit",
        )
