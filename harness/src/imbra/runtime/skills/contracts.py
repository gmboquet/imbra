"""Immutable skill provenance, authority, effect, and admission contracts."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass

from imbra.language import ArtifactRef, Authority, CapabilityRef, Effect, semantic_hash

_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")


def skill_slug(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")[:64]
    if not slug or not _SLUG.fullmatch(slug):
        raise ValueError("skill name cannot be normalized to a safe identifier")
    return slug


def _require_text(value: str, label: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"skill manifest {label} is required")


def _require_unique_tuple(values: tuple[str, ...], label: str) -> None:
    if not isinstance(values, tuple) or any(not isinstance(item, str) for item in values):
        raise ValueError(f"skill {label} must be a tuple of strings")
    if not values or len(values) != len(set(values)):
        raise ValueError(f"skill {label} must be non-empty and unique")


@dataclass(frozen=True, kw_only=True)
class SkillManifest:
    """The full SKL-01 shape admitted for one skill.

    A skill is a versioned Program pattern -- ``version`` plus the numbered
    steps carried in the paired :class:`SkillRecord` body -- bound to typed
    capability requirements and the input/output schema it is invoked and
    returns under, authority, resources, stop conditions, the evidence that
    justified admission, known limitations, named consumers of its output,
    and a rollback description. Every one of those is a finite, typed,
    inspectable field; none of it is an unbounded hidden prompt.

    ``capabilities`` and ``resources`` may be empty: not every workflow calls
    a registered sub-capability or depends on a pinned artifact. They must
    still be declared so discovery can check them mechanically instead of a
    caller having to trust undeclared behavior.
    """

    name: str
    version: str
    description: str
    owner: str
    source: str
    source_sha256: str
    effects: tuple[Effect, ...]
    authority: Authority
    input_schema: str
    output_schema: str
    stop_conditions: tuple[str, ...]
    evidence: tuple[str, ...]
    limitations: tuple[str, ...]
    consumers: tuple[str, ...]
    rollback: str
    admitted_by: str
    capabilities: tuple[CapabilityRef, ...] = ()
    resources: tuple[ArtifactRef, ...] = ()

    def __post_init__(self) -> None:
        if skill_slug(self.name) != self.name:
            raise ValueError("skill manifest name must already be a normalized slug")
        for value, label in (
            (self.version, "version"),
            (self.description, "description"),
            (self.owner, "owner"),
            (self.source, "source"),
            (self.input_schema, "input_schema"),
            (self.output_schema, "output_schema"),
            (self.rollback, "rollback"),
            (self.admitted_by, "admitted_by"),
        ):
            _require_text(value, label)
        if len(self.source_sha256) != 64 or any(c not in "0123456789abcdef" for c in self.source_sha256):
            raise ValueError("skill source_sha256 must be lowercase SHA-256")
        if not self.effects or len(self.effects) != len(set(self.effects)):
            raise ValueError("skill effects must be non-empty and unique")
        if not set(self.effects) <= set(self.authority.allowed_effects):
            raise ValueError("skill effects exceed its declared authority")
        for values, label in (
            (self.stop_conditions, "stop_conditions"),
            (self.evidence, "evidence"),
            (self.limitations, "limitations"),
            (self.consumers, "consumers"),
        ):
            _require_unique_tuple(values, label)
        if not isinstance(self.capabilities, tuple) or any(
            not isinstance(item, CapabilityRef) for item in self.capabilities
        ):
            raise ValueError("skill capabilities must be a tuple of CapabilityRef values")
        capability_keys = [(item.capability_id, item.version) for item in self.capabilities]
        if len(capability_keys) != len(set(capability_keys)):
            raise ValueError("skill capabilities must not repeat a capability id and version")
        if not isinstance(self.resources, tuple) or any(not isinstance(item, ArtifactRef) for item in self.resources):
            raise ValueError("skill resources must be a tuple of ArtifactRef values")
        resource_ids = [item.artifact_id for item in self.resources]
        if len(resource_ids) != len(set(resource_ids)):
            raise ValueError("skill resources must not repeat an artifact id")
        if self.admitted_by == self.owner:
            raise ValueError("a skill owner cannot admit its own skill")

    @property
    def semantic_id(self) -> str:
        return semantic_hash(self)


@dataclass(frozen=True, kw_only=True)
class SkillRecord:
    manifest: SkillManifest
    body: str
    content_sha256: str
    location: str

    def __post_init__(self) -> None:
        if not self.body.strip() or not self.location:
            raise ValueError("skill body and location are required")
        digest = hashlib.sha256(self.body.encode()).hexdigest()
        if digest != self.content_sha256:
            raise ValueError("skill body digest mismatch")

    def authorize(self, session_authority: Authority) -> None:
        """Raise ``PermissionError`` unless ``session_authority`` covers this skill.

        Holding a :class:`SkillRecord` returned by discovery is not itself
        permission to use it: this method (or the equivalent branch inside
        ``resolve_skill``) is the only place skill authority is actually
        enforced. A caller that reads ``manifest.authority`` for display but
        never calls this -- or ``resolve_skill`` -- treats authority as inert
        metadata rather than a checked gate.
        """

        if not self.manifest.authority.is_subset_of(session_authority):
            raise PermissionError("skill authority exceeds the session authority")


@dataclass(frozen=True, kw_only=True)
class SkillProposal:
    name: str
    version: str
    description: str
    owner: str
    source: str
    source_sha256: str
    effects: tuple[Effect, ...]
    authority: Authority
    input_schema: str
    output_schema: str
    stop_conditions: tuple[str, ...]
    limitations: tuple[str, ...]
    consumers: tuple[str, ...]
    rollback: str
    body: str
    capabilities: tuple[CapabilityRef, ...] = ()
    resources: tuple[ArtifactRef, ...] = ()

    def __post_init__(self) -> None:
        if skill_slug(self.name) != self.name or not self.body.strip():
            raise ValueError("skill proposal requires a normalized name and non-empty body")


def admit_proposal(
    proposal: SkillProposal,
    *,
    admitted_by: str,
    evidence: tuple[str, ...],
) -> SkillManifest:
    """Create an admitted manifest; the proposer cannot be the admitting party."""

    return SkillManifest(
        name=proposal.name,
        version=proposal.version,
        description=proposal.description,
        owner=proposal.owner,
        source=proposal.source,
        source_sha256=proposal.source_sha256,
        effects=proposal.effects,
        authority=proposal.authority,
        input_schema=proposal.input_schema,
        output_schema=proposal.output_schema,
        capabilities=proposal.capabilities,
        resources=proposal.resources,
        stop_conditions=proposal.stop_conditions,
        evidence=evidence,
        limitations=proposal.limitations,
        consumers=proposal.consumers,
        rollback=proposal.rollback,
        admitted_by=admitted_by,
    )
