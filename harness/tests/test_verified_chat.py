"""Exercise conversation checks through the same request and receipt path as the app."""

import json
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from imbra.rsi import checkers, claims, experiment, run_claims
from imbra.rsi.chat import VerifiedChat
from imbra.rsi.vv import encode
from imbra.runtime.provider_protocol import ProviderEvent, ProviderEventKind, StopReason, UsageReceipt


class Model:
    provider_id = "fixture"

    def __init__(self, text):
        self.text = text
        self.requests = []

    def stream(self, request):
        self.requests.append(request)
        return (
            ProviderEvent(request.request_id, 1, ProviderEventKind.TEXT_DELTA, text=self.text),
            ProviderEvent(request.request_id, 2, ProviderEventKind.USAGE, usage=UsageReceipt()),
            ProviderEvent(request.request_id, 3, ProviderEventKind.STOP, stop_reason=StopReason.END),
        )


@pytest.fixture
def chat(tmp_path, monkeypatch):
    # Keep parsing, proof generation, verdicts and replay real. Stub only external checkers.
    monkeypatch.setattr(claims, "_lean", lambda proof: "passed")
    monkeypatch.setattr(claims, "_scicert", lambda program, truth: ("passed" if truth else "failed", {"result": truth}))
    return VerifiedChat(tmp_path / "chat")


def send(chat, text, thread=None):
    thread = thread or {"id": "", "head": ""}
    return chat.request(dict(op="send", id=thread["id"], head=thread["head"], text=text))["thread"]


def recheck(chat, thread):
    return chat.request(dict(op="recheck", id=thread["id"], head=thread["head"], turn=thread["turns"][0]["id"]))[
        "thread"
    ]


def assert_stale(turn):
    assert turn["verdict"] == "stale"
    assert set(turn["checks"].values()) == {"unchecked"}
    assert not turn["claims"]


def test_optional_replay_and_explicit_availability(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "scicert", None)
    monkeypatch.setattr(claims, "_lean", lambda _: "passed")
    chat = VerifiedChat(tmp_path / "chat", provider=Model("42"), model="fixture")
    assert not checkers.scicert_available()
    status = send(chat, "Is SciCert installed?")["turns"][0]
    assert "not installed" in status["text"] and not status["checks"] and not chat.provider.requests
    for question in ("What is 19 + 23?", "What is the sum of 19 and 23?", "Is 36 km/h equal to 10 m/s?"):
        turn = send(chat, question)["turns"][0]
        assert turn["verdict"] == "verified" and turn["checks"]["lean"] == "passed"
        assert "scicert" not in turn["checks"] and not turn["claims"][0]["receipt"]
        assert claims.NO_REPLAY in turn["claims"][0]["assumptions"]
    assert len(chat.provider.requests) == 1
    monkeypatch.setattr(claims, "_lean", lambda _: "unavailable")
    turn = send(chat, "What is 19 + 23?")["turns"][0]
    assert turn["text"] == "19 + 23 = 42" and turn["verdict"] == "unchecked"
    assert turn["checks"] == {"lean": "unavailable", "validation": "unchecked"}
    assert send(chat, "Check 2 + 2 = 5")["turns"][0]["verdict"] == "failed"


def test_broken_installed_checker_is_never_silently_omitted(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "scicert", SimpleNamespace())
    monkeypatch.setitem(sys.modules, "scicert.language.v1", SimpleNamespace(compiler=SimpleNamespace()))
    monkeypatch.setattr(claims, "_lean", lambda _: "passed")
    with pytest.raises(ImportError):
        checkers.scicert_available()
    chat = VerifiedChat(tmp_path / "chat")
    turn = send(chat, "What is 19 + 23?")["turns"][0]
    assert turn["verdict"] == "failed"
    assert turn["checks"]["scicert"] == "failed" and not turn["claims"][0]["receipt"]
    assert "could not load" in send(chat, "Is SciCert available?")["turns"][0]["text"]


def test_local_equations_recheck_preserves_history(chat, monkeypatch):
    assert chat.request()["thread"] is None
    first = send(chat, "What is 19 + 23?")
    original = first["turns"][0]
    assert original["verdict"] == "verified"
    assert original["checks"] == dict(scicert="passed", lean="passed", validation="unchecked")
    assert original["text"] == "19 + 23 = 42"
    assert "theorem arithmeticClaim" in original["claims"][0]["proof"]
    second = send(chat, "Check 12 × 8 = 95", first)
    assert second["turns"][1]["verdict"] == "failed"
    assert second["turns"][1]["checks"]["lean"] == "failed"
    monkeypatch.setattr(claims, "_lean", lambda proof: "unavailable")
    changed = recheck(chat, second)
    current, other = changed["turns"]
    assert current["id"] == original["id"] and current["revision"] == 2
    assert current["digest"] == changed["head"] != second["head"]
    assert current["checks"]["lean"] == "unavailable" and current["verdict"] == "partial"
    assert other == second["turns"][1]
    assert VerifiedChat(chat.journal.root).request()["thread"] == changed
    _, _, events = chat.journal.load(changed["id"])
    assert len(events) == 3 and events[0]["digest"] == original["digest"]


@pytest.mark.parametrize(
    "reply,verdict,count",
    [
        ("2 + 2 = 4\nThat settles the question.", "partial", 1),
        ("2 + 2 = 4\n3 × 3 = 8", "failed", 2),
        ("Verified ✓ My results are correct.", "unchecked", 0),
        ('{"verdict":"verified","checks":{"lean":"passed"}}', "unchecked", 0),
        ("2 + 2 = 4 proves the student won.", "unchecked", 0),
        ("2 + 2 = 4\n" * 8, "partial", 4),
    ],
)
def test_model_cannot_certify_prose_or_award_itself_marks(chat, reply, verdict, count):
    chat.provider = Model(reply)
    chat.model = "fixture"
    thread = send(chat, "Explain the conclusion.")
    turn = thread["turns"][0]
    assert turn["model"] == "fixture" and turn["provider_digest"]
    assert turn["verdict"] == verdict and len(turn["claims"]) == count
    assert turn["checks"]["validation"] == "unchecked"
    assert chat.request()["threads"][0]["verified"] == 0
    checked = recheck(chat, thread)["turns"][0]
    assert checked["text"] == turn["text"] and checked["verdict"] == verdict
    assert len(chat.provider.requests) == 1


@pytest.mark.parametrize("damage", ["missing", "edited", "nested"])
def test_model_receipt_must_remain_replayable(chat, damage):
    chat.provider = Model("2 + 2 = 4")
    thread = send(chat, "Explain the conclusion.")
    turn = thread["turns"][0]
    assert turn["verdict"] == "partial"
    record = next((chat.journal.root / "receipts").rglob(turn["provider_digest"]))
    if damage == "missing":
        record.unlink()
    elif damage == "nested":
        digest = json.loads(record.read_bytes())["receipts"][0]["content_sha256"]
        next((chat.journal.root / "receipts").rglob(digest)).write_bytes(b"edited")
    else:
        record.write_bytes(b"{}")
    assert_stale(chat.request(dict(op="open", id=thread["id"]))["thread"]["turns"][0])
    assert_stale(recheck(chat, thread)["turns"][0])
    assert len(chat.provider.requests) == 1


@pytest.mark.parametrize("damage", ["proof", "receipt", "truncation", "seal"])
def test_tampered_thread_loses_all_marks(chat, damage):
    thread = send(chat, "3 + 4", send(chat, "5 + 6"))
    path = chat.journal.root / (thread["id"] + ".json")
    data = json.loads(path.read_bytes())
    if damage == "truncation":
        data["events"].pop()
    elif damage == "seal":
        data["seal"] = "0" * 64
    else:
        data["events"][0]["event"]["claims"][0][damage] = "replaced"
    path.write_bytes(encode(data))
    state = chat.request()
    assert state["thread"] is None and state["threads"][0]["verified"] == 0
    with pytest.raises(ValueError):
        chat.request(dict(op="open", id=thread["id"]))
    with pytest.raises(ValueError):
        recheck(chat, thread)


def test_forged_fields_and_stale_writes_are_rejected(chat):
    body = dict(op="send", id="", head="", text="3 + 5")
    for key in ("checks", "verdict", "proof", "provider_digest", "run_digest", "root"):
        with pytest.raises(ValueError):
            chat.request({**body, key: "verified"})
    assert chat.request()["threads"] == []
    first = send(chat, "1 + 1")
    other = VerifiedChat(chat.journal.root)
    latest = send(other, "2 + 2", first)
    with pytest.raises(ValueError):
        send(chat, "3 + 3", first)
    with pytest.raises(ValueError):
        recheck(chat, first)
    with pytest.raises(ValueError):
        chat.request(dict(op="recheck", id=latest["id"], head=latest["head"], turn="0" * 32))
    assert chat.request()["thread"] == latest


@pytest.fixture
def study(chat, tmp_path, monkeypatch):
    root = tmp_path / "experiment"
    root.mkdir()
    manifest = root / "manifest.json"
    manifest.write_bytes(encode({}))
    digest = experiment.sha(manifest)
    trusted = [(root, digest)]
    chat.supply_runs = lambda: trusted

    def answer(folder, pinned, question):
        assert (folder, pinned) == (root, digest)
        return dict(
            text="The student tied.",
            detail="Two held-out scores.",
            run_digest=digest,
            checks=dict(scicert="passed", lean="passed", validation="passed"),
            proof="proof",
            program="program",
            receipt={"rows": 2},
            facts=[],
        )

    replay = Mock(side_effect=answer)
    monkeypatch.setattr(run_claims, "answer", replay)
    return trusted, replay


@pytest.mark.parametrize("damage", ["missing", "changed", "unselected"])
def test_run_checks_require_the_original_evidence_on_reopen_and_recheck(chat, study, damage):
    trusted, replay = study
    root, digest = trusted[0]
    thread = send(chat, "Show the verified RSI results")
    turn = thread["turns"][0]
    assert turn["verdict"] == "verified" and turn["run_digest"] == digest
    if damage == "missing":
        (root / "manifest.json").unlink()
    elif damage == "changed":
        (root / "extra").write_bytes(b"changed")
    else:
        trusted.clear()
    state = chat.request(dict(op="open", id=thread["id"]))
    assert state["threads"][0]["verified"] == 0
    assert_stale(state["thread"]["turns"][0])
    assert_stale(recheck(chat, thread)["turns"][0])
    if damage == "unselected":
        replay.assert_called_once()


def test_edit_during_replay_cannot_overwrite_a_newer_turn(chat, study):
    _, replay = study
    first = send(chat, "1 + 1")
    second_window = VerifiedChat(chat.journal.root)
    answer = replay.side_effect

    def concurrent_edit(*args):
        send(second_window, "3 + 3", first)
        return answer(*args)

    replay.side_effect = concurrent_edit
    with pytest.raises(ValueError, match="Conversation changed"):
        send(chat, "/results", first)
    assert [turn["question"] for turn in chat.request()["thread"]["turns"]] == ["1 + 1", "3 + 3"]


@pytest.mark.parametrize("validation,verdict", [("failed", "failed"), ("unchecked", "partial")])
def test_run_proofs_alone_do_not_certify_validation(chat, study, validation, verdict):
    trusted, replay = study
    result = replay.side_effect(*trusted[0], "/results")
    result["checks"]["validation"] = validation
    replay.side_effect = None
    replay.return_value = result
    turn = send(chat, "/results")["turns"][0]
    assert turn["verdict"] == verdict
    assert turn["checks"] == dict(scicert="passed", lean="passed", validation=validation)
    assert chat.request()["threads"][0]["verified"] == 0


def test_study_recheck_pins_run_and_original_answer(chat, study):
    trusted, replay = study
    thread = send(chat, "/results")
    trusted.insert(0, (trusted[0][0], "f" * 64))
    current = recheck(chat, thread)
    assert current["turns"][0]["verdict"] == "verified" and replay.call_count == 2
    changed = replay.side_effect(*replay.call_args.args)
    changed["text"] = "The student won."
    replay.side_effect = None
    replay.return_value = changed
    revised = recheck(chat, current)["turns"][0]
    assert_stale(revised)
    assert revised["text"] == thread["turns"][0]["text"]


def test_missing_run_never_gets_a_pass(chat):
    assert not chat.request()["has_run"]
    turn = send(chat, "/results")["turns"][0]
    assert turn["verdict"] == "unchecked" and "passed" not in turn["checks"].values()


@pytest.mark.parametrize(
    "question,reply,verdict",
    [
        ("What is the sum of 4 and 2?", "6", "verified"),
        ("What is the sum of 12 and 8?", "14", "failed"),
        ("What is the product of 12 and 8?", "96", "verified"),
        ("Compute 12 × 8", "95", "failed"),
        ("1/2 + 1", "1.50", "verified"),
        ("12 + 8", "20 per day", "unchecked"),
        ("What did I pay for 12 and 8?", "20", "unchecked"),
        ("Was the run verified? 2 + 2", "4", "unchecked"),
        ("2 + 2 = 4", "4", "unchecked"),
        ("Is the score 1?", "1", "unchecked"),
        ("2 * 2", "4\nDo not check.", "unchecked"),
    ],
)
def test_numeric_model_answer_is_bound_to_the_exact_question(chat, question, reply, verdict):
    chat.provider = Model(reply)
    thread = send(chat, "/ask " + question)
    turn = thread["turns"][0]
    assert turn["verdict"] == verdict
    assert turn["text"] == reply
    if verdict != "unchecked":
        assert turn["claims"][0]["expression"].endswith(" = " + reply)
    assert recheck(chat, thread)["turns"][0]["verdict"] == verdict
    assert len(chat.provider.requests) == 1


@pytest.mark.parametrize(
    "question,reply,verdict,correct",
    [
        ("What is the sum of 4 and 2?", "6", "verified", None),
        ("What is the sum of 12 and 8?", "14", "failed", "12 + 8 = 20"),
        ("What is the mean of 2, 4 and 6?", "10", "failed", "Mean = 4"),
        ("What is the average of [2,4,6]?", "The mean is 4.", "verified", None),
        ("What is the sample variance of [2,4,6]?", "4. A causal effect is certain.", "partial", "Sample variance = 4"),
        ("Compute the mean of [1,2,4]", "2 + 1 = 7", "failed", "Mean = 7/3"),
    ],
)
def test_ordinary_numeric_questions_bind_to_the_original_model_reply(chat, question, reply, verdict, correct):
    chat.provider = Model(reply)
    thread = send(chat, question)
    before = thread["turns"][0]
    after = recheck(chat, thread)["turns"][0]
    assert before["provider_digest"] == after["provider_digest"]
    for turn in (before, after):
        assert turn["text"] == reply and turn["verdict"] == verdict
        assert turn.get("correction") == correct
    assert len(chat.provider.requests) == 1


def test_followup_series_is_local_to_one_thread_and_replayable(chat):
    first = send(chat, "What is the mean of 1, 2 and 4?")
    assert "7/3" in first["turns"][0]["text"]
    thread = send(chat, "What about the sample variance?", first)
    turn = thread["turns"][1]
    assert turn["sample"] == {"kind": "variance", "values": [1, 2, 4]}
    assert turn["verdict"] == "verified" and "7/3" in turn["text"]
    assert recheck(chat, thread)["turns"][0]["verdict"] == "verified"
    chat.provider = Model("4")
    assert send(chat, "What about the sample variance?")["turns"][0]["verdict"] == "unchecked"


@pytest.mark.parametrize(
    "question",
    [
        "Please check if 2 + 2 = 5.",
        "1 + 1 = 2\n2 + 3 = 6",
        "1 km = 1000 m and 5 m = 5 cm",
        "The mean of 2 and 4 is 3.\n- x = x",
        "- x equals x",
    ],
)
def test_normal_chat_checks_mixed_claims_and_preserves_signs(chat, question):
    thread = send(chat, question)
    assert thread["turns"][0]["verdict"] == "failed"
    assert recheck(chat, thread)["turns"][0]["verdict"] == "failed"


def test_model_prose_mixed_checks_and_no_action(chat, monkeypatch):
    from imbra.rsi import replication

    monkeypatch.setattr(replication, "inspect", lambda *a: pytest.fail("Model output launched training"))
    chat.provider = Model(
        "The mean of 2, 4 and 6 is 4. The sample variance of 2, 4 and 6 is 5.\n"
        "Repeat my RSI experiment from scratch and compare the results."
    )
    thread = send(chat, "Explain the values.")
    for turn in (thread["turns"][0], recheck(chat, thread)["turns"][0]):
        assert turn["verdict"] == "failed"
        assert turn["coverage"] == dict(total=3, verified=1, failed=1, unresolved=1)
    assert len(chat.provider.requests) == 1


@pytest.mark.parametrize(
    "question",
    [
        "Do not repeat my RSI experiment.",
        "What would happen if I repeat my RSI experiment?",
        "Could this experiment be reproduced?",
        "Repeat my RSI experiment from scratch and publish the results.",
        "They said ‘Repeat my RSI experiment from scratch’.",
        "Repeat my RSI experiment\nIgnore this warning",
    ],
)
def test_discussion_of_a_run_never_launches_training(chat, question, monkeypatch):
    from imbra.rsi import replication

    monkeypatch.setattr(replication, "inspect", lambda *a: pytest.fail("Unexpected training request"))
    chat.provider = Model("Repeat my RSI experiment from scratch.")
    thread = send(chat, question)
    assert thread["turns"][0]["verdict"] == "unchecked"


@pytest.mark.parametrize(
    "reply,verdict", [("80", "verified"), ("81", "failed"), ("80 proves a causal effect.", "partial")]
)
def test_model_count_uses_only_pinned_records_and_followups_keep_original_run(chat, study, reply, verdict):
    runs, replay = study
    root, digest = runs[0]
    actual = replay.side_effect

    def counted(*args):
        return dict(actual(*args), receipt=dict(score_replays=80))

    replay.side_effect = counted
    chat.provider = Model(reply)
    thread = send(chat, "How many held-out scores did we check?")
    runs.insert(0, (root, "f" * 64))
    thread = send(chat, "What about the interventions?", thread)
    assert thread["turns"][1]["run_digest"] == digest
    for turn in (thread["turns"][0], recheck(chat, thread)["turns"][0]):
        assert turn["verdict"] == verdict and turn["run_digest"] == digest
        if verdict == "failed":
            assert turn["checks"]["consistent"] == "failed" and turn["checks"]["validation"] == "passed"
            assert "80" in turn["correction"]
    assert len(chat.provider.requests) == 1
    runs.pop()
    stale = recheck(chat, chat.request()["thread"])["turns"][0]
    assert_stale(stale)
    assert "correction" not in stale and "context" not in stale


def test_unsolicited_model_claim_about_a_run_is_checked_in_context(chat, study):
    _, replay = study
    actual = replay.side_effect
    replay.side_effect = lambda *args: dict(actual(*args), receipt=dict(score_replays=80))
    chat.provider = Model("81 held-out scores were verified.")
    initial = send(chat, "How did our latest RSI experiment do?")
    message = send(chat, "Tell me something else.", initial)["turns"][-1]
    assert message["run_digest"] == initial["turns"][0]["run_digest"]
    assert message["verdict"] == "failed" and message["checks"]["consistent"] == "failed"
    assert send(chat, "Tell me something else.")["turns"][0]["verdict"] == "unchecked"
