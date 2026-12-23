"""Fail-closed, cost-accounted routing over explicitly bound tiers."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class TierSpec:
    tier_id: str
    cost_per_request: float
    fallback: bool = False

    def __post_init__(self) -> None:
        if not self.tier_id or not math.isfinite(self.cost_per_request) or self.cost_per_request < 0:
            raise ValueError("tier id and finite non-negative cost are required")


@dataclass(frozen=True)
class TierDecision:
    accepted: bool
    answer: Any = None
    evidence: dict[str, Any] = field(default_factory=dict)
    reason: str = ""


@dataclass(frozen=True)
class TierBinding:
    spec: TierSpec
    decide: Callable[[Any], TierDecision] = field(repr=False, compare=False)


@dataclass(frozen=True)
class RouteReceipt:
    tier_id: str
    answer: Any
    attempts: tuple[str, ...]
    failures: tuple[str, ...]
    realized_cost: float
    harvested: bool


class Router:
    def __init__(self, tiers: tuple[TierBinding, ...]) -> None:
        if len(tiers) < 2 or not tiers[-1].spec.fallback or any(tier.spec.fallback for tier in tiers[:-1]):
            raise ValueError("router requires one or more tiers followed by exactly one fallback")
        ids = tuple(tier.spec.tier_id for tier in tiers)
        if len(ids) != len(set(ids)):
            raise ValueError("router tier ids must be unique")
        self.tiers = tiers
        self.answer_counts = {tier_id: 0 for tier_id in ids}
        self.total_cost = 0.0
        self.harvested: list[tuple[Any, Any]] = []

    def route(self, request: Any) -> RouteReceipt:
        attempts: list[str] = []
        failures: list[str] = []
        incurred = 0.0
        for binding in self.tiers:
            attempts.append(binding.spec.tier_id)
            incurred += binding.spec.cost_per_request
            try:
                decision = binding.decide(request)
            except Exception as error:
                failures.append(f"{binding.spec.tier_id}:{type(error).__name__}:{error}")
                continue
            if decision.accepted:
                harvested = binding.spec.fallback
                if harvested:
                    self.harvested.append((request, decision.answer))
                self.answer_counts[binding.spec.tier_id] += 1
                self.total_cost += incurred
                return RouteReceipt(
                    binding.spec.tier_id,
                    decision.answer,
                    tuple(attempts),
                    tuple(failures),
                    incurred,
                    harvested,
                )
            failures.append(f"{binding.spec.tier_id}:declined:{decision.reason}")
        raise RuntimeError(f"fallback failed to answer; attempts={attempts}, failures={failures}")

    def report(self) -> dict[str, Any]:
        requests = sum(self.answer_counts.values())
        return {
            "requests": requests,
            "answered_by_tier": dict(self.answer_counts),
            "realized_cost": self.total_cost,
            "cost_per_request": self.total_cost / requests if requests else 0.0,
            "harvested_labels": len(self.harvested),
        }
