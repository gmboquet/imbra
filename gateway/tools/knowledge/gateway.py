"""Local observation store, evidence updates and the gateway's knowledge projection.

Run with --root and one JSON request on stdin. The store commits the observations,
receipts and client projection together. Evidence strength is a qualitative score.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import tempfile
import time
import uuid
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

MODALITIES = (
    "text",
    "record",
    "image",
    "signal",
    "graph",
    "field",
    "mesh",
    "tensor",
    "volume",
    "spectrum",
    "event_stream",
    "artifact",  # a fitted model / dataset / simulator artifact (payload is a path + manifest)
    "trace",  # a harvested agent/interaction trace
    "context",  # a stored ContextPacket
)


@dataclass
class SubstrateItem:
    """One typed, provenanced, scoped item in the substrate."""

    kind: str  # one of MODALITIES
    text: str = (
        ""  # a retrievable text surface (the document, a summary, a serialized record)
    )
    payload: dict[str, Any] = field(
        default_factory=dict
    )  # the structured content or a {"ref": path}
    provenance: dict[str, Any] = field(
        default_factory=dict
    )  # where it came from (source, hashes, parent ids)
    scope: str = "local"  # access scope: "local" or a team id
    tags: list[str] = field(default_factory=list)
    links: list[str] = field(
        default_factory=list
    )  # ids of related items (KG edges, lineage)
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:16])
    created_at: float = field(default_factory=time.time)

    def __post_init__(self) -> None:
        if self.kind not in MODALITIES:
            raise ValueError(
                f"unknown modality {self.kind!r}; expected one of {MODALITIES}"
            )

    def to_json(self) -> dict[str, Any]:
        """Return this item as a JSON-serializable dictionary."""
        return asdict(self)

    @classmethod
    def from_json(cls, d: dict[str, Any]) -> SubstrateItem:
        """Build a substrate item from its serialized dictionary form."""
        return cls(**d)


class Substrate:
    """Snapshot of one shard while the gateway holds its exclusive lock."""

    def __init__(self, root: Path) -> None:
        self._items: dict[str, SubstrateItem] = {}
        path = root / "items.jsonl"
        if path.is_symlink():
            raise ValueError("The knowledge store must be a regular file")
        if path.exists():
            with path.open(encoding="utf-8") as stream:
                for line in stream:
                    if line.strip():
                        item = SubstrateItem.from_json(json.loads(line))
                        if item.id in self._items:
                            raise ValueError("Duplicate stored item")
                        self.put(item)

    def put(self, item: SubstrateItem) -> None:
        self._items[item.id] = item

    def get(self, item_id: str) -> SubstrateItem | None:
        return self._items.get(item_id)

    def all(
        self, *, kind: str | None = None, scope: str | None = None
    ) -> list[SubstrateItem]:
        return [
            item
            for item in self._items.values()
            if (kind is None or item.kind == kind)
            and (scope is None or item.scope == scope)
        ]


def lock_store(lock) -> None:
    """Closing the descriptor releases the lock, including on a failed transaction."""
    if os.name == "nt":
        import msvcrt

        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        return

    import fcntl

    deadline = time.monotonic() + 10
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise TimeoutError(
                    "The knowledge store is busy. Retry this observation."
                ) from None
            time.sleep(0.02)


MODEL_ASSERTION = "model_assertion"


_TIER_STRENGTH: dict[str, float] = {
    MODEL_ASSERTION: 0.05,
    "executable": 0.3,
    "simulation": 0.5,
    "held_out_truth": 0.8,
    "real_measurement": 1.0,
}


MODEL_ASSERTION_CAP = 0.5


_K = 3.0


_BELIEF_TAG = "belief"


@dataclass
class Claim:
    """One atomic proposition (or typed quantity) pulled from a model's output."""

    text: str
    produced_by: dict[str, Any] = field(default_factory=dict)
    quantity: float | None = None


@dataclass
class EvidenceEntry:
    """One piece of evidence that moved a belief's credence, in the order it was applied."""

    source_id: str
    tier: str
    direction: str = "+"  # "+" supports the claim, "-" contradicts it
    weight: float = 1.0
    time: float = field(default_factory=time.time)


@dataclass
class BeliefItem:
    """A claim's current credence plus the full evidence trail that produced it."""

    id: str
    claim: Claim
    credence: float
    evidence_history: list[EvidenceEntry] = field(default_factory=list)
    scope: str = "local"


def credence_from_history(evidence_history: Sequence[EvidenceEntry]) -> float:
    """Rebuild a qualitative score from the active observation history."""
    if not evidence_history:
        return 0.5  # neutral: no evidence yet
    logit = 0.0
    has_real_support = False
    for e in evidence_history:
        if e.weight <= 0:
            continue
        strength = _tier_strength(e.tier) * e.weight
        sign = 1.0 if e.direction == "+" else -1.0
        logit += sign * strength * _K
        if e.tier != MODEL_ASSERTION:
            has_real_support = True
    # Stable sigmoid for long histories. Floating-point saturation must not turn
    # accumulated observations into absolute certainty (or overflow on contradiction).
    if logit >= 0:
        credence = 1.0 / (1.0 + math.exp(-logit))
    else:
        exp_logit = math.exp(logit)
        credence = exp_logit / (1.0 + exp_logit)
    credence = max(math.nextafter(0.0, 1.0), min(math.nextafter(1.0, 0.0), credence))
    if not has_real_support:
        credence = min(credence, MODEL_ASSERTION_CAP)
    return credence


def assimilate(
    sub: Substrate,
    claim: Claim,
    evidence: dict[str, Any] | Sequence[dict[str, Any]],
    *,
    scope: str = "local",
) -> BeliefItem:
    """Record all citations, but give circular or ungrounded support zero weight."""
    entries = [evidence] if isinstance(evidence, dict) else list(evidence)
    key = _claim_key(claim.text)
    existing = _find(sub, key, scope)
    belief = (
        _from_item(existing)
        if existing is not None
        else BeliefItem(
            id=uuid.uuid4().hex[:16],
            claim=claim,
            credence=0.5,
            evidence_history=[],
            scope=scope,
        )
    )

    for raw in entries:
        tier = raw["tier"]
        _tier_strength(
            tier
        )  # validates; raises on an unrecognized tier rather than silently accepting one
        source_id = str(raw.get("source_id", ""))
        weight = float(raw.get("weight", 1.0))
        if _launders(sub, source_id, belief.id, scope):
            weight = 0.0
        belief.evidence_history.append(
            EvidenceEntry(
                source_id=source_id,
                tier=tier,
                direction=raw.get("direction", "+"),
                weight=weight,
                time=float(raw["time"]) if "time" in raw else time.time(),
            )
        )

    belief.credence = credence_from_history(belief.evidence_history)
    sub.put(_to_item(belief))
    return belief


def retract(
    sub: Substrate, source_id: str, *, scope: str | None = None
) -> list[BeliefItem]:
    """Remove a source and propagate the loss of independent support to dependent beliefs."""
    changed: list[BeliefItem] = []
    frontier = {source_id}
    visited: set[str] = set()
    while frontier:
        cur = frontier.pop()
        if cur in visited:
            continue
        visited.add(cur)
        for item in sub.all(kind="record", scope=scope):
            if _BELIEF_TAG not in item.tags:
                continue
            belief = _from_item(item)
            new_history = [e for e in belief.evidence_history if e.source_id != cur]
            if len(new_history) == len(belief.evidence_history):
                continue
            before_grounded = _has_real_support(belief)
            belief.evidence_history = new_history
            belief.credence = credence_from_history(new_history)
            sub.put(_to_item(belief))
            changed.append(belief)
            if before_grounded and not _has_real_support(belief):
                frontier.add(
                    belief.id
                )  # this belief lost its grounding -- re-check its own citers
    return changed


def _tier_strength(tier: str) -> float:
    if tier not in _TIER_STRENGTH:
        raise ValueError(
            f"unknown evidence tier {tier!r}; expected one of {sorted(_TIER_STRENGTH)}"
        )
    return _TIER_STRENGTH[tier]


def _has_real_support(belief: BeliefItem) -> bool:
    return any(
        e.tier != MODEL_ASSERTION and e.weight > 0 for e in belief.evidence_history
    )


def _claim_key(text: str) -> str:
    return " ".join(text.lower().split())


def _find(sub: Substrate, key: str, scope: str) -> SubstrateItem | None:
    for item in sub.all(kind="record", scope=scope):
        if _BELIEF_TAG in item.tags and item.payload.get("key") == key:
            return item
    return None


def _launders(
    sub: Substrate,
    source_id: str,
    belief_id: str,
    scope: str,
    _seen: set[str] | None = None,
) -> bool:
    """Reject evidence paths with no independent non-model support."""
    if source_id == belief_id:
        return True
    seen = _seen or set()
    if source_id in seen:
        return True  # a cycle among referenced claims that never reaches belief_id directly
    ref_item = sub.get(source_id)
    if ref_item is None or _BELIEF_TAG not in ref_item.tags:
        return False
    ref = _from_item(ref_item)
    next_seen = seen | {source_id}
    for e in ref.evidence_history:
        if (
            e.tier != MODEL_ASSERTION
            and e.weight > 0
            and not _launders(sub, e.source_id, belief_id, scope, next_seen)
        ):
            return False  # ref has at least one genuinely independent, non-circular real support
    return (
        True  # every one of ref's entries is model-assertion-only or itself laundering
    )


def _to_item(belief: BeliefItem) -> SubstrateItem:
    return SubstrateItem(
        id=belief.id,
        kind="record",
        text=belief.claim.text,
        payload={
            "key": _claim_key(belief.claim.text),
            "claim": {
                "text": belief.claim.text,
                "produced_by": belief.claim.produced_by,
                "quantity": belief.claim.quantity,
            },
            "credence": belief.credence,
            "evidence_history": [asdict(e) for e in belief.evidence_history],
        },
        tags=[_BELIEF_TAG],
        scope=belief.scope,
        provenance={"kind": _BELIEF_TAG},
    )


def _from_item(item: SubstrateItem) -> BeliefItem:
    p = item.payload
    c = p["claim"]
    return BeliefItem(
        id=item.id,
        claim=Claim(
            text=c["text"],
            produced_by=dict(c.get("produced_by", {})),
            quantity=c.get("quantity"),
        ),
        credence=p["credence"],
        evidence_history=[EvidenceEntry(**e) for e in p.get("evidence_history", [])],
        scope=item.scope,
    )


GENERIC_KNOWLEDGE_SCHEMA = "mixle://schema/substrate-item/1"


PROPERTY_GRAPH_SCHEMA = "mixle://schema/property-graph/1"


TYPED_TABLE_SCHEMA = "mixle://schema/typed-table/1"


SPATIAL_MEDIA_SCHEMA = "mixle://schema/spatial-media/1"


TENSOR_SCHEMA = "mixle://schema/tensor/1"


SIGNAL_SCHEMA = "mixle://schema/signal/1"


MESH_SCHEMA = "mixle://schema/mesh/1"


_RESOURCE_KIND_BY_SUBSTRATE_KIND: dict[str, tuple[str, str]] = {
    "text": ("document", "text"),
    "record": ("table", "table"),
    "image": ("image", "image"),
    "signal": ("timeseries", "timeseries"),
    "graph": ("artifact", "graph"),
    "field": ("geospatial_layer", "raster"),
    "mesh": ("mesh", "mesh"),
    "tensor": ("tensor", "tensor"),
    "volume": ("tensor", "volume"),
    "spectrum": ("signal", "spectrum"),
    "event_stream": ("dataset", "timeseries"),
    "artifact": ("artifact", "structured"),
    "trace": ("trace", "structured"),
    "context": ("context_packet", "structured"),
}


def _canonical_json(obj: Any) -> str:
    """A stable JSON encoding (sorted keys, no incidental whitespace) so equal content hashes equal."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def _canonical_item_hash(
    *,
    schema_uri: str,
    schema_version: str,
    payload: Any,
    artifact_ref: str | None,
    metadata: dict[str, Any],
) -> str:
    """Bind the complete structured item envelope to its content hash."""
    envelope = {
        "schema_uri": schema_uri,
        "schema_version": schema_version,
        "payload": payload,
        "artifact_ref": artifact_ref,
        "metadata": metadata,
    }
    return hashlib.sha256(_canonical_json(envelope).encode("utf-8")).hexdigest()


def _as_artifact_ref(ref: Any) -> str:
    """Make a bare path/id URI-like (``artifact_ref`` convention); an already-URI value passes through."""
    text = str(ref)
    return text if "://" in text else f"substrate://artifact/{text.lstrip('/')}"


def _looks_like_typed_table(payload: dict[str, Any]) -> bool:
    return {"primary_key", "columns"} <= set(payload)


def _infer_schema_uri(item: SubstrateItem, raw_payload: dict[str, Any]) -> str:
    if item.kind == "graph":
        return PROPERTY_GRAPH_SCHEMA
    if item.kind in ("image", "field"):
        return SPATIAL_MEDIA_SCHEMA
    if item.kind in ("tensor", "volume"):
        return TENSOR_SCHEMA
    if item.kind in ("signal", "spectrum"):
        return SIGNAL_SCHEMA
    if item.kind == "mesh":
        return MESH_SCHEMA
    if item.kind == "record" and _looks_like_typed_table(raw_payload):
        return TYPED_TABLE_SCHEMA
    return GENERIC_KNOWLEDGE_SCHEMA


def _access_policy_dict(scope: str) -> dict[str, Any]:
    """``SubstrateItem.scope`` is ``"local"`` or a team id; IC-13's ``AccessPolicy`` names an explicit scope."""
    if scope == "local":
        return {"scope": "private"}
    return {"scope": "team", "teams": [scope]}


def _provenance_refs(item: SubstrateItem) -> list[dict[str, Any]]:
    prov = item.provenance or {}
    uri = (
        prov.get("source")
        or prov.get("path")
        or prov.get("uri")
        or f"substrate:{item.id}"
    )
    ref: dict[str, Any] = {"uri": str(uri)}
    if prov.get("media_type"):
        ref["media_type"] = prov["media_type"]
    if prov.get("version") is not None:
        ref["version"] = str(prov["version"])
    if prov.get("license"):
        ref["license"] = prov["license"]
    return [ref]


def _iso(epoch_seconds: float) -> str:
    return datetime.fromtimestamp(float(epoch_seconds), tz=UTC).isoformat()


def substrate_item_to_knowledge_dict(
    item: SubstrateItem, *, schema_uri: str | None = None
) -> dict[str, Any]:
    """Project one stored record into the knowledge protocol."""
    raw_payload: dict[str, Any] = dict(item.payload) if item.payload else {}
    resolved_schema_uri = schema_uri or _infer_schema_uri(item, raw_payload)

    payload_out: dict[str, Any] | None = dict(raw_payload)
    artifact_ref: str | None = None
    for ref_key in ("ref", "path"):
        if ref_key in payload_out:
            artifact_ref = _as_artifact_ref(payload_out.pop(ref_key))
            break
    if not payload_out and artifact_ref is not None:
        payload_out = None
    if payload_out is None and artifact_ref is None:
        payload_out = {}  # IC-13 requires payload or artifact_ref; an empty canonical payload satisfies it

    resource_kind, modality = _RESOURCE_KIND_BY_SUBSTRATE_KIND.get(
        item.kind, ("artifact", "structured")
    )
    if item.kind == "record" and not _looks_like_typed_table(raw_payload):
        resource_kind, modality = "document", "structured"

    metadata: dict[str, Any] = {"tags": list(item.tags)}
    if item.provenance:
        metadata["substrate_provenance"] = dict(item.provenance)

    schema_version = "1.0.0"
    item_hash = _canonical_item_hash(
        schema_uri=resolved_schema_uri,
        schema_version=schema_version,
        payload=payload_out,
        artifact_ref=artifact_ref,
        metadata=metadata,
    )

    uncertainty = item.provenance.get("uncertainty")
    relations = [{"predicate": "related_to", "target_id": link} for link in item.links]
    if "belief" in item.tags and "credence" in raw_payload:
        history = raw_payload.get("evidence_history", [])
        uncertainty = {
            "model": "mixle.substrate.belief",
            "basis": "observations",
            "applies_to_claim": raw_payload.get("claim", {}).get("text", item.text),
            "credence": raw_payload["credence"],
            "confidence": raw_payload["credence"],
            "calibrated": False,
            "evidence_history": history,
            "produced_by": raw_payload.get("claim", {}).get("produced_by", {}),
            "limits": "Qualitative evidence score. Accuracy and certainty have not been measured.",
        }
        relations.extend(
            {
                "predicate": "supported_by"
                if entry.get("direction", "+") == "+"
                else "contradicted_by",
                "target_id": entry["source_id"],
                "metadata": {
                    "tier": entry["tier"],
                    "effective_weight": entry["weight"],
                },
            }
            for entry in history
            if entry.get("source_id")
        )

    return {
        "id": item.id,
        "kind": resource_kind,
        "modality": modality,
        "schema_uri": resolved_schema_uri,
        "schema_version": schema_version,
        "media_type": None,
        "content_hash": item_hash,
        "payload": payload_out,
        "artifact_ref": artifact_ref,
        "text_surface": item.text or None,
        "provenance": _provenance_refs(item),
        "relations": relations,
        "uncertainty": uncertainty,
        "metadata": metadata,
        "access": _access_policy_dict(item.scope),
        "revision": 1,
        "supersedes": [],
        "created_at": _iso(item.created_at),
    }


PROJECTION_ID = "__mixle_agent_projection__"


TIERS = {
    "model_assertion",
    "executable",
    "simulation",
    "held_out_truth",
    "real_measurement",
}


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def identifier(value: Any) -> str:
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 240
        or any(c in value for c in "/\\\x00")
    ):
        raise ValueError("Invalid observation/source identifier")
    if value.startswith("__"):
        raise ValueError("Reserved identifier")
    return value


def projection(sub: Substrate, scope: str) -> dict[str, Any]:
    items = []
    for item in sub.all(scope=scope):
        if item.id.startswith("__"):
            continue
        if sub.get("__retracted__" + item.id):
            item = replace(
                item,
                provenance={
                    **item.provenance,
                    "retracted": True,
                    "uncertainty": {
                        **(item.provenance.get("uncertainty") or {}),
                        "retracted": True,
                        "limits": "Retracted source retained for audit. Exclude it from active evidence.",
                    },
                },
            )
        wire = substrate_item_to_knowledge_dict(item)
        wire["id"] = "mixle:" + item.id
        for relation in wire["relations"]:
            relation["target_id"] = "mixle:" + relation["target_id"]
        items.append(wire)
    return {
        "schema_version": "1.0.0",
        "id": "mixle-substrate",
        "project_id": scope,
        "task": "Observation-based knowledge",
        "target_kind": "agent",
        "items": items,
        "gaps": [],
    }


def apply_observations(root: str | Path, request: dict[str, Any]) -> dict[str, Any]:
    """Accept trusted local observations and commit a scoped knowledge bundle atomically."""
    if request.get("schema_version") != "1.0.0":
        raise ValueError("Unsupported observation protocol")
    canonical(
        request
    )  # Reject non-JSON and non-finite values before any state changes.
    if set(request) - {
        "schema_version",
        "scope",
        "operation",
        "sources",
        "observations",
        "source_id",
    }:
        raise ValueError("Unknown observation request fields")
    scope = identifier(request.get("scope", "local"))
    operation = request.get("operation", "observe")
    if operation not in {"observe", "retract", "read"}:
        raise ValueError("Unknown observation operation")
    root = Path(root)
    if root.is_symlink():
        raise ValueError("The knowledge directory cannot be a symbolic link")
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = root / ".lock"
    if lock_path.is_symlink():
        raise ValueError("The knowledge lock must be a regular file")
    with lock_path.open("a+b") as lock:
        lock_store(lock)
        sub = Substrate(root)
        owner = sub.get(PROJECTION_ID)
        if owner and owner.scope != scope:
            raise ValueError("This substrate shard belongs to another scope")
        changed: list[str] = []
        if operation == "observe":
            sources, observations = (
                request.get("sources", []),
                request.get("observations", []),
            )
            if (
                not isinstance(sources, list)
                or not isinstance(observations, list)
                or len(sources) > 256
                or len(observations) > 256
            ):
                raise ValueError("At most 256 sources and observations per request")
            for source in sources:
                if not isinstance(source, dict) or set(source) - {
                    "id",
                    "kind",
                    "text",
                    "payload",
                    "provenance",
                    "links",
                    "tags",
                    "created_at",
                }:
                    raise ValueError("Invalid source fields")
                identifier(source.get("id"))
                if (
                    not isinstance(source.get("text", ""), str)
                    or len(source.get("text", "")) > 100_000
                ):
                    raise ValueError("Source text must be a bounded string")
                for key in ("payload", "provenance"):
                    if not isinstance(source.get(key, {}), dict):
                        raise TypeError(f"Source {key} must be an object")
                for key in ("links", "tags"):
                    if not isinstance(source.get(key, []), list) or not all(
                        isinstance(v, str) for v in source.get(key, [])
                    ):
                        raise TypeError(f"Source {key} must be a string list")
                if "created_at" in source and (
                    isinstance(source["created_at"], bool)
                    or not isinstance(source["created_at"], (int, float))
                ):
                    raise ValueError("Source timestamp must be numeric")
                item = SubstrateItem(**source, scope=scope)
                uncertainty = item.provenance.get("uncertainty")
                if uncertainty is not None and not isinstance(uncertainty, dict):
                    raise TypeError("Source uncertainty must be an object")
                if "belief" in item.tags or (
                    uncertainty and uncertainty.get("model") == "mixle.substrate.belief"
                ):
                    raise ValueError("Sources cannot forge belief records")
                existing = sub.get(item.id)
                if existing:
                    before, after = existing.to_json(), item.to_json()
                    before.pop("created_at")
                    after.pop("created_at")
                    if before != after:
                        raise ValueError(
                            "Source identity collision; use a new ID for changed evidence"
                        )
                else:
                    sub.put(item)
            for obs in observations:
                if not isinstance(obs, dict) or set(obs) - {
                    "id",
                    "claim",
                    "source_id",
                    "tier",
                    "direction",
                    "weight",
                    "produced_by",
                }:
                    raise ValueError("Invalid observation fields")
                oid, sid = identifier(obs.get("id")), identifier(obs.get("source_id"))
                if (
                    not isinstance(obs.get("claim"), str)
                    or not obs["claim"].strip()
                    or len(obs["claim"]) > 20_000
                ):
                    raise ValueError("Observation needs a bounded claim")
                if not isinstance(obs.get("produced_by", {}), dict):
                    raise TypeError("Observation producer must be an object")
                tier, direction, weight = (
                    obs.get("tier"),
                    obs.get("direction", "+"),
                    obs.get("weight", 1.0),
                )
                if (
                    tier not in TIERS
                    or direction not in {"+", "-"}
                    or isinstance(weight, bool)
                    or not isinstance(weight, (int, float))
                    or not math.isfinite(weight)
                    or not 0 <= weight <= 1
                ):
                    raise ValueError("Invalid observation tier, direction or weight")
                source = sub.get(sid)
                if not source or source.scope != scope:
                    raise ValueError(
                        "Observation source is missing or outside this scope"
                    )
                if sub.get("__retracted__" + sid):
                    raise ValueError(
                        "Source was retracted; a new observation requires a new source identity"
                    )
                rid = "__observation__" + oid
                prior = sub.get(rid)
                if prior:
                    if prior.payload["request"] != obs:
                        raise ValueError("Observation identity collision")
                    changed.append(prior.payload["belief_id"])
                    continue
                # New aliases for the same source/claim cannot manufacture independent evidence.
                for receipt in sub.all(scope=scope):
                    if receipt.id.startswith("__observation__"):
                        old = receipt.payload["request"]
                        if old["source_id"] == sid and " ".join(
                            old["claim"].lower().split()
                        ) == " ".join(obs["claim"].lower().split()):
                            raise ValueError(
                                "This source already observed this claim; revise or retract it explicitly"
                            )
                belief = assimilate(
                    sub,
                    Claim(obs["claim"], dict(obs.get("produced_by", {}))),
                    {
                        "source_id": sid,
                        "tier": tier,
                        "direction": direction,
                        "weight": weight,
                    },
                    scope=scope,
                )
                sub.put(
                    SubstrateItem(
                        id=rid,
                        kind="trace",
                        payload={"request": obs, "belief_id": belief.id},
                        scope=scope,
                    )
                )
                changed.append(belief.id)
        elif operation == "retract":
            sid = identifier(request.get("source_id"))
            source = sub.get(sid)
            if not source or source.scope != scope:
                raise ValueError("Cannot retract a missing source")
            changed = [b.id for b in retract(sub, sid, scope=scope)]
            sub.put(
                SubstrateItem(
                    id="__retracted__" + sid,
                    kind="trace",
                    payload={"source_id": sid, "affected": changed},
                    scope=scope,
                )
            )

        bundle = projection(sub, scope)
        sub.put(
            SubstrateItem(
                id=PROJECTION_ID,
                kind="context",
                scope=scope,
                payload={"bundle": bundle},
            )
        )
        # Sources, receipts, beliefs and their wire projection become visible together.
        fd, temporary = tempfile.mkstemp(prefix=".items-", dir=root)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                for item in sub.all():
                    stream.write(canonical(item.to_json()) + "\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, root / "items.jsonl")
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        return {
            "schema_version": "1.0.0",
            "engine": "mixle.substrate.belief",
            "bundle": bundle,
            "changed_ids": ["mixle:" + key for key in dict.fromkeys(changed)],
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True)
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Observation request exceeds 2 MB")
        request = json.loads(raw)
        if not isinstance(request, dict):
            raise TypeError("Expected an observation object")
        print(canonical(apply_observations(args.root, request)))
        return 0
    except (ValueError, KeyError, TypeError, OSError, OverflowError) as error:
        print(canonical({"error": str(error)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
