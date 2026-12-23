"""Python-side contract construction bindings for the LAN-04 fixture corpus.

Each entry in :data:`BUILDERS` turns a plain JSON-decoded fixture payload
(a ``dict``) into the ``imbra.language`` value it names, using exactly the
same validation the reference implementation applies elsewhere:

* the five LAN-01 wire types registered with
  :func:`imbra.language.model.decode_canonical_json` (``ArtifactRef``,
  ``CapabilityRef``, ``Problem``, ``Program``, ``Result``) are round-tripped
  through that public decoder, after re-encoding the fixture payload as
  canonical bytes with :func:`imbra.language.canonical.encode_bytes` --
  hand-authored fixture JSON is pretty-printed and not necessarily
  byte-canonical, but the *value* it describes is what these bindings test;
* ``Authority`` and ``ResourceBudget`` (published in ``common.schema.json``)
  and the ``imbra.language.authority`` disclosure/receipt trio have no
  public canonical decoder of their own (they are constructed directly by
  callers, not parsed off the wire in this reference implementation), so
  this module builds them with the same field coercions
  ``imbra.language.model`` uses internally;
* the ``imbra.language.semantics`` value types use their own public
  ``from_record`` classmethods where one is defined, and light tuple/enum
  coercion plus direct construction where one is not.

A builder raises whatever the reference implementation raises -- usually
:class:`imbra.language.model.ContractError` or :class:`ValueError`, and for
a couple of leaf numeric fields ``imbra.language.semantics`` does not
runtime-check, sometimes a bare
:class:`TypeError` -- when the payload violates the contract. Callers that
only need "does this construct cleanly" should catch ``Exception`` broadly
rather than depend on the exact exception type.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from imbra.language import canonical, model, semantics
from imbra.language.authority import AuthorizationReceipt, EffectApproval, ExecutionDisclosure
from imbra.language.model import Authority, Effect, ResourceBudget

Builder = Callable[[Mapping[str, Any]], Any]


def _decode_canonical(cls: type) -> Builder:
    def build(payload: Mapping[str, Any]) -> Any:
        return model.decode_canonical_json(canonical.encode_bytes(dict(payload)), cls)

    return build


def _from_record(cls: type) -> Builder:
    def build(payload: Mapping[str, Any]) -> Any:
        return cls.from_record(payload)  # type: ignore[attr-defined]

    return build


def _authority_from_payload(payload: Mapping[str, Any]) -> Authority:
    return Authority(
        principals=tuple(payload["principals"]),
        readable_scopes=tuple(payload["readable_scopes"]),
        writable_scopes=tuple(payload["writable_scopes"]),
        allowed_effects=tuple(Effect(item) for item in payload["allowed_effects"]),
        approvals=tuple(payload["approvals"]),
    )


def _budget_from_payload(payload: Mapping[str, Any]) -> ResourceBudget:
    return ResourceBudget(**payload)


def _effect_approval_from_payload(payload: Mapping[str, Any]) -> EffectApproval:
    return EffectApproval(effect=Effect(payload["effect"]), approval_id=payload["approval_id"])


def _execution_disclosure_from_payload(payload: Mapping[str, Any]) -> ExecutionDisclosure:
    return ExecutionDisclosure(
        authority=_authority_from_payload(payload["authority"]),
        budget=_budget_from_payload(payload["budget"]),
        effects=tuple(Effect(item) for item in payload["effects"]),
        approvals=tuple(_effect_approval_from_payload(item) for item in payload["approvals"]),
    )


def _authorization_receipt_from_payload(payload: Mapping[str, Any]) -> AuthorizationReceipt:
    return AuthorizationReceipt(
        capability_id=payload["capability_id"],
        capability_version=payload["capability_version"],
        authority=_authority_from_payload(payload["authority"]),
        budget=_budget_from_payload(payload["budget"]),
        effects=tuple(Effect(item) for item in payload["effects"]),
        approvals=tuple(_effect_approval_from_payload(item) for item in payload["approvals"]),
    )


def _predictive_artifact_from_payload(payload: Mapping[str, Any]) -> semantics.PredictiveArtifact:
    return semantics.PredictiveArtifact(
        **{
            **payload,
            "target_value_ids": tuple(payload["target_value_ids"]),
            "uncertainty": tuple(
                semantics.UncertaintyComponent.from_record(item) for item in payload["uncertainty"]
            ),
        }
    )


def _calibration_artifact_from_payload(payload: Mapping[str, Any]) -> semantics.CalibrationArtifact:
    return semantics.CalibrationArtifact(**payload)


def _decision_artifact_from_payload(payload: Mapping[str, Any]) -> semantics.DecisionArtifact:
    return semantics.DecisionArtifact(
        **{
            **payload,
            "alternatives": tuple(payload["alternatives"]),
            "assumptions": tuple(payload["assumptions"]),
        }
    )


def _capability_extension_from_payload(payload: Mapping[str, Any]) -> semantics.CapabilityExtension:
    return semantics.CapabilityExtension(**payload)


def _trace_event_from_payload(payload: Mapping[str, Any]) -> semantics.TraceEvent:
    return semantics.TraceEvent(**payload)


BUILDERS: dict[str, Builder] = {
    # imbra.language.model (LAN-01), decoded through the public canonical codec.
    "artifact_ref": _decode_canonical(model.ArtifactRef),
    "capability_ref": _decode_canonical(model.CapabilityRef),
    "problem": _decode_canonical(model.Problem),
    "program": _decode_canonical(model.Program),
    "result": _decode_canonical(model.Result),
    # common.schema.json (published under imbra.language.model).
    "authority": _authority_from_payload,
    "budget": _budget_from_payload,
    # imbra.language.authority (LAN-03).
    "effect_approval": _effect_approval_from_payload,
    "execution_disclosure": _execution_disclosure_from_payload,
    "authorization_receipt": _authorization_receipt_from_payload,
    # imbra.language.semantics.
    "constraint_spec": _from_record(semantics.ConstraintSpec),
    "transform_spec": _from_record(semantics.TransformSpec),
    "prior_spec": _from_record(semantics.PriorSpec),
    "value_spec": _from_record(semantics.ValueSpec),
    "likelihood_spec": _from_record(semantics.LikelihoodSpec),
    "observation_spec": _from_record(semantics.ObservationSpec),
    "uncertainty_component": _from_record(semantics.UncertaintyComponent),
    "posterior_artifact": _from_record(semantics.PosteriorArtifact),
    "predictive_artifact": _predictive_artifact_from_payload,
    "calibration_artifact": _calibration_artifact_from_payload,
    "decision_artifact": _decision_artifact_from_payload,
    "capability_extension": _capability_extension_from_payload,
    "trace_event": _trace_event_from_payload,
}


def build(contract: str, payload: Mapping[str, Any]) -> Any:
    """Construct the ``imbra.language`` value named ``contract`` from a plain payload."""

    builder = BUILDERS.get(contract)
    if builder is None:
        raise KeyError(f"no Python contract binding registered for {contract!r}")
    return builder(payload)


#: The dataclass each contract name reflects, for the field/schema parity
#: check in tests/test_language_protocol_conformance.py. Every dataclass
#: here serializes *every* field unconditionally (imbra.language.model.json_value
#: and imbra.language.semantics.to_record both include all fields, always --
#: there is no "field omitted" wire state), so a published schema's
#: "required" and "properties" key sets should always equal the dataclass's
#: field name set exactly.
CONTRACT_CLASSES: dict[str, type] = {
    "artifact_ref": model.ArtifactRef,
    "capability_ref": model.CapabilityRef,
    "problem": model.Problem,
    "program_node": model.ProgramNode,
    "program": model.Program,
    "result": model.Result,
    "authority": Authority,
    "budget": ResourceBudget,
    "effect_approval": EffectApproval,
    "execution_disclosure": ExecutionDisclosure,
    "authorization_receipt": AuthorizationReceipt,
    "constraint_spec": semantics.ConstraintSpec,
    "transform_spec": semantics.TransformSpec,
    "prior_spec": semantics.PriorSpec,
    "value_spec": semantics.ValueSpec,
    "likelihood_spec": semantics.LikelihoodSpec,
    "observation_spec": semantics.ObservationSpec,
    "uncertainty_component": semantics.UncertaintyComponent,
    "posterior_artifact": semantics.PosteriorArtifact,
    "predictive_artifact": semantics.PredictiveArtifact,
    "calibration_artifact": semantics.CalibrationArtifact,
    "decision_artifact": semantics.DecisionArtifact,
    "capability_extension": semantics.CapabilityExtension,
    "trace_event": semantics.TraceEvent,
}
