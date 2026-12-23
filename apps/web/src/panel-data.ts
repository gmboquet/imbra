import {
  chip,
  element,
  emptyState,
  formatCell,
  formatNumber,
  label,
  type PanelContext,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { largestOf, peakOf } from "./extent.js";
import { numberOrNull } from "./read-number.js";
import {
  bandPass,
  cellAt,
  cellPosition,
  decimationFor,
  drawRaster,
  drawSeries,
  drawWaveform,
  fitCanvas,
  frameOf,
  context2d,
  project,
  themeColour,
  type RampName,
  type RasterView,
} from "./panel-render.js";
import type { Renderable } from "./research-run.js";
import type { Selection } from "./selection.js";
import { rasterWidthKilometres } from "./raster-scale.js";

/**
 * One family of data panels, with a renderer per modality.
 *
 * Chosen by what the data *is*, never from a menu of chart types. A waveform is not a raster is not a
 * table, and the mistake this replaces is a workspace that offers "bar / line / scatter" and leaves the
 * reader to decide that a seismogram is a line chart — which it is, in the sense that a photograph is a
 * rectangle.
 *
 * Every renderer here publishes a selection on user action and reacts to one, and every one of them
 * says what it decimated. A decimated view that does not say so is a lie about resolution, and it is a
 * lie the reader has no way of detecting from the picture.
 */

interface Instance {
  redraw(): void;
  react(selection: Selection): void;
  subtitle(): string;
}

export const dataPanel: PanelDefinition = {
  type: "data",
  get name() { return t("panel.data"); },
  minWidth: 220,
  minHeight: 140,
  expresses: ["call", "region", "timeRange"],
  mount(body, context) {
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage");
    body.append(toolbar, stage);

    const run = context.run;
    const sources = run?.renderables ?? [];
    let current = pickSource(sources, context.params);
    let instance: Instance | null = null;

    const picker = document.createElement("select");
    picker.className = "wb-select";
    picker.setAttribute("aria-label", t("panels.whichData"));
    /*
     * A placeholder when nothing is chosen, so the control does not show a choice that was not made.
     *
     * With no source of the requested kind, no option was selected, and a browser then shows the first
     * one as selected — "Vertical-component ground motion · waveform" above a body saying the run has no
     * series. Choosing that option fired no change, because the control already believed it was chosen.
     */
    if (current === null && sources.length > 0) {
      const none = document.createElement("option");
      none.value = "";
      none.textContent = t("panels.nothingOfThisKindChoose");
      none.selected = true;
      none.disabled = true;
      picker.append(none);
    }
    for (const source of sources) {
      const option = document.createElement("option");
      option.value = source.id;
      option.textContent = `${source.label} · ${source.kind}`;
      if (source.id === current?.id) option.selected = true;
      picker.append(option);
    }
    toolbar.append(picker);

    const controls = element("div", "wb-toolbar-controls");
    toolbar.append(controls);

    const build = (): void => {
      stage.replaceChildren();
      stage.classList.remove("wb-table-stage", "is-linked");
      controls.replaceChildren();
      instance = current === null ? null : buildRenderer(current, stage, controls, context);
      /*
       * Shown the selection that stands. A renderer learns the selection by being told of a change,
       * and a new one — a different source picked from the list — was told of none: brush a time
       * range, switch source and back, and the table read "3 rows" while the bus still held the range.
       */
      if (instance !== null && context.bus.selection !== null) instance.react(context.bus.selection);
      if (instance === null) {
        // Name the kind that is missing when one was asked for. "This run published no data" is
        // wrong on a run carrying four other kinds, and it is what the reader sees in the Data
        // preset's pane for a modality this run does not have.
        const wanted = typeof context.params["view"] === "string" ? context.params["view"] : "";
        stage.append(
          emptyState(
            run === null
              ? t("panels.noRunIsLoadedSo2")
              : wanted !== "" && sources.length > 0
                ? t("panels.thisRunPublishedNothingOf", { wanted }) +
                  t("panels.and", { join: [...new Set(sources.map((source) => source.kind))].sort().join(", ") }) +
                  t("panels.showingOneOfThoseHere")
                : (run.absences["data"] ?? t("panels.thisRunPublishedNoData")),
          ),
        );
      }
    };

    picker.addEventListener("change", () => {
      current = sources.find((source) => source.id === picker.value) ?? null;
      context.setParams({ ...context.params, source: current?.id ?? "" });
      build();
    });

    build();

    return {
      subtitle: () => instance?.subtitle() ?? (current?.label ?? "nothing to draw"),
      react: (selection) => instance?.react(selection),
      resize: () => instance?.redraw(),
      compact: () =>
        current === null ? "No data" : `${current.label} — widen to draw ${current.kind}`,
    };
  },
};

/**
 * Which renderable a panel opens on.
 *
 * A stored source id wins, then a requested kind, then the first thing there is. The middle step is
 * what makes the *Data* preset meaningful: four panels asking for four different kinds get four
 * different views rather than four copies of whatever happened to be first.
 */
function pickSource(sources: readonly Renderable[], params: Record<string, unknown>): Renderable | null {
  const stored = typeof params["source"] === "string" ? params["source"] : "";
  const byID = sources.find((source) => source.id === stored);
  if (byID) return byID;
  const wanted = typeof params["view"] === "string" ? params["view"] : "";
  if (wanted !== "") {
    /*
     * A named kind the run has none of is an absence, not a reason to show something else.
     *
     * Falling back to the first source made the *Data* preset draw the same thing twice: the
     * reference run carries waveform, raster, table and vector and no series, so the pane asking for
     * a series showed the waveform — two panes, identical title bars, the same picture, under a
     * preset described as one panel per modality. The comment above says the middle step exists so
     * that does not happen.
     */
    return sources.find((source) => source.kind === wanted) ?? null;
  }
  return sources[0] ?? null;
}

function buildRenderer(
  source: Renderable,
  stage: HTMLElement,
  controls: HTMLElement,
  context: PanelContext,
): Instance | null {
  switch (source.kind) {
    case "waveform":
      return waveformRenderer(source, stage, controls, context);
    case "raster":
      return rasterRenderer(source, stage, controls, context);
    case "series":
      return seriesRenderer(source, stage, controls, context);
    case "table":
      return tableRenderer(source, stage, controls, context);
    case "vector":
      return vectorRenderer(source, stage, controls, context);
  }
}

const canvasIn = (stage: HTMLElement): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.className = "wb-canvas";
  stage.append(canvas);
  return canvas;
};

const sizeOf = (node: HTMLElement, fallbackH = 160): { width: number; height: number } => {
  const width = typeof node.clientWidth === "number" && node.clientWidth > 0 ? node.clientWidth : 320;
  const height = typeof node.clientHeight === "number" && node.clientHeight > 0 ? node.clientHeight : fallbackH;
  return { width, height };
};

/* ----------------------------------------------------------------------------------- the waveform */

function waveformRenderer(
  source: Extract<Renderable, { kind: "waveform" }>,
  stage: HTMLElement,
  controls: HTMLElement,
  context: PanelContext,
): Instance {
  const canvas = canvasIn(stage);
  const lanes = element("div", "wb-lanes");
  stage.append(lanes);
  let low = 0;
  let high = 0;
  let highlight: string | null = null;

  const bandControl = (name: string, initial: number, onChange: (value: number) => void): void => {
    const wrap = element("label", "wb-field");
    wrap.append(label(name));
    const input = document.createElement("input");
    input.type = "number";
    input.className = "wb-input";
    input.value = String(initial);
    input.min = "0";
    input.step = "0.05";
    input.addEventListener("change", () => {
      /*
       * A negative corner frequency is refused, not folded to zero.
       *
       * `Number(value) || 0` turned -3 into 0, so `asked` was false, no filter was requested, no
       * NOT FILTERED chip appeared and the subtitle showed no band — the renderer silently doing
       * nothing in the one case its own comment says must be reported.
       */
      const read = numberOrNull(input.value);
      onChange(read === null || read < 0 ? 0 : read);
      if (read !== null && read < 0) input.value = "0";
      draw();
    });
    wrap.append(input);
    controls.append(wrap);
  };
  bandControl("high-pass Hz", low, (value) => {
    low = value;
  });
  bandControl("low-pass Hz", high, (value) => {
    high = value;
  });

  /** Traces whose filter could not be applied, so the picture does not pass for a filtered one. */
  const unfiltered = new Set<string>();
  const filtered = (): Array<{ key: string; samples: number[] }> => {
    unfiltered.clear();
    return source.traces.map((trace) => {
      /*
       * A filter that cannot be applied is reported, not silently skipped.
       *
       * `bandPass` returns the samples unchanged when the rate is unknown or the cutoff is past
       * Nyquist, so a reader who set a corner frequency saw an unfiltered picture that looks exactly
       * like a filtered one.
       */
      const rate = (trace.sampleRate ?? 0) / Math.max(1, trace.decimation);
      const asked = low > 0 || high > 0;
      const usable = rate > 0 && (low === 0 || low < rate / 2) && (high === 0 || high < rate / 2);
      if (asked && !usable) unfiltered.add(trace.key);
      const applied = asked && usable ? bandPass(trace.samples, rate, low, high) : trace.samples;
      // Folded: a decoded waveform is hundreds of thousands of samples, past the argument limit.
    const peak = Math.max(peakOf(applied) ?? 0, 1e-9);
      return { key: trace.key, samples: applied.map((sample) => sample / peak) };
    });
  };

  /*
   * A gutter the labels own.
   *
   * They used to be absolutely positioned across the full width, so on a station that actually shook
   * the station name and its true peak sat in the middle of the signal — over the one part of the
   * picture somebody opened the panel to see. Narrow panes get a narrower gutter rather than none,
   * because a label pushed off the edge is worse than a short trace.
   */
  const gutterFor = (width: number): number => Math.max(64, Math.min(132, Math.round(width * 0.22)));

  const draw = (): void => {
    const { width, height } = sizeOf(stage);
    const gutter = gutterFor(width);
    drawWaveform(canvas, filtered(), {
      width,
      height,
      gutter,
      trace: themeColour(stage, "--accent", "#0d7a5a"),
      line: themeColour(stage, "--text", "#15201c"),
      axis: themeColour(stage, "--border", "#e2e6e3"),
      highlight,
    });
    lanes.replaceChildren();
    const laneHeight = height / Math.max(1, source.traces.length);
    for (const [index, trace] of source.traces.entries()) {
      const lane = element("div", "wb-lane");
      lane.style.top = `${index * laneHeight}px`;
      lane.style.height = `${laneHeight}px`;
      lane.style.width = `${gutter - 6}px`;
      lane.dataset["traceKey"] = trace.key;
      const name = element("span", "wb-lane-name", trace.station);
      lane.append(name, element("span", "wb-lane-channel", trace.key));
      // The true peak, beside a trace that has been scaled to fill its lane. Without it, six stations
      // that differ by two orders of magnitude all look the same size.
      lane.append(
        element(
          "span",
          "wb-lane-peak",
          trace.peak === null ? t("panels.peakNotStated") : `${formatNumber(trace.peak)} ${trace.peakUnits}`,
        ),
      );
      if (trace.decimation > 1) lane.append(chip(`1:${trace.decimation}`, "warn"));
      // Beside the trace it applies to, because a band-pass that did not happen looks exactly like
      // one that did: the reader set a corner frequency and is owed the fact that it was not used.
      if (unfiltered.has(trace.key)) {
        const why = chip("NOT FILTERED", "bad");
        why.setAttribute("title", trace.sampleRate === null || trace.sampleRate <= 0
          ? t("panels.thisTraceStatesNoSample")
          : t("panels.theCornerFrequencyIsAt")
            + t("panels.noBandToPass"));
        lane.append(why);
      }
      if (trace.key === highlight) lane.classList.add("is-selected");
      lane.addEventListener("click", () => {
        highlight = trace.key;
        context.bus.publish({ kind: "call", callID: source.fromCallIDs[0] ?? "" }, context.instanceID);
        draw();
      });
      lanes.append(lane);
    }
  };

  /**
   * Brushing a time range.
   *
   * Published as ISO instants rather than sample offsets, because the panels this filters — a scene
   * catalogue, a weather series — have no notion of this trace's samples. A trace with no start time
   * cannot publish one at all, and says so by not publishing rather than by publishing an epoch.
   */
  let brushFrom: number | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    brushFrom = event.offsetX;
  });
  canvas.addEventListener("pointerup", (event) => {
    const from = brushFrom;
    brushFrom = null;
    if (from === null || Math.abs(event.offsetX - from) < 4) return;
    const trace = source.traces[0];
    if (!trace || trace.startISO === null || trace.sampleRate === null) return;
    const { width } = sizeOf(stage);
    const seconds = (x: number): number =>
      ((x / Math.max(1, width)) * trace.samples.length * trace.decimation) / trace.sampleRate!;
    const start = new Date(trace.startISO).getTime();
    if (!Number.isFinite(start)) return;
    const a = Math.min(from, event.offsetX);
    const b = Math.max(from, event.offsetX);
    context.bus.publish(
      {
        kind: "timeRange",
        startISO: new Date(start + seconds(a) * 1000).toISOString(),
        endISO: new Date(start + seconds(b) * 1000).toISOString(),
      },
      context.instanceID,
    );
  });

  draw();
  return {
    redraw: draw,
    react: (selection) => {
      if (selection?.kind !== "call") return;
      highlight = source.fromCallIDs.includes(selection.callID) ? (source.traces[0]?.key ?? null) : null;
      draw();
    },
    subtitle: () => {
      /*
       * Both decimations, multiplied.
       *
       * The run decimated once when it extracted the trace and the canvas decimates again to fit the
       * pane, and only the product is true of the picture on screen. Reporting the first alone
       * understates how much of the signal the reader is not being shown.
       */
      const extracted = Math.max(largestOf(source.traces.map((trace) => trace.decimation)) ?? 1, 1);
      const drawn = decimationFor(
        Math.max(largestOf(source.traces.map((trace) => trace.samples.length)) ?? 1, 1),
        sizeOf(stage).width,
        1,
      );
      /*
       * The passband only where it was actually applied.
       *
       * This read `low`/`high` alone, so the title bar stated a band while every lane beneath it
       * carried a red NOT FILTERED chip — the panel contradicting itself in two places at once.
       */
      const asked = low > 0 || high > 0;
      const band = !asked ? ""
        : unfiltered.size === source.traces.length
          ? " · filter not applied to any trace"
          : ` · ${low || "0"}–${high || "∞"} Hz on the decimated trace` +
            (unfiltered.size > 0 ? `, not applied to ${unfiltered.size}` : "");
      return `${source.traces.length} traces · decimated 1:${extracted * drawn}${band}`;
    },
  };
}

/* ------------------------------------------------------------------------------------- the raster */

function rasterRenderer(
  source: Extract<Renderable, { kind: "raster" }>,
  stage: HTMLElement,
  controls: HTMLElement,
  context: PanelContext,
): Instance {
  const canvas = canvasIn(stage);
  const readout = element("div", "wb-readout");
  const scaleBar = element("div", "wb-scalebar");
  stage.append(readout, scaleBar);
  let view: RasterView | null = null;
  let rampName: RampName = source.label.toLowerCase().includes("elevation") ? "terrain" : "viridis";
  let hillshade = source.grid.units === "m";

  const rampPick = document.createElement("select");
  rampPick.className = "wb-select";
  rampPick.setAttribute("aria-label", t("panels.colourRamp"));
  for (const name of ["terrain", "viridis", "grey", "divergent"] as RampName[]) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    if (name === rampName) option.selected = true;
    rampPick.append(option);
  }
  rampPick.addEventListener("change", () => {
    rampName = rampPick.value as RampName;
    draw();
  });
  controls.append(rampPick);

  // Only offered where it means something. Hillshading a similarity field shades a number that has no
  // surface, which produces a convincing picture of terrain that is not there.
  if (source.grid.units === "m") {
    const shade = element("label", "wb-field");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = hillshade;
    box.addEventListener("change", () => {
      hillshade = box.checked;
      draw();
    });
    shade.append(box, label("hillshade"));
    controls.append(shade);
  }

  const draw = (): void => {
    const { width, height } = sizeOf(stage);
    view = drawRaster(canvas, source.grid, { width, height, ramp: rampName, hillshade });
    scaleBar.replaceChildren();
    const kmAcross = rasterWidthKilometres(source.grid);
    if (kmAcross !== null && kmAcross > 0 && view) {
      const barPx = Math.round(view.width / 4);
      scaleBar.append(element("span", "wb-scalebar-rule"), label(`${(kmAcross / 4).toFixed(1)} km`));
      scaleBar.style.width = `${barPx}px`;
    }
  };

  canvas.addEventListener("pointermove", (event) => {
    if (!view) return;
    const cell = cellAt(view, source.grid, event.offsetX, event.offsetY);
    if (!cell) {
      readout.textContent = "";
      return;
    }
    const at = cellPosition(source.grid, cell.row, cell.column);
    const units = source.grid.units ?? "";
    readout.textContent =
      `${cell.value === null ? t("panels.noData") : `${formatNumber(cell.value)} ${units}`.trim()}` +
      (at ? ` · ${at.lat.toFixed(4)}, ${at.lon.toFixed(4)}` : t("panels.notGeoreferenced"));
  });
  canvas.addEventListener("pointerleave", () => {
    readout.textContent = "";
  });

  let dragFrom: { x: number; y: number } | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    dragFrom = { x: event.offsetX, y: event.offsetY };
  });
  canvas.addEventListener("pointerup", (event) => {
    const from = dragFrom;
    dragFrom = null;
    if (!from || !view || source.grid.bounds === null || source.grid.crs === null) return;
    if (Math.abs(event.offsetX - from.x) < 4 && Math.abs(event.offsetY - from.y) < 4) return;
    const a = cellAt(view, source.grid, from.x, from.y);
    const b = cellAt(view, source.grid, event.offsetX, event.offsetY);
    if (!a || !b) return;
    const pa = cellPosition(source.grid, a.row, a.column);
    const pb = cellPosition(source.grid, b.row, b.column);
    if (!pa || !pb) return;
    context.bus.publish(
      {
        kind: "region",
        bbox: [
          Math.min(pa.lat, pb.lat),
          Math.min(pa.lon, pb.lon),
          Math.max(pa.lat, pb.lat),
          Math.max(pa.lon, pb.lon),
        ],
        crs: source.grid.crs,
      },
      context.instanceID,
    );
  });

  draw();
  return {
    redraw: draw,
    react: () => undefined,
    subtitle: () => {
      const grid = source.grid;
      const frame = grid.crs === null ? "no CRS stated" : grid.crs;
      const size = `${grid.width}×${grid.height}`;
      const range = `${formatNumber(grid.min)}–${formatNumber(grid.max)}${grid.units ? ` ${grid.units}` : ""}`;
      const cut = grid.decimation > 1 ? ` · decimated 1:${grid.decimation}` : "";
      return `${size} · ${range} · ${frame}${cut}`;
    },
  };
}

/* ------------------------------------------------------------------------------------- the series */

function seriesRenderer(
  source: Extract<Renderable, { kind: "series" }>,
  stage: HTMLElement,
  controls: HTMLElement,
  context: PanelContext,
): Instance {
  const canvas = canvasIn(stage);
  const legend = element("div", "wb-legend");
  stage.append(legend);
  let windows: Array<[number, number]> = [];

  const draw = (): void => {
    const { width, height } = sizeOf(stage);
    drawSeries(canvas, source.bands, {
      width,
      height,
      colours: [themeColour(stage, "--accent", "#0d7a5a"), themeColour(stage, "--warning", "#9a6100")],
      axis: themeColour(stage, "--border-strong", "#cdd4d0"),
      windowFill: themeColour(stage, "--accent-soft", "#e7f3ee"),
      windows,
    });
    legend.replaceChildren();
    for (const band of source.bands) {
      const item = element("span", "wb-legend-item");
      item.append(label(band.label), value(band.units ?? ""));
      legend.append(item);
    }
  };

  let brushFrom: number | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    brushFrom = event.offsetX;
  });
  canvas.addEventListener("pointerup", (event) => {
    const from = brushFrom;
    brushFrom = null;
    if (from === null || source.startISO === null || source.stepSeconds === null) return;
    if (Math.abs(event.offsetX - from) < 4) return;
    const { width } = sizeOf(stage);
    const points = Math.max(1, source.bands[0]?.values.length ?? 1);
    const start = new Date(source.startISO).getTime();
    if (!Number.isFinite(start)) return;
    const at = (x: number): string =>
      new Date(start + (x / Math.max(1, width)) * points * source.stepSeconds! * 1000).toISOString();
    const a = Math.min(from, event.offsetX);
    const b = Math.max(from, event.offsetX);
    windows = [[a / Math.max(1, width), b / Math.max(1, width)]];
    draw();
    context.bus.publish({ kind: "timeRange", startISO: at(a), endISO: at(b) }, context.instanceID);
  });

  draw();
  return {
    redraw: draw,
    react: () => undefined,
    subtitle: () => {
      const points = source.bands[0]?.values.length ?? 0;
      const cut = source.decimation > 1 ? ` · decimated 1:${source.decimation}` : "";
      const step = source.stepSeconds === null ? "no time base stated" : `${source.stepSeconds / 3600} h step`;
      return `${points} points · ${step}${cut}`;
    },
  };
}

/* -------------------------------------------------------------------------------------- the table */

/**
 * Virtualised rows use the panel's displayed row height.
 *
 * A run's scene catalogue is a few hundred rows and its chain is 137; neither needs virtualisation on
 * its own, and both get it because the panel is also where a 2,000-call run lands. Only the visible
 * window plus a few rows of margin exist in the DOM, held up by a spacer of the full height, so
 * scrolling is the browser's own and the panel never has to catch it.
 */
function tableRenderer(
  source: Extract<Renderable, { kind: "table" }>,
  stage: HTMLElement,
  controls: HTMLElement,
  context: PanelContext,
): Instance {
  stage.classList.add("wb-table-stage");
  const head = element("div", "wb-thead");
  const scroller = element("div", "wb-tbody");
  const spacer = element("div", "wb-spacer");
  const rows = element("div", "wb-rows");
  scroller.append(spacer, rows);
  stage.append(head, scroller);

  const filter = document.createElement("input");
  filter.type = "search";
  filter.className = "wb-input";
  filter.placeholder = t("panels.filter");
  filter.setAttribute("aria-label", t("panels.filterRows"));
  controls.append(filter);

  let sortKey: string | null = null;
  let ascending = true;
  let selected = new Set<number>();

  for (const column of source.columns) {
    const cell = element("button", `wb-th${column.numeric ? " is-num" : ""}`, column.label);
    cell.type = "button";
    cell.addEventListener("click", () => {
      if (sortKey === column.key) ascending = !ascending;
      else {
        sortKey = column.key;
        ascending = true;
      }
      paint();
    });
    head.append(cell);
  }

  /*
   * A time range brushed elsewhere filters this table to the rows dated inside it — which `selection.ts`
   * has promised since it was written, and which nothing did.
   *
   * Brushing 02:54–03:01 on a waveform put the range in the selection bar while the optical scene table
   * beside it kept listing all nine scenes from 22 August to 6 September. The date column is found in
   * the rows (`date`, `time`, …) rather than assumed. A date with no time of day is that whole day, so a
   * scene dated the 26th is in a brushed brushed on the 26th; a table with no date column is left alone,
   * because it cannot say which of its rows fall in a time range.
   */
  const dateKey = ["time", "datetime", "date", "acquired", "timestamp"].find((key) =>
    source.rows.some((row) => typeof row[key] === "string" && Number.isFinite(Date.parse(row[key] as string))));
  let brushed: { start: number; end: number } | null = null;
  const inWindow = (row: Record<string, unknown>): boolean => {
    if (brushed === null || dateKey === undefined) return true;
    const raw = row[dateKey];
    if (typeof raw !== "string") return false;
    const at = Date.parse(raw);
    if (!Number.isFinite(at)) return false;
    // A bare calendar date covers its whole day; anything with a time is an instant.
    const end = /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? at + 86_400_000 : at;
    return at <= brushed.end && end >= brushed.start;
  };

  const visible = (): Array<{ row: Record<string, unknown>; index: number }> => {
    const needle = filter.value.trim().toLowerCase();
    let out = source.rows.map((row, index) => ({ row, index })).filter(({ row }) => inWindow(row));
    if (needle !== "") {
      out = out.filter(({ row }) =>
        Object.values(row).some((cell) => String(cell ?? "").toLowerCase().includes(needle)),
      );
    }
    if (sortKey !== null) {
      const key = sortKey;
      out = [...out].sort((a, b) => {
        const left = a.row[key];
        const right = b.row[key];
        const order =
          typeof left === "number" && typeof right === "number"
            ? left - right
            : String(left ?? "").localeCompare(String(right ?? ""));
        return ascending ? order : -order;
      });
    }
    return out;
  };

  const paint = (): void => {
    // The focused research view has larger rows than the compact dock.
    // Spacer height and virtual offsets must match the actual CSS row height.
    const ROW_H = (typeof getComputedStyle === "function"
      ? Number.parseFloat(getComputedStyle(stage).getPropertyValue("--row-h"))
      : 0) || 20;
    const shown = visible();
    spacer.style.height = `${shown.length * ROW_H}px`;
    const top = typeof scroller.scrollTop === "number" ? scroller.scrollTop : 0;
    const height = typeof scroller.clientHeight === "number" && scroller.clientHeight > 0 ? scroller.clientHeight : 240;
    const first = Math.max(0, Math.floor(top / ROW_H) - 4);
    const last = Math.min(shown.length, first + Math.ceil(height / ROW_H) + 8);
    rows.style.transform = `translateY(${first * ROW_H}px)`;
    rows.replaceChildren();
    for (let position = first; position < last; position += 1) {
      const entry = shown[position];
      if (!entry) continue;
      const line = element("div", "wb-tr");
      line.dataset["rowIndex"] = String(entry.index);
      if (selected.has(entry.index)) line.classList.add("is-selected");
      for (const column of source.columns) {
        line.append(element("span", `wb-td${column.numeric ? " is-num" : ""}`, formatCell(entry.row[column.key])));
      }
      line.addEventListener("click", (event) => {
        const additive = (event as MouseEvent).metaKey || (event as MouseEvent).shiftKey;
        if (!additive) selected = new Set();
        selected.add(entry.index);
        paint();
        publishRow(entry.row);
      });
      rows.append(line);
    }
  };

  /**
   * What a row points at.
   *
   * A row with coordinates is a place; a row without is whichever call produced this table. Both are
   * real answers to "show me this elsewhere", and picking the coordinate first is right because a
   * catalogue row's own subject is where it is.
   */
  const publishRow = (row: Record<string, unknown>): void => {
    const lat = typeof row["latitude"] === "number" ? row["latitude"] : null;
    const lon = typeof row["longitude"] === "number" ? row["longitude"] : null;
    if (lat !== null && lon !== null) {
      /*
       * The row's own coordinate, in the bus's order, and no invented area.
       *
       * The ±0.05° this used to publish was a fabrication: an eleven-kilometre square that exists
       * nowhere in the data, invented so a point would show on a map and then published as though the
       * catalogue had stated it. A degenerate box is the honest encoding of a point, and panels that
       * need an area decline it — the correct response to being handed a place rather than an extent.
       *
       * `[south, west, north, east]`, matching the grid brush two hundred lines above and the type's
       * own statement. An earlier pass swapped this to longitude-first on the belief that was the
       * house order; it is the daemon's order, not the bus's, and the two now meet only in the case
       * bar where the daemon's box enters.
       */
      context.bus.publish(
        { kind: "region", bbox: [lat, lon, lat, lon], crs: "EPSG:4326" },
        context.instanceID,
      );
      return;
    }
    const callID = source.fromCallIDs[0];
    if (callID) context.bus.publish({ kind: "call", callID }, context.instanceID);
  };

  filter.addEventListener("input", paint);
  scroller.addEventListener("scroll", paint);
  paint();

  return {
    redraw: paint,
    react: (selection) => {
      // A time range narrows the rows; anything else, including a cleared selection, lifts it. The
      // reader's own text filter and sort are state that survives either.
      const next = selection?.kind === "timeRange" && dateKey !== undefined
        ? { start: Date.parse(selection.startISO), end: Date.parse(selection.endISO) }
        : null;
      const valid = next !== null && Number.isFinite(next.start) && Number.isFinite(next.end) ? next : null;
      if ((valid === null) !== (brushed === null) || (valid !== null && brushed !== null &&
          (valid.start !== brushed.start || valid.end !== brushed.end))) {
        brushed = valid;
        paint();
      }
      if (selection?.kind !== "call") return;
      // Highlight and scroll, never rebuild: the reader's filter and sort survive the link they
      // followed to get here.
      const owns = source.fromCallIDs.includes(selection.callID);
      stage.classList.toggle("is-linked", owns);
    },
    subtitle: () => {
      const shown = visible().length;
      const sorted = sortKey === null ? "" : ` · ${sortKey} ${ascending ? "▲" : "▼"}`;
      const narrowed = brushed === null ? "" : " in the brushed time range";
      return shown === source.rows.length && brushed === null
        ? `${source.rows.length} rows${sorted}`
        : `${shown} of ${source.rows.length} rows${narrowed}${sorted}`;
    },
  };
}

/* ------------------------------------------------------------------------------------- the points */

function vectorRenderer(
  source: Extract<Renderable, { kind: "vector" }>,
  stage: HTMLElement,
  controls: HTMLElement,
  context: PanelContext,
): Instance {
  const canvas = canvasIn(stage);
  const readout = element("div", "wb-readout");
  stage.append(readout);
  let highlight: string | null = null;

  const under = (): Extract<Renderable, { kind: "raster" }> | null => {
    const rasters = (context.run?.renderables ?? []).filter(
      (item): item is Extract<Renderable, { kind: "raster" }> => item.kind === "raster",
    );
    return rasters.find((item) => item.grid.bounds !== null) ?? null;
  };

  const draw = (): void => {
    const { width, height } = sizeOf(stage);
    const backdrop = under();
    // The raster underneath when one is docked, so the stations sit on the ground they measured
    // rather than in an empty rectangle.
    if (backdrop) {
      drawRaster(canvas, backdrop.grid, { width, height, ramp: "grey", hillshade: false });
    } else {
      fitCanvas(canvas, width, height);
    }
    const ctx = context2d(canvas);
    const frame = frameOf(source.points, backdrop?.grid ?? null);
    if (!ctx || !frame) return;
    for (const point of source.points) {
      const at = project(frame, point.lat, point.lon, width, height);
      const chosen = point.id === highlight;
      ctx.fillStyle = chosen
        ? themeColour(stage, "--accent", "#0d7a5a")
        : themeColour(stage, "--text-2", "#5b6a65");
      ctx.beginPath();
      ctx.arc(at.x, at.y, chosen ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  canvas.addEventListener("click", (event) => {
    const { width, height } = sizeOf(stage);
    const frame = frameOf(source.points, under()?.grid ?? null);
    if (!frame) return;
    let nearest: { id: string; label: string; distance: number } | null = null;
    for (const point of source.points) {
      const at = project(frame, point.lat, point.lon, width, height);
      const distance = Math.hypot(at.x - event.offsetX, at.y - event.offsetY);
      if (nearest === null || distance < nearest.distance) {
        nearest = { id: point.id, label: point.label, distance };
      }
    }
    if (!nearest || nearest.distance > 12) return;
    highlight = nearest.id;
    readout.textContent = nearest.label;
    draw();
    const callID = source.fromCallIDs[0];
    if (callID) context.bus.publish({ kind: "call", callID }, context.instanceID);
  });

  draw();
  return {
    redraw: draw,
    react: () => undefined,
    subtitle: () => `${source.points.length} points${under() === null ? "" : " over the docked raster"}`,
  };
}

const value = (text: string, className = ""): HTMLElement =>
  element("span", `wb-num${className ? ` ${className}` : ""}`, text);
