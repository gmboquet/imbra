from __future__ import annotations

import unittest

from imbra.language import ArtifactRef, Authority, CapabilityRef, Effect, Problem, ResourceBudget
from imbra.language.model import ContractError


class LanguageTest(unittest.TestCase):
    def test_wire_digest_and_capability_effects_are_unambiguous(self) -> None:
        with self.assertRaises(ContractError):
            ArtifactRef("artifact", "schema", "1", "A" * 64)
        with self.assertRaises(ContractError):
            CapabilityRef("capability", "1", "input", "output", ())

    def test_child_cannot_expand_authority_or_budget(self) -> None:
        parent = Problem(
            problem_id="parent",
            objective="answer",
            output_schema="schema:answer",
            acceptance={"verified": True},
            authority=Authority(
                principals=("operator",),
                readable_scopes=("public", "private"),
                writable_scopes=("scratch",),
                allowed_effects=(Effect.PURE, Effect.READ, Effect.WRITE),
            ),
            budget=ResourceBudget(wall_seconds=10, cpu_seconds=8, storage_bytes=1000, child_depth=2),
        )
        valid_child = Problem(
            problem_id="child",
            parent_problem_id="parent",
            objective="subproblem",
            output_schema="schema:answer",
            acceptance={"verified": True},
            authority=Authority(
                principals=("operator",),
                readable_scopes=("public",),
                allowed_effects=(Effect.PURE, Effect.READ),
            ),
            budget=ResourceBudget(wall_seconds=5, cpu_seconds=4, storage_bytes=500, child_depth=1),
        )
        parent.validate_child(valid_child)

        invalid_child = dataclass_replace(
            valid_child,
            authority=Authority(
                principals=("operator",),
                readable_scopes=("public", "secret"),
                allowed_effects=(Effect.PURE, Effect.READ),
            ),
        )
        with self.assertRaises(ContractError):
            parent.validate_child(invalid_child)

    def test_validate_child_checks_containment_and_leaves_termination_to_the_caller(self) -> None:
        """A child may keep its parent's child_depth here; this pins that as a decision.

        Two callers terminate delegation differently: the interpreter treats child_depth as a
        decreasing measure and refuses an equal-depth child itself, while DelegationRequest treats
        it as a ceiling on total depth and advances an explicit counter instead. Tightening this
        method to demand a strict decrease would refuse the second caller's provably-terminating
        chains, so the rule stays containment-only and each caller supplies its own measure. If this
        assertion ever starts failing, the kernel contract changed and
        imbra.runtime.delegation must be re-checked before the change is accepted.
        """
        parent = Problem(
            problem_id="parent",
            objective="answer",
            output_schema="schema:answer",
            acceptance={"verified": True},
            budget=ResourceBudget(child_depth=3),
        )
        equal_depth_child = Problem(
            problem_id="child",
            parent_problem_id="parent",
            objective="subproblem",
            output_schema="schema:answer",
            acceptance={"verified": True},
            budget=ResourceBudget(child_depth=3),
        )
        self.assertTrue(equal_depth_child.budget.is_subset_of(parent.budget))
        parent.validate_child(equal_depth_child)

        # Containment is still real: one dimension over the parent's allowance is refused.
        with self.assertRaises(ContractError):
            parent.validate_child(
                dataclass_replace(equal_depth_child, budget=ResourceBudget(child_depth=4))
            )


def dataclass_replace(value: object, **changes: object) -> object:
    import dataclasses

    return dataclasses.replace(value, **changes)


if __name__ == "__main__":
    unittest.main()
