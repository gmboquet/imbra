"""Preview a numerical slice from NetCDF, HDF5 or GRIB data."""

from __future__ import annotations

import os

from _common import MAX_SIDE, arguments, emit, fail, figure, png


def attribute(attrs, name):
    value = attrs.get(name)
    if value is None:
        return None
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    try:
        import numpy as np

        if isinstance(value, np.ndarray):
            if value.dtype.kind in "SO":
                return b"".join(
                    v if isinstance(v, bytes) else str(v).encode()
                    for v in value.ravel()
                ).decode("utf-8", "replace")
            return value.ravel()[0].item() if value.size == 1 else value.tolist()
    except ImportError:
        pass
    return value


def from_hdf(path):
    import h5py
    import numpy as np

    arrays = []
    with h5py.File(path, "r") as f:

        def visit(name, node):
            if (
                isinstance(node, h5py.Dataset)
                and node.dtype.kind in "iuf"
                and node.ndim >= 2
            ):
                arrays.append((node.size, name))

        f.visititems(visit)
        if not arrays:
            fail("No numeric array with two or more dimensions is in this file.")
        names = [name for _, name in sorted(arrays, reverse=True)]
        chosen = names[0]
        node = f[chosen]
        index = tuple([0] * (node.ndim - 2)) + (slice(None), slice(None))
        rows, cols = node.shape[-2], node.shape[-1]
        step = max(1, int(np.ceil(max(rows, cols) / MAX_SIDE)))
        index = index[:-2] + (slice(None, None, step), slice(None, None, step))
        data = np.asarray(node[index], dtype="float64")
        attrs = dict(node.attrs)
        # A NetCDF-4 dimension is a scale attached to the variable; its name is the scale's.
        dims = (
            [
                str(d.label or (d[0].name.rsplit("/", 1)[-1] if len(d) else f"dim{i}"))
                for i, d in enumerate(node.dims)
            ]
            if hasattr(node, "dims")
            else []
        )
        return {
            "variable": chosen,
            "shape": tuple(node.shape),
            "data": data,
            "attrs": attrs,
            "dims": dims,
            "others": names[1:8],
            "step": step,
            "leading": node.ndim - 2,
        }


def from_netcdf3(path):
    import numpy as np
    from scipy.io import netcdf_file

    with netcdf_file(path, "r", mmap=False) as f:
        candidates = [
            (np.prod(v.shape), name)
            for name, v in f.variables.items()
            if len(v.shape) >= 2
            and v.data.dtype.kind in "iuf"
            and name not in f.dimensions
        ]
        if not candidates:
            fail("No numeric variable with two or more dimensions is in this file.")
        names = [name for _, name in sorted(candidates, reverse=True)]
        chosen = names[0]
        v = f.variables[chosen]
        rows, cols = v.shape[-2], v.shape[-1]
        step = max(1, int(np.ceil(max(rows, cols) / MAX_SIDE)))
        index = tuple([0] * (len(v.shape) - 2)) + (
            slice(None, None, step),
            slice(None, None, step),
        )
        data = np.array(v.data[index], dtype="float64")
        attrs = {k: v._attributes[k] for k in v._attributes}
        return {
            "variable": chosen,
            "shape": tuple(v.shape),
            "data": data,
            "attrs": attrs,
            "dims": list(v.dimensions),
            "others": names[1:8],
            "step": step,
            "leading": len(v.shape) - 2,
        }


def from_grib(path):
    import numpy as np
    import rasterio

    with rasterio.open(path) as src:
        step = max(1, int(np.ceil(max(src.width, src.height) / MAX_SIDE)))
        out = (max(1, src.height // step), max(1, src.width // step))
        data = src.read(1, out_shape=out, masked=True).astype("float64").filled(np.nan)
        tags = src.tags(1)
        return {
            "variable": tags.get("GRIB_ELEMENT") or src.descriptions[0] or "band 1",
            "shape": (src.count, src.height, src.width),
            "data": data,
            "attrs": {
                "units": tags.get("GRIB_UNIT"),
                "long_name": tags.get("GRIB_COMMENT"),
                "valid time": tags.get("GRIB_VALID_TIME"),
                "reference time": tags.get("GRIB_REF_TIME"),
            },
            "dims": ["band", "y", "x"],
            "others": [f"{src.count} bands"] if src.count > 1 else [],
            "step": step,
            "leading": 1 if src.count > 1 else 0,
            "crs": str(src.crs) if src.crs else None,
        }


def main() -> None:
    args = arguments(__doc__ or "")
    try:
        import numpy as np
    except ImportError:
        fail("Drawing a grid needs numpy in the workbench Python.")
    path = args.path
    lower = path.lower()
    with open(path, "rb") as handle:
        magic = handle.read(8)
    try:
        if lower.endswith((".grib", ".grb", ".grib2", ".grb2")) or magic[:4] == b"GRIB":
            read, fmt = from_grib(path), "GRIB"
        elif magic[:8] == b"\x89HDF\r\n\x1a\n":
            read, fmt = from_hdf(path), "NetCDF-4 / HDF5"
        elif magic[:3] == b"CDF":
            read, fmt = from_netcdf3(path), "NetCDF (classic)"
        else:
            fail("This file is not HDF5, classic NetCDF or GRIB by its first bytes.")
    except SystemExit:
        raise
    except ImportError as error:
        fail(f"Reading this grid needs {error.name} in the workbench Python.")
    except (
        OSError,
        ValueError,
        RuntimeError,
        IndexError,
        TypeError,
        OverflowError,
    ) as error:
        fail(f"This grid could not be read: {error}")

    data = read["data"]
    attrs = read["attrs"]
    limits = []
    fill = next(
        (
            attribute(attrs, k)
            for k in ("_FillValue", "missing_value")
            if attribute(attrs, k) is not None
        ),
        None,
    )
    if isinstance(fill, (int, float)):
        data = np.where(data == fill, np.nan, data)
    scale, offset = attribute(attrs, "scale_factor"), attribute(attrs, "add_offset")
    if isinstance(scale, (int, float)):
        data = data * scale
    if isinstance(offset, (int, float)):
        data = data + offset
    finite = data[np.isfinite(data)]
    if finite.size == 0:
        fail(f"The slice of {read['variable']} drawn holds no finite values.")
    units = attribute(attrs, "units")
    long_name = attribute(attrs, "long_name") or attribute(attrs, "standard_name")
    name = os.path.basename(path)
    fig, ax = figure(8.5, 5.5)
    low, high = np.percentile(finite, [1, 99])
    image = ax.imshow(
        data,
        cmap="viridis",
        vmin=low,
        vmax=high,
        aspect="auto",
        interpolation="nearest",
    )
    bar = fig.colorbar(image, ax=ax, shrink=0.85)
    bar.set_label(f"{read['variable']}" + (f" ({units})" if units else ""))
    dims = read["dims"]
    if len(dims) >= 2:
        ax.set_ylabel(str(dims[-2]))
        ax.set_xlabel(str(dims[-1]))
    sliced = (
        f", first index of {read['leading']} leading dimension{'s' if read['leading'] != 1 else ''}"
        if read["leading"]
        else ""
    )
    ax.set_title(f"{name}: {read['variable']}{sliced}", fontsize=10)
    if read["step"] > 1:
        limits.append(f"One cell in {read['step']} along each axis is drawn.")
    if read["leading"]:
        leading = (
            ", ".join(str(d) for d in dims[: read["leading"]])
            or "the leading dimensions"
        )
        limits.append(
            f"Only index 0 of {leading} is drawn; the other slices are in the file."
        )
    limits.append(
        "Colours span the 1st to 99th percentile of the slice; values outside are drawn at the ends of the scale."
    )
    facts = {
        "variable drawn": read["variable"],
        "shape": " × ".join(str(n) for n in read["shape"]),
        "minimum": float(np.min(finite)),
        "maximum": float(np.max(finite)),
        "mean": float(np.mean(finite)),
    }
    if units:
        facts["units"] = units
    if long_name:
        facts["long name"] = long_name
    if dims:
        facts["dimensions"] = ", ".join(str(d) for d in dims)
    if read.get("others"):
        facts["other variables"] = ", ".join(str(o) for o in read["others"])
    for key in ("valid time", "reference time"):
        if attrs.get(key):
            facts[key] = attrs[key]
    if read.get("crs"):
        facts["reference system"] = read["crs"]
    emit(
        fmt,
        f"A {fmt} grid; {read['variable']} ({' × '.join(str(n) for n in read['shape'])}) is drawn"
        + (f", in {units}." if units else "."),
        facts,
        [
            {
                "png": png(fig),
                "caption": f"{name}: {read['variable']}"
                + (f" ({units})" if units else ""),
            }
        ],
        limits,
    )


if __name__ == "__main__":
    main()
