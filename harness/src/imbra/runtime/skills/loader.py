"""Bounded SKILL.md parsing and deterministic precedence-aware discovery."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any

from imbra.language import ArtifactRef, Authority, CapabilityRef, Effect
from imbra.runtime.skills.contracts import SkillManifest, SkillRecord, skill_slug

MAX_SKILL_BYTES = 256 * 1024


@dataclass(frozen=True)
class SkillLoadFailure:
    path: str
    reason: str


@dataclass(frozen=True)
class SkillCollision:
    """Two or more skills within one precedence root claim the same name.

    This is not a precedence override -- a later *root* is still allowed to
    replace an earlier one. It is two skills at the *same* precedence with no
    deterministic way to prefer one over the other. ``discover_skills`` keeps
    neither from that root rather than silently picking whichever path
    happens to sort last, and ``resolve_skill`` surfaces it as the
    ``ambiguous`` outcome when nothing of higher precedence resolves it.
    """

    name: str
    root: str
    paths: tuple[str, ...]


@dataclass(frozen=True)
class SkillDiscovery:
    skills: tuple[SkillRecord, ...]
    failures: tuple[SkillLoadFailure, ...]
    collisions: tuple[SkillCollision, ...] = ()


class SkillOutcome(StrEnum):
    """The five distinct outcomes SKL-01 requires bounded discovery to return."""

    COMPATIBLE = "compatible"
    MISSING = "missing"
    AMBIGUOUS = "ambiguous"
    DENIED = "denied"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True)
class SkillResolution:
    """The outcome of resolving one named skill request against a catalog.

    Exactly one of ``compatible``, ``missing``, ``ambiguous``, ``denied``, or
    ``unavailable``; a resolved, ready-to-use :class:`SkillRecord` is present
    if and only if the outcome is ``compatible``.
    """

    outcome: SkillOutcome
    name: str
    skill: SkillRecord | None = None
    detail: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.outcome, SkillOutcome):
            raise ValueError("resolution outcome must be a SkillOutcome")
        if not self.name:
            raise ValueError("resolution name is required")
        if (self.outcome == SkillOutcome.COMPATIBLE) != (self.skill is not None):
            raise ValueError("only a compatible resolution carries a resolved skill")


def _frontmatter(text: str) -> tuple[dict[str, str], str]:
    if not text.startswith("---\n"):
        raise ValueError("skill document requires frontmatter")
    marker = text.find("\n---\n", 4)
    if marker < 0:
        raise ValueError("skill frontmatter is not terminated")
    raw = text[4:marker]
    body = text[marker + 5 :].strip()
    values: dict[str, str] = {}
    for line in raw.splitlines():
        key, separator, value = line.partition(":")
        if not separator or not key.strip() or key.strip() in values:
            raise ValueError("skill frontmatter contains a malformed or duplicate field")
        values[key.strip()] = value.strip()
    return values, body


def _array(values: dict[str, str], key: str) -> tuple[str, ...]:
    try:
        result = json.loads(values.get(key, "[]"))
    except json.JSONDecodeError as error:
        raise ValueError(f"skill field {key} must be a JSON array") from error
    if not isinstance(result, list) or not all(isinstance(item, str) for item in result):
        raise ValueError(f"skill field {key} must be a string array")
    return tuple(result)


def _object_array(values: dict[str, str], key: str) -> list[dict[str, Any]]:
    try:
        result = json.loads(values.get(key, "[]"))
    except json.JSONDecodeError as error:
        raise ValueError(f"skill field {key} must be a JSON array") from error
    if not isinstance(result, list) or not all(isinstance(item, dict) for item in result):
        raise ValueError(f"skill field {key} must be an array of objects")
    return result


def _resources(values: dict[str, str]) -> tuple[ArtifactRef, ...]:
    try:
        return tuple(
            ArtifactRef(
                artifact_id=item["artifact_id"],
                schema_id=item["schema_id"],
                schema_version=item["schema_version"],
                content_sha256=item["content_sha256"],
                media_type=item.get("media_type", "application/json"),
                revision=item.get("revision", 1),
                size_bytes=item.get("size_bytes"),
            )
            for item in _object_array(values, "resources")
        )
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError("skill field resources contains an invalid artifact reference") from error


def _capabilities(values: dict[str, str]) -> tuple[CapabilityRef, ...]:
    try:
        return tuple(
            CapabilityRef(
                capability_id=item["capability_id"],
                version=item["version"],
                input_schema=item["input_schema"],
                output_schema=item["output_schema"],
                effects=tuple(Effect(effect) for effect in item.get("effects", ["pure"])),
                verifier=item.get("verifier"),
            )
            for item in _object_array(values, "capabilities")
        )
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError("skill field capabilities contains an invalid capability reference") from error


def load_skill(path: str | Path, *, root: str | Path | None = None) -> SkillRecord:
    file = Path(path)
    resolved = file.resolve()
    if root is not None:
        base = Path(root).resolve()
        if resolved != base and base not in resolved.parents:
            raise PermissionError("skill path escapes its discovery root")
    if file.name != "SKILL.md" or not resolved.is_file():
        raise ValueError("skill path must name a SKILL.md file")
    with resolved.open("rb") as stream:
        data = stream.read(MAX_SKILL_BYTES + 1)
    if len(data) > MAX_SKILL_BYTES:
        raise ValueError("skill document exceeds its byte bound")
    text = data.decode("utf-8")
    values, body = _frontmatter(text)
    effects = tuple(Effect(item) for item in _array(values, "effects"))
    authority = Authority(
        principals=_array(values, "principals"),
        readable_scopes=_array(values, "readable_scopes"),
        writable_scopes=_array(values, "writable_scopes"),
        allowed_effects=tuple(Effect(item) for item in _array(values, "allowed_effects")),
        approvals=_array(values, "approvals"),
    )
    manifest = SkillManifest(
        name=values.get("name", ""),
        version=values.get("version", ""),
        description=values.get("description", ""),
        owner=values.get("owner", ""),
        source=values.get("source", ""),
        source_sha256=values.get("source_sha256", ""),
        effects=effects,
        authority=authority,
        input_schema=values.get("input_schema", ""),
        output_schema=values.get("output_schema", ""),
        capabilities=_capabilities(values),
        resources=_resources(values),
        stop_conditions=_array(values, "stop_conditions"),
        evidence=_array(values, "evidence"),
        limitations=_array(values, "limitations"),
        consumers=_array(values, "consumers"),
        rollback=values.get("rollback", ""),
        admitted_by=values.get("admitted_by", ""),
    )
    return SkillRecord(
        manifest=manifest,
        body=body,
        content_sha256=hashlib.sha256(body.encode()).hexdigest(),
        location=str(resolved),
    )


def discover_skills(roots: tuple[str | Path, ...]) -> SkillDiscovery:
    """Discover lowest-to-highest precedence roots; later roots replace earlier ones.

    Two skills sharing a name within a single root are a same-precedence
    collision, not a precedence override: neither is admitted to the catalog
    from that root, and the collision is recorded rather than resolved by
    filesystem sort order.

    This is unauthenticated enumeration: it never checks ``session_authority``
    against a manifest, so listing a skill here is not permission to use it.
    ``resolve_skill`` (or a direct ``SkillRecord.authorize`` call) is the
    invocation-time gate; call one of those before treating a discovered
    skill as usable.
    """

    by_name: dict[str, SkillRecord] = {}
    failures: list[SkillLoadFailure] = []
    collisions: list[SkillCollision] = []
    for raw_root in roots:
        root = Path(raw_root).resolve()
        if not root.is_dir():
            failures.append(SkillLoadFailure(str(root), "discovery root is unavailable"))
            continue
        found_in_root: dict[str, list[SkillRecord]] = {}
        for path in sorted(root.rglob("SKILL.md")):
            try:
                skill = load_skill(path, root=root)
            except (OSError, UnicodeError, ValueError, PermissionError) as error:
                failures.append(SkillLoadFailure(str(path), str(error)))
                continue
            found_in_root.setdefault(skill.manifest.name, []).append(skill)
        for name, found in found_in_root.items():
            if len(found) > 1:
                collisions.append(
                    SkillCollision(
                        name=name,
                        root=str(root),
                        paths=tuple(sorted(skill.location for skill in found)),
                    )
                )
                continue
            by_name[name] = found[0]
    return SkillDiscovery(
        tuple(by_name[name] for name in sorted(by_name)),
        tuple(failures),
        tuple(collisions),
    )


def _slug_hint(path: str) -> str | None:
    """Best-effort guess at the name a broken ``SKILL.md``'s directory intended."""

    try:
        return skill_slug(Path(path).parent.name)
    except ValueError:
        return None


def resolve_skill(
    roots: tuple[str | Path, ...],
    name: str,
    *,
    session_authority: Authority,
    available_resources: frozenset[str] = frozenset(),
    available_capabilities: frozenset[tuple[str, str]] = frozenset(),
) -> SkillResolution:
    """Resolve one named skill request to exactly one SKL-01 discovery outcome.

    - ``compatible``: exactly one skill matches, the session authority covers
      its declared authority, and every declared resource and capability is
      available.
    - ``missing``: discovery completed over every root and found no skill,
      broken candidate, or naming collision for the requested name.
    - ``ambiguous``: two or more skills at the same precedence claim the
      requested name and no higher-precedence root resolves it.
    - ``denied``: the skill was found but ``session_authority`` does not
      cover its declared authority.
    - ``unavailable``: the skill was found and authorized but a declared
      resource or capability is not in the caller-supplied available sets;
      or a same-named ``SKILL.md`` failed to parse; or a discovery root
      could not be searched at all, so absence cannot be confirmed.

    Authority is checked before resource and capability availability, so a
    caller lacking authority for a skill never learns which of its resources
    or capabilities are unavailable.
    """

    slug = skill_slug(name)
    discovery = discover_skills(roots)

    matches = tuple(skill for skill in discovery.skills if skill.manifest.name == slug)
    if matches:
        skill = matches[0]

        if not skill.manifest.authority.is_subset_of(session_authority):
            return SkillResolution(SkillOutcome.DENIED, slug)

        missing_resources = tuple(
            resource.artifact_id
            for resource in skill.manifest.resources
            if resource.artifact_id not in available_resources
        )
        missing_capabilities = tuple(
            f"{capability.capability_id}@{capability.version}"
            for capability in skill.manifest.capabilities
            if (capability.capability_id, capability.version) not in available_capabilities
        )
        if missing_resources or missing_capabilities:
            return SkillResolution(
                SkillOutcome.UNAVAILABLE,
                slug,
                detail=missing_resources + missing_capabilities,
            )

        return SkillResolution(SkillOutcome.COMPATIBLE, slug, skill=skill)

    # Not present in the merged catalog: a higher-precedence root did not
    # resolve it, so diagnose why rather than defaulting to "missing".
    same_name_collisions = tuple(collision for collision in discovery.collisions if collision.name == slug)
    if same_name_collisions:
        paths = tuple(path for collision in same_name_collisions for path in collision.paths)
        return SkillResolution(SkillOutcome.AMBIGUOUS, slug, detail=paths)

    broken = tuple(failure.path for failure in discovery.failures if _slug_hint(failure.path) == slug)
    if broken:
        return SkillResolution(SkillOutcome.UNAVAILABLE, slug, detail=broken)

    unreachable_roots = tuple(
        failure.path for failure in discovery.failures if failure.reason == "discovery root is unavailable"
    )
    if unreachable_roots:
        return SkillResolution(SkillOutcome.UNAVAILABLE, slug, detail=unreachable_roots)

    return SkillResolution(SkillOutcome.MISSING, slug)
