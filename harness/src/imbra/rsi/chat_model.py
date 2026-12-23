"""Offline text-only chat adapter for the same pinned model as the local research kit."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from imbra.runtime.provider_protocol import ProviderEvent, ProviderEventKind, StopReason, UsageReceipt

from .experiment import FILES, sha


class LocalModel:
    provider_id = "local-weights"
    name = "SmolLM2-135M"

    def __init__(self, directory: Path):
        self.directory = Path(directory).expanduser().resolve(strict=True)
        if not self.directory.is_dir():
            raise ValueError("Select the local SmolLM2 model directory.")

    def stream(self, request):
        env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TMPDIR") if k in os.environ}
        env.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
        try:
            result = subprocess.run(
                [sys.executable, "-IB", "-m", "imbra.rsi.chat_model", str(self.directory)],
                input=json.dumps([request.messages[-1].content[0].text, min(128, request.max_output_tokens)]).encode(),
                capture_output=True,
                check=True,
                timeout=min(110, request.deadline_seconds),
                env=env,
            )
            text, inputs, outputs = json.loads(result.stdout)
        except (subprocess.SubprocessError, OSError, ValueError) as exc:
            raise ValueError("Local generation failed. Check the installed RSI dependencies and pinned model.") from exc
        if not text:
            raise ValueError("The local model returned an empty response. Try a different question.")
        key = request.request_id
        return (
            ProviderEvent(key, 1, ProviderEventKind.TEXT_DELTA, text=text),
            ProviderEvent(
                key, 2, ProviderEventKind.USAGE, usage=UsageReceipt(input_tokens=inputs, output_tokens=outputs)
            ),
            ProviderEvent(key, 3, ProviderEventKind.STOP, stop_reason=StopReason.END),
        )


def _infer(directory, question, limit):
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    for name, digest in FILES.items():
        if sha(directory / name) != digest:
            raise ValueError("Wrong local model revision")
    torch.set_num_threads(2)
    tokenizer = AutoTokenizer.from_pretrained(directory, local_files_only=True, trust_remote_code=False)
    model = AutoModelForCausalLM.from_pretrained(
        directory, local_files_only=True, trust_remote_code=False, use_safetensors=True
    ).eval()
    prompt = (
        "Question: What is a sample?\nAnswer: A sample is a subset of a population.\n\n"
        "Question: What is the sum of 3 and 2?\nAnswer: 3 + 2 = 5\n\nQuestion: " + question + "\nAnswer:"
    )
    tokenizer.truncation_side = "left"
    batch = tokenizer(prompt, return_tensors="pt", max_length=1536, truncation=True)
    n = batch.input_ids.shape[1]
    with torch.inference_mode():
        tokens = model.generate(
            **batch, max_new_tokens=limit, do_sample=False, pad_token_id=tokenizer.eos_token_id, repetition_penalty=1.1
        )[0, n:]
    text = tokenizer.decode(tokens, skip_special_tokens=True).split("\nQuestion:", 1)[0].strip()
    return text, n, len(tokens)


if __name__ == "__main__":
    print(json.dumps(_infer(Path(sys.argv[1]), *json.load(sys.stdin))))
