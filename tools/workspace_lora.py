"""CPU-only adapter training in an offline worker with fixed base models."""

import base64
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile

# Resolve known local snapshots, never a repository or script supplied by a task.
REVISIONS = {
    "SmolLM2-135M": "93efa2f097d58c2a74874c7e644dbc9b0cee75a2",
    "SmolLM2-360M-Instruct": "a10cc1512eabd3dde888204e902eca88bddb4951",
}
SCHEMA = "imbra.smol.lora/v1"


def execute(base, *, pairs=None, epochs=None, prompt=None, adapter=None):
    """Run with a private home, no inherited credentials and no model downloads."""
    if base not in REVISIONS:
        raise ValueError("Choose a supported local adapter base")
    if adapter is not None and (adapter.get("schema") != SCHEMA or
                                adapter.get("revision") != REVISIONS[base] or
                                not isinstance(adapter.get("weights"), str) or
                                len(adapter["weights"]) > 2_000_000):
        raise ValueError("Incompatible adapter or base revision")
    cache = Path(os.environ.get("IMBRA_MODEL_CACHE", Path.home() / ".cache/huggingface/hub"))
    snapshot = cache / f"models--HuggingFaceTB--{base}" / "snapshots" / REVISIONS[base]
    if base == "SmolLM2-135M" and os.environ.get("IMBRA_VERIFIED_SNAPSHOT"):
        snapshot = Path(os.environ["IMBRA_VERIFIED_SNAPSHOT"])
    if not snapshot.is_absolute() or not (snapshot / "model.safetensors").is_file():
        raise ValueError(f"Install the {base} snapshot in the local model cache before training")
    python = os.environ.get("IMBRA_TRAIN_PYTHON", sys.executable)
    if not Path(python).is_absolute() or not Path(python).is_file():
        raise ValueError("Configure an absolute training interpreter in IMBRA_TRAIN_PYTHON")
    request = dict(snapshot=str(snapshot), base=base, pairs=pairs, epochs=epochs, prompt=prompt,
                   weights=adapter["weights"] if adapter is not None else None)
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(HOME=tmp, TMPDIR=tmp, PATH="/usr/bin:/bin", LANG="en_US.UTF-8", HF_HOME=tmp,
                   HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                   HF_HUB_DISABLE_IMPLICIT_TOKEN="1", TOKENIZERS_PARALLELISM="false",
                   OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="2", MKL_NUM_THREADS="2")
        try:
            job = subprocess.run([python, "-I", "-B", str(Path(__file__).resolve())],
                                 cwd=tmp, env=env, input=json.dumps(request).encode(),
                                 capture_output=True, timeout=150)
        except subprocess.TimeoutExpired:
            raise ValueError("Adapter job exceeded 150 seconds. Reduce the examples or epochs.") from None
    if job.returncode:
        raise ValueError("Model worker stopped. Check local model files and available memory.")
    result = json.loads(job.stdout)
    if "error" in result:
        raise ValueError(result["error"])
    return result


def _worker(snapshot, base, pairs, epochs, prompt, weights):
    import torch
    from torch import nn
    from transformers import AutoModelForCausalLM, AutoTokenizer
    from safetensors.torch import load, save

    torch.manual_seed(17)
    torch.set_num_threads(2)
    local = dict(trust_remote_code=False, local_files_only=True)
    tokenizer = AutoTokenizer.from_pretrained(snapshot, **local)
    model = AutoModelForCausalLM.from_pretrained(snapshot, use_safetensors=True, **local)
    model.float().requires_grad_(False).eval()

    class AdaptedProjection(nn.Module):
        """Rank-four update with a zero initial product, leaving the base frozen."""

        def __init__(self, original):
            super().__init__()
            self.original = original
            self.down = nn.Linear(original.in_features, 4, bias=False)
            self.up = nn.Linear(4, original.out_features, bias=False)
            nn.init.zeros_(self.up.weight)

        def forward(self, x):
            return self.original(x) + 2.0 * self.up(self.down(x))

    for layer in model.model.layers[-6:]:
        attn = layer.self_attn
        for key in ("q_proj", "v_proj", "o_proj"):
            setattr(attn, key, AdaptedProjection(getattr(attn, key)))
    params = {key: value for key, value in model.named_parameters() if value.requires_grad}
    if weights is not None:
        tensors = load(base64.b64decode(weights, validate=True))
        if tensors.keys() != params.keys():
            raise ValueError("Incompatible adapter")
        with torch.no_grad():
            for key, tensor in tensors.items():
                p = params[key]
                if p.shape != tensor.shape or tensor.dtype != p.dtype or not torch.isfinite(tensor).all():
                    raise ValueError("Invalid adapter tensor")
                p.copy_(tensor)

    def prefix(text):
        if base.endswith("-Instruct"):
            text = tokenizer.apply_chat_template([dict(role="user", content=text)], tokenize=False,
                                                 add_generation_prompt=True)
        else:
            text = "Question: " + text + "\nAnswer:"
        return tokenizer.encode(text, add_special_tokens=False)

    end = tokenizer.eos_token_id
    if pairs is None:
        ids = prefix(prompt)
        if len(ids) > 512:
            return dict(error="Adapter inference accepts up to 512 input tokens")
        inputs = torch.tensor([ids])
        with torch.no_grad():
            output = model.generate(inputs, attention_mask=torch.ones_like(inputs),
                                    do_sample=False, max_new_tokens=96, pad_token_id=end)
        tokens = output[0, len(ids):].tolist()
        return dict(answer=tokenizer.decode(tokens, skip_special_tokens=True).strip(),
                    truncated=bool(tokens and tokens[-1] != end))

    # Teacher forcing with loss on answer tokens only, including their terminator.
    rows = []
    for question, answer in pairs:
        head = prefix(question)
        tail = tokenizer.encode(answer, add_special_tokens=False) + [end]
        rows.append((head + tail, [-100] * len(head) + tail))
    length = max(len(x) for x, _ in rows)
    if epochs is None:
        epochs = min(32, 16384 // (length * len(rows)))
    if length > 512 or length * len(rows) > 2048 or length * len(rows) * epochs > 16384:
        return dict(error="Use at most 512 tokens per pair, 2,048 padded tokens per batch and 16,384 per job")
    x = torch.tensor([v + [end] * (length - len(v)) for v, _ in rows])
    y = torch.tensor([w + [-100] * (length - len(w)) for _, w in rows])
    mask = torch.tensor([[1] * len(v) + [0] * (length - len(v)) for v, _ in rows])
    optimizer = torch.optim.AdamW(params.values(), lr=0.003, weight_decay=0.0)
    best_loss = math.inf
    best_weights = None
    for step in range(epochs + 1):
        with torch.set_grad_enabled(step < epochs):
            loss = model(x, attention_mask=mask, labels=y, use_cache=False).loss
        score = float(loss.detach())
        if not math.isfinite(score):
            return dict(error="Training diverged. Check the pairs and adapter.")
        if step == 0:
            initial = score
        if score < best_loss:
            best_loss = score
            best_weights = save({key: p.detach() for key, p in params.items()})
            best_step = step
        if step < epochs:
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params.values(), 1.0)
            optimizer.step()
        del loss
    if best_step == 0:
        return dict(error="Training did not improve on the base. No adapter was saved.")
    model_data = dict(schema=SCHEMA, base=base, revision=REVISIONS[base],
                      weights=base64.b64encode(best_weights).decode("ascii"))
    return dict(model=model_data, epochs=epochs, parameters=sum(p.numel() for p in params.values()),
                loss_before=initial, loss_after=best_loss, saved_epoch=best_step)


if __name__ == "__main__":
    try:
        result = _worker(**json.load(sys.stdin))
    except ImportError:
        result = dict(error="The training interpreter needs torch, transformers and safetensors")
    except Exception:
        result = dict(error="Cannot load the offline model, tokenizer or adapter weights")
    print(json.dumps(result, allow_nan=False))
