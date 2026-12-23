"""Load a locally trained MLX adapter and write one completion to stdout."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path


def log(message: str) -> None:
    """Keep progress separate from the completion."""
    print(message, file=sys.stderr, flush=True)


def main() -> int:
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--base", required=True, help="The base model the adapter was fitted on."
    )
    parser.add_argument(
        "--adapter",
        required=True,
        type=Path,
        help="The promoted adapter directory or file.",
    )
    parser.add_argument(
        "--prompt", required=True, type=Path, help="A file holding the prompt."
    )
    parser.add_argument("--max-tokens", type=int, default=320)
    args = parser.parse_args()

    prompt = args.prompt.read_text(encoding="utf-8")
    if not prompt.strip():
        raise SystemExit("the prompt is empty")
    adapter = args.adapter
    if adapter.is_file():
        adapter = adapter.parent
    if not adapter.exists():
        raise SystemExit(f"no adapter at {adapter}")

    from mlx_lm import generate, load

    log(f"loading {args.base} with the adapter at {adapter}")
    model, tokenizer = load(args.base, adapter_path=str(adapter))

    log(f"generating up to {args.max_tokens} tokens")
    reply = generate(
        model,
        tokenizer,
        prompt=tokenizer.apply_chat_template(
            [{"role": "user", "content": prompt}],
            add_generation_prompt=True,
            tokenize=False,
        ),
        max_tokens=args.max_tokens,
        verbose=False,
    )
    sys.stdout.write(reply)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
