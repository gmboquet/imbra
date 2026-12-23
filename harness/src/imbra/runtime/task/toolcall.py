"""Canonical tool declarations and explicit, authorized invocation."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from imbra.language import CapabilityRef, Effect, semantic_hash
from imbra.language.canonical import encode_bytes
from imbra.language.model import json_value


@dataclass(frozen=True)
class ToolSpec:
    name: str
    args: tuple[str, ...] = ()
    required: tuple[str, ...] | None = None
    input_schema: str = "imbra.runtime.tool-input/v1"
    output_schema: str = "imbra.runtime.tool-output/v1"
    effects: tuple[Effect, ...] = (Effect.PURE,)
    version: str = "1.0.0"

    def __post_init__(self) -> None:
        if not self.name or len(self.args) != len(set(self.args)):
            raise ValueError("tool name is required and argument names must be unique")
        required = self.args if self.required is None else tuple(self.required)
        if len(required) != len(set(required)) or not set(required) <= set(self.args):
            raise ValueError("required arguments must be a unique subset of declared arguments")
        object.__setattr__(self, "required", required)

    @property
    def capability(self) -> CapabilityRef:
        return CapabilityRef(
            self.name,
            self.version,
            self.input_schema,
            self.output_schema,
            effects=self.effects,
            verifier="imbra.runtime.task.toolcall.validate_call",
        )


@dataclass(frozen=True)
class ToolCall:
    tool: str
    args: dict[str, Any] = field(default_factory=dict)
    call_id: str = ""
    seed: int | None = None

    def __post_init__(self) -> None:
        if not self.tool:
            raise ValueError("tool call requires a tool id")
        if self.seed is not None and (isinstance(self.seed, bool) or not isinstance(self.seed, int)):
            raise ValueError("tool-call seed must be an integer")
        encode_bytes(json_value(self.args))

    @property
    def identity(self) -> str:
        return semantic_hash(self)


def validate_call(call: ToolCall, spec: ToolSpec) -> None:
    if call.tool != spec.name:
        raise ValueError(f"call targets {call.tool!r}, not specification {spec.name!r}")
    unknown = sorted(set(call.args) - set(spec.args))
    missing = sorted(set(spec.required or ()) - set(call.args))
    if unknown or missing:
        raise ValueError(f"invalid tool arguments: unknown={unknown}, missing={missing}")


def execute_call(
    call: ToolCall,
    specs: Mapping[str, ToolSpec],
    executors: Mapping[str, Callable[..., Any]],
) -> Any:
    """Invoke one call through mappings explicitly supplied by the caller."""

    try:
        spec = specs[call.tool]
        executor = executors[call.tool]
    except KeyError as error:
        raise KeyError(f"tool {call.tool!r} is not explicitly bound") from error
    validate_call(call, spec)
    arguments = dict(call.args)
    if call.seed is not None:
        arguments["seed"] = call.seed
    return executor(**arguments)
