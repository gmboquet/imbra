"""Exercise private RSI replication using real manifests and tiny stand-in artifacts."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from imbra.rsi import experiment, replication, science
from imbra.rsi.vv import Policy, encode


def _write(root, plan, gate, artifacts):
    root.mkdir(mode=0o700)
    for name, data in {**artifacts, "protocol.json": encode(plan), "vv.json": encode(gate)}.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    manifest = root / "manifest.json"
    manifest.write_bytes(encode(experiment.inventory(root)))
    return experiment.sha(manifest)


@pytest.fixture
def pair(tmp_path, monkeypatch):
    policy = dict(mode="enforce", min_score=0.7, min_gain=0.05, min_win_rate=0.5)
    plan = dict(
        study="full",
        seed=12,
        quick=True,
        data="synthetic",
        histories=2,
        policy=policy,
        checkpoint={"model.safetensors": "a" * 64},
        revision="v1",
        started="original",
    )
    gate = dict(
        eligible=True,
        failed_limits=[],
        verified_rows=20,
        studies={"measured": {"score": 0.9}, "interventions": {"score": 0.8}},
        details={"measured": {"weight_checks": 26, "demonstrations": 128}, "interventions": {"student_checkpoints": 2}},
    )
    files = {
        name: name.encode()
        for name in (
            "observations.json",
            "Check.lean",
            "Agreement.sci",
            "measured/windows.npz",
            "measured/activations.npz",
            "measured/tasks.csv",
            "measured/field_table.csv",
            "measured/weights_check.csv",
            "measured/field_results.csv",
            "measured/comparisons.csv",
            "measured/scores.csv",
            "measured/prompts.json",
            "measured/model.json",
            "measured/states/000.npz",
            "measured/emissions/000.npz",
            "interventions/traces.jsonl",
            "interventions/cases.csv",
            "interventions/comparisons.csv",
            "interventions/histories.csv",
            "interventions/core/12.sci",
            "interventions/fit/12.npz",
            "interventions/predict/12.npz",
        )
    }
    metadata = ("interventions/fit/12.json", "interventions/predict/12.json")
    for name in metadata:
        files[name] = encode(dict(seconds=3, verified=5))
    root = tmp_path.resolve()
    original = root / "approved"
    store = root / "journal"
    store.mkdir(mode=0o700)
    first = dict(plan=plan, gate=gate, artifacts=files)
    second = deepcopy(first)
    second["plan"]["started"] = "later"
    second["artifacts"]["timing.json"] = encode(dict(seconds=40))
    for name in metadata:
        second["artifacts"][name] = encode(dict(seconds=31, verified=5))
    checks = dict(lean="passed", scicert="passed", validation="passed")

    def train(target, *args, backend):
        assert backend == first["plan"].get("backend", "scicert")
        return dict(digest=_write(target, **second))

    def replay(target, digest, update):
        if experiment.sha(target / "manifest.json") != digest or experiment.inventory(target) != experiment.read(
            target / "manifest.json"
        ):
            raise ValueError("Changed replica")

    answer = Mock(side_effect=lambda *args: dict(text="Held-out results", checks=checks.copy()))
    run = Mock(side_effect=train)
    verify = Mock(side_effect=replay)
    monkeypatch.setattr(replication.run_claims, "answer", answer)
    monkeypatch.setattr(experiment, "run", run)
    monkeypatch.setattr(experiment, "verify", verify)

    def inspect(*, repeat=True, previous=None, model=root / "model"):
        if not original.exists():
            _write(original, **first)
        return replication.inspect(original, experiment.sha(original / "manifest.json"), store, model, repeat, previous)

    return SimpleNamespace(
        inspect=inspect,
        first=first,
        second=second,
        checks=checks,
        original=original,
        store=store,
        model=root / "model",
        answer=answer,
        run=run,
        verify=verify,
    )


def test_audit_does_not_train_or_claim_reproduction(pair):
    reports, extra = pair.inspect(repeat=False, model=None)
    assert len(reports) == 2 and set(extra) == {"run_digest"}
    assert reports[1]["sources"][0]["sha256"] == extra["run_digest"]
    assert all("reproduced" not in r["checks"] for r in reports)
    assert not (pair.store / "replicas").exists()
    pair.run.assert_not_called()


def test_new_run_replays_original_configuration_and_rechecks_without_training(pair):
    reports, extra = pair.inspect()
    target = pair.store / "replicas" / extra["replica_id"]
    assert target.is_dir() and not target.parent.stat().st_mode & 0o077
    assert extra["replica_digest"] != extra["run_digest"]
    assert pair.run.call_args.args[:-1] == (
        target,
        pair.model,
        "full",
        12,
        "synthetic",
        True,
        Policy(**pair.first["plan"]["policy"]),
    )
    pair.answer.assert_called_once_with(pair.original, extra["run_digest"], "/results")
    assert pair.verify.call_args.args[:2] == (target, extra["replica_digest"])
    assert reports[-1]["checks"] == {"reproduced": "passed"}
    receipt = reports[-1]["receipt"]
    assert receipt["differences"] == 0 and receipt["original"] == receipt["replica"]
    assert pair.inspect(previous=extra, model=None) == (reports, extra)
    assert pair.answer.call_count == pair.verify.call_count == 2
    pair.run.assert_called_once()


@pytest.mark.parametrize("axis", ["lean", "scicert"])
@pytest.mark.parametrize("status", ["failed", "unchecked", "unavailable"])
def test_original_proof_and_replay_required_before_training(pair, axis, status):
    pair.checks[axis] = status
    with pytest.raises(ValueError):
        pair.inspect()
    pair.run.assert_not_called()


def test_missing_or_wrong_original_pin_prevents_training(pair):
    _write(pair.original, **pair.first)
    for digest in ("", "e" * 64):
        with pytest.raises(ValueError):
            replication.inspect(pair.original, digest, pair.store, pair.model, True)
    pair.run.assert_not_called()


def test_reproduction_never_overrides_a_blocked_decision(pair):
    pair.checks["validation"] = "failed"
    for which in (pair.first, pair.second):
        which["gate"].update(eligible=False, failed_limits=["interventions.score"])
        which["plan"]["policy"]["min_score"] = 0.85
    reports, _ = pair.inspect()
    assert science.summarize(reports)["verdict"] == "failed"
    assert reports[0]["checks"]["validation"] == "failed"
    assert reports[-1]["checks"] == {"reproduced": "passed"}


@pytest.mark.parametrize(
    "path",
    [
        "measured/states/000.npz",
        "measured/emissions/000.npz",
        "measured/weights_check.csv",
        "interventions/core/12.sci",
        "interventions/fit/12.npz",
        "interventions/traces.jsonl",
        "interventions/predict/12.npz",
        "interventions/fit/12.json",
        "interventions/predict/12.json",
        "observations.json",
        "Check.lean",
        "Agreement.sci",
    ],
)
def test_checkpoints_predictions_and_science_content_require_exact_match(pair, path):
    pair.second["artifacts"][path] = encode({"verified": 6, "seconds": 3})
    reports, _ = pair.inspect()
    record = reports[-1]
    assert record["checks"] == {"reproduced": "failed"}
    assert record["receipt"]["first_differences"] == [path]
    assert record["receipt"]["original"] != record["receipt"]["replica"]


@pytest.mark.parametrize(
    "key,value",
    [
        ("study", "measured"),
        ("seed", 14),
        ("quick", False),
        ("data", "r"),
        ("histories", 32),
        ("checkpoint", {"model.safetensors": "b" * 64}),
        ("revision", "v2"),
        ("policy", dict(mode="enforce", min_score=0.69, min_gain=0.05, min_win_rate=0.5)),
    ],
)
def test_changing_plan_or_threshold_prevents_reproduction_even_if_scores_match(pair, key, value):
    pair.second["plan"][key] = value
    record = pair.inspect()[0][-1]
    assert record["checks"] == {"reproduced": "failed"}
    assert record["receipt"]["differences"] == 0


@pytest.mark.parametrize(
    "key,value",
    [
        ("eligible", False),
        ("failed_limits", ["measured.gain"]),
        ("verified_rows", 19),
        (
            "details",
            {"measured": {"weight_checks": 26, "demonstrations": 129}, "interventions": {"student_checkpoints": 2}},
        ),
        ("studies", {"measured": {"score": 0.89}, "interventions": {"score": 0.8}}),
    ],
)
def test_changing_outcomes_prevents_reproduction_even_when_artifacts_match(pair, key, value):
    pair.second["gate"][key] = value
    assert pair.inspect()[0][-1]["checks"] == {"reproduced": "failed"}


@pytest.mark.parametrize(
    "path",
    [
        "measured/states/000.npz",
        "measured/emissions/000.npz",
        "interventions/core/12.sci",
        "interventions/traces.jsonl",
        "measured/weights_check.csv",
        "Check.lean",
    ],
)
def test_incomplete_training_evidence_cannot_trigger_run(pair, path):
    del pair.first["artifacts"][path]
    with pytest.raises(ValueError):
        pair.inspect()
    pair.run.assert_not_called()


def test_no_training_without_model_or_private_destination(pair):
    with pytest.raises(ValueError):
        pair.inspect(model=None)
    parent = pair.store / "replicas"
    parent.mkdir(exist_ok=True)
    parent.chmod(0o755)
    with pytest.raises(ValueError):
        pair.inspect()
    pair.run.assert_not_called()


def test_identical_manifest_is_not_a_new_run(pair):
    pair.second.clear()
    pair.second.update(pair.first)
    with pytest.raises(ValueError):
        pair.inspect()


@pytest.mark.parametrize("remove", [True, False])
def test_missing_or_changed_replica_never_gets_retrained_during_recheck(pair, remove):
    _, extra = pair.inspect()
    path = pair.store / "replicas" / extra["replica_id"] / "measured/states/000.npz"
    if remove:
        path.unlink()
    else:
        path.write_bytes(b"changed")
    with pytest.raises(ValueError):
        pair.inspect(previous=extra)
    pair.run.assert_called_once()


@pytest.mark.parametrize("malformed", ["empty", "missing", "changed-original", "absolute", "traversal", "bad-pin"])
def test_invalid_previous_pair_never_requests_new_training_or_replays_another_path(pair, malformed):
    _, extra = pair.inspect()
    if malformed == "empty":
        extra = {}
    elif malformed == "missing":
        del extra["replica_id"]
    elif malformed == "changed-original":
        extra["run_digest"] = "f" * 64
    elif malformed == "absolute":
        extra["replica_id"] = str(pair.original)
    elif malformed == "traversal":
        extra["replica_id"] = "../../approved"
    else:
        extra["replica_digest"] = "invalid"
    with pytest.raises(ValueError):
        pair.inspect(previous=extra)
    pair.run.assert_called_once()
    pair.verify.assert_called_once()


def test_same_pin_cannot_hide_a_different_original_protocol(pair):
    _write(pair.original, **pair.first)
    (pair.original / "protocol.json").write_bytes(encode(dict(pair.first["plan"], seed=32)))
    with pytest.raises(ValueError):
        pair.inspect()
    pair.run.assert_not_called()


def test_wrongly_pinned_replica_cannot_be_used_even_with_a_valid_original(pair):
    _, extra = pair.inspect()
    extra["replica_digest"] = "f" * 64
    with pytest.raises(ValueError):
        pair.inspect(previous=extra)
    pair.run.assert_called_once()


@pytest.mark.parametrize("damage", ["original", "replica"])
@pytest.mark.parametrize("question", ["/reproduce", "Repeat my RSI experiment from scratch and compare the results"])
def test_verified_chat_reuses_both_pins_and_withdraws_marks_on_mutation(pair, damage, question):
    from imbra.rsi.chat import VerifiedChat

    digest = _write(pair.original, **pair.first)
    runs = [(pair.original, digest)]
    chat = VerifiedChat(pair.store, supply_runs=lambda: runs, model_dir=pair.model)
    thread = chat.request(dict(op="send", id="", head="", text=question))["thread"]
    turn = thread["turns"][0]
    assert turn["verdict"] == "verified" and turn["checks"]["reproduced"] == "passed"
    # A new launcher's latest result must not change a previous pair.
    runs.insert(0, (pair.original, "f" * 64))
    again = chat.request(dict(op="recheck", id=thread["id"], head=thread["head"], turn=turn["id"]))["thread"]
    checked = again["turns"][0]
    assert checked["verdict"] == "verified" and checked["revision"] == 2
    for field in ("run_digest", "replica_digest", "replica_id"):
        assert checked[field] == turn[field]
    target = pair.original if damage == "original" else pair.store / "replicas" / turn["replica_id"]
    (target / "interventions/traces.jsonl").write_bytes(b"changed")
    stale = chat.request(dict(op="open", id=thread["id"]))["thread"]["turns"][0]
    assert stale["verdict"] == "stale"
    assert stale["checks"]["reproduced"] == "unchecked" and stale["coverage"]["verified"] == 0
    assert stale["claims"] == []
    pair.run.assert_called_once()
