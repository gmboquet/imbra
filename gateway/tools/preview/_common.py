"""Shared preview protocol. Each reader accepts --path and returns one JSON object with format, text, facts, images and limits."""

from __future__ import annotations

import argparse
import base64
import io
import json
import math
import sys
from typing import Any

#: The longest side of a picture, in pixels. Bigger says nothing more in a chat and costs a lot more.
MAX_SIDE = 1400


def arguments(description: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--path", required=True)
    args = parser.parse_args()
    from pathlib import Path

    if not Path(args.path).is_file():
        fail("Choose a local file to preview.")
    return args


def fail(message: str) -> None:
    sys.stderr.write(message.strip() + "\n")
    raise SystemExit(2)


def figure(width_in: float = 9.0, height_in: float = 5.0):
    try:
        import matplotlib
    except ImportError:
        fail("Drawing a preview requires Matplotlib in the workbench Python.")

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(width_in, height_in), dpi=110)
    return fig, ax


def png(fig) -> str:
    import matplotlib.pyplot as plt

    buffer = io.BytesIO()
    fig.tight_layout()
    fig.savefig(buffer, format="png", dpi=fig.dpi)
    plt.close(fig)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def number(value: Any) -> Any:
    """A value JSON can carry: finite numbers rounded to what a reader can use, everything else as text."""
    try:
        import numpy as np

        if isinstance(value, np.generic):
            value = value.item()
    except ImportError:
        pass
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return "not a number"
        return float(f"{value:.6g}")
    return str(value)[:300]


def emit(format_name: str, text: str, facts: dict, images: list, limits: list) -> None:
    print(
        json.dumps(
            {
                "format": format_name,
                "text": text,
                "facts": {str(k)[:80]: number(v) for k, v in facts.items()},
                "images": images,
                "limits": [str(l)[:500] for l in limits],
            }
        )
    )
