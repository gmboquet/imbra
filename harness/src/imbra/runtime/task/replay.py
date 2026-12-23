"""Deterministic tool-call traces with explicit replay bindings."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from imbra.language import canonical, semantic_hash
from imbra.language.model import json_value


@dataclass(frozen=True)
class TraceStep:
    tool: str
    args: dict[str, Any] = field(default_factory=dict)
    seed: int | None = None
    result: Any = None

    def __post_init__(self) -> None:
        if not self.tool:
            raise ValueError("trace step requires a tool id")
        canonical.encode_bytes(json_value(self.args))
        canonical.encode_bytes(json_value(self.result))

    def to_json(self) -> dict[str, Any]:
        return {"tool": self.tool, "args": self.args, "seed": self.seed, "result": self.result}

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> TraceStep:
        return cls(str(value["tool"]), dict(value.get("args") or {}), value.get("seed"), value.get("result"))


@dataclass(frozen=True)
class ExecutionTrace:
    request: str
    steps: tuple[TraceStep, ...] = ()

    def __post_init__(self) -> None:
        if not self.request:
            raise ValueError("execution trace requires a request")
        object.__setattr__(self, "steps", tuple(self.steps))

    @property
    def identity(self) -> str:
        return semantic_hash(self)

    def to_json(self) -> dict[str, Any]:
        return {"request": self.request, "steps": [step.to_json() for step in self.steps]}

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> ExecutionTrace:
        return cls(str(value["request"]), tuple(TraceStep.from_json(step) for step in value.get("steps", ())))

    def dumps(self) -> str:
        return canonical.encode_bytes(self.to_json()).decode("utf-8")


def record_step(
    tools: Mapping[str, Callable[..., Any]],
    tool: str,
    args: dict[str, Any],
    *,
    seed: int | None = None,
) -> TraceStep:
    arguments = dict(args)
    if seed is not None:
        arguments["seed"] = seed
    result = tools[tool](**arguments)
    return TraceStep(tool, dict(args), seed, result)


def replay(trace: ExecutionTrace, tools: Mapping[str, Callable[..., Any]]) -> ExecutionTrace:
    return ExecutionTrace(
        trace.request,
        tuple(record_step(tools, step.tool, step.args, seed=step.seed) for step in trace.steps),
    )


def diff(left: ExecutionTrace, right: ExecutionTrace) -> list[tuple[int, str]]:
    mismatches: list[tuple[int, str]] = []
    for index, (a, b) in enumerate(zip(left.steps, right.steps, strict=False)):
        if a.tool != b.tool or semantic_hash(json_value(a.result)) != semantic_hash(json_value(b.result)):
            mismatches.append((index, a.tool))
    if len(left.steps) != len(right.steps):
        mismatches.append((min(len(left.steps), len(right.steps)), "length_mismatch"))
    return mismatches


def is_bit_identical_replay(trace: ExecutionTrace, tools: Mapping[str, Callable[..., Any]]) -> bool:
    return not diff(trace, replay(trace, tools))
