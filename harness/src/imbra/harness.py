"""Run a bounded provider session with explicitly registered pure Python tools."""

from __future__ import annotations

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from imbra import __version__
from imbra.language import (
    ArtifactRef,
    Authority,
    Effect,
    ResourceBudget,
    canonical,
    canonical_json,
    json_value,
    semantic_hash,
)
from imbra.ops import ArtifactStore
from imbra.runtime.provider_protocol import (
    MessageRole,
    ProviderAdapter,
    ProviderCompletion,
    ProviderErrorCode,
    ProviderMessage,
    ProviderRequest,
    StopReason,
    TextBlock,
    ToolUseBlock,
    UsageReceipt,
)
from imbra.runtime.provider_session import ProviderSession, SessionStatus, ToolOutcome
from imbra.runtime.task import Grant, GrantRegistry, Principal, ToolCall, ToolSpec, authorized_execute

RUN_SCHEMA = "imbra.harness.run/v1"
RECEIPT_SCHEMA = "imbra.harness.receipt/v1"


@dataclass(frozen=True)
class Tool:
    """Host binding. The host must enforce argument types and keep the function pure."""

    spec: ToolSpec
    function: Callable[..., Any]

    def __post_init__(self) -> None:
        if self.spec.capability.effects != (Effect.PURE,) or not callable(self.function):
            raise ValueError("the standalone runner accepts only explicitly bound pure functions")


@dataclass(frozen=True)
class AgentRun:
    """Public result plus references to provider and tool receipts."""

    session_id: str
    provider_id: str
    model: str
    request_sha256: str
    max_steps: int
    token_budget: int
    status: SessionStatus
    text: str
    usage: UsageReceipt
    receipts: tuple[ArtifactRef, ...]
    error_code: ProviderErrorCode | None
    harness_version: str = __version__
    schema: str = RUN_SCHEMA

    @property
    def digest(self) -> str:
        return semantic_hash(self)


def _record(store: ArtifactStore | None, schema: str, value: Any) -> ArtifactRef:
    data = canonical.encode_bytes(json_value(value))
    if store is not None:
        return store.put_bytes(data, schema_id=schema, media_type="application/json")
    digest = semantic_hash(value)
    return ArtifactRef(f"sha256:{digest}", schema, "1.0.0", digest, size_bytes=len(data))


class _Bindings:
    def __init__(self, tools: Sequence[Tool], store: ArtifactStore | None, principal_id: str):
        self.error_code: ProviderErrorCode | None = None
        self.store = store
        self.specs = {tool.spec.name: tool.spec for tool in tools}
        self.functions = {tool.spec.name: tool.function for tool in tools}
        self.principal = Principal(principal_id, tuple(self.specs), Effect.PURE)
        self.grants = GrantRegistry.of(Grant(principal_id, name) for name in self.specs)

    def record_provider(self, completion: ProviderCompletion) -> ArtifactRef:
        self.error_code = completion.error.code if completion.error else None
        return _record(
            self.store,
            RECEIPT_SCHEMA,
            {
                "kind": "provider",
                "request_id": completion.request_id,
                "stop": completion.stop_reason,
                "usage": completion.usage,
                "content_sha256": semantic_hash(completion.content),
                "error_code": self.error_code,
                "calls": [block.call.identity for block in completion.content if isinstance(block, ToolUseBlock)],
            },
        )

    def execute(self, call: ToolCall, *, authority: Authority, budget: ResourceBudget) -> ToolOutcome:
        if Effect.PURE not in authority.allowed_effects or call.seed is not None:
            raise ValueError("this runner allows only declared pure tool arguments")
        identity = call.identity
        execution = authorized_execute(self.principal, call, self.specs, self.functions, self.grants)
        if not execution.executed:
            raise ValueError(execution.decision.reason)
        projection = canonical_json(execution.result)
        receipt = _record(
            self.store,
            RECEIPT_SCHEMA,
            {
                "kind": "tool",
                "name": call.tool,
                "version": self.specs[call.tool].version,
                "call_sha256": identity,
                "output_sha256": semantic_hash(execution.result),
            },
        )
        return ToolOutcome(call.call_id, receipt, None, projection)


def run_agent(
    provider: ProviderAdapter,
    model: str,
    prompt: str,
    *,
    tools: Sequence[Tool] = (),
    max_steps: int = 8,
    max_output_tokens: int = 1024,
    token_budget: int = 0,
    timeout_seconds: float = 30,
    store: ArtifactStore | None = None,
) -> AgentRun:
    """Run one session. An optional store persists the final text and hashed action receipts."""
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("a non-empty prompt is required")
    if type(max_steps) is not int or not 1 <= max_steps <= 128:
        raise ValueError("max_steps must be between 1 and 128")
    if type(max_output_tokens) is not int or max_output_tokens < 1:
        raise ValueError("max_output_tokens must be a positive integer")
    session_id = uuid4().hex
    request = ProviderRequest(
        session_id,
        provider.provider_id,
        model,
        (ProviderMessage(MessageRole.USER, (TextBlock(prompt),)),),
        tuple(tool.spec for tool in tools),
        Authority(principals=(provider.provider_id,)),
        ResourceBudget(tokens=token_budget),
        max_output_tokens=min(max_output_tokens, token_budget) if token_budget else max_output_tokens,
        deadline_seconds=timeout_seconds,
    )
    bindings = _Bindings(tools, store, provider.provider_id)
    session = ProviderSession(session_id, provider, bindings, bindings.record_provider, max_steps=max_steps)
    request_digest = semantic_hash({"request": request, "max_steps": max_steps})
    result = session.run(request)
    run = AgentRun(
        session_id,
        provider.provider_id,
        model,
        request_digest,
        max_steps,
        token_budget,
        result.status,
        "".join(block.text for block in result.content if isinstance(block, TextBlock)),
        result.usage,
        result.receipts,
        bindings.error_code,
    )
    if store is not None:
        _record(store, RUN_SCHEMA, run)
    return run


def replay_run(store: ArtifactStore, digest: str) -> AgentRun:
    """Verify a saved summary and every referenced receipt. Never contact a provider or invoke tools."""
    root = ArtifactRef(f"sha256:{digest}", RUN_SCHEMA, "1.0.0", digest)
    record = canonical.decode_bytes(store.get_bytes(root), require_canonical_form=True)
    if not isinstance(record, dict) or record.get("schema") != RUN_SCHEMA:
        raise ValueError("unrecognized harness run")
    try:
        record["usage"] = UsageReceipt(**record["usage"])
        record["status"] = SessionStatus(record["status"])
        if record["error_code"] is not None:
            record["error_code"] = ProviderErrorCode(record["error_code"])
        record["receipts"] = tuple(ArtifactRef(**item) for item in record["receipts"])
        run = AgentRun(**record)
    except (KeyError, TypeError) as error:
        raise ValueError("invalid harness run") from error
    if (
        run.digest != digest
        or not run.receipts
        or not isinstance(run.text, str)
        or not all(
            isinstance(v, str) and v.strip() for v in (run.session_id, run.model, run.provider_id, run.harness_version)
        )
        or type(run.max_steps) is not int
        or not 1 <= run.max_steps <= 128
        or type(run.token_budget) is not int
        or run.token_budget < 0
        or not _digest(run.request_sha256)
    ):
        raise ValueError("invalid harness run")
    _verify_receipts(store, run)
    return run


def _digest(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _verify_receipts(store: ArtifactStore, run: AgentRun) -> None:
    step = 0
    usage = UsageReceipt()
    last = None
    pending = []
    for ref in run.receipts:
        if ref.schema_id != RECEIPT_SCHEMA or ref.artifact_id != f"sha256:{ref.content_sha256}":
            raise ValueError("unexpected receipt identity")
        item = canonical.decode_bytes(store.get_bytes(ref))
        if not isinstance(item, dict):
            raise ValueError("invalid receipt")
        if item.get("kind") == "tool":
            if (
                not pending
                or item.get("call_sha256") != pending.pop(0)
                or not item.get("name")
                or not item.get("version")
                or not _digest(item.get("output_sha256"))
            ):
                raise ValueError("unexpected tool receipt")
            continue
        step += 1
        if (
            pending
            or (last and last.get("stop") != StopReason.TOOL_USE)
            or item.get("kind") != "provider"
            or item.get("request_id") != f"{run.session_id}:{step}"
            or not _digest(item.get("content_sha256"))
            or not isinstance(item.get("calls"), list)
            or not all(_digest(value) for value in item["calls"])
            or not isinstance(item.get("usage"), dict)
            or bool(run.token_budget and usage.total_tokens >= run.token_budget)
        ):
            raise ValueError("unexpected provider receipt")
        try:
            usage = usage.plus(UsageReceipt(**item["usage"]))
            stop = StopReason(item.get("stop"))
        except TypeError as error:
            raise ValueError("invalid provider usage") from error
        if stop == StopReason.TOOL_USE:
            if not item["calls"]:
                raise ValueError("missing tool proposal")
            pending = item["calls"].copy()
        last = item

    if not last or usage != run.usage or last.get("error_code") != run.error_code:
        raise ValueError("run does not match provider receipts")
    if step > run.max_steps:
        raise ValueError("run exceeds the step allowance")
    over = run.token_budget and usage.total_tokens > run.token_budget
    spent = run.token_budget and usage.total_tokens == run.token_budget
    if (
        over
        or last["stop"] == StopReason.MAX_TOKENS
        or (spent and last["stop"] == StopReason.TOOL_USE and step < run.max_steps)
    ):
        if run.status != SessionStatus.BUDGET_EXHAUSTED:
            raise ValueError("expected a budget stop")
        return
    if run.status == SessionStatus.BUDGET_EXHAUSTED or (
        run.status == SessionStatus.STEP_LIMIT and step != run.max_steps
    ):
        raise ValueError("unsubstantiated session limit")
    expected = {
        SessionStatus.COMPLETED: StopReason.END,
        SessionStatus.STEP_LIMIT: StopReason.TOOL_USE,
        SessionStatus.PROVIDER_ERROR: StopReason.ERROR,
        SessionStatus.CANCELLED: StopReason.CANCELLED,
    }
    if pending or last["stop"] != expected[run.status]:
        raise ValueError("terminal state does not match provider receipts")
    if run.status == SessionStatus.COMPLETED:
        content = (TextBlock(run.text),) if run.text else ()
        if last["calls"] or last["content_sha256"] != semantic_hash(content):
            raise ValueError("answer does not match the final provider receipt")
