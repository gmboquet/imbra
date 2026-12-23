#!/usr/bin/env python3
"""Transcribe a local audio file using installed speech recognition backends.

Set IMBRA_GATEWAY_TRANSCRIBER_MODEL to a local model path or a cached model name.
The last argument is the audio path. Only the transcript is written to stdout.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import subprocess
import sys
import tempfile

DEFAULT_MLX_MODEL = "mlx-community/whisper-tiny-mlx"
DEFAULT_NAME = "tiny"


def _model(default: str) -> str:
    chosen = os.environ.get("IMBRA_GATEWAY_TRANSCRIBER_MODEL", "").strip()
    return chosen or default


@contextlib.contextmanager
def _stdout_to_stderr():
    """Keep native decoder logs and progress out of the transcript."""
    saved = os.dup(1)
    try:
        os.dup2(2, 1)
        yield
    finally:
        sys.stdout.flush()
        os.dup2(saved, 1)
        os.close(saved)


def try_mlx_whisper(path: str) -> str | None:
    try:
        import mlx_whisper
    except (ImportError, OSError):
        return None

    result = mlx_whisper.transcribe(
        path, path_or_hf_repo=_model(DEFAULT_MLX_MODEL), verbose=False
    )
    return str(result.get("text", "")).strip()


def try_faster_whisper(path: str) -> str | None:
    try:
        from faster_whisper import WhisperModel
    except (ImportError, OSError):
        return None
    model = WhisperModel(_model(DEFAULT_NAME), local_files_only=True)
    segments, _info = model.transcribe(path)
    return " ".join(segment.text.strip() for segment in segments).strip()


def try_whisper(path: str) -> str | None:
    try:
        import whisper
    except (ImportError, OSError):
        return None
    # This backend downloads named models. Only pass an existing local file.
    name = _model(DEFAULT_NAME)
    if name in whisper.available_models():
        root = os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache")
        name = os.path.join(root, "whisper", name + ".pt")
    if not os.path.isfile(name):
        return None
    model = whisper.load_model(os.path.abspath(name))
    return str(model.transcribe(path).get("text", "")).strip()


def try_whisper_cpp(path: str) -> str | None:
    binary = os.environ.get("IMBRA_GATEWAY_WHISPER_CPP", "").strip() or shutil.which(
        "whisper-cli"
    )
    weights = os.environ.get("IMBRA_GATEWAY_WHISPER_CPP_MODEL", "").strip()
    if not binary or not weights:
        return None
    with tempfile.TemporaryDirectory() as into:
        stem = os.path.join(into, "out")
        run = subprocess.run(
            [binary, "-m", weights, "-otxt", "-of", stem, "-f", path],
            capture_output=True,
            text=True,
            check=False,
        )
        if run.returncode != 0:
            print(run.stderr[-2000:], file=sys.stderr)
            return None
        try:
            with open(f"{stem}.txt", encoding="utf-8") as handle:
                return handle.read().strip()
        except OSError:
            return None


BACKENDS = (
    ("mlx-whisper", try_mlx_whisper),
    ("faster-whisper", try_faster_whisper),
    ("whisper", try_whisper),
    ("whisper.cpp", try_whisper_cpp),
)


def main(argv: list[str]) -> int:
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    if len(argv) < 2:
        print("usage: transcribe.py [options ignored] AUDIO_FILE", file=sys.stderr)
        return 2
    path = argv[-1]
    if not os.path.isfile(path):
        print(f"no such file: {path}", file=sys.stderr)
        return 2

    tried: list[str] = []
    for name, backend in BACKENDS:
        try:
            with _stdout_to_stderr():
                text = backend(path)
        except Exception as error:  # noqa: BLE001 -- try the next installed decoder
            print(f"{name}: {error}", file=sys.stderr)
            tried.append(name)
            continue
        if text is None:
            continue
        tried.append(name)
        if text:
            sys.stdout.write(text + "\n")
            return 0
        print(f"{name} produced an empty transcript", file=sys.stderr)
        return 1

    print(
        "No local speech model is available. Configure IMBRA_GATEWAY_TRANSCRIBER_MODEL "
        "or IMBRA_GATEWAY_WHISPER_CPP and IMBRA_GATEWAY_WHISPER_CPP_MODEL.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
