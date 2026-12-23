"""Versioned skill contracts, admission, and bounded discovery."""

from imbra.runtime.skills.contracts import (
    SkillManifest,
    SkillProposal,
    SkillRecord,
    admit_proposal,
    skill_slug,
)
from imbra.runtime.skills.loader import (
    SkillCollision,
    SkillDiscovery,
    SkillLoadFailure,
    SkillOutcome,
    SkillResolution,
    discover_skills,
    load_skill,
    resolve_skill,
)
from imbra.runtime.skills.retirement import (
    RetirementKind,
    RetirementRecord,
    SkillInvocationOutcome,
    SkillRetirementRegistry,
    resolve_active_skill,
    retire_skill,
)

__all__ = [
    "RetirementKind",
    "RetirementRecord",
    "SkillCollision",
    "SkillDiscovery",
    "SkillInvocationOutcome",
    "SkillLoadFailure",
    "SkillManifest",
    "SkillOutcome",
    "SkillProposal",
    "SkillRecord",
    "SkillResolution",
    "SkillRetirementRegistry",
    "admit_proposal",
    "discover_skills",
    "load_skill",
    "resolve_active_skill",
    "resolve_skill",
    "retire_skill",
    "skill_slug",
]
