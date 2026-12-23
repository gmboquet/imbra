"""Plot vector features in their native coordinates."""

from __future__ import annotations

import os

from _common import arguments, emit, fail, figure, png

MAX_FEATURES = 20_000


def main() -> None:
    args = arguments(__doc__ or "")
    try:
        import geopandas as gpd
        import pyogrio
    except ImportError as error:
        fail(
            f"Drawing vector data needs geopandas and pyogrio in the workbench Python ({error.name} is missing)."
        )
    path = args.path
    name = os.path.basename(path)
    limits = []
    try:
        listed = [(str(row[0]), str(row[1] or "")) for row in pyogrio.list_layers(path)]
    except (OSError, ValueError, RuntimeError) as error:
        fail(f"This file does not open as vector data: {error}")
    layers = [name for name, _ in listed]
    kind_of = dict(listed)
    counts = {}
    for layer in layers:
        try:
            counts[layer] = int(
                pyogrio.read_info(path, layer=layer).get("features") or 0
            )
        except (OSError, ValueError, RuntimeError):
            counts[layer] = 0
    # Areas first, then lines, then points, then the most features: in a geological package the units
    # are the polygons, and a denser layer of grid lines or labels is not what the file is about.
    rank = lambda l: (
        2
        if "polygon" in kind_of.get(l, "").lower()
        else 1
        if "line" in kind_of.get(l, "").lower()
        else 0
    )
    layer = max(
        (l for l in layers if counts.get(l, 0) > 0),
        key=lambda l: (rank(l), counts.get(l, 0)),
        default=None,
    )
    if layer is None:
        fail("The file holds no layer to draw.")
    total = counts.get(layer, 0)
    try:
        frame = gpd.read_file(
            path, layer=layer, max_features=MAX_FEATURES, engine="pyogrio"
        )
    except (OSError, ValueError, RuntimeError) as error:
        fail(f"The layer {layer} could not be read: {error}")
    if len(frame) == 0:
        fail(f"The layer {layer} holds no features.")
    if total > len(frame):
        limits.append(f"The first {len(frame):,} of {total:,} features are drawn.")
    frame = frame[frame.geometry.notna()]
    kinds = sorted(set(frame.geometry.geom_type))
    fig, ax = figure(8.0, 6.0)
    polygons = frame[frame.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
    lines = frame[
        frame.geometry.geom_type.isin(["LineString", "MultiLineString", "LinearRing"])
    ]
    points = frame[frame.geometry.geom_type.isin(["Point", "MultiPoint"])]
    if len(polygons):
        polygons.plot(ax=ax, facecolor="#cfe3d4", edgecolor="#2f5d50", linewidth=0.5)
    if len(lines):
        lines.plot(ax=ax, color="#1f4e79", linewidth=0.8)
    if len(points):
        points.plot(ax=ax, color="#b03a2e", markersize=6)
    crs = frame.crs.to_string() if frame.crs is not None else None
    geographic = bool(frame.crs is not None and frame.crs.is_geographic)
    ax.set_xlabel("longitude" if geographic else "x")
    ax.set_ylabel("latitude" if geographic else "y")
    ax.set_aspect("equal" if not geographic else "auto")
    ax.set_title(f"{name}: {layer}" if len(layers) > 1 else name, fontsize=10)
    minx, miny, maxx, maxy = frame.total_bounds
    columns = [c for c in frame.columns if c != frame.geometry.name]
    facts = {
        "features": total or len(frame),
        "geometry": ", ".join(kinds),
        "reference system": crs or "not stated",
        "bounds": f"{minx:.6g}, {miny:.6g} to {maxx:.6g}, {maxy:.6g}",
    }
    if len(layers) > 1:
        facts["layers"] = ", ".join(f"{l} ({counts.get(l, 0):,})" for l in layers[:10])
        facts["layer drawn"] = layer
    if columns:
        facts["attributes"] = ", ".join(str(c) for c in columns[:12]) + (
            " …" if len(columns) > 12 else ""
        )
        first = frame.iloc[0]
        facts["first feature"] = "; ".join(f"{c}={first[c]}" for c in columns[:6])[:280]
    if crs is None:
        limits.append(
            "The file states no reference system; the axes are its raw coordinates."
        )
    emit(
        f"vector ({os.path.splitext(name)[1].lstrip('.').upper() or 'vector'})",
        f"{facts['features']:,} {', '.join(kinds).lower()} feature{'s' if facts['features'] != 1 else ''}"
        + (f" in layer {layer}" if len(layers) > 1 else "")
        + (f", in {crs}." if crs else "."),
        facts,
        [{"png": png(fig), "caption": f"{name}: {len(frame):,} features"}],
        limits,
    )


if __name__ == "__main__":
    main()
