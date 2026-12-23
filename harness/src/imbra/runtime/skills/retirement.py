"""Typed skill retirement: a fail-closed RETIRE/SUPERSEDE contract for SKL-02.

SKL-01 gives discovery and invocation-time authority checks
(:func:`imbra.runtime.skills.loader.resolve_skill`); it has no notion that a
skill, once admitted, can be withdrawn. Without this, a stale or unsafe skill
stays resolvable forever -- the only way to stop it being invoked is to delete
its ``SKILL.md``, which also destroys the record that it ever existed or why
it was pulled.

A retirement is
either a bare ``RETIRE`` (the skill is withdrawn, nothing replaces it) or a
``SUPERSEDE`` that must name the skill now standing in for it. Fail-closed
validation in ``__post_init__`` makes the two forms mutually exclusive on
``superseded_by`` -- there is no way to construct a ``SUPERSEDE`` record that
forgets to name its replacement, nor a bare ``RETIRE`` that smuggles one in.

Retirement is enforced, not just recorded: :func:`resolve_active_skill` is
the only invocation path this module exposes, and it always checks the
retirement registry *after* :func:`~imbra.runtime.skills.loader.resolve_skill`
runs and can only narrow that result -- a compatible, fully-authorized
resolution is still rejected if the skill is retired. There is no code path
in this module that resolves a retired skill's name back to ``accepted``.

A ``SUPERSEDE`` record only requires ``superseded_by`` to be a well-formed
slug (see :meth:`RetirementRecord.__post_init__`); it does not require that
name to resolve anywhere. :func:`resolve_active_skill` closes that gap by
resolving the named replacement in the same call and attaching it as
``SkillInvocationOutcome.replacement_resolution``, so a dangling
supersession -- a replacement that was never written, was itself later
retired, or is denied by the caller's own authority -- is visible immediately
rather than only on a caller's own follow-up ``resolve_skill`` call.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from imbra.language import Authority
from imbra.runtime.skills.contracts import skill_slug
from imbra.runtime.skills.loader import SkillOutcome, SkillResolution, resolve_skill


def _require_text(value: str, label: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"skill retirement {label} is required")


class RetirementKind(StrEnum):
    """Why a skill stopped being resolvable."""

    RETIRE = "retire"
    SUPERSEDE = "supersede"


@dataclass(frozen=True, kw_only=True)
class RetirementRecord:
    """One admitted withdrawal of a skill from the invocable catalog.

    ``skill_name`` must already be a normalized slug -- this record is keyed
    against :attr:`imbra.runtime.skills.contracts.SkillManifest.name`, not a
    free-text label. ``kind`` fixes the shape of ``superseded_by``:

    - :attr:`RetirementKind.SUPERSEDE` requires a ``superseded_by`` slug
      naming the skill callers should use instead, distinct from
      ``skill_name`` itself (a skill cannot supersede itself).
    - :attr:`RetirementKind.RETIRE` forbids ``superseded_by`` -- claiming a
      bare retirement has a named successor is exactly the kind of silent
      inconsistency this type exists to make unrepresentable.
    """

    skill_name: str
    retired_by: str
    reason: str
    kind: RetirementKind
    superseded_by: str | None = None

    def __post_init__(self) -> None:
        if skill_slug(self.skill_name) != self.skill_name:
            raise ValueError("skill retirement skill_name must already be a normalized slug")
        for value, label in ((self.retired_by, "retired_by"), (self.reason, "reason")):
            _require_text(value, label)
        if not isinstance(self.kind, RetirementKind):
            raise ValueError("skill retirement kind is invalid")
        if self.kind is RetirementKind.SUPERSEDE:
            if self.superseded_by is None:
                raise ValueError("a superseding retirement must name its replacement skill")
            if skill_slug(self.superseded_by) != self.superseded_by:
                raise ValueError("skill retirement superseded_by must already be a normalized slug")
            if self.superseded_by == self.skill_name:
                raise ValueError("a skill cannot supersede itself")
        elif self.superseded_by is not None:
            raise ValueError("only a superseding retirement may name a replacement")


@dataclass(frozen=True)
class SkillRetirementRegistry:
    """An immutable set of retirements, at most one active record per skill."""

    records: tuple[RetirementRecord, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.records, tuple) or any(
            not isinstance(item, RetirementRecord) for item in self.records
        ):
            raise ValueError("skill retirement registry records must be a tuple of RetirementRecord values")
        names = [record.skill_name for record in self.records]
        if len(names) != len(set(names)):
            raise ValueError("skill retirement registry must not hold two records for the same skill")

    def get(self, name: str) -> RetirementRecord | None:
        slug = skill_slug(name)
        for record in self.records:
            if record.skill_name == slug:
                return record
        return None

    def is_retired(self, name: str) -> bool:
        return self.get(name) is not None


def retire_skill(registry: SkillRetirementRegistry, record: RetirementRecord) -> SkillRetirementRegistry:
    """Return a new registry with ``record`` added; never mutates ``registry``.

    Fails closed rather than silently overwriting or chaining retirements:

    - A skill already carrying an active retirement cannot be retired again
      (retract the first record's effect by building a fresh registry that
      omits it, rather than layering a second, possibly contradictory,
      record on top).
    - A ``SUPERSEDE`` cannot name an already-retired skill as the
      replacement -- that would resolve a live skill onto a dead end, one
      hop away from where the caller actually needs to land.
    - A skill currently named as another record's ``superseded_by`` cannot
      itself be retired. Without this, the same dead end could still be
      built one step later from the other direction: retire A with
      ``SUPERSEDE`` -> B (allowed, B is live at that point), then separately
      retire B on its own. Nothing about retiring B touches A's record, so A
      is left pointing callers at a name that no longer resolves -- the same
      dead end, just built in two moves instead of one. The caller retiring
      B must retire or re-point A first.
    """

    if not isinstance(registry, SkillRetirementRegistry):
        raise TypeError(f"registry must be a SkillRetirementRegistry, got {type(registry).__name__}")
    if not isinstance(record, RetirementRecord):
        raise TypeError(f"record must be a RetirementRecord, got {type(record).__name__}")
    if registry.is_retired(record.skill_name):
        raise ValueError(f"skill {record.skill_name!r} already has an active retirement")
    if record.superseded_by is not None and registry.is_retired(record.superseded_by):
        raise ValueError(
            f"skill {record.skill_name!r} cannot be superseded by {record.superseded_by!r}, "
            "which is itself retired"
        )
    dependents = tuple(
        existing.skill_name for existing in registry.records if existing.superseded_by == record.skill_name
    )
    if dependents:
        raise ValueError(
            f"skill {record.skill_name!r} cannot be retired: {dependents!r} still name it as "
            "their replacement; retire or re-point those first"
        )
    return SkillRetirementRegistry(records=(*registry.records, record))


@dataclass(frozen=True, kw_only=True)
class SkillInvocationOutcome:
    """The always-returned, never-raised-for-semantic-reasons outcome of resolving a skill to invoke it.

    A retirement always forces ``accepted`` false regardless of what the
    underlying SKL-01 resolution found; ``retirement`` is populated if and
    only if the name carried an active :class:`RetirementRecord`.

    ``replacement_resolution`` is populated if and only if ``retirement`` is
    a :attr:`RetirementKind.SUPERSEDE` record: it is the SKL-01 resolution of
    ``retirement.superseded_by``, computed against the same roots, session
    authority, and available resources/capabilities as the original request.
    A ``SUPERSEDE`` record only requires its replacement's *name* to already
    be a normalized slug (see ``RetirementRecord.__post_init__``); nothing
    about constructing the record requires that name to actually resolve
    anywhere. Without this field, a caller pointed at a dangling replacement
    -- one that was never written, or was itself later retired, or is denied
    by the caller's own authority -- would only discover that on a second,
    separate ``resolve_skill`` call of their own. This field surfaces that
    failure in the same outcome that named the replacement.
    """

    accepted: bool
    reason: str
    resolution: SkillResolution
    retirement: RetirementRecord | None = None
    replacement_resolution: SkillResolution | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.resolution, SkillResolution):
            raise ValueError("skill invocation outcome requires an underlying SkillResolution")
        if self.retirement is not None and self.accepted:
            raise ValueError("a retired skill can never be an accepted invocation outcome")
        if self.retirement is not None and self.retirement.skill_name != self.resolution.name:
            raise ValueError("skill invocation outcome retirement does not match the resolved name")
        supersedes = self.retirement is not None and self.retirement.kind is RetirementKind.SUPERSEDE
        if self.replacement_resolution is not None:
            if not supersedes:
                raise ValueError("only a superseding retirement carries a replacement resolution")
            if not isinstance(self.replacement_resolution, SkillResolution):
                raise ValueError("replacement_resolution must be a SkillResolution")
            if self.replacement_resolution.name != self.retirement.superseded_by:
                raise ValueError("replacement_resolution does not match the named replacement")
        elif supersedes:
            raise ValueError("a superseding retirement must carry its replacement's resolution")


def resolve_active_skill(
    roots: tuple[str, ...],
    name: str,
    *,
    session_authority: Authority,
    retirements: SkillRetirementRegistry,
    available_resources: frozenset[str] = frozenset(),
    available_capabilities: frozenset[tuple[str, str]] = frozenset(),
) -> SkillInvocationOutcome:
    """Resolve ``name`` through SKL-01 discovery, then apply the SKL-02 retirement gate.

    This is the only path this module exposes for turning a skill name into
    something invocable, and retirement is checked unconditionally after
    :func:`~imbra.runtime.skills.loader.resolve_skill` runs: a name that
    resolves ``COMPATIBLE`` is still rejected here if it carries an active
    :class:`RetirementRecord`. There is no argument or flag that skips this
    check -- silently re-invoking a retired skill would require calling
    ``resolve_skill`` directly and ignoring this function, not passing it any
    option.
    """

    if not isinstance(retirements, SkillRetirementRegistry):
        raise TypeError(f"retirements must be a SkillRetirementRegistry, got {type(retirements).__name__}")

    resolution = resolve_skill(
        roots,
        name,
        session_authority=session_authority,
        available_resources=available_resources,
        available_capabilities=available_capabilities,
    )

    record = retirements.get(resolution.name)
    if record is not None:
        if record.kind is RetirementKind.SUPERSEDE:
            replacement_resolution = resolve_skill(
                roots,
                record.superseded_by,
                session_authority=session_authority,
                available_resources=available_resources,
                available_capabilities=available_capabilities,
            )
            reason = (
                f"skill {resolution.name!r} was retired by {record.retired_by!r} "
                f"({record.reason}); use {record.superseded_by!r} instead"
            )
            if replacement_resolution.outcome is not SkillOutcome.COMPATIBLE:
                reason += (
                    f" (warning: {record.superseded_by!r} does not currently resolve compatibly: "
                    f"{replacement_resolution.outcome.value})"
                )
            return SkillInvocationOutcome(
                accepted=False,
                reason=reason,
                resolution=resolution,
                retirement=record,
                replacement_resolution=replacement_resolution,
            )
        reason = f"skill {resolution.name!r} was retired by {record.retired_by!r} ({record.reason})"
        return SkillInvocationOutcome(accepted=False, reason=reason, resolution=resolution, retirement=record)

    if resolution.outcome is SkillOutcome.COMPATIBLE:
        return SkillInvocationOutcome(
            accepted=True,
            reason=f"skill {resolution.name!r} resolved and is not retired",
            resolution=resolution,
        )

    return SkillInvocationOutcome(
        accepted=False,
        reason=f"skill {resolution.name!r} did not resolve compatibly: {resolution.outcome.value}",
        resolution=resolution,
    )
