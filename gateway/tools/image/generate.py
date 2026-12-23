#!/usr/bin/env python3
"""Run a local image pipeline. Read one JSON request and emit progress and result events on stdout.

Use --probe for installed package versions. Models are loaded from local paths.
"""

from __future__ import annotations

import fcntl
import json
import math
import os
import sys
import time
from pathlib import Path

PIPELINES = {
    "Flux2KleinPipeline": "mflux",
    "QwenImagePipeline": "mflux",
    "StableDiffusionPipeline": "diffusers",
}


LOCK = Path.home() / ".cache" / "imbra-gateway" / "image-generation.lock"

PROTOCOL = None


def say(event: dict) -> None:
    PROTOCOL.write(json.dumps(event) + "\n")
    PROTOCOL.flush()


def versions(names: list[str]) -> dict:
    """Installed versions, read from metadata so that asking does not import torch or mlx."""
    import importlib.metadata

    found = {}
    for name in names:
        try:
            found[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            found[name] = None
    return found


def checked(request: dict) -> dict:
    """The request, refused whole if any part of it is not what the runtime promised to send."""
    pipeline = request.get("pipeline")
    if pipeline not in PIPELINES:
        raise ValueError(
            f"{pipeline!r} is not a pipeline this runner makes pictures with"
        )
    prompt = request.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("there are no words to draw from")
    for name, low, high in (
        ("width", 256, 2048),
        ("height", 256, 2048),
        ("steps", 1, 200),
    ):
        value = request.get(name)
        if (
            not isinstance(value, int)
            or isinstance(value, bool)
            or not low <= value <= high
        ):
            raise ValueError(f"{name} must be a whole number from {low} to {high}")
    if request["width"] % 16 or request["height"] % 16:
        raise ValueError("width and height must be multiples of 16")
    guidance = request.get("guidance")
    if (
        isinstance(guidance, bool)
        or not isinstance(guidance, (int, float))
        or not math.isfinite(guidance)
        or not 0 <= guidance <= 30
    ):
        raise ValueError("guidance must be a number from 0 to 30")
    seed = request.get("seed")
    if not isinstance(seed, int) or isinstance(seed, bool) or not 0 <= seed < 2**32:
        raise ValueError("seed must be a whole number from 0 to 4294967295")
    for name in ("path", "output"):
        if not isinstance(request.get(name), str) or not os.path.isabs(request[name]):
            raise ValueError(f"{name} must be an absolute path")
    if not os.path.isdir(request["path"]):
        raise ValueError(f"no model directory at {request['path']}")
    return request


def flux2_klein_variant(path: str):
    """Select the pipeline variant by the transformer dimensions."""
    from mflux.models.common.config.model_config import ModelConfig

    declared = json.loads((Path(path) / "transformer" / "config.json").read_text())
    for config in (ModelConfig.flux2_klein_4b(), ModelConfig.flux2_klein_9b()):
        wanted = config.transformer_overrides or {}
        if all(declared.get(key) == value for key, value in wanted.items()):
            return config
    raise ValueError(
        "its transformer matches neither FLUX.2 klein configuration mflux knows"
    )


class Steps:
    """Counts denoising steps as they finish.

    mflux evaluates lazily, so the loop reaches this callback before the step it describes has been
    computed. Evaluating here is the same work the loop does next and makes "finished" true when it is
    said, instead of the count racing ahead of the model.
    """

    def __init__(self, total: int):
        self.total = total
        self.done = 0

    def call_in_loop(self, t, seed, prompt, latents, config, time_steps) -> None:
        import mlx.core as mx

        mx.eval(latents)
        self.done += 1
        say({"event": "step", "step": self.done, "of": self.total})


def with_mflux(request: dict) -> tuple:
    import mlx.core as mx

    mx.set_cache_limit(4 * 1024**3)
    started = time.monotonic()
    if request["pipeline"] == "Flux2KleinPipeline":
        from mflux.models.flux2.variants import Flux2Klein

        model = Flux2Klein(
            model_config=flux2_klein_variant(request["path"]),
            model_path=request["path"],
            quantize=8,
        )
        options = {"scheduler": "flow_match_euler_discrete"}
    else:
        from mflux.models.common.config.model_config import ModelConfig
        from mflux.models.qwen.variants.txt2img.qwen_image import QwenImage

        model = QwenImage(
            model_config=ModelConfig.qwen_image(),
            model_path=request["path"],
            quantize=8,
        )
        options = {"scheduler": "linear"}
    loaded = time.monotonic() - started
    model.callbacks.register(Steps(request["steps"]))
    generated = model.generate_image(
        seed=request["seed"],
        prompt=request["prompt"],
        width=request["width"],
        height=request["height"],
        num_inference_steps=request["steps"],
        guidance=float(request["guidance"]),
        **options,
    )
    return generated.image, {
        "load_seconds": round(loaded, 3),
        "peak_memory_bytes": int(mx.get_peak_memory()),
        "device": "metal",
        "precision": "8-bit weights, quantised at load by mflux",
        "runtime": {k: v for k, v in versions(["mflux", "mlx"]).items() if v},
    }


def with_diffusers(request: dict) -> tuple:
    import torch
    from diffusers import StableDiffusionPipeline

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    started = time.monotonic()
    pipe = StableDiffusionPipeline.from_pretrained(
        request["path"],
        torch_dtype=torch.float16 if device == "mps" else torch.float32,
        local_files_only=True,
        use_safetensors=True,
    ).to(device)
    pipe.set_progress_bar_config(disable=True)
    loaded = time.monotonic() - started

    def finished(running, index, _timestep, tensors):
        total = getattr(running, "num_timesteps", None) or request["steps"]
        say({"event": "step", "step": index + 1, "of": max(total, index + 1)})
        return tensors

    result = pipe(
        request["prompt"],
        width=request["width"],
        height=request["height"],
        num_inference_steps=request["steps"],
        guidance_scale=float(request["guidance"]),
        generator=torch.Generator("cpu").manual_seed(request["seed"]),
        callback_on_step_end=finished,
    )
    flagged = getattr(result, "nsfw_content_detected", None)
    if flagged and any(flagged):
        raise ValueError("The model’s safety checker declined this image.")
    return result.images[0], {
        "load_seconds": round(loaded, 3),
        "peak_memory_bytes": None,
        "device": device,
        "precision": "float16" if device == "mps" else "float32",
        "safety_checker": "checked" if flagged is not None else "not run",
        "runtime": {
            k: v
            for k, v in versions(["diffusers", "torch", "transformers"]).items()
            if v
        },
    }


def make(request: dict) -> dict:
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    lock = LOCK.open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError(
            "another picture is being made on this machine; try again when it has finished"
        )

    started = time.monotonic()
    say({"event": "loading"})
    runner = with_mflux if PIPELINES[request["pipeline"]] == "mflux" else with_diffusers
    image, receipt = runner(request)

    from PIL import ImageStat

    image = image.convert("RGB")
    spread = [round(value, 3) for value in ImageStat.Stat(image).stddev]
    if max(spread) < 2:
        raise RuntimeError(
            "the model produced a blank image, which usually means the computation overflowed"
        )

    output = Path(request["output"])
    output.parent.mkdir(parents=True, exist_ok=True)
    pending = output.with_name(output.name + ".pending")
    image.save(pending, format="PNG")
    os.replace(pending, output)
    return {
        "event": "done",
        "width": image.width,
        "height": image.height,
        "seconds": round(time.monotonic() - started, 3),
        "pixel_stddev": spread,
        **receipt,
    }


def main() -> int:
    global PROTOCOL
    PROTOCOL = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr

    if sys.argv[1:] == ["--probe"]:
        say(
            {
                "event": "probe",
                "python": sys.executable,
                "packages": versions(
                    ["mflux", "mlx", "diffusers", "torch", "transformers"]
                ),
            }
        )
        return 0
    if sys.argv[1:]:
        say(
            {
                "event": "failed",
                "message": "usage: generate.py < request.json, or generate.py --probe",
            }
        )
        return 2

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["TOKENIZERS_PARALLELISM"] = "false"
    try:
        say(make(checked(json.loads(sys.stdin.read()))))
        return 0
    except Exception as error:  # noqa: BLE001 -- report backend errors through the event protocol
        say({"event": "failed", "message": str(error) or type(error).__name__})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
