"""Rebuild bounded intervention formulas and independently check their execution."""

import json
import sys
from fractions import Fraction as Fr
from hashlib import sha256
from pathlib import Path

import numpy as np

from .labs import labs, values

names = ["p", "q", "n", "k"]


FORMAT = "imbra.intervention.exact/1"
FIELDS = tuple([(False, field, 192) for field in range(4)] + [(True, field, 1024) for field in (3, 4, 5)])
SETTINGS = sum(size * 12 for _, _, size in FIELDS)
OPS = ("add", "subtract", "multiply", "divide-by-max-one-absolute", "minimum", "maximum", "absolute-gap")


def encode(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode("ascii")


def valid_body(body, width):
    if (
        not isinstance(body, (tuple, list))
        or len(body) != 3
        or any(type(v) is not int for v in body)
        or not (0 <= body[0] < width and 10 <= body[1] <= 16 and 0 <= body[2] < width)
    ):
        raise ValueError("Invalid formula in the generated model output.")


def typed(bodies):
    """Only four inputs and the four ledger slots may be read, never a later proposal."""
    if not isinstance(bodies, (list, tuple)) or not 4 <= len(bodies) <= 110:
        raise ValueError("Invalid formula count.")
    for j, body in enumerate(bodies):
        valid_body(body, min(8, 4 + j))
    return dict(
        format=FORMAT,
        inputs=[dict(name=n, type="integer") for n in names],
        output="rational",
        operations=dict(enumerate(OPS, 10)),
        bodies=bodies,
    )


def lab_inputs(history, independent=None):
    """Bind lab order, including repeated settings. Evaluate each distinct integer tuple once."""
    groups = []
    panels = []
    for held, field, size in FIELDS:
        raw = labs(history, field, size, held)["raw"] if independent is None else independent(history, field, held)[0]
        values = np.stack(raw, axis=-1)
        if (
            values.shape != (size, 12, 4)
            or not np.isfinite(values).all()
            or not np.equal(values, np.rint(values)).all()
            or np.max(np.abs(values)) > 32767
        ):
            raise ValueError("Expected four bounded integer readings for each lab setting.")
        panel = values.astype("<i2")
        groups.append(
            dict(
                split="held" if held else "development",
                field=field,
                labs=size,
                settings=12,
                sha256=sha256(panel.tobytes()).hexdigest(),
            )
        )
        panels.append(panel.reshape(-1, 4))
    unique = np.unique(np.concatenate(panels), axis=0).astype(np.int64)
    tests = [[-3, 0, 4, 2], [3, 3, 1, 2], [0, -2, 1, 4]] + [p[0].tolist() for p in panels[-3:]]
    return unique, groups, tests


def rational(x, op, y):
    """Evaluate a vector of exact fractions with positive denominators, switching to unbounded integers before overflow."""
    a, b = x
    c, d = y
    left_bound = max(int(np.abs(a).max()), int(b.max()))
    right_bound = max(int(np.abs(c).max()), int(d.max()))
    # The largest intermediate is a sum of two cross products. Never rely on wrapped integer arithmetic.
    if 2 * left_bound * right_bound >= 2**63:
        a, b, c, d = (z.astype(object) for z in (a, b, c, d))
    if op == 12:
        num, den = a * c, b * d
    elif op == 13:
        num, den = a * d, b * np.maximum(d, np.abs(c))
    else:
        left, right = a * d, b * c
        if op == 10:
            num = left + right
        elif op == 11:
            num = left - right
        elif op == 14:
            num = np.minimum(left, right)
        elif op == 15:
            num = np.maximum(left, right)
        elif op == 16:
            num = np.abs(left - right)
        else:
            raise ValueError("Unknown formula operator.")
        den = b * d
    divisor = np.gcd(num, den)
    return num // divisor, den // divisor


def exact_receipt(history, program_id, bodies, panels):
    program = typed(bodies)
    unique, groups, tests = panels
    # Sorted distinct rows followed by the fixed scalar probes. Each digest covers
    # the corresponding ordered vector of reduced numerator/denominator pairs.
    ticks = np.vstack((unique, np.asarray(tests, dtype=np.int64)))
    exact = [(v, np.ones_like(v)) for v in ticks.T]
    simulated = list(ticks.T.astype(float))
    probes = [scalar(row, bodies) for row in tests]
    results = []
    error = 0.0
    for index, body in enumerate(bodies):
        i, op, k = body
        num, den = rational(exact[i], op, exact[k])
        for row, n, d in zip(probes, num[-len(tests) :], den[-len(tests) :], strict=True):
            expected = row[index]
            if expected.numerator != n or expected.denominator != d:
                raise ValueError("Rational vector and scalar replay disagree.")
        actual = values(simulated, body)
        target = np.asarray(num / den, dtype=np.float64)
        if not np.isfinite(actual).all() or not np.allclose(actual, target, rtol=1e-12, atol=1e-12):
            raise ValueError("Simulator and exact arithmetic disagree.")
        error = max(error, float(np.max(np.abs(actual - target))))
        pairs = np.column_stack((num, den))
        data = encode(pairs.tolist()) if pairs.dtype == object else pairs.astype("<i8", copy=False).tobytes()
        results.append(sha256(data).hexdigest())
        if index < 4:
            exact.append((num, den))
            simulated.append(actual)
    return dict(
        backend="public",
        program=program,
        history=history,
        program_id=program_id,
        panels=groups,
        test_inputs=SETTINGS,
        unique_inputs=len(unique),
        input_sha256=sha256(unique.astype("<i8").tobytes()).hexdigest(),
        tests=tests,
        results=[[[v.numerator, v.denominator] for v in row] for row in probes],
        result_sha256=results,
        max_err=error,
    )


def source(bodies):
    if not 4 <= len(bodies) <= 110:
        raise ValueError("Invalid formula count.")
    lines = ['language "1.0";', 'module laboratory.setting version "1";']
    lines += [f"input {x}: Integer;" for x in names]
    ids = ["fscore", "gscore", "hscore", "jscore"] + [f"proposal{i}" for i in range(len(bodies) - 4)]
    refs = ["u", "v", "s", "r"]
    for j, (i, op, k) in enumerate(bodies):
        if not all(type(v) is int for v in (i, op, k)) or not (
            0 <= i < min(8, len(refs)) and 0 <= k < min(8, len(refs)) and 10 <= op <= 16
        ):
            raise ValueError("Invalid formula in the generated model output.")
        x, y = refs[i], refs[k]
        expr = [
            f"{x} + {y}",
            f"{x} - {y}",
            f"{x} * {y}",
            f"{x} / max([1 / 1, abs({y})])",
            f"min([{x}, {y}])",
            f"max([{x}, {y}])",
            f"abs({x} - {y})",
        ][op - 10]
        lines.extend([f"fn {ids[j]}(u: Real, v: Real, s: Real, r: Real) -> Real {{", f"    return {expr};", "}"])
        refs.append(f"{ids[j]}(u, v, s, r)")
    calls = ", ".join(f"{z}(p / 1, q / 1, n / 1, k / 1)" for z in ids)
    lines += ["fn calculate() -> Array<Real> {", f"    return [{calls}];", "}", "let result = calculate();", ""]
    return "\n".join(lines).encode("ascii")


def scalar(ticks, bodies):
    xs = list(map(Fr, ticks))
    for i, op, k in bodies:
        x, y = xs[i], xs[k]
        xs.append([x + y, x - y, x * y, x / max(1, abs(y)), min(x, y), max(x, y), abs(x - y)][op - 10])
    return tuple(xs[4:])


def certified(bodies, tests):
    """Compile and execute all test inputs, then replay the first receipt from source."""
    from scicert.language.v1 import compiler as cc

    src = source(bodies)
    artifact = cc.compile_source(src)
    out = dict(
        source_sha256=artifact["source_sha256"],
        identity=artifact["identity"],
        tests=tests,
        bodies=bodies,
        max_err=0,
        results=[],
    )
    inputs = [dict(zip(names, t, strict=True)) for t in tests]
    receipts = cc.run_compiled_many(src, artifact, inputs)
    for n, (x, receipt) in enumerate(zip(tests, receipts, strict=True)):
        exact = scalar(x, bodies)
        if receipt["outcome"] != "SUCCESS" or receipt["value"] != cc.encode_value(exact):
            raise ValueError("SciCert execution differs from exact arithmetic.")
        xs = list(map(float, x))
        for b in bodies:
            xs.append(values(xs, b))
        y = np.array(list(map(float, exact)))
        if not np.allclose(xs[4:], y, rtol=1e-12, atol=1e-12):
            raise ValueError("Simulator and exact arithmetic disagree.")
        out["max_err"] = max(out["max_err"], float(np.max(np.abs(np.array(xs[4:]) - y))))
        out["results"].append([str(v) for v in exact])
        if n == 0:
            if receipt != cc.replay_source(src, receipt, inputs=inputs[n]):
                raise ValueError("SciCert source replay failed.")
            out["receipt"] = receipt
    return out


def programs(root, h):
    rec = json.loads((root / f"predict/{h}.json").read_text())["predictions"]
    for arm in "ABCDZ":
        for goal in [0, 1]:
            rows = [r for r in rec if r["arm"] == arm and r["goal"] == goal]
            if len(rows) != 9 or len(rows[-1]["ledger"]) != 4:
                raise ValueError("Incomplete history.")
            ledger = rows[-1]["ledger"]
            bodies = list(ledger)
            for r in rows:
                if r["ledger"] != ledger[: r["g"]]:
                    raise ValueError("Inconsistent function definitions.")
                for role, b in r["bodies"].items():
                    width = 4 if role.startswith("empty_") else 4 + len(r["ledger"]) - (role == "latest")
                    valid_body(b, width)
                    if b not in bodies:
                        bodies.append(b)
            yield root / f"core/{h}{arm}{goal}", bodies


def validate(root, h, backend="public"):
    if backend == "public":
        panels = lab_inputs(h)
        for path, bodies in programs(root, h):
            receipt = exact_receipt(h, path.name, bodies, panels)
            path.with_suffix(".json").write_bytes(encode(receipt))
        return
    if backend != "scicert":
        raise ValueError("Unknown formula replay backend.")
    tests = lab_inputs(h)[2]
    for path, bodies in programs(root, h):
        checked = certified(bodies, tests)
        path.with_suffix(".sci").write_bytes(source(bodies))
        path.with_suffix(".json").write_text(json.dumps(checked, separators=(",", ":"), allow_nan=False))


def recheck(root, h, backend="public"):
    """Reconstruct all program inputs, outputs and identities from frozen predictions."""
    if backend == "public":
        from .audit import panel

        panels = lab_inputs(h, panel)
        for path, bodies in programs(root, h):
            rebuilt = exact_receipt(h, path.name, bodies, panels)
            if path.with_suffix(".json").read_bytes() != encode(rebuilt):
                raise ValueError("Altered exact formula or lab execution receipt.")
        return
    if backend != "scicert":
        raise ValueError("Unknown formula replay backend.")
    tests = lab_inputs(h)[2]
    for path, bodies in programs(root, h):
        src = source(bodies)
        saved = json.loads(path.with_suffix(".json").read_text())
        if src != path.with_suffix(".sci").read_bytes() or encode(saved) != encode(certified(bodies, tests)):
            raise ValueError("Invalid SciCert program or execution receipt.")


if __name__ == "__main__":
    for history in map(int, sys.argv[2:]):
        validate(Path.cwd(), history, sys.argv[1])
