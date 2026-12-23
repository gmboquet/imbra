"""Draw a seismic section from SEG-Y or Seismic Unix traces."""

from __future__ import annotations

import os

from _common import MAX_SIDE, arguments, emit, fail, figure, png

#: Traces drawn at most. Beyond this a section is decimated, and the facts say by how much.
MAX_TRACES = 2400
#: Headers scanned for geometry at most; a larger file is drawn in file order and says so.
MAX_SCANNED = 2_000_000

SAMPLE_FORMATS = {
    1: "4-byte IBM float",
    2: "4-byte integer",
    3: "2-byte integer",
    5: "4-byte IEEE float",
    6: "8-byte IEEE float",
    8: "1-byte integer",
    10: "4-byte unsigned integer",
}


def main() -> None:
    args = arguments(__doc__ or "")
    try:
        import numpy as np
        import segyio
    except ImportError as error:
        fail(
            f"Drawing seismic needs segyio and numpy in the workbench Python ({error.name} is missing)."
        )

    path = args.path
    su = path.lower().endswith(".su")
    limits: list[str] = []
    try:
        if su:
            opened = None
            for endian in ("big", "little"):
                try:
                    opened = segyio.su.open(path, ignore_geometry=True, endian=endian)
                    if opened.tracecount > 0 and len(opened.samples) > 0:
                        break
                    opened.close()
                    opened = None
                except (OSError, ValueError, RuntimeError, OverflowError):
                    opened = None
            if opened is None:
                fail("This file does not read as Seismic Unix in either byte order.")
            f = opened
        else:
            f = segyio.open(path, ignore_geometry=True)
    except SystemExit:
        raise
    except (OSError, ValueError, RuntimeError, OverflowError) as error:
        fail(f"This file does not read as SEG-Y: {error}")

    with f:
        n = f.tracecount
        ns = len(f.samples)
        if n == 0 or ns == 0:
            fail("The file holds no traces to draw.")
        dt_ms = (
            float(segyio.tools.dt(f)) / 1000.0
            if not su
            else float(f.header[0][segyio.TraceField.TRACE_SAMPLE_INTERVAL]) / 1000.0
        )
        timed = bool(dt_ms and dt_ms > 0)
        if not timed:
            dt_ms = 1.0
            limits.append(
                "No sample interval is recorded; the vertical axis is in samples."
            )
        delay = float(f.header[0][segyio.TraceField.DelayRecordingTime] or 0)

        inline = crossline = None
        if n <= MAX_SCANNED:
            inline = np.asarray(f.attributes(segyio.TraceField.INLINE_3D)[:])
            crossline = np.asarray(f.attributes(segyio.TraceField.CROSSLINE_3D)[:])
        else:
            limits.append(
                f"{n:,} traces is more than are scanned for geometry; the section is drawn in file order."
            )

        three_d = (
            inline is not None
            and len(np.unique(inline)) > 1
            and len(np.unique(crossline)) > 1
        )
        if three_d:
            lines = np.unique(inline)
            chosen = int(lines[len(lines) // 2])
            picked = np.flatnonzero(inline == chosen)
            x_label, x_values = "crossline", crossline[picked]
            order = np.argsort(x_values, kind="stable")
            picked, x_values = picked[order], x_values[order]
        else:
            chosen = None
            picked = np.arange(n)
            x_label, x_values = "trace", picked + 1

        shown = picked
        if len(picked) > MAX_TRACES:
            step = int(np.ceil(len(picked) / MAX_TRACES))
            shown = picked[::step]
            x_values = x_values[::step]
            limits.append(
                f"One trace in {step} is drawn ({len(shown):,} of {len(picked):,})."
            )
        sample_step = int(np.ceil(ns / MAX_SIDE)) if ns > MAX_SIDE else 1
        data = np.stack(
            [np.asarray(f.trace[int(i)], dtype="float64")[::sample_step] for i in shown]
        )
        if sample_step > 1:
            limits.append(f"One sample in {sample_step} is drawn.")

        format_code = (
            int(f.format) if hasattr(f, "format") and f.format is not None else None
        )
        text_header = ""
        if not su:
            try:
                text_header = segyio.tools.wrap(f.text[0]).splitlines()[0].strip()
            except (OSError, ValueError, RuntimeError, IndexError):
                text_header = ""

    finite = data[np.isfinite(data)]
    clip = float(np.percentile(np.abs(finite), 99)) if finite.size else 1.0
    if clip <= 0:
        clip = float(np.max(np.abs(finite))) if finite.size else 1.0
    if clip <= 0:
        clip = 1.0
    t0 = delay
    t1 = delay + (ns - 1) * dt_ms
    width = min(12.0, max(6.0, len(shown) / 120.0))
    fig, ax = figure(width, 5.2)
    ax.imshow(
        data.T,
        cmap="gray_r",
        vmin=-clip,
        vmax=clip,
        aspect="auto",
        interpolation="bilinear",
        extent=[float(x_values[0]), float(x_values[-1]), t1, t0],
    )
    ax.set_xlabel(x_label)
    ax.set_ylabel("time (ms)" if timed else "sample")
    name = os.path.basename(path)
    ax.set_title(
        f"{name} — inline {chosen}" if chosen is not None else name, fontsize=10
    )

    kind = "Seismic Unix" if su else "SEG-Y"
    what = (
        f"A 3D {kind} survey of {n:,} traces over {len(np.unique(inline)):,} inlines; the middle inline, "
        f"{chosen}, is drawn."
        if three_d
        else f"A {kind} section of {n:,} traces."
    )
    facts = {
        "traces": n,
        "samples per trace": ns,
        "sample interval (ms)": dt_ms,
        "record length (ms)": round((ns - 1) * dt_ms, 3),
        "traces drawn": len(shown),
        "amplitude clip (99th percentile)": clip,
    }
    if delay:
        facts["delay (ms)"] = delay
    if format_code in SAMPLE_FORMATS:
        facts["sample format"] = SAMPLE_FORMATS[format_code]
    if three_d:
        facts["inlines"] = f"{int(np.min(inline))}–{int(np.max(inline))}"
        facts["crosslines"] = f"{int(np.min(crossline))}–{int(np.max(crossline))}"
        facts["inline drawn"] = chosen
    if text_header:
        facts["text header"] = text_header
    limits.append(
        "Amplitudes are clipped at the 99th percentile of their magnitude; the traces themselves are unchanged."
    )
    emit(
        kind,
        f"{what} {ns:,} samples per trace at {dt_ms:g} ms.",
        facts,
        [
            {
                "png": png(fig),
                "caption": f"{name}: {'inline ' + str(chosen) if chosen is not None else 'section'}, amplitude in grey",
            }
        ],
        limits,
    )


if __name__ == "__main__":
    main()
