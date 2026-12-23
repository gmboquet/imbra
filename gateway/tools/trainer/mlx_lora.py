#!/usr/bin/env python3
"""Train an MLX LoRA adapter or evaluate a local model on a held-out split.

Use --recipe, --corpus and --out for both modes. With --baseline or --score-adapter,
the program performs evaluation only. Progress goes to stderr and results to stdout.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import re
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path


def log(message: str) -> None:
    """Keep progress separate from the result."""
    print(message, file=sys.stderr, flush=True)


def read_corpus(path: Path) -> list[dict]:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as error:
            raise SystemExit("The training corpus contains malformed JSON.") from error
    return rows


MAX_TEST_ROWS = 300


MAX_VALID_ROWS = 100


TEST_SHARE = 0.2
VALID_SHARE = 0.1
SPLIT_SALT = "imbra-gateway-split-1"


def rank_of(row: dict) -> float:
    """Where a row falls in [0, 1), from its content alone."""
    digest = hashlib.sha256(f"{SPLIT_SALT}\x00{digest_of(row)}".encode()).hexdigest()
    return int(digest[:13], 16) / float(16**13)


def split(rows: list[dict], seed: int) -> tuple[list[dict], list[dict], list[dict]]:
    """Partition examples by content and keep pinned test examples out of the fit."""
    # Deduplicate before applying caps. A pinned copy excludes the entire
    # example from fitting even when an unpinned copy appears later.
    unique = {}
    for row in rows:
        digest = digest_of(row)
        if digest not in unique or row.get("hold_out"):
            unique[digest] = row
    rows = list(unique.values())
    pinned = [row for row in rows if row.get("hold_out")]
    ranked = sorted((row for row in rows if not row.get("hold_out")), key=rank_of)
    n = len(ranked)
    pinned_in = pinned[:MAX_TEST_ROWS]
    eligible = [row for row in ranked if rank_of(row) < TEST_SHARE]
    tested = eligible[: MAX_TEST_ROWS - len(pinned_in)]
    if not tested and n > 1 and not pinned_in:
        tested = ranked[:1]
    kept = {id(row) for row in tested}
    rest = [row for row in ranked if id(row) not in kept]
    valid = [
        row for row in rest if TEST_SHARE <= rank_of(row) < TEST_SHARE + VALID_SHARE
    ][:MAX_VALID_ROWS]
    if len(rest) - len(valid) <= 4:
        valid = []
    in_valid = {id(row) for row in valid}
    train = [row for row in rest if id(row) not in in_valid]
    random.Random(seed).shuffle(train)
    test = pinned_in + tested
    if pinned:
        dropped = len(pinned) - len(pinned_in)
        log(
            f"pinned {len(pinned_in)} held-out rows into the test split"
            + (
                f"; {dropped} more dropped, the test set is capped at {MAX_TEST_ROWS}"
                if dropped
                else ""
            )
        )
    return train, valid, test


def digest_of(row: dict) -> str:
    """Match the gateway digest for a UTF-8 input, a NUL separator and a UTF-8 output."""
    payload = f"{row.get('input', '')}\x00{row.get('output', '')}".encode()
    return f"sha256:{hashlib.sha256(payload).hexdigest()}"


def as_chat(row: dict) -> dict:
    """One example in MLX's chat format, rendered by the tokenizer for whichever base is loaded."""
    return {
        "messages": [
            {"role": "user", "content": row["input"]},
            {"role": "assistant", "content": row["output"]},
        ]
    }


def write_split(directory: Path, name: str, rows: list[dict]) -> None:
    with (directory / f"{name}.jsonl").open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(as_chat(row)) + "\n")


def parse_call(text: str) -> dict | None:
    """Parse a structured tool call from a reply."""
    candidate = text.strip()
    if "```" in candidate:
        chunks = candidate.split("```")
        for chunk in chunks:
            body = chunk.strip()
            if body.startswith("json"):
                body = body[4:].strip()
            if body.startswith("{"):
                candidate = body
                break
    start = candidate.find("{")
    end = candidate.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = json.loads(candidate[start : end + 1])
    except json.JSONDecodeError:
        return None
    if not isinstance(parsed, dict):
        return None
    name = parsed.get("tool") or parsed.get("name")
    args = parsed.get("arguments")
    if not isinstance(name, str) or not name:
        return None
    if not isinstance(args, dict):
        return None
    return {"tool": name, "arguments": args}


def score_formatter(
    model, tokenizer, rows: list[dict], max_tokens: int, per_row: dict | None = None
) -> tuple[float, str]:
    """Measure the share of well-formed calls selecting the intended tool."""
    from mlx_lm import generate

    well_formed = 0
    correct_tool = 0
    for index, row in enumerate(rows):
        if index and index % 20 == 0:
            log(
                f"  scored {index}/{len(rows)}: {correct_tool} named the right tool so far"
            )
        try:
            reply = generate(
                model,
                tokenizer,
                prompt=tokenizer.apply_chat_template(
                    [{"role": "user", "content": row["input"]}],
                    add_generation_prompt=True,
                    tokenize=False,
                ),
                max_tokens=max_tokens,
                verbose=False,
            )
        except (ValueError, RuntimeError, TypeError, OSError) as error:
            log(f"  generation failed on one example: {error}")
            reply = ""
        call = parse_call(reply)
        right = False
        if call is not None:
            well_formed += 1
            expected = parse_call(row["output"])
            right = bool(expected and call["tool"] == expected["tool"])
            correct_tool += int(right)
        if per_row is not None:
            per_row[digest_of(row)] = 1.0 if right else 0.0

    n = len(rows)
    if n == 0:
        return 0.0, "no held-out examples to score"
    return (
        correct_tool / n,
        f"{well_formed}/{n} well-formed, {correct_tool}/{n} named the right tool",
    )


def score_reader(
    model, tokenizer, rows: list[dict], max_tokens: int, per_row: dict | None = None
) -> tuple[float, str]:
    """Measure character recovery by edit distance."""
    from mlx_lm import generate

    total = 0
    right = 0
    echoed = 0
    for index, row in enumerate(rows):
        if index and index % 5 == 0:
            log(f"  scored {index}/{len(rows)} pages")
        truth = row["output"]
        try:
            reply = generate(
                model,
                tokenizer,
                prompt=tokenizer.apply_chat_template(
                    [{"role": "user", "content": row["input"]}],
                    add_generation_prompt=True,
                    tokenize=False,
                ),
                max_tokens=max_tokens,
                verbose=False,
            )
        except (ValueError, RuntimeError, TypeError, OSError) as error:
            log(f"  generation failed on one page: {error}")
            reply = ""
        total += len(truth)
        got = max(0, len(truth) - _distance(reply.strip(), truth.strip()))
        right += got
        if per_row is not None and truth:
            per_row[digest_of(row)] = got / len(truth)
        if reply.strip() and reply.strip() in row["input"]:
            echoed += 1

    if total == 0:
        return 0.0, "no held-out pages to score"

    copying = f", {echoed}/{len(rows)} echoed the input" if echoed else ""
    return (
        right / total,
        f"{right}/{total} characters right over {len(rows)} pages{copying}",
    )


def _distance(a: str, b: str) -> int:
    """Compute Levenshtein distance with one row of storage."""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        current = [i]
        for j, cb in enumerate(b, start=1):
            current.append(
                min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ca != cb))
            )
        previous = current
    return previous[-1]


_CJK = re.compile(
    "[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f"
    "\u3040-\u30ff"
    "\u1100-\u11ff\uac00-\ud7af]"
)
_UNDERLINE = re.compile(r"=+|-+")
_BULLET = re.compile(r"[-*•] ")
_NUMBERED = re.compile(r"\d+[.)](\s|$)")
_YAML_KEY = re.compile(r"\s*[\w-]+:\s*\S")


_STYLE_CHECKS = ("words", "script", "shape", "format", "not_the_rejected")


def _latin_letters(text: str) -> int:
    return sum(
        1 for c in text if c.isalpha() and (c <= "\u024f" or "\u1e00" <= c <= "\u1eff")
    )


def script_of(text: str) -> str | None:
    """Classify the predominant script for the response language check."""
    cjk = len(_CJK.findall(text))
    latin = _latin_letters(text)
    if cjk > latin:
        return "zh"
    if latin > 0:
        return "en"
    return None


def word_count(text: str) -> int:
    """Count whitespace-delimited words or characters for predominantly CJK text."""
    if script_of(text) == "zh":
        return len(_CJK.findall(text))
    return len(text.split())


def devices(text: str) -> set[str]:
    """Identify structural features in the response."""
    lines = [line.strip() for line in text.splitlines()]
    found: set[str] = set()
    for index, line in enumerate(lines):
        underline = lines[index + 1] if index + 1 < len(lines) else ""
        if line.startswith("#") or (
            line and len(underline) >= 3 and _UNDERLINE.fullmatch(underline)
        ):
            found.add("heading")
            break
    if sum(1 for line in lines if _BULLET.match(line)) >= 2:
        found.add("bullets")
    if sum(1 for line in lines if _NUMBERED.match(line)) >= 2:
        found.add("numbered")
    if sum(1 for line in lines if line.count("|") >= 2) >= 2:
        found.add("table")
    if "```" in text:
        found.add("code")
    return found


def _parses_as_json(text: str) -> bool:
    candidates: list[str] = []
    if "```" in text:
        for inside in text.split("```")[1::2]:
            body = inside.strip()
            if body[:4].lower() == "json":
                body = body[4:].strip()
            candidates.append(body)
    candidates.append(text)
    for candidate in candidates:
        for opener, closer in (("{", "}"), ("[", "]")):
            start = candidate.find(opener)
            end = candidate.rfind(closer)
            if start < 0 or end <= start:
                continue
            try:
                parsed = json.loads(candidate[start : end + 1])
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, (dict, list)):
                return True
    return False


def format_ok(reply: str, wanted: str) -> bool | None:
    """Check the requested response format when supported."""
    wanted = wanted.strip().lower()
    if wanted == "json":
        return _parses_as_json(reply)
    if wanted == "csv":
        counts = Counter(line.count(",") for line in reply.splitlines() if "," in line)
        return bool(counts) and max(counts.values()) >= 2
    if wanted == "table":
        return "table" in devices(reply)
    if wanted == "bullet list":
        return "bullets" in devices(reply)
    if wanted == "markdown":
        return bool(devices(reply) & {"heading", "bullets", "numbered", "table"})
    if wanted == "yaml":
        return sum(1 for line in reply.splitlines() if _YAML_KEY.match(line)) >= 2
    return None


def _shingles(words: list[str], size: int = 8) -> set[tuple[str, ...]]:
    return {tuple(words[i : i + size]) for i in range(len(words) - size + 1)}


def near_copy(reply: str, rejected: str) -> bool:
    """Identify overlap with a previously rejected response."""
    mine = reply.lower().split()
    theirs = rejected.lower().split()
    if len(mine) < 8 or len(theirs) < 8:
        return mine == theirs
    runs = _shingles(mine)
    return len(runs & _shingles(theirs)) / len(runs) >= 0.5


def style_checks(reply: str, row: dict, hit_cap: bool) -> list[tuple[str, bool]]:
    """Return each applicable constraint and whether the response satisfies it."""
    evidence = {
        str(item.get("path")): str(item.get("state", ""))
        for item in (row.get("evidence") or [])
        if isinstance(item, dict)
    }
    hold_out = bool(row.get("hold_out"))
    reference = str(row.get("output") or "")
    checks: list[tuple[str, bool]] = []

    cap = evidence.get("constraint:words", "").strip()
    if cap.isdigit():
        checks.append(("words", word_count(reply) <= int(cap)))
    elif not hold_out and not hit_cap:
        expected = word_count(reference)
        checks.append(("words", 0.5 * expected <= word_count(reply) <= 2 * expected))

    wanted = evidence.get("constraint:language", "").strip() or script_of(reference)
    actual = script_of(reply)
    if actual is not None and wanted is not None:
        checks.append(("script", actual == wanted))
    if not hold_out:
        mine, theirs = devices(reply), devices(reference)
        both = mine | theirs
        checks.append(("shape", not both or len(mine & theirs) / len(both) >= 0.5))

    if "constraint:format" in evidence:
        verdict = format_ok(reply, evidence["constraint:format"])
        if verdict is not None:
            checks.append(("format", verdict))

    if hold_out:
        checks.append(
            (
                "not_the_rejected",
                reply.strip() != "" and not near_copy(reply, reference),
            )
        )
    return checks


def _reached_cap(tokenizer, reply: str, max_tokens: int) -> bool:
    """Check whether generation may have exhausted its token budget."""
    attempts = (
        lambda: tokenizer.encode(reply, add_special_tokens=False),
        lambda: tokenizer.encode(reply),
        lambda: tokenizer(reply)["input_ids"],
    )
    for attempt in attempts:
        try:
            return len(attempt()) >= max_tokens
        except (AttributeError, TypeError, ValueError, KeyError):
            pass
    return False


def score_style(
    model, tokenizer, rows: list[dict], max_tokens: int, per_row: dict | None = None
) -> tuple[float, str]:
    """Average the fraction of satisfied constraints across scored exchanges."""
    from mlx_lm import generate

    passed: Counter[str] = Counter()
    applicable: Counter[str] = Counter()
    total = 0.0
    scored = 0
    unchecked = 0
    capped = 0
    for index, row in enumerate(rows):
        if index and index % 5 == 0:
            log(f"  scored {index}/{len(rows)} exchanges")
        try:
            reply = generate(
                model,
                tokenizer,
                prompt=tokenizer.apply_chat_template(
                    [{"role": "user", "content": row["input"]}],
                    add_generation_prompt=True,
                    tokenize=False,
                ),
                max_tokens=max_tokens,
                verbose=False,
            )
        except (ValueError, RuntimeError, TypeError, OSError) as error:
            log(f"  generation failed on one exchange: {error}")
            reply = ""
        hit_cap = _reached_cap(tokenizer, reply, max_tokens)
        capped += int(hit_cap)
        checks = style_checks(reply, row, hit_cap)
        if not checks:
            unchecked += 1
            continue
        for name, ok in checks:
            applicable[name] += 1
            passed[name] += int(ok)
        share = sum(int(ok) for _, ok in checks) / len(checks)
        total += share
        scored += 1
        if per_row is not None:
            per_row[digest_of(row)] = share

    if scored == 0:
        return 0.0, f"no held-out exchange had an applicable check ({len(rows)} rows)"
    tallies = ", ".join(
        f"{name} {passed[name]}/{applicable[name]}"
        for name in _STYLE_CHECKS
        if applicable[name]
    )
    detail = f"{scored} rows: {tallies}"
    if capped:
        detail += f"; {capped} replies hit the token cap"
    if unchecked:
        detail += f"; {unchecked} rows had nothing to check"
    return total / scored, detail


def scorer_for(recipe: dict):
    """Select the evaluation metric specified by the recipe."""
    named = str((recipe.get("evalSet") or {}).get("metric", ""))
    if "judged exchange" in named:
        return score_style
    return score_reader if "page" in named or "character" in named else score_formatter


def main() -> int:
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    parser = argparse.ArgumentParser()
    parser.add_argument("--recipe", required=True, type=Path)
    parser.add_argument("--corpus", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument(
        "--score-adapter", dest="score_adapter", type=Path, default=None
    )
    args = parser.parse_args()

    recipe = json.loads(args.recipe.read_text(encoding="utf-8"))
    rows = read_corpus(args.corpus)
    if not rows:
        raise SystemExit("the corpus is empty")

    hyper = recipe.get("hyperparameters") or {}
    base = (recipe.get("base") or {}).get("model")
    if not base:
        raise SystemExit("the recipe names no base model")
    seed = int(hyper.get("seed", 0))
    iters = int(hyper.get("iters", 200))
    batch_size = int(hyper.get("batch_size", 4))
    num_layers = int(hyper.get("num_layers", 8))
    learning_rate = float(hyper.get("learning_rate", 1e-4))
    max_tokens = int(hyper.get("eval_max_tokens", 128))

    train, valid, test = split(rows, seed)
    log(f"corpus {len(rows)}: train {len(train)}, valid {len(valid)}, test {len(test)}")
    if not train or not test:
        raise SystemExit(
            "the corpus is too small to hold out a test set and still train"
        )
    smallest = min(len(train), len(valid)) if valid else len(train)
    if batch_size > smallest:
        log(
            f"batch size {batch_size} exceeds the smallest split ({smallest}); using {max(1, smallest)}"
        )
        batch_size = max(1, smallest)

    if args.baseline or args.score_adapter:
        from mlx_lm import load

        adapter = None
        if args.score_adapter:
            given = args.score_adapter
            adapter = str(given.parent if given.is_file() else given)
        log(
            "scoring the base model with no adapter"
            if adapter is None
            else f"scoring the serving adapter at {adapter}"
        )
        model, tokenizer = load(base, adapter_path=adapter) if adapter else load(base)
        row_scores: dict = {}
        metric, detail = scorer_for(recipe)(
            model, tokenizer, test, max_tokens, row_scores
        )
        print(
            json.dumps(
                {
                    "artifact": adapter or base,
                    "metric": round(metric, 4),
                    "examples_used": 0,
                    "held_out": len(test),
                    "held_out_digests": [digest_of(row) for row in test],
                    "row_scores": row_scores,
                    "notes": (
                        f"incumbent, no adapter: {detail}"
                        if adapter is None
                        else f"incumbent adapter re-scored on this corpus: {detail}"
                    ),
                }
            )
        )
        return 0

    args.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        data = Path(tmp)
        write_split(data, "train", train)
        write_split(data, "valid", valid or train)
        # Keep the evaluation set outside the trainer subprocess.

        method = recipe.get("method", "lora")
        if method != "lora":
            raise SystemExit(
                f"this trainer implements lora only; the recipe asks for {method}"
            )

        command = [
            sys.executable,
            "-m",
            "mlx_lm",
            "lora",
            "--model",
            base,
            "--train",
            "--data",
            str(data),
            "--iters",
            str(iters),
            "--batch-size",
            str(batch_size),
            "--num-layers",
            str(num_layers),
            "--learning-rate",
            str(learning_rate),
            "--adapter-path",
            str(args.out),
            "--seed",
            str(seed),
        ]
        log("running: " + " ".join(command))
        tail: list[str] = []
        with subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        ) as fit:
            assert fit.stdout is not None
            for line in fit.stdout:
                line = line.rstrip()
                if not line:
                    continue
                log(line)

                tail.append(line)
                if len(tail) > 40:
                    del tail[0]
            code = fit.wait()
        if code != 0:
            raise SystemExit(
                "mlx_lm lora failed ({}):\n{}".format(code, "\n".join(tail))
            )
    from mlx_lm import load

    log("scoring the adapter on the held-out set")
    model, tokenizer = load(base, adapter_path=str(args.out))
    row_scores = {}
    metric, detail = scorer_for(recipe)(model, tokenizer, test, max_tokens, row_scores)

    adapter = args.out / "adapters.safetensors"
    result = {
        "artifact": str(adapter if adapter.exists() else args.out),
        "metric": round(metric, 4),
        "examples_used": len(train),
        "held_out": len(test),
        "held_out_digests": [digest_of(row) for row in test],
        "trained_digests": [digest_of(row) for row in train + valid],
        "row_scores": row_scores,
        "notes": f"{recipe.get('evalSet', {}).get('metric', 'metric')}: {detail}; base {base}",
    }
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
