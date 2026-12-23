"""Generate the synthetic research example using only formulas and invented identifiers."""

import argparse
import hashlib
import json
import math
from pathlib import Path

OUTPUT = Path(__file__).resolve().parents[1] / "apps/reference-fixtures/research-run.reference.json"
BASINS = ("cobalt_basin", "amber_basin")
LEVELS = ([1900, 1850, 2000, 2100, 2200], [2956, 2955, 2957])
ONSET = [12.4, 28.4, 50.4]
SPEED = 4.25
DISTANCE = [round(t * SPEED, 2) for t in ONSET]
EPOCH = "2040-04-01"


def grid(basin):
    """A winding valley or bowl on a fictional island, using a geographic display frame."""
    south, west = [(18, -147.2), (20, -135.2)][basin]
    rows = []
    for j in range(96):
        y = (j - 48) / 48
        row = []
        for i in range(112):
            x = (i - 56) / 56
            if basin == 0:
                height = 1800 + 1400 * (x - 0.22 * math.sin(6 * y)) ** 2 + 380 * y * y
            else:
                height = 2856 + 820 * (x * x + y * y)
            row.append(round(height, 1))
        rows.append(row)
    return dict(case=BASINS[basin], crs="EPSG:4326", bounds=[south, west, south + .35, west + .4],
                from_call_ids=["call-7" if basin == 0 else "call-86"], z=rows, h=len(rows),
                w=len(rows[0]), min=min(map(min, rows)), max=max(map(max, rows)), decimation=1)


def wave(station, arrival):
    values = []
    for i in range(600):
        t = i / 10 - arrival
        signal = math.sin(7 * t) * math.exp(-t / 3) if t >= 0 else 0
        values.append(signal + 0.018 * math.sin(17 * t))
    peak = max(map(abs, values))
    return dict(key=f"XY.{station}..BHZ", station=station, rate=10, t0=EPOCH + "T00:00:00Z",
                peak_counts=round(1700 * peak), y=[round(v / peak, 4) for v in values],
                npts=len(values), decimation=1)


def climate(index):
    rain = [round(max(0, (8 - abs(i % 48 - 24)) * .2), 1) for i in range(168)]
    temp = [round(12 + 5 * math.sin((i - 8) * math.pi / 12) - index / 2, 1) for i in range(168)]
    return dict(start=EPOCH, end="2040-04-07", n=len(temp), decimation=1, precip=rain, temp=temp)


def survey():
    stations = []
    for i in range(26):
        distance = DISTANCE[i] if i < len(DISTANCE) else 100 + 41 * i
        theta = i * 2.4
        stations.append(dict(station=f"S{i+1:02}", network="XY", distance_km=distance,
                             latitude=round(18.175 + distance * math.cos(theta) / 111, 5),
                             longitude=round(-147 + distance * math.sin(theta) / 105.5, 5)))
    traces = [wave(station["station"], t) for station, t in zip(stations, ONSET + [37.6])]
    scenes = [dict(id=f"SIM-O{i}", date=f"2040-04-{i:02}", cloud_percent=7 * i) for i in range(1, 9)]
    radar = [dict(granule=f"SIM-R{i}", date=f"2040-04-{i:02}", track="SIM-A") for i in range(1, 5)]
    events = [dict(event_id="PULSE-A", time=EPOCH + "T00:00:00Z", magnitude=2.6)]
    return dict(stations=stations, optical=scenes, sar=radar, events=events), traces


def reservoir(index, level):
    # Idealized basin area increases linearly with depth. Integrating gives quadratic volume.
    depth = level - [1800, 2856][index]
    area = depth * [.08, .16][index]
    return dict(case=BASINS[index], level=level, area_km2=round(area, 3), Mm3=round(area * depth / 2, 3))


def fusion(volume):
    values, variances = [volume, 683], [256, 2500]
    labels = ["computed_impoundment_2956m", "scenario_midpoint"]
    args = dict(labels=labels, values=values, variances=variances, prior_mean=683, prior_variance=10000)
    variance = 1 / (sum(1 / v for v in variances) + 1 / args["prior_variance"])
    mean = variance * (sum(x / v for x, v in zip(values, variances)) + 683 / 10000)
    # Deliberately inconsistent reported weights exercise the independent precision check.
    return args, dict(fused_mean=round(mean, 4), fused_variance=round(variance, 6),
                      precision_weights={labels[0] + "@1": 1.6, labels[1] + "@1": .08},
                      max_pairwise_disagreement_sigma=round(abs(volume - 683) / math.sqrt(sum(variances)), 3),
                      abstained=False, abstain_threshold_sigma=3, flagged_pairs=[],
                      note="An abstained estimate should not be used.")


def fact(payload, schema="basin-finding", refs=None):
    content = json.dumps(payload, sort_keys=True).encode()
    key = hashlib.sha256(content).hexdigest()
    return dict(full_id=key, id=key[:12], schema=f"imbra://synthetic/{schema}/1",
                tags=["simulation"], payload=payload, references=refs or [])


def build():
    chain = []

    def call(modality, tool, args, result, ok=True):
        n = len(chain) + 1
        chain.append(dict(n=n, call_id=f"call-{n}", modality=modality, tool=tool, ok=ok,
                          args=args, result=result))

    catalogues, traces = survey()
    grids = [grid(i) for i in range(2)]
    tile = dict(crs="WGS 84 / UTM zone 6N|WGS 84", origin=[490000, 2020000],
                size=[512, 512], pixel=[32, -32], bands=8)
    similarity = [[round(1 / (1 + ((i-23)**2 + (j-31)**2) / 300), 4) for i in range(64)] for j in range(64)]
    for cutoff in [1, 2, 3]:
        call("catalogue", "fetch_event_catalog", dict(min_magnitude=cutoff),
             dict(events=[e for e in catalogues["events"] if e["magnitude"] >= cutoff]))

    def list_stations(limit):
        call("catalogue", "find_seismic_stations", dict(limit_km=limit),
             dict(stations=[s for s in catalogues["stations"] if s["distance_km"] <= limit]))

    list_stations(240)
    call("optical", "search_optical_scenes", {}, "Missing simulated scene date", False)
    call("sar", "search_sar_scenes", dict(start=EPOCH), dict(scenes=catalogues["sar"]))
    call("terrain", "describe_elevation_tile", dict(case=BASINS[0]), dict(bounds=grids[0]["bounds"]))
    call("embedding", "describe_embedding_tile", dict(case=BASINS[0]), tile)

    def wave_batch(tool, count, window):
        for i in range(count):
            trace = traces[i % len(traces)]
            call("seismic", tool, dict(key=trace["key"], window=window + i // 4),
                 dict(available=True, samples=trace["npts"], rate=trace["rate"]))

    def measure(i, band, ok=True):
        args = dict(key=traces[i]["key"], band=band)
        result = dict(onset_seconds_after_origin=(ONSET + [37.6])[i], peak_counts=traces[i]["peak_counts"])
        call("seismic", "measure_ground_motion", args, result if ok else "Filter outside passband", ok)

    def velocity(count):
        args = dict(distances_km=DISTANCE[:count], onset_times_s=ONSET[:count])
        result = dict(error="need at least 3 stations") if count < 3 else dict(apparent_velocity_km_s=SPEED)
        call("seismic", "apparent_velocity", args, result)

    wave_batch("fetch_waveform", 8, 1)
    wave_batch("decode_and_verify_waveform", 4, 1)
    list_stations(350)
    wave_batch("fetch_waveform", 8, 3)
    for i in range(4):
        measure(i, "ultrasonic", False)
    wave_batch("fetch_waveform", 2, 5)
    measure(0, "primary")
    measure(1, "primary")
    wave_batch("decode_and_verify_waveform", 2, 5)
    velocity(2)
    wave_batch("decode_and_verify_waveform", 4, 2)
    list_stations(600)
    list_stations(1200)
    wave_batch("fetch_waveform", 12, 6)
    wave_batch("decode_and_verify_waveform", 4, 6)
    measure(2, "primary")
    velocity(3)
    measure(3, "secondary")
    wave_batch("decode_and_verify_waveform", 8, 7)

    volumes = []

    def sweep(index):
        for level in LEVELS[index]:
            sample = reservoir(index, level)
            volumes.append(sample)
            call("terrain", "compute_impoundment", dict(case=BASINS[index], water_level_m=level),
                 dict(volume_Mm3=sample["Mm3"], lake_area_m2=sample["area_km2"] * 1e6))

    for i, field in enumerate(grids):
        if i:
            call("terrain", "describe_elevation_tile", dict(case=field["case"]), dict(bounds=field["bounds"]))
        for row in ([10, 20, 30, 40, 50, 60] if i == 0 else [48]):
            call("terrain", "elevation_at", dict(case=field["case"], row=row, col=56),
                 dict(elevation_m=field["z"][row][56]))
        call("terrain", "terrain_statistics", dict(case=field["case"]), dict(low=field["min"], high=field["max"]))
        sweep(i)
    args, estimate = fusion(volumes[5]["Mm3"])
    call("analysis", "fuse_estimates", args, estimate)
    weather = [climate(i) for i in range(10)]

    def forecasts(start, count):
        for i in range(start, start + count):
            weather[i]["from_call_ids"] = [f"call-{len(chain)+1}"]
            call("weather", "fetch_weather_series", dict(zone=i), weather[i])

    def summarize(start, count):
        for i in range(start, start + count):
            band = "precip" if i % 2 == 0 else "temp"
            values = weather[i // 2][band]
            call("weather", "summarise_series", dict(values=values, band=band),
                 dict(total=round(sum(values), 2), n=len(values)))

    forecasts(0, 1)
    call("optical", "search_optical_scenes", dict(start=EPOCH), dict(scenes=catalogues["optical"]))
    call("embedding", "embedding_similarity_sweep", dict(case=BASINS[0]), dict(peak=1.0))
    forecasts(1, 2)
    summarize(0, 4)
    forecasts(3, 5)
    summarize(4, 10)
    forecasts(8, 2)
    summarize(14, 2)

    items = [fact(dict(calibration=i), "control") for i in range(33)]
    writes, reads = [], []

    def store(item):
        items.append(item)
        call("knowledge", "store_knowledge_fact", dict(payload=item["payload"]), dict(item_id=item["full_id"]))
        writes.append(dict(n=len(chain), id=item["id"], already=False))

    store(fact(dict(scenario="Twin reservoirs"), "experiment"))
    for measure_row in volumes:
        store(fact(measure_row))
    refs = [item["full_id"] for item in items[-8:]]
    for item in items[-2:]:
        call("knowledge", "get_knowledge_fact", dict(item_id=item["full_id"]), item["payload"])
        reads.append(dict(n=len(chain), id=item["id"], found=True))
    call("optical", "search_optical_scenes", dict(max_cloud=15), dict(scenes=catalogues["optical"][:2]))
    sweep(1)
    call("analysis", "fuse_estimates", args, estimate)
    store(fact(dict(review="Check assumed precision weights before using this estimate.", references=refs),
               refs=refs))

    return dict(schema_version="1.0.0", fixture_id="synthetic-twin-reservoirs",
                note="Synthetic demonstration. All sites, signals, tools, findings and reviews are simulated.",
                chain=chain, terrain=dict(grids=grids, impoundment=volumes),
                seismic=dict(traces=traces), weather=dict(series=weather), catalogues=catalogues,
                embedding=dict(tile=tile, similarity=dict(v=similarity),
                               dem_same_grid=dict(z=[row[24:88] for row in grids[0]["z"][16:80]])),
                knowledge=dict(items=items,
                writes=writes, reads=reads), reasoning=report(chain, volumes[:8], catalogues, estimate))


def report(chain, volumes, catalogues, estimate):
    """Illustrate the difference between a measured value, a prior and an unsupported claim."""
    lines = ["# Twin reservoirs · Synthetic study", "",
             "How sensitive is stored volume to a change in water level? These fictional sites use "
             "an idealized area curve. All measurements and checks are simulated.", "",
             "## Storage curves", "", "| Basin | Level (m) | Area (km²) | Volume (Mm³) |",
             "| --- | ---: | ---: | ---: |"]
    supported = []
    for v in volumes:
        lines.append(f'| {v["case"]} | {v["level"]} | {v["area_km2"]} | {v["Mm3"]} |')
        supported.append(f'At {v["level"]} m, {v["case"]} holds {v["Mm3"]} Mm³.')
    lines += ["", "## Simulated sensor network", "", "| Station | Latitude | Longitude | Distance (km) |",
              "| --- | ---: | ---: | ---: |"]
    for s in catalogues["stations"]:
        lines.append(f'| {s["station"]} | {s["latitude"]} | {s["longitude"]} | {s["distance_km"]} |')
    lines += ["", "## Sky cover", "", "| Scene | Cloud (%) |", "| --- | ---: |"]
    for scene in catalogues["optical"]:
        lines.append(f'| {scene["id"]} | {scene["cloud_percent"]} |')
        supported.append(f'{scene["id"]} has {scene["cloud_percent"]}% cloud cover.')
    supported += [f'{s["station"]} is {s["distance_km"]} km from the pulse.' for s in catalogues["stations"][:6]]
    unsupported = [f'At {v["level"]} m, {v["case"]} has a surveyed {quantity}.'
                   for v in volumes for quantity in ["shoreline", "spillway"]]
    lines += ["", "## Uncertainty", "",
              f'The combined estimate for Amber is **{estimate["fused_mean"]} Mm³**. '
              "The 683 Mm³ midpoint is an input assumption. The stated weights disagree with the variances.",
              "", "## Review required", "",
              "The claim that all sampled levels have surveyed shorelines and spillways lacks evidence. "
              "The draft also asserts gauges rose by 55.41, 16.61, 13.81 and 16.51 cm. "
              "No gauge readings support those numbers. Reject the draft pending measurements."]
    plan = []
    for c in chain[:35]:
        plan.append(dict(n=c["n"], text=f'Run {c["tool"]} for sample {c["n"]}.', call_ids=[c["call_id"]]))
    missing = ["survey_shoreline", "locate_spillway"]
    tasks = ["Check the reference clock.", *missing]
    tasks.extend(f'Review {s["station"]} {aspect}.' for s in catalogues["stations"]
                 for aspect in ["orientation", "sensitivity", "clock drift"])
    for text in tasks:
        plan.append(dict(n=len(plan) + 1, text=text))
    claims = [dict(claim_id=f"claim-{i+1}", text=text, supported=i < len(supported))
              for i, text in enumerate(supported + unsupported)]
    return dict(plan=plan, n_plan=len(plan), tools_available=missing, claims=claims, answer="\n".join(lines),
                verdict_passed=False, elapsed_seconds=1120, stopped_reason="verifier_rejected",
                decision=dict(hazard_level="REVIEW_SIMULATION", confidence_0_to_1=.68,
                              reason="Only the analytic storage curves were tested.",
                              key_uncertainty="No surveyed shoreline",
                              most_informative_next_observation="Check an independent gauge."))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    data = (json.dumps(build(), separators=(",", ":"), ensure_ascii=False, allow_nan=False) + "\n").encode()
    if parser.parse_args().check:
        if OUTPUT.read_bytes() != data:
            raise SystemExit("Regenerate the synthetic research example with tools/generate_research.py")
    else:
        OUTPUT.write_bytes(data)
