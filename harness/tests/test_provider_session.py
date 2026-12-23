"""Provider sessions validate a complete proposal before dispatch, including on resume."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from imbra.language import ArtifactRef, Authority, ResourceBudget, semantic_hash
from imbra.runtime.provider_protocol import (
    MessageRole,
    ProviderEvent,
    ProviderEventKind,
    ProviderMessage,
    ProviderRequest,
    StopReason,
    TextBlock,
    ToolUseBlock,
    UsageReceipt,
)
from imbra.runtime.provider_session import ProviderSession, SessionCheckpoint, SessionStatus, ToolOutcome
from imbra.runtime.task.toolcall import ToolCall, ToolSpec

CALL = ToolCall("read", {"key": 1}, "first")
REQUEST = ProviderRequest(
    "request",
    "local",
    "test",
    (ProviderMessage(MessageRole.USER, (TextBlock("read"),)),),
    (ToolSpec("read", ("key",)),),
    Authority(),
    ResourceBudget(tokens=10),
    max_output_tokens=8,
)


def receipt(value):
    digest = semantic_hash(value)
    return ArtifactRef(digest, "test.receipt", "1.0.0", digest)


def session(*calls, tokens=1, stop=StopReason.TOOL_USE):
    def stream(request):
        first = provider.stream.call_count == 1
        events = [
            ProviderEvent(request.request_id, index, ProviderEventKind.TOOL_CALL, tool_call=call)
            for index, call in enumerate(calls if first else (), 1)
        ]
        usage = UsageReceipt(input_tokens=tokens if first else 1)
        events.append(ProviderEvent(request.request_id, len(events) + 1, ProviderEventKind.USAGE, usage=usage))
        reason = stop if first and calls else StopReason.END
        events.append(ProviderEvent(request.request_id, len(events) + 1, ProviderEventKind.STOP, stop_reason=reason))
        return tuple(events)

    provider = Mock(provider_id="local")
    provider.stream.side_effect = stream
    tools = Mock()
    tools.execute.side_effect = lambda call, **kwargs: ToolOutcome(call.call_id, receipt(call), None, "result")
    return ProviderSession("session", provider, tools, receipt)


def resume_input(*calls):
    proposal = ProviderMessage(MessageRole.ASSISTANT, tuple(ToolUseBlock(call) for call in calls))
    messages = (*REQUEST.messages, proposal)
    state = SessionCheckpoint("session", "local", "test", 2, semantic_hash(messages), (), (), UsageReceipt(), calls)
    return replace(REQUEST, messages=messages), state


@pytest.mark.parametrize("resumed", [False, True])
@pytest.mark.parametrize(
    "bad_call",
    [
        ToolCall("unknown", {}, "second"),
        ToolCall("read", {}, "second"),
        ToolCall("read", {"key": 1, "extra": 2}, "second"),
        replace(CALL, call_id=" "),
        replace(CALL, args={"key": 2}),
    ],
)
def test_invalid_second_call_blocks_entire_batch(resumed, bad_call):
    run = session(CALL, bad_call)
    request, state = resume_input(CALL, bad_call) if resumed else (REQUEST, None)
    with pytest.raises(ValueError):
        run.run(request, checkpoint=state)
    run.tools.execute.assert_not_called()


@pytest.mark.parametrize("pending", [(), (replace(CALL, args={"key": True}),)])
def test_pending_calls_must_match_assistant_proposal(pending):
    # True == 1 in Python but differs in canonical JSON.
    run = session()
    request, state = resume_input(CALL)
    with pytest.raises(ValueError, match="model proposal"):
        run.run(request, checkpoint=replace(state, pending_calls=pending))
    run.tools.execute.assert_not_called()
    run.provider.stream.assert_not_called()


def test_outcome_must_identify_the_requested_call():
    run = session(CALL)
    run.tools.execute.side_effect = None
    run.tools.execute.return_value = ToolOutcome("another", receipt(CALL), None, "wrong")
    with pytest.raises(ValueError, match="outcome"):
        run.run(REQUEST)
    run.provider.stream.assert_called_once()


@pytest.mark.parametrize(
    ("stop", "status"),
    [(StopReason.CANCELLED, SessionStatus.CANCELLED), (StopReason.MAX_TOKENS, SessionStatus.BUDGET_EXHAUSTED)],
)
def test_incomplete_provider_response_never_invokes_a_tool(stop, status):
    run = session(CALL, stop=stop)
    result = run.run(REQUEST)
    assert result.status == status
    assert result.receipts and not result.checkpoint.pending_calls
    run.tools.execute.assert_not_called()


def test_exact_token_limit_prevents_another_provider_request():
    run = session(CALL, tokens=10)
    result = run.run(REQUEST)
    assert result.status == SessionStatus.BUDGET_EXHAUSTED
    assert result.usage.total_tokens == 10
    run.provider.stream.assert_called_once()


def test_resumed_session_cannot_spend_tokens_twice():
    run = session(tokens=10)
    result = run.run(REQUEST)
    assert result.status == SessionStatus.COMPLETED
    resumed = run.run(REQUEST, checkpoint=result.checkpoint)
    assert resumed.status == SessionStatus.BUDGET_EXHAUSTED
    run.provider.stream.assert_called_once()


@pytest.mark.parametrize("resume", [False, True])
def test_next_request_respects_remaining_tokens(resume):
    run = session(CALL, tokens=9)
    if resume:
        cancellation = SimpleNamespace(cancelled=False)

        def cancel_after_proposal(event):
            if event.provider_event:
                cancellation.cancelled = True

        result = run.run(REQUEST, cancellation=cancellation, on_event=cancel_after_proposal)
        assert result.status == SessionStatus.CANCELLED
        run.tools.execute.assert_not_called()
        request, _ = resume_input(CALL)
        result = run.run(request, checkpoint=result.checkpoint)
    else:
        result = run.run(REQUEST)
    run.tools.execute.assert_called_once()
    assert result.status == SessionStatus.COMPLETED
    next_request = run.provider.stream.call_args.args[0]
    assert next_request.budget.tokens == next_request.max_output_tokens == 1
    assert result.usage.total_tokens == 10


def test_many_calls_fail_before_first_tool():
    run = session(*(replace(CALL, call_id=str(i)) for i in range(33)))
    with pytest.raises(ValueError, match="limit"):
        run.run(REQUEST)
    run.tools.execute.assert_not_called()


def test_end_with_tool_proposal_is_not_a_valid_completion():
    run = session(CALL, stop=StopReason.END)
    with pytest.raises(ValueError, match="stop reason"):
        run.run(REQUEST)
    run.tools.execute.assert_not_called()
