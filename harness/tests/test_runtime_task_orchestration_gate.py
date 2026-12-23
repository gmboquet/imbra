"""RUN-04-A1's bypass rule on the orchestration path.

A1 requires that a replaceable planner "can propose work but cannot bypass validation, authority,
or result admission". ``execute_call`` enforces that for the direct tool path. ``orchestrate`` is
the other path a planner can reach, and until ``tool_specs`` existed it enforced nothing: the
planner's dict went to ``World.step`` unexamined, and whether anything checked it depended
entirely on a caller-supplied world the protocol places no requirement on.

These tests pin the gate to the property that matters -- a refused step must never reach the
world at all, not merely be reported afterwards -- and pin that omitting ``tool_specs`` leaves the
previous world-trusting behaviour intact, since that is what makes the parameter safe to add.
"""

from __future__ import annotations

import unittest
from typing import Any

from imbra.runtime.task.orchestration import orchestrate
from imbra.runtime.task.toolcall import ToolSpec

_SPECS = {"allowed": ToolSpec(name="allowed", args=("x",), required=("x",))}


class _RecordingWorld:
    """A world that accepts anything and records it -- so a bypass is directly observable."""

    def __init__(self) -> None:
        self.seen: list[dict[str, Any]] = []

    def step(self, action: dict[str, Any]) -> Any:
        self.seen.append(action)
        return {"ok": True}

    @property
    def done(self) -> bool:
        return False

    def score(self) -> Any:
        return len(self.seen)


def _always(step: dict[str, Any] | None):
    return lambda _question, _history: step


def _once(step: dict[str, Any]):
    """Propose ``step`` first, then stop -- so a passing case terminates on its own."""
    return lambda _question, history: None if history else step


class GateRefusesUnauthorizedStepsTests(unittest.TestCase):
    """The load-bearing property: a refused step never reaches the world."""

    def test_an_unbound_tool_never_reaches_the_world(self) -> None:
        # A permissive world would happily run this. The point is that it is never asked to --
        # "the planner may propose anything the world happens to accept" is the bypass A1 rules out.
        world = _RecordingWorld()
        result = orchestrate("q", _always({"tool": "evil", "args": {}}), world, budget=3, tool_specs=_SPECS)

        self.assertEqual(world.seen, [])
        self.assertEqual(result.stopped_reason, "replan_failed")

    def test_unknown_arguments_never_reach_the_world(self) -> None:
        world = _RecordingWorld()
        orchestrate("q", _always({"tool": "allowed", "args": {"wrong": 1}}), world, budget=3, tool_specs=_SPECS)

        self.assertEqual(world.seen, [])

    def test_missing_required_arguments_never_reach_the_world(self) -> None:
        world = _RecordingWorld()
        orchestrate("q", _always({"tool": "allowed", "args": {}}), world, budget=3, tool_specs=_SPECS)

        self.assertEqual(world.seen, [])

    def test_the_replan_retry_is_gated_too(self) -> None:
        # The gap a first-attempt-only check would leave: a planner refused once must not be able
        # to slip the same unbound tool through on the retry the loop offers it.
        world = _RecordingWorld()
        attempts: list[int] = []

        def planner(_question, _history):
            attempts.append(1)
            return {"tool": "evil", "args": {}}

        orchestrate("q", planner, world, budget=2, tool_specs=_SPECS)

        self.assertEqual(world.seen, [])
        self.assertGreaterEqual(len(attempts), 2, "the retry path was never exercised")

    def test_the_refusal_is_recorded_in_the_trace(self) -> None:
        world = _RecordingWorld()
        result = orchestrate("q", _always({"tool": "evil", "args": {}}), world, budget=2, tool_specs=_SPECS)

        self.assertTrue(result.trace.steps)
        errors = [s for s in result.trace.steps if isinstance(s.result, dict) and "error" in s.result]
        self.assertTrue(errors, "a refused step must be auditable, not silently dropped")
        self.assertIn("not explicitly bound", errors[0].result["error"])


class GateAdmitsValidWorkTests(unittest.TestCase):
    """The gate must not be so strict it refuses the work it exists to authorize."""

    def test_a_valid_call_passes_through(self) -> None:
        world = _RecordingWorld()
        result = orchestrate("q", _once({"tool": "allowed", "args": {"x": 1}}), world, budget=3, tool_specs=_SPECS)

        self.assertEqual(world.seen, [{"tool": "allowed", "args": {"x": 1}}])
        self.assertEqual(result.answer, 1)

    def test_a_seed_is_carried_without_being_treated_as_an_argument(self) -> None:
        # seed lives on ToolCall, not in args; validating it as an argument would reject valid work.
        world = _RecordingWorld()
        orchestrate(
            "q", _once({"tool": "allowed", "args": {"x": 1}, "seed": 7}), world, budget=3, tool_specs=_SPECS
        )

        self.assertEqual(len(world.seen), 1)


class GateIsOptInTests(unittest.TestCase):
    """Omitting tool_specs must leave prior behaviour exactly as it was."""

    def test_without_specs_any_step_still_reaches_the_world(self) -> None:
        world = _RecordingWorld()
        orchestrate("q", _once({"tool": "anything", "args": {}}), world, budget=3)

        self.assertEqual(world.seen, [{"tool": "anything", "args": {}}])

    def test_without_specs_a_world_that_rejects_still_drives_replanning(self) -> None:
        class _Rejecting(_RecordingWorld):
            def step(self, action):
                self.seen.append(action)
                raise ValueError("world says no")

        world = _Rejecting()
        result = orchestrate("q", _always({"tool": "anything", "args": {}}), world, budget=2)

        self.assertEqual(len(world.seen), 2, "the world, not the gate, is the authority here")
        self.assertEqual(result.stopped_reason, "replan_failed")


if __name__ == "__main__":
    unittest.main()
