"""Only a complete, replayable model-written policy program can witness an RSI decision."""

import json

import pytest

from imbra.rsi import witness
from imbra.rsi.vv import encode

_HEADER = """language "1.0";
module imbra.criteria version "1";
input score: Integer;
input min_score: Integer;
input gain: Integer;
input min_gain: Integer;
input win_rate: Integer;
input min_win_rate: Integer;
"""
_CONDITIONS = "(score >= min_score) and (gain >= min_gain) and (win_rate >= min_win_rate)"
_PROGRAM = _HEADER + "let result = " + _CONDITIONS + ";\n"
_WITNESS = dict(held_out=20, wins=dict(measured=8, interventions=1), decision="accept", program=_PROGRAM)


def _files():
    limits = dict(min_score=4, min_gain=-1, min_win_rate=4)
    studies = {
        "measured": dict(units=8, wins=8, scale=8, score=6, gain=2, win_rate=8, **limits),
        "interventions": dict(units=2, wins=1, scale=8, score=4, gain=-1, win_rate=4, **limits),
    }
    policy = dict(mode="enforce", min_score=0.5, min_gain=-0.125, min_win_rate=0.5)
    return {"Policy.json": encode(dict(policy=policy, studies=studies))}


@pytest.mark.parametrize(
    "expression",
    [
        "true",
        "(score >= min_score) and (gain >= min_gain)",
        _CONDITIONS.replace("win_rate >= min_win_rate", "gain >= min_gain"),
        _CONDITIONS.replace("gain >= min_gain", "gain >= min_score"),
        _CONDITIONS.replace("gain >= min_gain", "gain >= gain"),
        _CONDITIONS.replace("gain >= min_gain", "gain <= min_gain"),
        _CONDITIONS.replace("gain >= min_gain", "gain > min_gain"),
        _CONDITIONS.replace(" and ", " or "),
        _CONDITIONS.replace("min_score", "min_score - 1"),
        _CONDITIONS + " or true",
        _CONDITIONS + "; let result = true",
    ],
)
def test_only_the_three_inclusive_bounds_can_reach_compilation(expression):
    with pytest.raises(ValueError):
        witness._validate(_PROGRAM.replace(_CONDITIONS, expression))


@pytest.mark.parametrize(
    "program",
    [
        _PROGRAM.replace("imbra.criteria", "other.module"),
        _PROGRAM.replace("Integer", "Boolean", 1),
        _PROGRAM.replace("input score: Integer;", ""),
        _PROGRAM.replace("input gain:", "input score:"),
        _PROGRAM.replace("let result", "input extra: Integer;\nlet result"),
        _PROGRAM.replace("min_gain", "min_gaín"),
        _PROGRAM + " " * 1500,
        None,
    ],
)
def test_program_is_one_bounded_module_with_no_other_inputs(program):
    with pytest.raises(ValueError):
        witness._validate(program)


@pytest.mark.parametrize(
    "change",
    [
        dict(held_out=19),
        dict(held_out=20.0),
        dict(held_out=True),
        dict(wins={"measured": 8}),
        dict(wins={"measured": 8, "interventions": True}),
        dict(wins={"measured": 8, "interventions": 2}),
        dict(decision="reject"),
        dict(verified=True),
    ],
)
def test_incorrect_model_claims_do_not_reach_compilation(monkeypatch, change):
    compiler = pytest.importorskip("scicert.language.v1.compiler")
    monkeypatch.setattr(compiler, "compile_source", lambda *_: pytest.fail("Unexpected compiler call"))
    with pytest.raises(ValueError):
        witness.check(_files(), json.dumps(_WITNESS | change))


@pytest.mark.parametrize("missing", tuple(_WITNESS))
def test_every_witness_field_is_mandatory(missing):
    pytest.importorskip("scicert.language.v1.compiler")
    with pytest.raises(ValueError):
        witness.check(_files(), json.dumps({k: v for k, v in _WITNESS.items() if k != missing}))


def test_unbalanced_comparisons_and_duplicate_fields_fail_closed():
    pytest.importorskip("scicert.language.v1.compiler")
    with pytest.raises(ValueError):
        witness.check(_files(), json.dumps(dict(_WITNESS, program=_PROGRAM.replace("= (score", "= ((score"))))
    with pytest.raises(ValueError):
        witness.check(_files(), '{"decision":"reject",' + json.dumps(_WITNESS)[1:])


@pytest.mark.parametrize("metric", ["score", "gain", "win_rate"])
def test_an_accept_claim_cannot_override_a_real_failure(metric):
    pytest.importorskip("scicert.language.v1.compiler")
    files = _files()
    policy = json.loads(files["Policy.json"])
    s = policy["studies"]["interventions"]
    s[metric] = s["min_" + metric] - 1
    files["Policy.json"] = encode(policy)
    with pytest.raises(ValueError):
        witness.check(files, json.dumps(_WITNESS))


def test_replayed_receipt_tampering_is_rejected(monkeypatch):
    compiler = pytest.importorskip("scicert.language.v1.compiler")
    replay = compiler.replay_source

    def altered(*args, **kwargs):
        return dict(replay(*args, **kwargs), identity="altered")

    monkeypatch.setattr(compiler, "replay_source", altered)
    with pytest.raises(ValueError, match="replay"):
        witness.check(_files(), json.dumps(_WITNESS))


def test_model_source_is_preserved_and_every_study_and_boundary_receipt_replays():
    compiler = pytest.importorskip("scicert.language.v1.compiler")
    files = _files()
    result = witness.check(files, json.dumps(_WITNESS))
    assert result["Witness.json"] == encode(_WITNESS)
    assert result["Validation.sci"] == _PROGRAM.encode("ascii")
    records = json.loads(result["Validation.receipts.json"])
    assert set(records) == {"measured", "interventions", "at_limits", "below_score", "below_gain", "below_win_rate"}
    assert records["interventions"]["inputs"]["gain"] == -1
    assert records["measured"]["inputs"]["score"] == 6
    for key, record in records.items():
        receipt, inputs = record["receipt"], record["inputs"]
        assert receipt["value"] == {"kind": "bool", "value": not key.startswith("below_")}
        assert compiler.replay_source(result["Validation.sci"], receipt, inputs=inputs) == receipt
    assert witness.check(files, result["Witness.json"].decode()) == result


@pytest.mark.parametrize("unknown", [False, True])
def test_acceptance_requires_a_known_nonempty_study(unknown):
    pytest.importorskip("scicert.language.v1.compiler")
    policy = json.loads(_files()["Policy.json"])
    measured = policy["studies"]["measured"]
    policy["studies"] = {"at_limits": measured} if unknown else {}
    reply = dict(_WITNESS, held_out=16 if unknown else 0, wins={"at_limits": 8} if unknown else {})
    with pytest.raises(ValueError):
        witness.check({"Policy.json": encode(policy)}, json.dumps(reply))


def test_audit_mode_cannot_authorize_a_witness():
    pytest.importorskip("scicert.language.v1.compiler")
    policy = json.loads(_files()["Policy.json"])
    policy["policy"]["mode"] = "audit"
    with pytest.raises(ValueError, match="enforced"):
        witness.check({"Policy.json": encode(policy)}, json.dumps(_WITNESS))


def test_public_certificate_checks_the_written_decision_and_every_limit():
    policy = json.loads(_files()["Policy.json"])
    policy["backend"] = "public"
    files = {"Policy.json": encode(policy)}
    bounds = {k: "min_" + k for k in ("score", "gain", "win_rate")}
    reply = dict(held_out=20, wins={"measured": 8, "interventions": 1}, decision="accept", comparisons=bounds)
    assert witness.check(files, json.dumps(reply)) == {"Witness.json": encode(reply)}
    for change in ({"held_out": 19}, {"wins": {}}, {"decision": "reject"}, {"comparisons": {}},
                   {"comparisons": dict(bounds, gain="min_score")}):
        with pytest.raises(ValueError):
            witness.check(files, json.dumps(reply | change))
    for key, limit in bounds.items():
        changed = json.loads(files["Policy.json"])
        study = changed["studies"]["interventions"]
        study[key] = study[limit] - 1
        with pytest.raises(ValueError, match="did not meet"):
            witness.check({"Policy.json": encode(changed)}, json.dumps(reply))
