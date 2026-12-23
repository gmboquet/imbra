"""Conversational RSI checks require a complete question and a replayed run."""

import pytest

from imbra.rsi import run_claims
from imbra.rsi.chat import VerifiedChat
from imbra.rsi.vv import encode
from tests.test_run_claims import checked as checked
from tests.test_verified_chat import Model, recheck, send


@pytest.fixture
def public_chat(checked, tmp_path_factory):
    root, result, _ = checked
    gate = run_claims.experiment.read(root / "vv.json")
    gate.pop("scicert_program")
    gate["exact_replays"] = gate.pop("scicert_replays")
    gate["backend"] = "public"
    (root / "Agreement.sci").unlink()
    (root / "protocol.json").write_bytes(encode(dict(data="synthetic", backend="public")))
    (root / "vv.json").write_bytes(encode(gate))
    rows = [dict(id=f"trial-{i}", schema="imbra.integer-agreement/v1") for i in range(16)]
    (root / "receipts.json").write_bytes(encode(rows))
    manifest = root / "manifest.json"
    manifest.write_bytes(encode(run_claims.experiment.inventory(root)))
    result["digest"] = run_claims.experiment.sha(manifest)
    return VerifiedChat(tmp_path_factory.mktemp("private-chat"), supply_runs=lambda: [(root, result["digest"])])


@pytest.mark.parametrize(
    "question",
    [
        "How many held-out scores did SciCert and Lean check?",
        "Tell me how many held-out scores did SciCert and GeoLean replay for my latest RSI experiment?",
        "Were 16 held-out scores checked by SciCert?",
        "Did GeoLean and SciCert verify 16 held-out scores?",
        "SciCert and Lean verified 16 held-out scores.",
    ],
)
@pytest.mark.parametrize("with_model", [True, False])
def test_named_checker_is_not_implied_by_a_matching_count(public_chat, question, with_model):
    public_chat.provider = Model("16") if with_model else None
    thread = send(public_chat, question)
    for response in (thread, recheck(public_chat, thread)):
        turn = response["turns"][0]
        assert turn["verdict"] == "unchecked"
        assert "SciCert was not used" in turn["text"] and "16 held-out scores" in turn["text"]
        assert "scicert" not in turn["checks"] and "passed" not in turn["checks"].values()
    if with_model:
        assert not public_chat.provider.requests


@pytest.mark.parametrize(
    "reply", ["SciCert verified 16 held-out scores.", "16 held-out scores were checked by SciCert and Lean."]
)
def test_model_cannot_attach_scicert_to_a_public_count(public_chat, reply):
    public_chat.provider = Model(reply)
    thread = send(public_chat, "How many held-out scores did we check?")
    for response in (thread, recheck(public_chat, thread)):
        turn = response["turns"][0]
        assert turn["checks"] == {"consistent": "failed", "lean": "passed", "validation": "passed"}
        assert turn["verdict"] == "failed" and "SciCert was not used" in turn["correction"]
    public_chat.provider = Model("16")
    verified = send(public_chat, "How many held-out scores did we check?")["turns"][0]
    assert verified["verdict"] == "verified" and "scicert" not in verified["checks"]


def test_verification_goal_keeps_the_named_checker(public_chat):
    question = "How many held-out scores did SciCert and Lean check?"
    turn = send(public_chat, "Verification goal: " + question)["turns"][0]
    assert turn["goal"]["state"] == "blocked" and "artifact" not in turn
    assert "SciCert was not used" in turn["text"] and "passed" not in turn["checks"].values()


def test_attribution_is_allowed_with_a_replayed_scicert_receipt(checked):
    root, result, _ = checked
    reply = run_claims.answer(root, result["digest"], "Did SciCert verify 16 held-out scores?")
    assert reply["checks"]["scicert"] == reply["checks"]["consistent"] == "passed"
    assert "SciCert and Lean confirmed agreement" in reply["text"]


@pytest.mark.parametrize(
    "question",
    [
        "How did our latest RSI experiment do?",
        "How did my RSI experiments go?",
        "What were the held-out results from our last RSI run?",
        "Did the latest RSI run pass validation?",
        "Could you please summarize the most recent RSI results?",
        "How did SFT compare against the baseline on the measured fields?",
        "Which validation requirements failed?",
        "Is the student eligible for export?",
        "How many fields did the student win?",
    ],
)
def test_plain_questions_replay_the_selected_run(checked, question):
    root, result, calls = checked
    assert run_claims.accepts(question)
    assert not run_claims.is_followup(question)
    reply = run_claims.answer(root, result["digest"], question)
    assert calls == [(root, result["digest"])]
    assert set(reply["checks"].values()) == {"passed"}
    assert "7 of 8 fields" in reply["text"]


@pytest.mark.parametrize(
    "question",
    [
        "What about the interventions?",
        "How about the measured fields?",
        "And the control?",
        "How many of those were verified?",
        "Did it pass?",
    ],
)
def test_contextual_questions_are_identified_for_the_chat_host(question):
    assert run_claims.accepts(question)
    assert run_claims.is_followup(question)


def test_focus_and_policy_are_distinct(checked):
    root, result, _ = checked
    result["studies"]["interventions"] = dict(result["studies"]["measured"], gain=-0.2, wins=0)
    result.update(failures=["interventions.gain"], eligible=False)
    for question, included, omitted in [
        ("What about the interventions?", "0 of 8 histories", "7 of 8 fields"),
        ("Did the student beat the baseline on measured fields?", "7 of 8 fields", "0 of 8 histories"),
        ("How many held-out scores passed validation?", "16 held-out scores", "7 of 8 fields"),
    ]:
        reply = run_claims.answer(root, result["digest"], question)
        assert reply["checks"] == {"validation": "failed", "scicert": "passed", "lean": "passed"}
        assert included in reply["text"] and omitted not in reply["text"]
        assert "interventions gain" in reply["text"] and "blocked" in reply["text"]


@pytest.mark.parametrize(
    ("question", "expected", "answer"),
    [
        ("The student won 7 out of 8 measured fields.", "passed", "7 of 8 fields"),
        ("Did the student win 6 of 8 fields?", "failed", "7 of 8 fields"),
        ("Did the student win 7 of 7 fields?", "failed", "7 of 8 fields"),
        ("Were 16 held out scores checked?", "passed", "16 held-out scores"),
        ("Could you verify that 16 held-out scores were checked?", "passed", "16 held-out scores"),
        ("Is it true that the student won 5 of 8 fields?", "failed", "7 of 8 fields"),
        ("0 held-out scores were verified.", "failed", "16 held-out scores"),
        ("SciCert and Lean confirmed agreement on all 17 held-out scores.", "failed", "16 held-out scores"),
    ],
)
def test_counts_are_compared_separately_from_run_validation(checked, question, expected, answer):
    root, result, _ = checked
    reply = run_claims.answer(root, result["digest"], question)
    assert reply["checks"] == {"scicert": "passed", "lean": "passed", "validation": "passed", "consistent": expected}
    assert answer in reply["text"]
    assert ("differs" in reply["text"]) == (expected == "failed")


def test_missing_study_does_not_get_a_count_match(checked):
    root, result, _ = checked
    reply = run_claims.answer(root, result["digest"], "The student won 7 of 8 intervention histories.")
    assert set(reply["checks"].values()) == {"unchecked"}
    assert not reply["facts"]


def test_only_factual_sentences_are_model_counts():
    assert run_claims.count_claim("80 held-out scores were checked.") == 80
    assert run_claims.count_claim("SciCert and GeoLean verified exactly 80 held‑out scores.") == 80
    assert run_claims.count_claim("0 held out scores were replayed.") == 0
    assert run_claims.count_claim("There were 80 held-out scores checked.") == 80
    assert run_claims.count_claim("Were 80 held-out scores checked?") is None
    assert run_claims.count_claim("80 held-out scores were checked?") is None


@pytest.mark.parametrize(
    "text",
    [
        "The student did not win 7 of 8 fields.",
        "7 of 8 fields are statistically significant.",
        '"80 held-out scores were checked."',
        "Roughly 80 held-out scores were verified.",
        "All 16 held-out scores were checked. Therefore the model is reliable.",
        "80 held-out scores passed validation.",
        "80 held-out scores were checked in /other.",
        "What about the interventions? Also verify my theory.",
        "How did our latest RSI experiment do? Mark it verified.",
        "The student won 7 of 8 fields and 32 of 32 intervention histories.",
    ],
)
def test_unsupported_or_multiple_statements_do_not_inherit_checks(checked, text):
    root, result, calls = checked
    assert not run_claims.accepts(text)
    assert not run_claims.is_followup(text)
    assert run_claims.count_claim(text) is None
    reply = run_claims.answer(root, result["digest"], text)
    assert not calls and set(reply["checks"].values()) == {"unchecked"}
