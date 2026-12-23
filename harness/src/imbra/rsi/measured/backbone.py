"""Create the activation cache and check dense patches against direct model forwards."""

import copy

import numpy as np

from . import digest, require, save, write
from .engine import ARGS, ARMS, OPS, modelat, names, probs, split, state
from .observations import DESCRIBE, TASK_IDS, TASKS

LEX = OPS + ARGS
SLOTS = ("operation", "first operand", "second operand")


def question(t, slot):
    f, s, k, w, title = TASKS[t]
    stem = (
        f"Scientific computing. Field: {f}. Instrument: {s}. Target: {title}. "
        + DESCRIBE[k]
        + " Readings are scaled from known samples only. "
        "Define a numerical rule as operation(first, second). "
    )
    if slot == 0:
        return (
            stem
            + "Choose one binary operation from mean, diff, sum, prod, max, min, gap (absolute difference), ratio (protected). The selected operation is"
        )
    return (
        stem
        + "Choose one operand from a, b, c, d, zero, one, half, rise (twice a minus b), or an available defined function. The "
        + SLOTS[slot]
        + " is"
    )


def forward(m, t, ids, which=None):
    import torch

    h = []
    z = []
    vals = []
    records = [(i, j) for i in TASK_IDS for j in range(3)]
    if which is not None:
        records = [records[i] for i in which]

    def tap(dst):
        def collect(module, inp, out):
            dst.append(inp[0][:, -1, :].detach().double().numpy())

        return collect

    handles = [
        m.model.layers[-1].mlp.down_proj.register_forward_hook(tap(z)),
        m.model.norm.register_forward_hook(tap(h)),
    ]
    seqs = [t.encode(question(i, j), add_special_tokens=False) for i, j in records]
    with torch.inference_mode():
        for start in range(0, len(records), 8):
            seq = seqs[start : start + 8]
            n = max(map(len, seq))
            mask = torch.tensor([[0] * (n - len(item)) + [1] * len(item) for item in seq])
            x = torch.tensor([[0] * (n - len(item)) + item for item in seq])
            last = m(input_ids=x, attention_mask=mask, use_cache=False, logits_to_keep=1).logits
            vals.append(last[:, -1, ids].double().numpy())
    for handle in handles:
        handle.remove()
    return np.concatenate(h), np.concatenate(z), np.concatenate(vals), seqs


def make_cache(root, model_dir):
    import torch

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    from transformers import AutoModelForCausalLM, AutoTokenizer

    t = AutoTokenizer.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
    m = (
        AutoModelForCausalLM.from_pretrained(
            model_dir,
            local_files_only=True,
            use_safetensors=True,
            trust_remote_code=False,
            dtype=torch.float32,
            attn_implementation="eager",
        )
        .to("cpu")
        .eval()
    )
    m.requires_grad_(False)
    require(tuple(m.model.layers[-1].mlp.down_proj.weight.shape) == (576, 1536), "Unexpected model layout.")
    indices = [t.encode(" " + w, add_special_tokens=False) for w in LEX]
    require(all(len(v) == 1 for v in indices), "Expected one token per symbol.")
    ids = [v[0] for v in indices]
    H, Z, out, seq = forward(m, t, ids)
    norm = m.model.norm
    E = m.lm_head.weight[ids].double().numpy()
    scaled = (E * norm.weight.double().numpy()).T
    basis, R = np.linalg.qr(scaled, mode="reduced")
    # Folds use only training-context columns of this Gram matrix.
    eps = norm.variance_epsilon
    basevar = (H * H).mean(1) + eps
    hscale = np.sqrt(basevar.mean())
    orig = (H @ basis) / hscale
    P = Z.T / np.mean((Z * Z).sum(1))
    G = Z @ P
    nz = basevar / hscale**2
    estimated = (orig @ R) / np.sqrt(nz[:, None])
    require(np.max(abs(estimated - out)) < 1e-4, "Unexpected base logit error.")
    np.savez(
        root / "activations.npz", P=P, G=G, R=R, orig=orig, nz=nz, hscale=hscale, basis=basis, ids=ids, E=E, head=out
    )
    save(
        root / "prompts.json",
        dict(words=LEX, tokens=ids, ids=seq, text=[question(i, j) for i in TASK_IDS for j in range(3)]),
    )
    save(
        root / "model.json",
        dict(
            name="SmolLM2-135M",
            hashes={
                n: digest(model_dir / n)
                for n in ("config.json", "tokenizer.json", "tokenizer_config.json", "model.safetensors")
                if (model_dir / n).is_file()
            },
            checkpoint_parameters=m.num_parameters(),
            tied=m.lm_head.weight.data_ptr() == m.model.embed_tokens.weight.data_ptr(),
            projection_shape=list(m.model.layers[-1].mlp.down_proj.weight.shape),
            start_vocab=len(t),
            upper_bound=int(sum(map(len, seq))),
        ),
    )
    return m, t


def patch(root, C, m, t, m0, f, j, k, show=False):
    import torch

    th, a, words = modelat(f, k)
    vocab = names(words)
    n = len(t)
    t = copy.deepcopy(t)
    require(t.add_tokens(vocab) == len(words), "Tokenizer refused new vocabulary.")
    new = [n + b for b in range(len(vocab))]
    require(all(t.encode(w, add_special_tokens=False) == [i] for w, i in zip(vocab, new)), "Invalid lexical row.")
    weight = m.model.layers[-1].mlp.down_proj.weight
    delta = C["hscale"] * C["basis"] @ th.T @ C["P"].T
    emb = a @ C["E"]
    with torch.no_grad():
        weight.copy_(m0 + torch.tensor(delta, dtype=weight.dtype))
        if len(new):
            m.model.embed_tokens.weight[n : n + len(new)].copy_(torch.tensor(emb, dtype=weight.dtype))
    require(m.lm_head.weight.data_ptr() == m.model.embed_tokens.weight.data_ptr(), "Expected tied embeddings.")
    diff = weight - m0
    if show:
        out = root / "example" / k
        out.mkdir(exist_ok=True, parents=True)
        np.savez_compressed(out / "patch.npz", weight=weight.detach().numpy(), extra_rows=emb.astype(np.float32))
        save(out / "words.json", dict(ids=new, names=vocab, formulas=words, model=k, job=j))
    fit, hold = split(j % 8)
    tasks = np.r_[hold, fit[:1]]
    ix = (tasks[:, None] * 3 + np.arange(3)).ravel()
    h, z, full, seq = forward(m, t, C["ids"].tolist() + new, ix)
    pred = state(C, (th, a, words), tasks)[0]
    discrepancy = float(abs(full - pred).max())
    require(discrepancy < 0.0005, "Dense weight discrepancy too large.")
    nmatch = sum(int((x.argmax(1) == y.argmax(1)).sum()) for x, y in zip(probs(full), probs(pred)))
    count = int((diff != 0).sum())
    require(count > 0, "Empty weight patch.")
    return dict(
        job=j,
        label=k,
        changed=count,
        delta_norm=float(torch.linalg.vector_norm(diff)),
        new=len(words),
        max_abs=discrepancy,
        greedy_hits=nmatch,
        greedy_total=len(ix),
        tokens=sum(map(len, seq)),
    )


def audit(root, C, m, t, jobs):
    m0 = m.model.layers[-1].mlp.down_proj.weight.detach().clone()
    import torch

    torch.manual_seed(1243)
    m.resize_token_embeddings(len(t) + 8, mean_resizing=False)
    m.requires_grad_(False)
    rows = []
    for j in (0, jobs - 1):
        with np.load(root / "states" / f"{j:03}.npz", allow_pickle=False) as archive:
            f = dict(archive)
        for k in [f"{a}8{r}" for a in ARMS for r in "PS"] + ["Z0S"]:
            rows.append(patch(root, C, m, t, m0, f, j, k, j == 0 and k in ("D8S", "D8P")))
    write(root / "weights_check.csv", rows)
    return rows
