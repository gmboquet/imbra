"""Bounded plan-execute-replan loop over an explicit world contract.

RUN-04-A1 requires that a replaceable planner "can propose work but cannot bypass validation".
:func:`~imbra.runtime.task.toolcall.execute_call` enforces that for the direct tool path -- an
unbound tool raises before anything runs, and :func:`~imbra.runtime.task.toolcall.validate_call`
gates the arguments. This loop is the *other* path a planner can reach, and by itself it enforces
nothing: a planner returns a plain dict and :meth:`World.step` receives it unexamined.

That is deliberate for a caller whose ``World`` is itself the authority boundary, but it is not
something the loop can assume, and nothing in the :class:`World` protocol requires it. Passing
``tool_specs`` closes the gap here instead: every planned step is then checked against the
declared specification before the world sees it, using the same ``validate_call`` the direct path
uses, so both paths enforce one rule rather than two. Omitting ``tool_specs`` keeps the previous
world-trusting behaviour, which is why the parameter is opt-in rather than required -- a caller
whose world validates should not be forced to restate its schema here.

A1's authority clause composes into the same gate the same way: passing ``principal`` and
``grants`` runs :func:`~imbra.runtime.task.authority.authorize_call` on every planned step --
first attempt and replan retry alike -- *before* validation, exactly the order
:func:`~imbra.runtime.task.authority.authorized_execute` fixes for the direct path. A refused
step never reaches the world, and the refusal is recorded in the trace like any other. Both
keywords are opt-in together and require ``tool_specs``, since authority is checked against the
declared capability's effects.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from .authority import GrantRegistry, Principal, authorize_call
from .replay import ExecutionTrace, TraceStep
from .toolcall import ToolCall, ToolSpec, validate_call

_STOP_TOOLS = {None, "__stop__", "STOP"}


@runtime_checkable
class World(Protocol):
    def step(self, action: dict[str, Any]) -> Any: ...

    @property
    def done(self) -> bool: ...

    def score(self) -> Any: ...


def _check_step(
    step: dict[str, Any],
    tool_specs: Mapping[str, ToolSpec] | None,
    principal: Principal | None = None,
    grants: GrantRegistry | None = None,
) -> None:
    """Refuse a planned step that names an unbound tool, an unauthorized call, or bad arguments.

    Fail-closed: an unknown tool is rejected rather than passed through, because "the planner may
    propose anything the world happens to accept" is exactly the bypass RUN-04-A1 rules out. Reuses
    ``validate_call`` so a schema change cannot make the two execution paths disagree, and
    ``authorize_call`` so authority precedes validation here exactly as it does on the direct
    ``authorized_execute`` path.
    """
    if tool_specs is None:
        return
    name = _tool_name(step)
    spec = tool_specs.get(name)
    if spec is None:
        raise ValueError(f"planned tool {name!r} is not explicitly bound")
    call = ToolCall(tool=name, args=dict(step.get("args") or {}), seed=step.get("seed"))
    if principal is not None and grants is not None:
        decision = authorize_call(principal, call, spec, grants)
        if not decision.allowed:
            raise ValueError(f"authority refused: {decision.reason}")
    validate_call(call, spec)


@dataclass(frozen=True)
class OrchestrationResult:
    answer: Any
    trace: ExecutionTrace
    stopped_reason: str
    elapsed_seconds: float


def _is_stop(step: dict[str, Any] | None) -> bool:
    if step is None:
        return True
    if "tool" not in step and "type" not in step:
        return False
    return step.get("tool", step.get("type")) in _STOP_TOOLS


def _tool_name(step: dict[str, Any]) -> str:
    name = step.get("tool", step.get("type"))
    if not name:
        raise ValueError("planned step requires a 'tool' or 'type' identifier")
    return str(name)


def orchestrate(
    question: str,
    plan_model: Callable[[str, list[dict[str, Any]]], dict[str, Any] | None],
    world: World,
    *,
    budget: int,
    confidence_threshold: float | None = None,
    wall_seconds: float | None = None,
    tool_specs: Mapping[str, ToolSpec] | None = None,
    principal: Principal | None = None,
    grants: GrantRegistry | None = None,
) -> OrchestrationResult:
    if not question or isinstance(budget, bool) or budget < 0:
        raise ValueError("question is required and budget must be non-negative")
    if wall_seconds is not None and wall_seconds < 0:
        raise ValueError("wall_seconds must be non-negative")
    if (principal is None) != (grants is None):
        raise ValueError("principal and grants must be supplied together")
    if principal is not None and tool_specs is None:
        raise ValueError("authority checks require tool_specs to resolve capabilities")
    started = time.monotonic()
    steps: list[TraceStep] = []
    history: list[dict[str, Any]] = []
    reason = "budget_exhausted"
    for _ in range(budget):
        if wall_seconds is not None and time.monotonic() - started >= wall_seconds:
            reason = "wall_budget_exhausted"
            break
        if world.done:
            reason = "world_done"
            break
        step = plan_model(question, history)
        if _is_stop(step):
            reason = "plan_stop"
            break
        if confidence_threshold is not None and float(step.get("confidence", 1.0)) < confidence_threshold:
            reason = "low_confidence"
            break
        try:
            _check_step(step, tool_specs, principal, grants)
            observation = world.step(step)
        except Exception as error:
            steps.append(TraceStep(_tool_name(step), dict(step.get("args") or {}), result={"error": str(error)}))
            retry = plan_model(question, [*history, {**step, "error": str(error)}])
            if _is_stop(retry):
                reason = "replan_failed"
                break
            try:
                # The replan path has to be gated too: a planner that gets one step refused must
                # not be able to slip the same unbound or unauthorized tool through on its retry.
                _check_step(retry, tool_specs, principal, grants)
                observation = world.step(retry)
            except Exception as retry_error:
                steps.append(
                    TraceStep(_tool_name(retry), dict(retry.get("args") or {}), result={"error": str(retry_error)})
                )
                reason = "replan_failed"
                break
            step = retry
        steps.append(TraceStep(_tool_name(step), dict(step.get("args") or {}), step.get("seed"), observation))
        history.append({**step, "result": observation})
    return OrchestrationResult(
        world.score(),
        ExecutionTrace(question, tuple(steps)),
        reason,
        time.monotonic() - started,
    )
