"""Run offline studies, freeze evidence and recheck it before any student export."""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import stat
import time
from dataclasses import asdict
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path

from imbra import __version__

from . import geolean, interventions, measured
from .vv import Policy, certify, encode

SNAPSHOT = "93efa2f097d58c2a74874c7e644dbc9b0cee75a2"
FILES = {
    "config.json": "1d556eab73b69c7f11f64c557a2f9c6f440bd4c6b89bb2584a6b498c92603843",
    "generation_config.json": "2056c988e990b0d13670f63f2f3b87b3b6d07edaf7a3416998ba27dab2d8a059",
    "merges.txt": "0b54e8aa4e53d5383e2e4bc635a56b43f9647f7b13832d5d9ecd8f82dac4f510",
    "model.safetensors": "80521b40281d6ce74e35c9282c22539e75aa0ac8578892b2a59955ef78d55da1",
    "special_tokens_map.json": "e786b595b9a23148bf1630df78d9037a048ea671e48bfd3549a1e3c233742bb3",
    "tokenizer.json": "9ca9acddb6525a194ec8ac7a87f24fbba7232a9a15ffa1af0c1224fcd888e47c",
    "tokenizer_config.json": "4bb9af56a342753d39374f4016a16574cab299fe088e896f425ce3c433f61424",
    "vocab.json": "82b84012e3add4d01d12ba14442026e49b8cbbaead1f79ecf3d919784f82dc79",
}
STUDIES = ("measured", "interventions")


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def write(path, data):
    with path.open("xb") as f:
        f.write(data)


def read(path):
    return json.loads(path.read_bytes())


def inventory(root):
    hashes = {}
    for p in sorted(root.rglob("*")):
        info = p.lstat()
        if stat.S_ISDIR(info.st_mode):
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Only single regular files are accepted as evidence")
        if p != root / "manifest.json":
            hashes[p.relative_to(root).as_posix()] = sha(p)
    return hashes


def validate_options(study, seed, data, quick):
    if study not in (*STUDIES, "full") or data not in ("r", "synthetic"):
        raise ValueError("Unknown study or collection")
    if type(seed) is not int or not 0 <= seed < 2**31 or type(quick) is not bool:
        raise ValueError("Use an integer seed from 0 to 2147483647")
    if study == "interventions" and data == "r":
        raise ValueError("The intervention study uses simulated labs. R inputs apply to measured fields.")


def backend_for(plan):
    # Plans from releases before v2 required SciCert. Never replay those with another checker.
    backend = plan.get("backend", "scicert")
    if backend not in ("scicert", "public"):
        raise ValueError("Unknown RSI checker")
    if backend == "scicert":
        from .checkers import scicert_available
        if not scicert_available():
            raise ValueError("This protocol requires a separately installed SciCert checker. Replay with the original environment.")
    return backend


def preflight(model, backend="public"):
    for name, digest in FILES.items():
        if not (model / name).is_file() or sha(model / name) != digest:
            raise ValueError(f"Expected {name} from SmolLM2-135M revision {SNAPSHOT}")
    deps = {n: version(n) for n in ("numpy", "scipy", "torch", "transformers", "safetensors")}
    if backend == "scicert":
        deps["scicert"] = version("scicert")
    geolean._compiler()
    return deps


def ids(name, plan):
    if name == "measured":
        return [f"measured-{f}-{a}" for f in range(8) for a in ("D8S", "Z0S")]
    seed = plan["seed"]
    return [f"intervention-{h}-{a}" for h in range(seed, seed + plan["histories"]) for a in ("C4", "Z4")]


def assess(root, plan, update):
    if (
        plan["version"] not in ("0.1.0a2", "0.1.0a3", "0.1.0a4", "0.1.0a5", "0.1.0a6", "0.1.0a7", __version__)
        or plan["checkpoint"] != FILES
        or plan["revision"] != SNAPSHOT
    ):
        raise ValueError("Incompatible harness or checkpoint")
    validate_options(plan["study"], plan["seed"], plan["data"], plan["quick"])
    if plan["histories"] != (2 if plan["quick"] else 32):
        raise ValueError("Invalid study size")
    policy = Policy(**plan["policy"])
    backend = backend_for(plan)
    groups = {}
    details = {}
    studies = STUDIES if plan["study"] == "full" else (plan["study"],)
    for name in studies:
        update("Rechecking frozen predictions and held-out scores for " + name)
        base = root / name
        summary = read(base / "summary.json")
        if name == "measured":
            if (
                summary["seed"] != plan["seed"]
                or summary["data"] != plan["data"]
                or summary["streams"] != (2 if plan["quick"] else 16)
                or summary["weight_audits"] != 26
            ):
                raise ValueError("Wrong field run or missing weight checks")
            rows = measured.evidence(base)
            details[name] = dict(
                readings=summary["readings"],
                windows=summary["windows"],
                demonstrations=summary["training_examples"],
                weight_checks=summary["weight_audits"],
                extreme_targets=summary["extreme_targets"],
                streams=summary["streams"],
            )
        else:
            h = plan["histories"]
            if (
                summary["histories"] != list(range(plan["seed"], plan["seed"] + h))
                or summary["audits"]["public_replays"] != 10 * h
                or summary["counts"]["held_labs"] != h * 3072
            ):
                raise ValueError("Wrong history coverage or missing program receipts")
            rows = interventions.evidence(base, backend=backend)
            details[name] = dict(**summary["counts"], **summary["audits"])
        groups[name] = rows, ids(name, plan)
    method = "exact integers" if backend == "public" else "SciCert"
    update(f"Checking numerical agreement with {method} and GeoLean")
    gate, files = certify(groups, policy, backend=backend)
    gate["details"] = details
    gate["policy"] = plan["policy"]
    gate["protocol_sha256"] = sha(root / "protocol.json")
    files["vv.json"] = encode(gate)
    files["report.json"] = encode(report(plan, gate))
    return gate, files


def report(plan, gate):
    cards = []
    for key, stats in gate["studies"].items():
        field = key == "measured"
        title = "Held-field transfer" if field else "Intervention design"
        facts = {
            "Checkpoint": "SmolLM2-135M",
            "Seed": plan["seed"],
            "Collection": plan["data"] if field else "Simulated labs",
            "Comparison": "G8 versus founder student" if field else "Graded versus fixed-author student",
            "Policy": gate["mode"],
            "Student export": "eligible" if gate["eligible"] else "blocked",
            "Formal check": "GeoLean.Finite · " + gate["geolean"]["lean_version"],
        }
        warnings = [
            "Limited to these tasks and constrained programs. Agreement checks do not prove scientific validity."
        ]
        if not gate["eligible"]:
            warnings.append("Student export blocked. " + (", ".join(gate["failed_limits"]) or "Audit only."))
        if field and gate["details"][key]["extreme_targets"]:
            warnings.append("Extreme scale detected. The primary utility is bounded.")
        values = [("Student", stats["score"]), ("Control", stats["control"]), ("Paired gain", stats["gain"])]
        metrics = [
            dict(group="Held out", name=n, value=v, unit="utility" if field else "probability") for n, v in values
        ]
        metrics.extend(
            dict(group="V&V", name=n, value=v, unit=u)
            for n, v, u in [
                ("Units won", stats["wins"], "fields" if field else "histories"),
                ("Win rate", stats["win_rate"], "fraction"),
                ("Largest disagreement", stats["max_error"], "absolute"),
                ("Exact integer checks", gate["exact_replays"], "run total")
                if gate.get("backend") == "public" else ("SciCert replays", gate["scicert_replays"], "run total"),
                ("GeoLean checks", gate["verified_rows"], "run total"),
            ]
        )
        cards.append(
            dict(
                id=key,
                title=title,
                kind="training",
                status="recorded",
                steps=[],
                warnings=warnings,
                facts=[dict(label=k, value=str(v)) for k, v in facts.items()],
                metrics=metrics,
            )
        )
    return dict(schema="imbra.rsi.report/v1", cards=cards)


def receipt(root, gate):
    return dict(
        digest=sha(root / "manifest.json"),
        eligible=gate["eligible"],
        mode=gate["mode"],
        failures=gate["failed_limits"],
        studies=gate["studies"],
        verified_rows=gate["verified_rows"],
    )


def run(root, model, study, seed, data, quick, policy, update, *, backend=None):
    validate_options(study, seed, data, quick)
    model = model.expanduser().resolve(strict=True)
    if backend is None:
        backend = os.environ.get("IMBRA_RSI_CHECKER", "public")
    backend = backend_for({"backend": backend})
    deps = preflight(model, backend)
    root = root.expanduser().resolve()
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    plan = dict(
        version=__version__,
        backend=backend,
        study=study,
        seed=seed,
        quick=quick,
        data=data,
        histories=2 if quick else 32,
        policy=asdict(policy),
        checkpoint=FILES,
        revision=SNAPSHOT,
        dependencies=deps,
        started=datetime.now(timezone.utc).isoformat(),
    )
    write(root / "protocol.json", encode(plan))
    started = time.monotonic()
    stage = "collection"
    try:
        if study in ("measured", "full"):
            stage = "measured"
            measured.run(root / stage, model, seed, data, quick, update)
        if study in ("interventions", "full"):
            stage = "interventions"
            interventions.run(root / stage, model, seed, plan["histories"], update, backend=backend)
        stage = "verification"
        before = inventory(root)
        if (root / "protocol.json").read_bytes() != encode(plan):
            raise ValueError("The precommitted policy changed")
        t = time.monotonic()
        gate, files = assess(root, plan, update)
        if inventory(root) != before:
            raise ValueError("Study artifacts changed during verification")
        for name, body in files.items():
            write(root / name, body)
        write(
            root / "timing.json",
            encode(dict(verification_seconds=time.monotonic() - t, elapsed_seconds=time.monotonic() - started)),
        )
        write(root / "manifest.json", encode(inventory(root)))
        return receipt(root, gate)
    except BaseException as err:
        write(
            root / "failure.json",
            encode(dict(eligible=False, stage=stage, error=str(err)[:600], elapsed_seconds=time.monotonic() - started)),
        )
        raise


def verify(root, digest, update):
    """Rebuild the scientific evidence and the decision using an external trust anchor."""
    root = root.resolve(strict=True)
    manifest = root / "manifest.json"
    if (
        manifest.is_symlink()
        or not manifest.is_file()
        or manifest.stat().st_nlink != 1
        or not secrets.compare_digest(sha(manifest), digest)
    ):
        raise ValueError("Manifest does not match the supplied run digest")
    hashes = inventory(root)
    if encode(hashes) != (root / "manifest.json").read_bytes():
        raise ValueError("Run contents do not match the manifest")
    plan = read(root / "protocol.json")
    gate, files = assess(root, plan, update)
    for name, content in files.items():
        if content != (root / name).read_bytes():
            raise ValueError("V&V disagrees with the recorded " + name)
    if inventory(root) != hashes or sha(manifest) != digest:
        raise ValueError("Run changed during verification")
    return receipt(root, gate)


def export(root, digest, dest, update):
    """Export only primary students. Retain no held-out scores or examples in a training bundle."""
    import numpy as np

    root = root.resolve(strict=True)
    dest = dest.expanduser().resolve()
    if dest.is_relative_to(root) or dest.exists():
        raise ValueError("Choose an unused export directory outside the run")
    result = verify(root, digest, update)
    if not result["eligible"]:
        raise ValueError("Student export blocked by V&V")
    from tempfile import TemporaryDirectory

    dest.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest.parent) as scratch:
        target = Path(scratch) / "students"
        target.mkdir(mode=0o700)
        if "measured" in result["studies"]:
            # Shared basis for reconstructing each final down-projection and extra vocabulary.
            with np.load(root / "measured/activations.npz", allow_pickle=False) as f:
                np.savez(target / "basis.npz", **{k: f[k] for k in ("hscale", "basis", "P", "E")})
            for path in sorted((root / "measured/states").glob("*.npz")):
                with np.load(path, allow_pickle=False) as f:
                    np.savez_compressed(
                        target / ("D8S-" + path.name), **{k: f["D8S_" + k] for k in ("theta", "lex", "words")}
                    )
        if "interventions" in result["studies"]:
            for h in read(root / "interventions/protocol.json")["histories"]:
                base = root / "interventions/fit"
                records = read(base / f"{h}.json")["records"]
                winners = [[g["winner"] for g in r["goals"]] for r in records if r["arm"] == "C"]
                with np.load(base / f"{h}.npz", allow_pickle=False) as f:
                    np.savez_compressed(target / f"C4-{h}.npz", adapter=f["C4student"], ledger=np.asarray(winners))
        if hashlib.sha256(encode(inventory(root))).hexdigest() != digest:
            raise ValueError("Run changed during export")
        write(target / "students.json", encode(dict(run=digest, model=SNAPSHOT, files=inventory(target))))
        target.rename(dest)
    return result
