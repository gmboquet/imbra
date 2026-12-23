from __future__ import annotations

import unittest

from imbra.language.authority import (
    EffectApproval,
    ExecutionDisclosure,
    authorize_capability,
)
from imbra.language.model import Authority, CapabilityRef, ContractError, Effect, ResourceBudget


def capability(*effects: Effect) -> CapabilityRef:
    return CapabilityRef(
        capability_id="capability:fixture",
        version="1.0.0",
        input_schema="schema:input",
        output_schema="schema:output",
        effects=effects,
    )


PARENT_AUTHORITY = Authority(
    principals=("worker:b", "worker:a"),
    readable_scopes=("knowledge:public", "knowledge:private"),
    writable_scopes=("result:project",),
    allowed_effects=(Effect.PRIVILEGED, Effect.PURE, Effect.WRITE, Effect.EXTERNAL, Effect.READ),
    approvals=(
        "approval:write:owner-1",
        "approval:external:owner-1",
        "approval:privileged:owner-1",
    ),
)
PARENT_BUDGET = ResourceBudget(
    wall_seconds=60,
    cpu_seconds=120,
    accelerator_seconds=30,
    memory_bytes=1_000_000,
    storage_bytes=100_000,
    network_bytes=10_000,
    tokens=5_000,
    cost=10,
    child_depth=3,
)


class LanguageAuthorityTests(unittest.TestCase):
    def test_read_call_is_authorized_without_approval_and_receipt_is_deterministic(self) -> None:
        first = ExecutionDisclosure(
            authority=Authority(
                principals=("worker:b", "worker:a"),
                readable_scopes=("knowledge:private", "knowledge:public"),
                allowed_effects=(Effect.READ, Effect.PURE),
            ),
            budget=ResourceBudget(wall_seconds=5, cpu_seconds=10, memory_bytes=500_000),
            effects=(Effect.READ, Effect.PURE),
        )
        reordered = ExecutionDisclosure(
            authority=Authority(
                principals=("worker:a", "worker:b"),
                readable_scopes=("knowledge:public", "knowledge:private"),
                allowed_effects=(Effect.PURE, Effect.READ),
            ),
            budget=ResourceBudget(wall_seconds=5, cpu_seconds=10, memory_bytes=500_000),
            effects=(Effect.PURE, Effect.READ),
        )

        first_receipt = authorize_capability(
            capability(Effect.PURE, Effect.READ),
            first,
            parent_authority=PARENT_AUTHORITY,
            parent_budget=PARENT_BUDGET,
        )
        second_receipt = authorize_capability(
            capability(Effect.READ, Effect.PURE),
            reordered,
            parent_authority=PARENT_AUTHORITY,
            parent_budget=PARENT_BUDGET,
        )

        self.assertEqual(first_receipt, second_receipt)
        self.assertEqual(first_receipt.semantic_id, second_receipt.semantic_id)
        self.assertEqual(first_receipt.effects, (Effect.PURE, Effect.READ))

    def test_each_consequential_effect_requires_its_own_recognized_approval(self) -> None:
        disclosure = ExecutionDisclosure(
            authority=Authority(
                principals=("worker:a",),
                readable_scopes=("knowledge:public",),
                writable_scopes=("result:project",),
                allowed_effects=(Effect.EXTERNAL, Effect.WRITE),
                approvals=("approval:external:owner-1", "approval:write:owner-1"),
            ),
            budget=ResourceBudget(wall_seconds=30, network_bytes=1_000),
            effects=(Effect.WRITE, Effect.EXTERNAL),
            approvals=(
                EffectApproval(Effect.WRITE, "approval:write:owner-1"),
                EffectApproval(Effect.EXTERNAL, "approval:external:owner-1"),
            ),
        )

        receipt = authorize_capability(
            capability(Effect.EXTERNAL, Effect.WRITE),
            disclosure,
            parent_authority=PARENT_AUTHORITY,
            parent_budget=PARENT_BUDGET,
        )

        self.assertEqual(
            tuple(approval.effect for approval in receipt.approvals),
            (Effect.EXTERNAL, Effect.WRITE),
        )

    def test_authorization_fails_closed_for_escalation_and_incomplete_disclosure(self) -> None:
        fixtures = {
            "principal escalation": ExecutionDisclosure(
                Authority(principals=("worker:unknown",), allowed_effects=(Effect.PURE,)),
                ResourceBudget(),
                (Effect.PURE,),
            ),
            "read scope escalation": ExecutionDisclosure(
                Authority(readable_scopes=("knowledge:secret",), allowed_effects=(Effect.READ,)),
                ResourceBudget(),
                (Effect.READ,),
            ),
            "write scope escalation": ExecutionDisclosure(
                Authority(writable_scopes=("result:global",), allowed_effects=(Effect.WRITE,)),
                ResourceBudget(),
                (Effect.WRITE,),
                (EffectApproval(Effect.WRITE, "approval:write:owner-1"),),
            ),
            "effect escalation": ExecutionDisclosure(
                Authority(
                    allowed_effects=(Effect.PURE,),
                    approvals=("approval:privileged:owner-1",),
                ),
                ResourceBudget(),
                (Effect.PRIVILEGED,),
                (EffectApproval(Effect.PRIVILEGED, "approval:privileged:owner-1"),),
            ),
            "resource escalation": ExecutionDisclosure(
                Authority(allowed_effects=(Effect.PURE,)),
                ResourceBudget(tokens=PARENT_BUDGET.tokens + 1),
                (Effect.PURE,),
            ),
            "missing effect disclosure": ExecutionDisclosure(
                Authority(allowed_effects=(Effect.PURE, Effect.READ)),
                ResourceBudget(),
                (Effect.PURE,),
            ),
        }
        expected_capabilities = {
            "principal escalation": capability(Effect.PURE),
            "read scope escalation": capability(Effect.READ),
            "write scope escalation": capability(Effect.WRITE),
            "effect escalation": capability(Effect.PRIVILEGED),
            "resource escalation": capability(Effect.PURE),
            "missing effect disclosure": capability(Effect.PURE, Effect.READ),
        }

        for label, disclosure in fixtures.items():
            with self.subTest(label=label), self.assertRaises(ContractError):
                authorize_capability(
                    expected_capabilities[label],
                    disclosure,
                    parent_authority=PARENT_AUTHORITY,
                    parent_budget=PARENT_BUDGET,
                )

    def test_authorization_rejects_missing_forged_and_misbound_approvals(self) -> None:
        base_authority = Authority(
            writable_scopes=("result:project",),
            allowed_effects=(Effect.WRITE,),
            approvals=("approval:write:owner-1", "approval:external:owner-1"),
        )
        fixtures = {
            "missing": ExecutionDisclosure(
                base_authority,
                ResourceBudget(),
                (Effect.WRITE,),
            ),
            "not disclosed": ExecutionDisclosure(
                Authority(writable_scopes=("result:project",), allowed_effects=(Effect.WRITE,)),
                ResourceBudget(),
                (Effect.WRITE,),
                (EffectApproval(Effect.WRITE, "approval:write:owner-1"),),
            ),
            "forged": ExecutionDisclosure(
                Authority(
                    writable_scopes=("result:project",),
                    allowed_effects=(Effect.WRITE,),
                    approvals=("approval:write:forged",),
                ),
                ResourceBudget(),
                (Effect.WRITE,),
                (EffectApproval(Effect.WRITE, "approval:write:forged"),),
            ),
            "wrong effect": ExecutionDisclosure(
                base_authority,
                ResourceBudget(),
                (Effect.WRITE,),
                (EffectApproval(Effect.EXTERNAL, "approval:external:owner-1"),),
            ),
        }

        for label, disclosure in fixtures.items():
            with self.subTest(label=label), self.assertRaises(ContractError):
                authorize_capability(
                    capability(Effect.WRITE),
                    disclosure,
                    parent_authority=PARENT_AUTHORITY,
                    parent_budget=PARENT_BUDGET,
                )

    def test_disclosure_rejects_duplicate_effects_and_approval_reuse(self) -> None:
        with self.assertRaises(ContractError):
            ExecutionDisclosure(
                Authority(allowed_effects=(Effect.PURE,)),
                ResourceBudget(),
                (Effect.PURE, Effect.PURE),
            )
        with self.assertRaises(ContractError):
            ExecutionDisclosure(
                Authority(
                    allowed_effects=(Effect.WRITE, Effect.EXTERNAL),
                    approvals=("approval:write:shared", "approval:external:shared"),
                ),
                ResourceBudget(),
                (Effect.WRITE, Effect.EXTERNAL),
                (
                    EffectApproval(Effect.WRITE, "approval:write:shared"),
                    EffectApproval(Effect.EXTERNAL, "approval:write:shared"),
                ),
            )
        with self.assertRaises(ContractError):
            EffectApproval(Effect.WRITE, "approval:external:owner-1")


if __name__ == "__main__":
    unittest.main()
