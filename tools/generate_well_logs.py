"""Build the synthetic well demo from a two-layer model with no external inputs."""

import argparse
import base64
import json
from pathlib import Path


OUTPUT = Path(__file__).resolve().parents[1] / "apps/reference-fixtures/well-logs.reference.json"
COLUMNS = ["Core", "Thin sections", "Microscopy", "Wireline logs", "Array sonic", "Marker picks"]
TOPS = ["Synthetic upper marker", "Synthetic lower marker"]


def inventory(well):
    """Use the same evidence for the well panel and its inventory matrix."""
    available = {"Marker picks": "Two synthetic picks", "Wireline logs": "PHIT"}
    if well == "A":
        available.update({"Core": "Six plugs", "Thin sections": "Two diagrams", "Wireline logs": "PHIT, GR"})
    items = {}
    for column in COLUMNS:
        source = f"Synthetic {well} inventory, {column}"
        if column in available:
            items[column] = {"state": "held", "source": source, "value": available[column]}
        elif well == "A" and column == "Microscopy":
            items[column] = {"state": "absent", "source": source + " excluded by design"}
        else:
            items[column] = {"state": "not-found", "source": "Searched " + source}
    return items


def well_logs(well, start):
    """Quarter-metre grid with a porous middle layer, small ripples and a log gap."""
    name = f"Synthetic {well}"
    prefix = f"SYN-{well}"
    datum = {"kind": "kelly-bushing", "elevationM": 128} if well == "A" else {"kind": "unstated"}
    depths = [start + i / 4 for i in range(193)]

    def porosity(i):
        layer = 16 if 48 <= i < 144 else 8
        ripple = abs(i % 24 - 12) * 0.25 + ((i * 7) % 11 - 5) * 0.12
        return round(layer + ripple + (1 if well == "B" else 0), 2)

    curves = [{
        "curveID": f"{prefix}-PHIT", "mnemonic": "PHIT", "label": "Log porosity",
        "unit": "%", "source": "log", "datum": datum, "depths": depths[::2],
        "values": [None if 84 <= i < 92 else porosity(i) for i in range(0, len(depths), 2)],
    }]
    if well == "A":
        plugs = [16, 64, 80, 112, 128, 176]
        curves.append({
            "curveID": f"{prefix}-CPOR", "mnemonic": "CPOR", "label": "Core porosity",
            "unit": "%", "source": "core",
            "datum": {"kind": "core-shifted", "elevationM": datum["elevationM"],
                      "note": "Synthetic core depths include a +0.5 m shift."},
            "depths": [depths[i] for i in plugs],
            "values": [round(porosity(i) + (i % 5 - 2) * 0.3, 2) for i in plugs],
            "candidates": [
                {"name": "Method", "value": "Helium porosimetry", "locator": "Synthetic A method field"},
                {"name": "Pressure", "value": "Ambient", "locator": "Synthetic A conditions field"},
            ],
        })
        curves.append({
            "curveID": f"{prefix}-GR", "mnemonic": "GR", "label": "Gamma ray",
            "unit": "API", "source": "log", "datum": datum, "depths": depths,
            "values": [round(142 - 5 * porosity(i) + i % 9, 1) for i in range(len(depths))],
        })
    return {
        "wellID": prefix, "name": name, "inventory": inventory(well), "curves": curves,
        "tops": [{"name": marker, "md": start + offset} for marker, offset in zip(TOPS, (12, 36))],
        "topsNote": "Synthetic picks in metres along the borehole.",
    }


def matrices(wells, core):
    claims = []
    for i, kind in enumerate(("cited", "measured")):
        depth = core["depths"][i]
        source = f"Synthetic A plug {i + 1}"
        if kind == "cited":
            source = f"Synthetic summary of {source}"
        claims.append({
            "rowID": f"SYN-PLUG-{i + 1}", "label": f"Synthetic A at {depth:g} m",
            "cells": {"Porosity": {"state": "held", "kind": kind, "source": source,
                                    "value": f'{core["values"][i]:g}%'}},
        })
    # The last claim and the permeability column intentionally lack supporting evidence.
    claims.append({"rowID": "SYN-UNSUPPORTED", "label": "Synthetic B matches A", "cells": {}})
    return [
        {
            "matrixID": "SYN-INVENTORY", "title": "Synthetic well inventory", "rowsAre": "well",
            "searched": ["Synthetic A inventory", "Synthetic B inventory"], "columns": COLUMNS,
            "rows": [{"rowID": w["wellID"], "label": w["name"], "cells": w["inventory"]} for w in wells],
        },
        {
            "matrixID": "SYN-CLAIMS", "title": "Synthetic core evidence", "rowsAre": "statement",
            "searched": ["Synthetic core table"], "columns": ["Porosity", "Permeability"], "rows": claims,
        },
    ]


def diagram(core, index):
    """Draw a schematic grid of voids representing the plug's approximate porosity."""
    width, height = 240, 160
    # The field contains 6 x 4 cells. Each ellipse occupies the same area fraction.
    fraction = core["values"][index] / 100
    vertical = 7
    horizontal = round(40 * 40 * fraction / (3.14159 * vertical), 2)
    ellipses = []
    for i in range(24):
        x = 20 + i % 6 * 40 + (i * 3 % 7 - 3)
        y = 20 + i // 6 * 40 + (i * 5 % 9 - 4)
        angle = (i * 13 + index * 11) % 90 - 45
        ellipses.append(
            f'<ellipse cx="{x}" cy="{y}" rx="{horizontal}" ry="{vertical}" '
            f'transform="rotate({angle} {x} {y})" fill="#204853"/>'
        )
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">'
        '<rect width="100%" height="100%" fill="#ebd8af"/>' + "".join(ellipses) + '</svg>'
    )
    return {
        "imageID": f"SYN-DIAGRAM-{index + 1}", "kind": "figure",
        "label": f"Synthetic A pore diagram {index + 1}",
        "url": "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode(),
        "depthM": core["depths"][index], "sample": f"SYN-PLUG-{index + 1}",
        "scale": {"micronsPerPixel": 1, "from": "Synthetic diagram grid"},
        "caption": "Dark ellipses illustrate the simulated pore fraction.",
        "source": "Synthetic A core model",
    }


def section():
    """Two opposite-polarity reflections on a dipping two-way time section."""
    times = range(840, 921, 2)
    upper = [864 + (x - 8) / 2 for x in range(32)]
    lower = [time + 20 + (x - 8) / 4 for x, time in enumerate(upper)]
    pulse = [1, 0.81, 0.36, -0.14, -0.41, -0.35, -0.18, -0.08, -0.03]

    def wave(offset):
        distance = abs(offset)
        if distance >= len(pulse) - 1:
            return 0
        left = int(distance)
        return pulse[left] + (distance - left) * (pulse[left + 1] - pulse[left])

    return {
        "sectionID": "SYN-LINE", "label": "Synthetic reflection profile", "axis": "twt",
        "sampleInterval": times.step, "start": times.start,
        "traces": [[round(wave(t - a) - 0.75 * wave(t - b), 4) for t in times]
                   for a, b in zip(upper, lower)],
        "horizons": [{"name": name, "values": values, "pickedBy": "Synthetic model"}
                     for name, values in zip(TOPS, (upper, lower))],
        "source": "Synthetic pulse model in two-way time. No well tie has been applied.",
    }


def fixture():
    wells = [well_logs("A", 1200), well_logs("B", 1306)]
    core = wells[0]["curves"][1]
    return {
        "schema_version": "1.0.0", "fixture_id": "synthetic-well-logs",
        "note": "SYNTHETIC. All wells, readings, references and diagrams are invented for the demo.",
        "wells": wells,
        "matrices": matrices(wells, core),
        "images": [diagram(core, i) for i in range(2)],
        "sections": [section()],
        "gaps": [{
            "reportID": "SYN-DATUM", "question": "Can both synthetic wells be plotted relative to sea level?",
            "status": "needs-data", "attempted": ["Checked both synthetic logs for a depth reference."],
            "missingData": [{"name": "Synthetic B datum and elevation", "from": "Synthetic B log header",
                             "wouldResolve": "The vertical shift for the second well."}],
            "plan": ["Use measured depths until the second well has a defined reference."],
        }],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if the checked-in fixture differs.")
    args = parser.parse_args()
    content = (json.dumps(fixture(), indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode()
    if args.check:
        if not OUTPUT.is_file() or content != OUTPUT.read_bytes():
            parser.error("Rebuild the synthetic well fixture with python3 tools/generate_well_logs.py")
    else:
        OUTPUT.write_bytes(content)


if __name__ == "__main__":
    main()
