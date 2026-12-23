"""RUN-04-A1's authority and result-admission clauses, proven in both directions.

A1 requires that replaceable planners and providers "can propose work but cannot bypass
validation, authority, or result admission". The validation clause is pinned by
``tests/test_runtime_task_orchestration_gate.py`` and the migrated toolcall contract tests. These
tests pin the other two clauses to their load-bearing properties:

* Authority is deny-by-default and precedes validation and execution. A call without an explicit
  grant, outside the principal's declaration, or above its effect ceiling must never reach the
  executor at all -- observable because the recording executor stays empty -- and every verdict is
  a frozen decision recording exactly what was checked.
* Providers propose; only admission binds. A refused admission carries the reason and no receipt,
  an admitted one carries a receipt that is deterministic over the executed call and the output's
  canonical form, and the proposal itself is never rewritten.
* Replaceability is a property of the gates, not of the callables: two different planner or
  provider implementations producing the same call or output receive identical decisions and
  identical receipts.

Each gate is also exercised the passing way, because a gate that refuses everything would satisfy
the refusal tests while doing no work.
"""

from __future__ import annotations

import copy
import dataclasses
import re
import unittest
from typing import Any

from imbra.language import Effect
from imbra.runtime.task.authority import (
    AuthorityDecision,
    AuthorizedExecution,
    Grant,
    GrantRegistry,
    Principal,
    ResultAdmission,
    ResultProposal,
    admit_result,
    authorize_call,
    authorized_execute,
)
from imbra.runtime.task.orchestration import OrchestrationResult, orchestrate
from imbra.runtime.task.router import Router, RouteReceipt, TierBinding, TierDecision, TierSpec
from imbra.runtime.task.toolcall import ToolCall, ToolSpec

_READ_SPEC = ToolSpec(name="lookup", args=("key",), required=("key",), effects=(Effect.READ,))
_WRITE_SPEC = ToolSpec(name="store", args=("key", "value"), required=("key", "value"), effects=(Effect.WRITE,))
_SPECS = {"lookup": _READ_SPEC, "store": _WRITE_SPEC}

_HEX_DIGEST = re.compile(r"[0-9a-f]{64}")


def _reader(*capabilities: str, ceiling: Effect | None = Effect.READ) -> Principal:
    return Principal("planner-1", capabilities=capabilities or ("lookup",), effect_ceiling=ceiling)


def _granted(*capabilities: str, principal_id: str = "planner-1") -> GrantRegistry:
    return GrantRegistry.of(Grant(principal_id, name) for name in (capabilities or ("lookup",)))


class _Recorder:
    """An executor that records every invocation, so a bypass is directly observable."""

    def __init__(self, result: Any = None) -> None:
        self.invocations: list[dict[str, Any]] = []
        self._result = {"ok": True} if result is None else result

    def __call__(self, **kwargs: Any) -> Any:
        self.invocations.append(kwargs)
        return self._result


class PrincipalContractTests(unittest.TestCase):
    def test_a_principal_normalizes_its_declaration(self) -> None:
        principal = Principal("p", capabilities=["lookup", "store"], effect_ceiling=Effect.WRITE)

        self.assertEqual(principal.capabilities, ("lookup", "store"))
        self.assertIs(principal.effect_ceiling, Effect.WRITE)

    def test_malformed_principals_are_refused_at_construction(self) -> None:
        with self.assertRaises(ValueError):
            Principal("")
        with self.assertRaises(ValueError):
            Principal("p", effect_ceiling="cosmic")

    def test_duplicate_or_wildcard_declarations_are_refused(self) -> None:
        with self.assertRaises(ValueError):
            Principal("p", capabilities=("lookup", "lookup"))
        with self.assertRaises(ValueError):
            Principal("p", capabilities=("*",))


class GrantContractTests(unittest.TestCase):
    def test_a_plain_grant_covers_exactly_its_principal_and_capability(self) -> None:
        grant = Grant("p", "lookup")

        self.assertTrue(grant.covers("p", "lookup"))
        self.assertFalse(grant.covers("p", "store"))
        self.assertFalse(grant.covers("q", "lookup"))

    def test_wildcards_and_malformed_grants_cannot_be_constructed_implicitly(self) -> None:
        with self.assertRaises(ValueError):
            Grant("p", "*")
        with self.assertRaises(ValueError):
            Grant("p", "look*")
        with self.assertRaises(ValueError):
            Grant("p", "lookup", all_capabilities=True)
        with self.assertRaises(ValueError):
            Grant("", "lookup")

    def test_the_explicit_wildcard_covers_any_capability_for_its_principal_only(self) -> None:
        grant = Grant.wildcard("p")

        self.assertTrue(grant.covers("p", "lookup"))
        self.assertTrue(grant.covers("p", "anything-else"))
        self.assertFalse(grant.covers("q", "lookup"))


class GrantRegistryTests(unittest.TestCase):
    def test_registration_is_deterministic_and_duplicates_collapse(self) -> None:
        first = GrantRegistry.of([Grant("p", "store"), Grant("p", "lookup"), Grant("p", "store")])
        second = GrantRegistry.of([Grant("p", "lookup"), Grant("p", "store")])

        self.assertEqual(first, second)
        self.assertEqual(len(first.grants), 2)

    def test_covering_prefers_the_exact_grant_and_denies_unknown_principals(self) -> None:
        registry = GrantRegistry.of([Grant.wildcard("p"), Grant("p", "lookup")])

        exact = registry.covering("p", "lookup")
        self.assertIsNotNone(exact)
        self.assertFalse(exact.all_capabilities)
        wildcard = registry.covering("p", "anything-else")
        self.assertIsNotNone(wildcard)
        self.assertTrue(wildcard.all_capabilities)
        self.assertIsNone(registry.covering("q", "lookup"))

    def test_for_principal_lists_only_that_principals_grants(self) -> None:
        registry = GrantRegistry.of([Grant("p", "lookup"), Grant("q", "store")])

        self.assertEqual([grant.capability for grant in registry.for_principal("p")], ["lookup"])


class AuthorizeCallTests(unittest.TestCase):
    def test_a_granted_declared_call_within_the_ceiling_is_allowed(self) -> None:
        decision = authorize_call(_reader(), ToolCall(tool="lookup", args={"key": "k"}), _READ_SPEC, _granted())

        self.assertIsInstance(decision, AuthorityDecision)
        self.assertTrue(decision.allowed)
        self.assertEqual(decision.principal_id, "planner-1")
        self.assertEqual(decision.capability, "lookup")
        self.assertEqual(decision.effects_checked, (Effect.READ,))

    def test_an_empty_registry_refuses_by_default(self) -> None:
        decision = authorize_call(
            _reader(), ToolCall(tool="lookup", args={"key": "k"}), _READ_SPEC, GrantRegistry()
        )

        self.assertFalse(decision.allowed)
        self.assertIn("refused by default", decision.reason)

    def test_a_grant_for_a_different_principal_does_not_transfer(self) -> None:
        grants = _granted("lookup", principal_id="someone-else")
        decision = authorize_call(_reader(), ToolCall(tool="lookup", args={"key": "k"}), _READ_SPEC, grants)

        self.assertFalse(decision.allowed)

    def test_an_undeclared_capability_is_refused_even_when_granted(self) -> None:
        principal = _reader("store", ceiling=None)
        decision = authorize_call(
            principal, ToolCall(tool="lookup", args={"key": "k"}), _READ_SPEC, _granted("lookup")
        )

        self.assertFalse(decision.allowed)
        self.assertIn("does not declare", decision.reason)

    def test_the_effect_ceiling_refuses_stronger_effects_and_records_them(self) -> None:
        principal = _reader("store", ceiling=Effect.READ)
        call = ToolCall(tool="store", args={"key": "k", "value": 1})
        decision = authorize_call(principal, call, _WRITE_SPEC, _granted("store"))

        self.assertFalse(decision.allowed)
        self.assertIn("write", decision.reason)
        self.assertEqual(decision.effects_checked, (Effect.WRITE,))

    def test_the_ceiling_is_inclusive_and_optional(self) -> None:
        at_ceiling = authorize_call(
            _reader(ceiling=Effect.READ), ToolCall(tool="lookup", args={"key": "k"}), _READ_SPEC, _granted()
        )
        self.assertTrue(at_ceiling.allowed)

        privileged_spec = ToolSpec(name="lookup", args=("key",), effects=(Effect.PRIVILEGED,))
        unbounded = authorize_call(
            _reader(ceiling=None), ToolCall(tool="lookup", args={"key": "k"}), privileged_spec, _granted()
        )
        self.assertTrue(unbounded.allowed)

    def test_a_call_that_targets_a_different_capability_is_refused(self) -> None:
        decision = authorize_call(
            _reader("lookup", "store"), ToolCall(tool="store", args={}), _READ_SPEC, _granted("store")
        )

        self.assertFalse(decision.allowed)
        self.assertIn("not the bound capability", decision.reason)

    def test_decisions_are_frozen_values_equal_across_identical_checks(self) -> None:
        call = ToolCall(tool="lookup", args={"key": "k"})
        first = authorize_call(_reader(), call, _READ_SPEC, _granted())
        second = authorize_call(_reader(), call, _READ_SPEC, _granted())

        self.assertEqual(first, second)
        with self.assertRaises(dataclasses.FrozenInstanceError):
            first.allowed = False

    def test_two_planner_implementations_receive_identical_decisions(self) -> None:
        def planner_a() -> dict[str, Any]:
            return {"tool": "lookup", "args": {"key": "k"}}

        def planner_b() -> dict[str, Any]:
            step = {"args": dict([("key", "k")])}
            step["tool"] = "look" + "up"
            return step

        decisions = []
        for planner in (planner_a, planner_b):
            step = planner()
            call = ToolCall(tool=step["tool"], args=step["args"])
            decisions.append(authorize_call(_reader(), call, _READ_SPEC, _granted()))

        self.assertEqual(decisions[0], decisions[1])


class AuthorizedExecuteTests(unittest.TestCase):
    def test_a_granted_valid_call_executes_and_returns_the_result(self) -> None:
        recorder = _Recorder(result={"value": 7})
        outcome = authorized_execute(
            _reader(),
            ToolCall(tool="lookup", args={"key": "k"}),
            _SPECS,
            {"lookup": recorder},
            _granted(),
        )

        self.assertTrue(outcome.executed)
        self.assertTrue(outcome.decision.allowed)
        self.assertEqual(outcome.result, {"value": 7})
        self.assertEqual(recorder.invocations, [{"key": "k"}])

    def test_an_ungranted_call_never_reaches_the_executor(self) -> None:
        recorder = _Recorder()
        outcome = authorized_execute(
            _reader(),
            ToolCall(tool="lookup", args={"key": "k"}),
            _SPECS,
            {"lookup": recorder},
            GrantRegistry(),
        )

        self.assertEqual(recorder.invocations, [])
        self.assertFalse(outcome.executed)
        self.assertIsNone(outcome.result)

    def test_a_ceiling_violation_never_reaches_the_executor(self) -> None:
        recorder = _Recorder()
        outcome = authorized_execute(
            _reader("store", ceiling=Effect.READ),
            ToolCall(tool="store", args={"key": "k", "value": 1}),
            _SPECS,
            {"store": recorder},
            _granted("store"),
        )

        self.assertEqual(recorder.invocations, [])
        self.assertFalse(outcome.executed)

    def test_an_unbound_tool_is_refused_with_nothing_checked(self) -> None:
        recorder = _Recorder()
        outcome = authorized_execute(
            _reader("ghost"),
            ToolCall(tool="ghost", args={}),
            _SPECS,
            {"ghost": recorder},
            _granted("ghost"),
        )

        self.assertEqual(recorder.invocations, [])
        self.assertFalse(outcome.executed)
        self.assertEqual(outcome.decision.effects_checked, ())
        self.assertIn("not explicitly bound", outcome.decision.reason)

    def test_authority_precedes_validation(self) -> None:
        # This call is both ungranted and argument-invalid. Authority must answer first, so the
        # outcome is a typed refusal rather than validation's ValueError.
        recorder = _Recorder()
        outcome = authorized_execute(
            _reader(),
            ToolCall(tool="lookup", args={"wrong": 1}),
            _SPECS,
            {"lookup": recorder},
            GrantRegistry(),
        )

        self.assertFalse(outcome.executed)
        self.assertIn("no grant", outcome.decision.reason)
        self.assertEqual(recorder.invocations, [])

    def test_validation_still_gates_a_granted_call(self) -> None:
        recorder = _Recorder()
        with self.assertRaisesRegex(ValueError, "invalid tool arguments"):
            authorized_execute(
                _reader(),
                ToolCall(tool="lookup", args={"wrong": 1}),
                _SPECS,
                {"lookup": recorder},
                _granted(),
            )

        self.assertEqual(recorder.invocations, [])

    def test_a_refusal_cannot_be_dressed_up_as_an_execution(self) -> None:
        refused = authorize_call(
            _reader(), ToolCall(tool="lookup", args={"key": "k"}), _READ_SPEC, GrantRegistry()
        )

        with self.assertRaises(ValueError):
            AuthorizedExecution(refused, executed=True, result={"value": 7})
        with self.assertRaises(ValueError):
            AuthorizedExecution(refused, executed=False, result={"value": 7})


class ResultAdmissionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.call = ToolCall(tool="lookup", args={"key": "k"})
        self.validator = lambda output: isinstance(output, dict) and "value" in output

    def _proposal(self, output: Any, provider_id: str = "provider-a") -> ResultProposal:
        return ResultProposal(self.call.identity, provider_id, output)

    def test_a_valid_proposal_is_admitted_with_a_receipt(self) -> None:
        admission = admit_result(
            self._proposal({"value": 42}), _READ_SPEC, call=self.call, validator=self.validator
        )

        self.assertTrue(admission.admitted)
        self.assertEqual(admission.provider_id, "provider-a")
        self.assertRegex(admission.receipt, _HEX_DIGEST)

    def test_a_schema_invalid_output_is_refused_without_a_receipt(self) -> None:
        admission = admit_result(
            self._proposal({"wrong": 1}), _READ_SPEC, call=self.call, validator=self.validator
        )

        self.assertFalse(admission.admitted)
        self.assertIsNone(admission.receipt)
        self.assertIn("validator rejected", admission.reason)

    def test_a_raising_validator_refuses_instead_of_propagating(self) -> None:
        def validator(output: Any) -> bool:
            raise RuntimeError("schema backend unavailable")

        admission = admit_result(self._proposal({"value": 42}), _READ_SPEC, call=self.call, validator=validator)

        self.assertFalse(admission.admitted)
        self.assertIsNone(admission.receipt)
        self.assertIn("RuntimeError", admission.reason)

    def test_a_proposal_for_a_different_call_or_specification_is_refused(self) -> None:
        other_call = ToolCall(tool="lookup", args={"key": "other"})
        wandering = ResultProposal(other_call.identity, "provider-a", {"value": 42})
        admission = admit_result(wandering, _READ_SPEC, call=self.call, validator=self.validator)
        self.assertFalse(admission.admitted)
        self.assertIn("not the executed call", admission.reason)

        mismatched_spec = admit_result(
            self._proposal({"value": 42}), _WRITE_SPEC, call=self.call, validator=self.validator
        )
        self.assertFalse(mismatched_spec.admitted)
        self.assertIn("not specification", mismatched_spec.reason)

    def test_non_encodable_output_is_refused(self) -> None:
        admission = admit_result(
            self._proposal(object()), _READ_SPEC, call=self.call, validator=lambda output: True
        )

        self.assertFalse(admission.admitted)
        self.assertIsNone(admission.receipt)
        self.assertIn("not canonically encodable", admission.reason)

    def test_a_refusal_is_structurally_evidence_free(self) -> None:
        with self.assertRaises(ValueError):
            ResultAdmission(False, "refused", self.call.identity, "provider-a", receipt="deadbeef")
        with self.assertRaises(ValueError):
            ResultAdmission(True, "admitted", self.call.identity, "provider-a", receipt=None)

    def test_the_receipt_is_deterministic_across_providers(self) -> None:
        # Provider replaceability: two implementations, same output, identical receipt.
        def provider_a() -> dict[str, Any]:
            return {"value": 42}

        def provider_b() -> dict[str, Any]:
            return {"value": 41 + 1}

        admissions = [
            admit_result(
                self._proposal(provider(), provider_id=name),
                _READ_SPEC,
                call=self.call,
                validator=self.validator,
            )
            for name, provider in (("provider-a", provider_a), ("provider-b", provider_b))
        ]

        self.assertTrue(all(item.admitted for item in admissions))
        self.assertEqual(admissions[0].receipt, admissions[1].receipt)

    def test_the_receipt_distinguishes_outputs_and_calls(self) -> None:
        base = admit_result(self._proposal({"value": 42}), _READ_SPEC, call=self.call, validator=self.validator)
        different_output = admit_result(
            self._proposal({"value": 43}), _READ_SPEC, call=self.call, validator=self.validator
        )
        other_call = ToolCall(tool="lookup", args={"key": "other"})
        different_call = admit_result(
            ResultProposal(other_call.identity, "provider-a", {"value": 42}),
            _READ_SPEC,
            call=other_call,
            validator=self.validator,
        )

        self.assertNotEqual(base.receipt, different_output.receipt)
        self.assertNotEqual(base.receipt, different_call.receipt)

    def test_admission_never_mutates_the_proposal(self) -> None:
        output = {"value": 42, "detail": {"unit": "ms"}}
        proposal = self._proposal(output)
        snapshot = copy.deepcopy(output)

        admit_result(proposal, _READ_SPEC, call=self.call, validator=self.validator)

        self.assertIs(proposal.output, output)
        self.assertEqual(output, snapshot)
        self.assertEqual(proposal, self._proposal({"value": 42, "detail": {"unit": "ms"}}))

    def test_a_routed_provider_answer_passes_the_same_admission_gate(self) -> None:
        # The router is this runtime's provider seam. Whichever tier answers, the answer is still
        # only a proposal until admission binds it -- routing does not shortcut the gate.
        tiers = (
            TierBinding(TierSpec("cache", 0.01), lambda request: TierDecision(False, reason="miss")),
            TierBinding(
                TierSpec("exact", 1.0, fallback=True),
                lambda request: TierDecision(True, answer={"value": 42}),
            ),
        )
        receipt = Router(tiers).route({"key": "k"})
        self.assertIsInstance(receipt, RouteReceipt)

        admission = admit_result(
            ResultProposal(self.call.identity, receipt.tier_id, receipt.answer),
            _READ_SPEC,
            call=self.call,
            validator=self.validator,
        )

        self.assertTrue(admission.admitted)
        self.assertEqual(admission.provider_id, "exact")


class _RecordingWorld:
    """A world that accepts anything and records it, so an authority bypass is observable."""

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


def _always(step: dict[str, Any]):
    return lambda _question, _history: step


def _once(step: dict[str, Any]):
    return lambda _question, history: None if history else step


class OrchestrationAuthorityTests(unittest.TestCase):
    """The planning loop honours the same authority gate as the direct execution path."""

    def test_an_ungranted_planned_step_never_reaches_the_world(self) -> None:
        world = _RecordingWorld()
        result = orchestrate(
            "q",
            _always({"tool": "lookup", "args": {"key": "k"}}),
            world,
            budget=3,
            tool_specs=_SPECS,
            principal=_reader(),
            grants=GrantRegistry(),
        )

        self.assertEqual(world.seen, [])
        self.assertEqual(result.stopped_reason, "replan_failed")

    def test_a_granted_planned_step_reaches_the_world(self) -> None:
        world = _RecordingWorld()
        result = orchestrate(
            "q",
            _once({"tool": "lookup", "args": {"key": "k"}}),
            world,
            budget=3,
            tool_specs=_SPECS,
            principal=_reader(),
            grants=_granted(),
        )

        self.assertIsInstance(result, OrchestrationResult)
        self.assertEqual(world.seen, [{"tool": "lookup", "args": {"key": "k"}}])
        self.assertEqual(result.answer, 1)

    def test_the_replan_retry_is_authority_gated_and_recorded(self) -> None:
        world = _RecordingWorld()
        attempts: list[int] = []

        def planner(_question: str, _history: list[dict[str, Any]]) -> dict[str, Any]:
            attempts.append(1)
            return {"tool": "lookup", "args": {"key": "k"}}

        result = orchestrate(
            "q", planner, world, budget=2, tool_specs=_SPECS, principal=_reader(), grants=GrantRegistry()
        )

        self.assertEqual(world.seen, [])
        self.assertGreaterEqual(len(attempts), 2, "the retry path was never exercised")
        errors = [s for s in result.trace.steps if isinstance(s.result, dict) and "error" in s.result]
        self.assertTrue(errors)
        self.assertIn("authority refused", errors[0].result["error"])

    def test_the_authority_refusal_precedes_the_validation_refusal(self) -> None:
        # The step is both ungranted and argument-invalid; the recorded error must be authority's.
        world = _RecordingWorld()
        result = orchestrate(
            "q",
            _always({"tool": "lookup", "args": {"wrong": 1}}),
            world,
            budget=2,
            tool_specs=_SPECS,
            principal=_reader(),
            grants=GrantRegistry(),
        )

        self.assertEqual(world.seen, [])
        errors = [s for s in result.trace.steps if isinstance(s.result, dict) and "error" in s.result]
        self.assertIn("authority refused", errors[0].result["error"])
        self.assertNotIn("invalid tool arguments", errors[0].result["error"])

    def test_an_effect_ceiling_holds_on_the_planning_path(self) -> None:
        world = _RecordingWorld()
        orchestrate(
            "q",
            _always({"tool": "store", "args": {"key": "k", "value": 1}}),
            world,
            budget=2,
            tool_specs=_SPECS,
            principal=_reader("store", ceiling=Effect.READ),
            grants=_granted("store"),
        )

        self.assertEqual(world.seen, [])

    def test_the_authority_keywords_must_travel_together_with_tool_specs(self) -> None:
        world = _RecordingWorld()
        planner = _once({"tool": "lookup", "args": {"key": "k"}})

        with self.assertRaisesRegex(ValueError, "supplied together"):
            orchestrate("q", planner, world, budget=1, tool_specs=_SPECS, principal=_reader())
        with self.assertRaisesRegex(ValueError, "supplied together"):
            orchestrate("q", planner, world, budget=1, tool_specs=_SPECS, grants=_granted())
        with self.assertRaisesRegex(ValueError, "require tool_specs"):
            orchestrate("q", planner, world, budget=1, principal=_reader(), grants=_granted())

    def test_omitting_the_authority_keywords_preserves_prior_behaviour(self) -> None:
        # Validation-only gating must stay exactly as it was: a bound, well-formed step reaches
        # the world whether or not any registry would have granted it.
        world = _RecordingWorld()
        orchestrate("q", _once({"tool": "lookup", "args": {"key": "k"}}), world, budget=3, tool_specs=_SPECS)

        self.assertEqual(world.seen, [{"tool": "lookup", "args": {"key": "k"}}])


if __name__ == "__main__":
    unittest.main()
