"""End-to-end trust boundaries, rechecks, disclosure and coverage for scientific chat."""

import hashlib
import json
from pathlib import Path

import pytest

from imbra.cli import main
from imbra.rsi import claims, science, sources
from imbra.rsi.chat import VerifiedChat
from imbra.rsi.vv import encode
from imbra.runtime.provider_protocol import ProviderEvent, ProviderEventKind, StopReason, UsageReceipt


def send(chat, text, thread=None):
    return chat.request(
        dict(op="send", id=thread["id"] if thread else "", head=thread["head"] if thread else "", text=text)
    )["thread"]


def recheck(chat, thread):
    return chat.request(dict(op="recheck", id=thread["id"], head=thread["head"], turn=thread["turns"][0]["id"]))[
        "thread"
    ]


@pytest.fixture
def chat(tmp_path, monkeypatch):
    monkeypatch.setattr(claims, "_lean", lambda proof: "passed")
    monkeypatch.setattr(claims, "_scicert", lambda program, truth: ("passed" if truth else "failed", {"result": truth}))
    folder = tmp_path / "evidence"
    return VerifiedChat(tmp_path / "chat", catalog=sources.Catalog(folder, sources.demo(folder)))


class Model:
    provider_id = "offline"

    def __init__(self, reply):
        self.reply = reply
        self.calls = 0

    def stream(self, request):
        self.calls += 1
        k = request.request_id
        return (
            ProviderEvent(k, 1, ProviderEventKind.TEXT_DELTA, text=self.reply),
            ProviderEvent(k, 2, ProviderEventKind.USAGE, usage=UsageReceipt()),
            ProviderEvent(k, 3, ProviderEventKind.STOP, stop_reason=StopReason.END),
        )


def test_science_study_pins_and_history(chat):
    doc = chat.request()
    assert any("derivative" in q["text"] for q in doc["science"])
    assert not any(q["text"].startswith("/") for q in doc["science"])
    assert {s["id"] for s in doc["studies"]} == {"field", "challenge"}
    first = send(chat, "/study field")
    t = first["turns"][0]
    assert t["verdict"] == "verified" and set(t["checks"]) == set(science.AXES)
    assert t["coverage"] == dict(total=5, verified=5, failed=0, unresolved=0)
    assert all(r["sources"] and r["assumptions"] for r in t["claims"])
    assert len(t["claims"][1]["sources"]) == 1
    assert len(t["claims"][2]["sources"]) == 2
    failed = send(chat, "2+2=5", first)
    assert failed["metrics"]["claims"] == dict(total=6, verified=5, failed=1, unresolved=0)
    again = recheck(chat, failed)
    assert again["turns"][0]["prior_checks"][0]["digest"] == t["digest"]
    assert again["metrics"]["rechecks"] == 1
    row = chat.catalog.root / "readings.csv"
    original = row.read_bytes()
    row.write_bytes(original + b"p,100\n")
    stale = chat.request()["thread"]["turns"][0]
    assert stale["verdict"] == "stale" and stale["coverage"]["unresolved"] == 5 and not stale["claims"]
    assert not any(v == "passed" for v in stale["checks"].values())
    withdrawn = recheck(chat, again)
    assert withdrawn["turns"][0]["verdict"] == "stale"
    row.write_bytes(original)
    assert recheck(chat, withdrawn)["turns"][0]["verdict"] == "verified"


def test_direct_input_and_unknowns(chat):
    message = send(chat, "/review\nMean of [2,4,6] is 4\n- 36 km/h = 10 m/s\nThe trial establishes causation.")
    t = message["turns"][0]
    assert t["verdict"] == "partial"
    assert t["coverage"] == dict(total=3, verified=2, failed=0, unresolved=1)
    assert recheck(chat, message)["turns"][0]["verdict"] == "partial"
    wrong = send(chat, "/study challenge")["turns"][0]
    assert wrong["verdict"] == "failed" and wrong["checks"]["validation"] == "failed"
    assert wrong["checks"]["lean"] == "passed" and wrong["checks"]["reproduced"] == "passed"
    one = send(chat, "/dimensions 1 m = 3 m")["turns"][0]
    assert one["claims"][0]["expression"] == "dim(1 m) = dim(3 m)"
    assert send(chat, "/derivative x^2 = 2*x")["turns"][0]["claims"][0]["expression"].startswith("d/dx")


@pytest.mark.parametrize(
    "data",
    [
        '{"kind":"mean","values":[1],"expected":1,"verified":true}',
        '{"kind":"mean","values":[1],"expected":0,"expected":1}',
        '{"kind":"mean","values":[1e-999],"expected":0}',
        '{"kind":"mean","values":[100000000000.000001],"expected":100000000000}',
        '{"kind":"study","id":"field"}',
        '{"kind":"citation","source":"../other","line":1,"quote":"word"}',
        '{"kind":"lean","proof":"arbitrary input"}',
        '{"kind":"hypothesis","alpha":false}',
        '{"kind":"arithmetic","expression":"7=7","verdict":"verified"}',
        '{"kind":"observations","predicted":{"source":"readings","column":"value"},"observed":{"source":"readings","column":"value"},"uncertainty":[0,0,0]}',
        '["not a claim"]',
        '{"kind":[]}',
    ],
)
def test_unsafe_invalid_and_unknown_claims_stay_unverified(chat, data):
    t = send(chat, "/science " + data)["turns"][0]
    assert t["verdict"] == "unchecked" and t["coverage"]["verified"] == 0


def test_mixed_model_statements_and_source_pin(chat):
    chat.provider = Model(
        "The mean of [2,4,6] is 4.\n[notes#2] Station A recorded three readings during the trial.\n"
        "2 + 2 = 4\n/reproduce\n/study field\nEvery other conclusion is verified."
    )
    thread = send(chat, "Explain the data.")
    t = thread["turns"][0]
    assert t["verdict"] == "partial" and t["coverage"]["verified"] == 3
    assert t["checks"]["sourced"] == "passed"
    assert not (chat.journal.root / "replicas").exists()
    again = recheck(chat, thread)
    assert chat.provider.calls == 1
    assert again["turns"][0]["provider_digest"] == t["provider_digest"]
    (chat.catalog.root / "note.txt").write_text("altered")
    assert recheck(chat, again)["turns"][0]["verdict"] == "stale"


def test_model_only_unverified(chat):
    chat.provider = Model("3 + 2 = 5\n" * 4 + "6 + 1 = 9")
    turn = send(chat, "Compute these results.")["turns"][0]
    assert turn["verdict"] == "partial" and turn["coverage"] == dict(total=5, verified=4, unresolved=1, failed=0)
    assert "passed" not in turn["checks"].values()


def test_operator_cannot_substitute_another_catalog_on_recheck(chat, tmp_path):
    thread = send(chat, "[notes#2] Station A recorded three readings during the trial.")
    assert thread["turns"][0]["checks"]["sourced"] == "passed"
    path = tmp_path / "new"
    sources.demo(path)
    doc = path / "catalog.json"
    doc.write_bytes(doc.read_bytes() + b"\n")
    chat.catalog = sources.Catalog(path, hashlib.sha256(doc.read_bytes()).hexdigest())
    assert recheck(chat, thread)["turns"][0]["verdict"] == "stale"


def test_citation_metadata_integrated(chat):
    doc = chat.catalog.root / "catalog.json"
    info = json.loads(doc.read_bytes())
    meta = dict(identifier="sample-1", title="Trial note", year=2026, authors=["Field team"])
    text = "Three readings were taken."
    raw = encode(dict(meta, pages=[text]))
    (doc.parent / "paper.json").write_bytes(raw)
    info["sources"]["paper"] = dict(file="paper.json", sha256=hashlib.sha256(raw).hexdigest(), label="Sample")
    doc.write_bytes(encode(info))
    chat.catalog = sources.Catalog(doc.parent, hashlib.sha256(doc.read_bytes()).hexdigest())
    c = dict(meta, kind="reference", source="paper", page=1, quote=text)
    assert send(chat, "/science " + json.dumps(c))["turns"][0]["verdict"] == "verified"
    c["year"] = 2001
    assert send(chat, "/science " + json.dumps(c))["turns"][0]["verdict"] == "failed"


def test_cli_gates(chat, tmp_path, capsys):
    example = tmp_path / "packet"
    assert main(["science", "init", str(example)]) == 0
    digest = capsys.readouterr().out.strip()
    assert hashlib.sha256(Path(example, "catalog.json").read_bytes()).hexdigest() == digest
    command = [
        "chat",
        "--store",
        str(tmp_path / "cli"),
        "--science-dir",
        str(example),
        "--science-digest",
        digest,
        "--json",
    ]
    assert main([*command, "--require-check", "lean", "/study field"]) == 0
    assert main([*command, "--require-claim-check", "lean", "/study field"]) == 1
    assert main([*command, "--require-check", "reproduced", "/units 36 km/h = 10 m/s"]) == 1
    assert main([*command, "--require-claim-check", "lean", "/units 36 km/h = 10 m/s"]) == 0
    assert main([*command, "--require-verified", "/study challenge"]) == 1
    assert main([*command, "--require-verified", "/science {bad}"]) == 1
    assert main([*command, "/study ../field"]) == 2
    assert main([*command[:-3], "/study field"]) == 2
    assert main([*command, "/science " + json.dumps([{"kind": "unknown"}] * 17)]) == 2
