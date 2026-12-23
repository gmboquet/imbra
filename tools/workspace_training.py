"""Train, tune and query folder-local models. Preserve the RSI review boundary."""

import math
from pathlib import Path
import re
import tempfile

import rsi
from rsi_capture import MAX_FILE, canonical, digest, load_json, require, text, valid_id
from workspace_folder import parts
import workspace_lora

SCHEMA = "imbra.character.lm/v1"
FIELDS = {
    "train": {"path", "output", "epochs"},
    "sft": {"path", "model", "output", "epochs"},
    "predict": {"model", "prompt"},
    "export": {"path", "output", "practice", "view"},
}


def _capture(folder, path, practice=False, view="imitation"):
    """Replay a private snapshot with the same verifier as command-line exports."""
    parts(path)
    require(type(practice) is bool and view in ("imitation", "outcome", "graded", "diagnostic"),
            "Choose a boolean practice flag and a supported feedback view.")
    names = folder.list(path)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        total = 0

        def copy(name):
            nonlocal total
            raw = folder.read_bytes(path + "/" + name)
            total += len(raw)
            require(total <= 64 * 1024 * 1024, "Capture exceeds the 64 MiB workspace limit.")
            target = root / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with target.open("xb") as handle:
                handle.write(raw)
            return raw

        if "index.json" in names:
            require(practice and view == "imitation", "Indexed episodes are for local practice only.")
            index = load_json(copy("index.json"))
            copy("run.json")
            copy("train.jsonl")
            require(1 <= len(index["episodes"]) <= 64, "Select up to 64 episodes.")
            for episode, row in index["episodes"].items():
                require(valid_id(episode) and type(row["attempts"]) is int and 1 <= row["attempts"] <= 500,
                        "Invalid episode.")
                for n in range(1, row["attempts"] + 1):
                    for name in ("before.json", "after.json", "stdout", "stderr"):
                        copy(f"{episode}/{n:02}/{name}")
        else:
            files = [name for name in names if name.endswith(".json")]
            require(1 <= len(files) <= 1002, "Choose a recorded RSI capture folder.")
            for name in files:
                require(re.fullmatch(r"[0-9]{5}\.json", name), "Unexpected file in capture.")
                copy(name)
            if "objects/" in names:
                for key in folder.list(path + "/objects"):
                    require(re.fullmatch(r"[0-9a-f]{64}", key), "Expected stored evidence by digest.")
                    copy("objects/" + key)
        raw = rsi.export([root], practice, view)
        require(len(raw) <= MAX_FILE, "Export exceeds 8 MiB.")
    # A teaching export must remain distinguishable even away from the original run.
    use = "local_teaching_only" if practice else "approved_training"
    return [{**load_json(line), "capture": path, "training_use": use} for line in raw.splitlines()]


def _pairs(folder, path):
    if path.lower().endswith((".jsonl", ".ndjson")):
        raw = folder.read_bytes(path)
        require(len(raw) <= 2 * 1024 * 1024, "Choose up to 2 MiB of supervised examples.")
        rows = [load_json(line) for line in raw.splitlines() if line.strip()]
        require(rows and all(isinstance(row, dict) for row in rows), "Provide one JSON object per line.")
        capture = rows[0].get("capture")
        if capture is not None:
            # Never trust a copied training flag. Recheck source evidence and reviewed steps.
            require(rows[0].get("training_use") == "approved_training" and "view" not in rows[0],
                    "Only independently approved imitation traces can be trained.")
            require(rows == _capture(folder, capture), "Exported rows no longer match the reviewed capture.")
        else:
            require(all(set(row) == {"prompt", "response"} for row in rows),
                    "Use prompt and response pairs or a verified workspace training export.")
    else:
        capture = path
        rows = _capture(folder, path)
    require(1 <= len(rows) <= 500, "Choose 1 to 500 examples.")
    pairs = [(row["prompt"], row["target" if capture else "response"]) for row in rows]
    require(all(text(q, 8192) and text(a, 2048) and "\0" not in q + a for q, a in pairs),
            "Use nonempty prompts up to 8,192 characters and responses up to 2,048.")
    return pairs


def _features(question, prefix):
    # Two shared character contexts and two conditional ones. The prompt itself is
    # never an output label. Hashing avoids writing raw prompts into the checkpoint.
    return [digest(canonical([i, value]))[:24] for i, value in enumerate(
        (prefix[-1:], prefix[-5:], (question, prefix[-3:]), (question, len(prefix))))]


def _character_model(model):
    require(isinstance(model, dict) and model.get("schema") == SCHEMA, "Choose a trained workspace model.")
    vocab, weights = model.get("alphabet"), model.get("weights")
    require(isinstance(vocab, str) and 1 <= len(vocab) <= 128 and len(set(vocab)) == len(vocab)
            and "\0" not in vocab and isinstance(weights, dict)
            and 0 < len(weights) * (len(vocab) + 1) <= 360000, "Invalid character model dimensions.")
    for key, vector in weights.items():
        require(re.fullmatch("[a-f0-9]{24}", key) and isinstance(vector, list)
                and len(vector) == len(vocab) + 1
                and all(type(v) in (int, float) and abs(v) < 1000 for v in vector),
                "Invalid character model weights.")
    return vocab, weights


def _scores(vectors, size):
    return [sum(column) for column in zip(*vectors)] if vectors else [0.0] * size


def _fit(pairs, parent, epochs):
    """Supervised next-character cross-entropy with a learned stop symbol."""
    vocab, weights = _character_model(parent) if parent else ("", {})
    new = sorted(set("".join(a for _, a in pairs)) - set(vocab))
    vocab += "".join(new)
    size = len(vocab) + 1
    count = sum(len(a) + 1 for _, a in pairs)
    require(size <= 129 and count <= 16000 and size * count * epochs <= 6_000_000,
            "Use a smaller corpus or fewer epochs for the portable character model.")
    for vector in weights.values():
        vector.extend([0.0] * len(new))
    examples = []
    for prompt, response in pairs:
        question = digest(prompt.encode())
        for pos, token in enumerate(response + "\0"):
            keys = _features(question, response[:pos])
            vectors = [weights.setdefault(k, [0.0] * size) for k in keys]
            require(len(weights) * size <= 360000, "Model exceeds 360,000 parameters. Use a smaller corpus.")
            examples.append((vectors, vocab.find(token) + 1))

    def epoch(rate):
        loss = 0.0
        for vectors, target in examples:
            logits = _scores(vectors, size)
            high = max(logits)
            probs = [math.exp(x - high) for x in logits]
            norm = sum(probs)
            loss += math.log(norm) + high - logits[target]
            if rate:
                delta = [-rate * p / norm for p in probs]
                delta[target] += rate
                for vector in vectors:
                    for j, d in enumerate(delta):
                        vector[j] += d
        return loss / count

    before = epoch(0)
    for i in range(epochs):
        epoch(0.65 / math.sqrt(i + 1))
    for vector in weights.values():
        vector[:] = [round(v, 7) for v in vector]
    model = dict(schema=SCHEMA, alphabet=vocab, weights=weights)
    _character_model(model)
    return dict(model=model, parameters=size * len(weights), loss_before=before,
                loss_after=epoch(0), saved_epoch=epochs)


def _predict(model, prompt):
    require(text(prompt, 8192) and "\0" not in prompt, "Enter a prompt up to 8,192 characters.")
    if model.get("schema") == workspace_lora.SCHEMA:
        return workspace_lora.execute(model.get("base"), adapter=model, prompt=prompt)
    vocab, weights = _character_model(model)
    question = digest(prompt.encode())
    answer = ""
    for _ in range(2049):
        features = _features(question, answer)
        scores = _scores([weights[k] for k in features if k in weights], len(vocab) + 1)
        winner = scores.index(max(scores))
        if winner == 0:
            return dict(answer=answer, truncated=False)
        if len(answer) == 2048:
            break
        answer += vocab[winner - 1]
    return dict(answer=answer, truncated=True)


def run(action, args, workspace, ask):
    """No network, executable model files or inference-derived permission changes."""
    require(action in FIELDS and isinstance(args, dict) and set(args) <= FIELDS[action],
            "Unknown training action or parameter.")
    path = args.get("path", "capture" if action == "export" else "pairs.jsonl")
    parts(path)
    if action == "export":
        output = args.get("output", "traces.jsonl")
        parts(output)
        require(output.endswith((".jsonl", ".ndjson")), "Choose a new JSONL output.")
        practice = args.get("practice", False)
        rows = _capture(workspace, path, practice, args.get("view", "imitation"))
        data = b"".join(canonical(row) + b"\n" for row in rows)
        workspace.write(output, data.decode())
        label = "local practice" if practice else "approved training"
        return dict(output=output, examples=len(rows), sha256=digest(data),
                    message=f"Exported {len(rows)} {label} examples to {output}.")

    parent = base = parent_hash = None
    if action in ("sft", "predict"):
        source = args.get("model", "tuned.json" if action == "predict" else "model.json")
        parts(source)
        if action == "sft" and source in workspace_lora.REVISIONS:
            base = source
        else:
            raw = workspace.read_bytes(source)
            parent_hash = digest(raw)
            parent = load_json(raw)
            require(isinstance(parent, dict) and parent.get("schema") in (SCHEMA, workspace_lora.SCHEMA),
                    "Select a trained character model or adapter.")
            if parent["schema"] == workspace_lora.SCHEMA:
                base = parent.get("base")
                require(isinstance(base, str) and base in workspace_lora.REVISIONS, "Unknown adapter base.")
        if action == "predict":
            result = _predict(parent, args.get("prompt"))
            return dict(**result, message=result["answer"] or "The model returned an empty response.")

    output = args.get("output", "model.json" if action == "train" else "tuned.json")
    parts(output)
    require(output.endswith(".json"), "Use a new .json model output.")
    pairs = _pairs(workspace, path)
    epochs = args.get("epochs", None if base else 12)
    if "epochs" in args:
        require(type(epochs) is int and 1 <= epochs <= 64, "Choose between 1 and 64 epochs.")
    if base:
        require(len(pairs) <= 64, "Use up to 64 examples for local adapter training.")
        fit = workspace_lora.execute(base, pairs=pairs, epochs=epochs, adapter=parent)
        epochs = fit.pop("epochs")
    else:
        fit = _fit(pairs, parent, epochs)
    model = fit.pop("model")
    model["training"] = dict(action=action, examples=len(pairs), examples_sha256=digest(canonical(pairs)),
                             parent_sha256=parent_hash, epochs=epochs, **fit)
    raw = canonical(model) + b"\n"
    workspace.write(output, raw.decode())
    verb = "Trained" if action == "train" else "Fine-tuned"
    name = f"{base} adapter" if base else "character model"
    message = (f"{verb} a {name} on {len(pairs)} examples. Training loss changed from "
               f"{fit['loss_before']:.4f} to {fit['loss_after']:.4f}. Saved {output}.")
    return dict(output=output, examples=len(pairs), epochs=epochs, sha256=digest(raw), message=message, **fit)
