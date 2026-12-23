"""Plot SAC and miniSEED time series with station and channel details."""

from __future__ import annotations

import os
import struct

from _common import arguments, emit, fail, figure, png

MAX_POINTS = 20_000


def read_sac(path):
    import numpy as np

    with open(path, "rb") as handle:
        header = handle.read(632)
        if len(header) < 632:
            fail("The file is shorter than a SAC header.")
        for order in ("<", ">"):
            version = struct.unpack(order + "i", header[76 * 4 : 77 * 4])[0]
            if version in (6, 7):
                break
        else:
            fail(
                "The SAC header version is not 6 or 7 in either byte order, so this is not a SAC file."
            )
        floats = struct.unpack(order + "70f", header[:280])
        ints = struct.unpack(order + "40i", header[280:440])
        text = header[440:632]
        npts, delta, begin = ints[9], floats[0], floats[5]
        if npts <= 0 or not np.isfinite(delta) or delta <= 0 or not np.isfinite(begin):
            fail("The SAC header records no samples or no sample interval.")
        if npts * 4 > os.fstat(handle.fileno()).st_size - len(header):
            fail("The SAC trace is shorter than its declared sample count.")
        data = np.fromfile(handle, dtype=order + "f4", count=npts)
        if len(data) != npts:
            fail("The SAC file changed while loading its samples.")
    word = lambda offset, size=8: (
        text[offset : offset + size].decode("ascii", "replace").strip().strip("\x00")
    )
    labels = {"station": word(0), "network": word(168), "channel": word(160)}
    return {
        "data": data,
        "delta": float(delta),
        "begin": float(begin),
        "start": f"{ints[0]}-{ints[1]:03d} {ints[2]:02d}:{ints[3]:02d}:{ints[4]:02d}.{ints[5]:03d}"
        if ints[0] > 0
        else None,
        "labels": {k: v for k, v in labels.items() if v and v != "-12345"},
    }


def read_mseed(path):
    try:
        from obspy import read
    except ImportError:
        fail(
            "miniSEED is compressed (Steim) and is read through ObsPy, which the workbench Python does not have."
        )
    stream = read(path, format="MSEED")
    trace = stream[0]
    return {
        "data": trace.data.astype("float64"),
        "delta": float(trace.stats.delta),
        "begin": 0.0,
        "start": str(trace.stats.starttime),
        "labels": {
            "station": trace.stats.station,
            "network": trace.stats.network,
            "channel": trace.stats.channel,
        },
        "traces": len(stream),
    }


def main() -> None:
    args = arguments(__doc__ or "")
    try:
        import numpy as np
    except ImportError:
        fail("Drawing a waveform needs numpy in the workbench Python.")
    path = args.path
    lower = path.lower()
    read = (
        read_mseed(path) if lower.endswith((".mseed", ".miniseed")) else read_sac(path)
    )
    data = read["data"]
    limits = []
    step = max(1, int(np.ceil(len(data) / MAX_POINTS)))
    shown = data[::step]
    if step > 1:
        limits.append(
            f"One sample in {step} is drawn; the peaks between them are in the file."
        )
    time = read["begin"] + np.arange(len(shown)) * read["delta"] * step
    name = os.path.basename(path)
    fig, ax = figure(10.0, 3.6)
    ax.plot(time, shown, color="#1f3a5f", linewidth=0.6)
    ax.set_xlabel("time (s)" + (f" from {read['start']}" if read.get("start") else ""))
    ax.set_ylabel("amplitude")
    label = ".".join(
        v
        for v in (
            read["labels"].get("network"),
            read["labels"].get("station"),
            read["labels"].get("channel"),
        )
        if v
    )
    ax.set_title(f"{name}" + (f" — {label}" if label else ""), fontsize=10)
    finite = data[np.isfinite(data)]
    facts = {
        "samples": len(data),
        "sample interval (s)": read["delta"],
        "duration (s)": round(len(data) * read["delta"], 6),
        "minimum": float(np.min(finite)) if finite.size else "none",
        "maximum": float(np.max(finite)) if finite.size else "none",
    }
    facts.update({k: v for k, v in read["labels"].items() if v})
    if read.get("start"):
        facts["start"] = read["start"]
    if read.get("traces", 1) > 1:
        facts["traces in file"] = read["traces"]
        limits.append(f"The first of {read['traces']} traces is drawn.")
    fmt = "miniSEED" if lower.endswith((".mseed", ".miniseed")) else "SAC"
    emit(
        fmt,
        f"A {fmt} waveform of {len(data):,} samples at {1 / read['delta']:g} Hz"
        + (f" from {label}." if label else "."),
        facts,
        [{"png": png(fig), "caption": f"{name}: amplitude against time"}],
        limits,
    )


if __name__ == "__main__":
    main()
