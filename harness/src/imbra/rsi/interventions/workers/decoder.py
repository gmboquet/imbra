"""SmolLM2. Cache up to final MLP, attach rank-eight LoRA inside the actual last transformer block."""

import os

import torch
import transformers
from torch import nn

torch.set_num_threads(1)
torch.set_num_interop_threads(1)
FIELDS = ["P", "Q", "N", "K"]
NAMES = ["F", "G", "H", "J", "L", "T"]
OPS = ["+", "-", "*", "/", "min", "max", "gap"]
TOK = FIELDS + NAMES + OPS


def codes(t):
    ids = [t.encode(" " + w, add_special_tokens=False) for w in TOK]
    if not all(len(z) == 1 for z in ids):
        raise ValueError("The tokenizer must encode each vocabulary item as one token.")
    return [z[0] for z in ids]


def phrase(a):
    return " ".join(TOK[i] for i in a)


def request(subject, goal, ledger):
    objective = (
        "Tell two physical mechanisms apart by nearest predicted reading."
        if goal == 0
        else "Confirm a positive effect even for the less favorable mechanism."
    )
    vocab = "".join(TOK[4 + j] + " = " + phrase(b) + "; " for j, b in enumerate(ledger))
    return (
        f"{subject}. {objective} Score each setting, then choose the largest score. "
        "P and Q are predicted means, N is noise SD, K is square root of repeats. "
        "Use + - * / min max gap. gap means absolute difference. Divide by absolute value floored at 1. "
        + "Earlier functions: "
        + vocab
        + "\nNew score "
        + NAMES[len(ledger)]
        + " ="
    )


class Adapt(nn.Module):
    def __init__(self, seed):
        super().__init__()
        r = torch.Generator().manual_seed(seed)
        self.U = nn.Parameter(torch.randn(1536, 8, generator=r) * 0.025)
        self.V = nn.Parameter(torch.zeros(8, 576))

    def forward(self, x):
        return x @ self.U @ self.V

    def clone(self):
        v = Adapt(0)
        v.load_state_dict(self.state_dict())
        return v

    def flat(self):
        return torch.cat([a.detach().reshape(-1) for a in self.parameters()]).numpy().copy()

    @staticmethod
    def restore(arr):
        a = Adapt(0)
        with torch.no_grad():
            a.U.copy_(torch.tensor(arr[:12288]).view_as(a.U))
            a.V.copy_(torch.tensor(arr[12288:]).view_as(a.V))
        return a


class LM:
    def __init__(self):
        model = os.environ["IMBRA_CHECKPOINT"]
        self.model = (
            transformers.AutoModelForCausalLM.from_pretrained(
                model,
                trust_remote_code=False,
                local_files_only=True,
                dtype=torch.float32,
                use_safetensors=True,
                attn_implementation="sdpa",
            )
            .eval()
            .requires_grad_(False)
        )
        self.tok = transformers.AutoTokenizer.from_pretrained(model, trust_remote_code=False, local_files_only=True)
        self.ids = codes(self.tok)
        self.head = self.model.lm_head.weight[self.ids].detach()
        self.block = self.model.model.layers[-1]
        self.norm = self.model.model.norm
        self.seen = {}

        def read(_, inp, out):
            self.mid = inp[0][:, -1].clone()

        def record(_, inp, out):
            self.top = out[0][:, -1].clone() if isinstance(out, tuple) else out[:, -1].clone()

        self.hooks = [self.block.mlp.down_proj.register_forward_hook(read), self.block.register_forward_hook(record)]

    @torch.no_grad()
    def prefix(self, subject, goal, ledger):
        text = request(subject, goal, ledger)
        if text in self.seen:
            return self.seen[text]
        k = len(ledger) + 4
        x = self.tok(text, return_tensors="pt", add_special_tokens=False).input_ids
        h1 = self.model.model(input_ids=x, use_cache=True)
        first = torch.cat([self.mid, self.top], -1)
        kv = h1.past_key_values
        kv.batch_repeat_interleave(k)
        h2 = self.model.model(input_ids=torch.tensor(self.ids[:k])[:, None], past_key_values=kv, use_cache=True)
        second = torch.cat([self.mid, self.top], -1)
        kv = h2.past_key_values
        kv.batch_repeat_interleave(len(OPS))
        self.model.model(input_ids=torch.tensor(self.ids[10:] * k)[:, None], past_key_values=kv, use_cache=False)
        third = torch.cat([self.mid, self.top], -1)
        states = torch.cat([first, second, third], 0).detach()
        self.seen[text] = (states, k)
        return states, k

    def logits(self, adapter, h):
        y = h[..., 1536:] + adapter(h[..., :1536])
        return self.norm(y) @ self.head.T

    def trace(self, bank, body):
        h, k = bank
        i, j, v = body
        ids = torch.tensor([0, 1 + i, 1 + k + i * len(OPS) + j - 10])
        valid = torch.zeros((3, len(TOK)), dtype=torch.bool)
        valid[0, :k] = True
        valid[1, 10:] = True
        valid[2, :k] = True
        return h[ids], torch.tensor(body), valid

    @torch.no_grad()
    def choose(self, adapter, bank):
        states, k = bank
        z = self.logits(adapter, states)
        i = int(z[0, :k].argmax())
        j = int(z[1 + i, 10:].argmax())
        v = int(z[1 + k + i * len(OPS) + j, :k].argmax())
        return (i, j + 10, v)

    @torch.no_grad()
    def distribution(self, a, bank):
        states, k = bank
        z = self.logits(a, states)

        def probability(x):
            p = torch.softmax(x / 1.6, -1)
            return 0.65 * p + 0.35 / x.shape[-1]

        a = probability(z[0, :k])
        b = probability(z[1 : k + 1, 10:])
        c = probability(z[k + 1 :, :k]).view(k, 7, k)
        return (a[:, None, None] * b[:, :, None] * c).reshape(-1).double().numpy()

    def train(self, a, examples, steps):
        x, y, mask = [torch.cat(t, dim=0) for t in zip(*examples)]
        solver = torch.optim.AdamW(a.parameters(), lr=0.0025, weight_decay=0.0)
        log = []
        for _ in range(steps):
            solver.zero_grad(set_to_none=True)
            loss = nn.functional.cross_entropy(self.logits(a, x).masked_fill(~mask, float("-inf")), y)
            loss.backward()
            g = nn.utils.clip_grad_norm_(a.parameters(), 2, error_if_nonfinite=True)
            solver.step()
            log.append([loss.item(), g.item()])
        return log

    @torch.no_grad()
    def actual(self, a, subject, goal, ledger, body):
        def hook(_, inp, out):
            return out + a(inp[0])

        active = self.block.mlp.down_proj.register_forward_hook(hook)
        try:
            base = self.tok(request(subject, goal, ledger), return_tensors="pt", add_special_tokens=False).input_ids
            seq = torch.cat([base, torch.tensor([[self.ids[k] for k in body[:2]]])], 1)
            all_z = self.model(input_ids=seq, use_cache=False, logits_to_keep=3).logits[0]
            return all_z[:, self.ids], all_z.argmax(-1)
        finally:
            active.remove()
