import type { RasterGrid, SeriesBand, WaveformTrace } from "./research-run.js";
import { spanOf } from "./extent.js";

/**
 * The drawing itself, apart from the panels that host it.
 *
 * Everything in this file takes numbers and a canvas and puts pixels on it. None of it reads the
 * selection, the dock or the run; all of it can be reasoned about — and most of it tested — without a
 * browser, because the parts that decide *what* to draw are separated from the calls that draw.
 *
 * Canvas rather than SVG for every one of these: a raster is 17,000 cells and a waveform 1,600 points
 * per trace, and a DOM node per sample is a layout the browser spends its frame budget on rather than
 * the reader's scroll.
 */

/** A 2D context, or `null` where there is no real canvas — a test fixture, or a browser refusing one. */
export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  if (typeof (canvas as { getContext?: unknown }).getContext !== "function") return null;
  return canvas.getContext("2d");
}

/**
 * Match the canvas's backing store to its box and the display's pixel ratio.
 *
 * Without this a canvas on a 2× display draws at half resolution and every hairline in the workbench —
 * which is most of its furniture — comes out grey and fuzzy. Returns the CSS-pixel size, because
 * everything above wants to think in those.
 */
export function fitCanvas(canvas: HTMLCanvasElement, width: number, height: number): { w: number; h: number } | null {
  const ctx = context2d(canvas);
  if (!ctx) return null;
  const ratio = typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  canvas.width = Math.floor(w * ratio);
  canvas.height = Math.floor(h * ratio);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { w, h };
}

/** Read a CSS custom property off the workbench root, so the canvas follows the theme. */
export function themeColour(root: Element | null, name: string, fallback: string): string {
  if (!root || typeof getComputedStyle !== "function") return fallback;
  const held = getComputedStyle(root).getPropertyValue(name).trim();
  return held === "" ? fallback : held;
}

/**
 * The colours a canvas panel draws with, read from the theme at draw time.
 *
 * A canvas cannot resolve a CSS `var()` — assigning one to `fillStyle` paints black — so every drawn
 * colour has to be looked up, and four panels never were: `panel-well`, `panel-section`,
 * `panel-crossplot` and `panel-seismic` hard-coded the light palette. In dark mode the log track is a
 * white rectangle with near-black labels inside an otherwise dark panel, which reads as a rendering
 * failure rather than as a log.
 *
 * Read per draw rather than cached, because the theme has three states — `data-workspace-theme` set
 * to `dark`, to `light`, or to `system`, which follows the operating system — and the third changes
 * under a page that is already open.
 */
export interface Palette {
  surface: string;
  surfaceDim: string;
  text: string;
  muted: string;
  border: string;
  borderStrong: string;
  accent: string;
  warning: string;
  danger: string;
}

export function palette(root: Element | null): Palette {
  return {
    surface: themeColour(root, "--surface", "#ffffff"),
    surfaceDim: themeColour(root, "--surface-2", "#f1f3f1"),
    text: themeColour(root, "--text", "#15201c"),
    muted: themeColour(root, "--muted", "#5f6c67"),
    border: themeColour(root, "--border", "#e2e6e3"),
    borderStrong: themeColour(root, "--border-strong", "#cdd4d0"),
    accent: themeColour(root, "--accent", "#0d7a5a"),
    warning: themeColour(root, "--warning", "#9a6100"),
    danger: themeColour(root, "--danger", "#b3261e"),
  };
}

/* ------------------------------------------------------------------------------------- decimation */

/**
 * How many source samples one drawn pixel would have to stand for.
 *
 * Two samples per pixel is the point past which drawing more is drawing nothing: a line cannot show
 * detail finer than the pixel it is on, and pushing 40,000 points through a path costs a frame to
 * produce an image identical to the one 2,000 points produce.
 */
export function decimationFor(sampleCount: number, widthPx: number, perPixel = 2): number {
  if (widthPx <= 0) return 1;
  return Math.max(1, Math.ceil(sampleCount / (widthPx * perPixel)));
}

/**
 * Min/max decimation, not every nth sample.
 *
 * Taking every nth sample of a seismogram drops the peak — which is the one feature the trace exists to
 * show — and does it silently, so a trace whose true peak is 470 counts renders as a quiet wiggle. Each
 * output pixel keeps the highest and lowest sample in its bucket, so the envelope survives.
 */
export function minMaxDecimate(samples: readonly number[], buckets: number): Array<[number, number]> {
  if (buckets <= 0 || samples.length === 0) return [];
  const size = samples.length / buckets;
  const out: Array<[number, number]> = [];
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const from = Math.floor(bucket * size);
    const to = Math.min(samples.length, Math.max(from + 1, Math.floor((bucket + 1) * size)));
    let low = Infinity;
    let high = -Infinity;
    for (let index = from; index < to; index += 1) {
      const sample = samples[index]!;
      if (sample < low) low = sample;
      if (sample > high) high = sample;
    }
    if (low !== Infinity) out.push([low, high]);
  }
  return out;
}

/* ---------------------------------------------------------------------------------- band-pass */

/**
 * A one-pole band-pass, applied to the samples that are actually on screen.
 *
 * Two cascaded single-pole sections rather than anything sharper, because this is a reading aid and not
 * an instrument response: somebody is asking "is there a long-period signal under this" and wants the
 * answer in a frame, not a designed filter. The corner frequencies are in Hz against the *decimated*
 * rate, which is why every caller is required to pass that rate rather than the trace's original one —
 * filtering at the wrong rate silently moves the corner by the decimation factor.
 *
 * `low` of 0 disables the high-pass; `high` at or above Nyquist disables the low-pass.
 */
export function bandPass(
  samples: readonly number[],
  sampleRate: number,
  low: number,
  high: number,
): number[] {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return [...samples];
  const nyquist = sampleRate / 2;
  let out = [...samples];
  if (high > 0 && high < nyquist) {
    const alpha = 1 / (1 + sampleRate / (2 * Math.PI * high));
    let held = out[0] ?? 0;
    out = out.map((sample) => {
      held += alpha * (sample - held);
      return held;
    });
  }
  if (low > 0 && low < nyquist) {
    const rc = 1 / (2 * Math.PI * low);
    const alpha = rc / (rc + 1 / sampleRate);
    let previousIn = out[0] ?? 0;
    let previousOut = 0;
    out = out.map((sample) => {
      previousOut = alpha * (previousOut + sample - previousIn);
      previousIn = sample;
      return previousOut;
    });
  }
  return out;
}

/* ------------------------------------------------------------------------------------- the ramps */

export type RampName = "terrain" | "viridis" | "grey" | "divergent";

const RAMPS: Record<RampName, Array<[number, number, number]>> = {
  // Low ground green through rock brown to snow, which is how a reader expects elevation to look.
  terrain: [
    [58, 92, 66],
    [122, 138, 74],
    [176, 152, 96],
    [150, 118, 92],
    [232, 236, 238],
  ],
  viridis: [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
  grey: [
    [16, 20, 18],
    [96, 104, 100],
    [176, 182, 179],
    [232, 238, 235],
    [255, 255, 255],
  ],
  // Blue through neutral to red, for a field whose zero means something.
  divergent: [
    [40, 90, 160],
    [140, 180, 210],
    [238, 238, 236],
    [214, 150, 120],
    [166, 52, 40],
  ],
};

/** A colour from a ramp, for a fraction in [0,1]. Out-of-range clamps rather than wrapping. */
export function ramp(name: RampName, fraction: number): [number, number, number] {
  const stops = RAMPS[name] ?? RAMPS.viridis;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const position = clamped * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(position));
  const t = position - index;
  const from = stops[index]!;
  const to = stops[index + 1]!;
  return [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
  ];
}

/* ------------------------------------------------------------------------------------- the raster */

export interface RasterView {
  /** Where the drawn grid sits in the canvas, so a click can be turned back into a cell. */
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

/**
 * Draw a single-band grid as a heatmap, optionally shaded.
 *
 * Cells with no value are left as the panel's background rather than painted at the ramp's low end,
 * because a nodata hole rendered as "the lowest value here" is a made-up measurement over exactly the
 * area where there was none.
 */
export function drawRaster(
  canvas: HTMLCanvasElement,
  grid: RasterGrid,
  options: { width: number; height: number; ramp: RampName; hillshade: boolean },
): RasterView | null {
  const fitted = fitCanvas(canvas, options.width, options.height);
  const ctx = context2d(canvas);
  if (!ctx || !fitted) return null;
  const scale = Math.max(
    0.1,
    Math.min(fitted.w / Math.max(1, grid.width), fitted.h / Math.max(1, grid.height)),
  );
  const drawnWidth = Math.max(1, Math.floor(grid.width * scale));
  const drawnHeight = Math.max(1, Math.floor(grid.height * scale));
  const originX = Math.floor((fitted.w - drawnWidth) / 2);
  const originY = Math.floor((fitted.h - drawnHeight) / 2);

  const span = grid.max - grid.min || 1;
  const image = ctx.createImageData(grid.width, grid.height);
  for (let row = 0; row < grid.height; row += 1) {
    for (let column = 0; column < grid.width; column += 1) {
      const cell = grid.values[row]?.[column];
      const offset = (row * grid.width + column) * 4;
      if (cell === null || cell === undefined) {
        image.data[offset + 3] = 0;
        continue;
      }
      let [r, g, b] = ramp(options.ramp, (cell - grid.min) / span);
      if (options.hillshade) {
        const shade = hillshadeAt(grid, row, column);
        r = Math.round(r * shade);
        g = Math.round(g * shade);
        b = Math.round(b * shade);
      }
      image.data[offset] = r;
      image.data[offset + 1] = g;
      image.data[offset + 2] = b;
      image.data[offset + 3] = 255;
    }
  }

  // Through an offscreen canvas, because `putImageData` ignores the transform and cannot scale — the
  // grid is 132 cells across and the panel is 400 pixels, so it has to be resampled to be seen at all.
  const buffer = document.createElement("canvas");
  buffer.width = grid.width;
  buffer.height = grid.height;
  const bufferCtx = context2d(buffer);
  if (!bufferCtx) return null;
  bufferCtx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(buffer, originX, originY, drawnWidth, drawnHeight);
  return { x: originX, y: originY, width: drawnWidth, height: drawnHeight, scale };
}

/**
 * A shading factor for one cell, from the slope of its neighbours.
 *
 * A plain elevation ramp shows how high the ground is and nothing about its shape, and the shape is
 * what a reader is looking for in a valley that may or may not dam. Light from the north-west, which is
 * the convention every relief map uses; lit from the other side, ridges read as gullies.
 */
function hillshadeAt(grid: RasterGrid, row: number, column: number): number {
  const at = (r: number, c: number): number | null => grid.values[r]?.[c] ?? null;
  const here = at(row, column);
  const west = at(row, column - 1) ?? here;
  const north = at(row - 1, column) ?? here;
  if (here === null || west === null || north === null) return 1;
  const slope = (here - west) * 0.5 + (here - north) * 0.5;
  const span = (grid.max - grid.min) / 40 || 1;
  return Math.max(0.55, Math.min(1.35, 1 + slope / span));
}

/** Which cell a canvas point is over, or `null` when it is off the grid. */
export function cellAt(
  view: RasterView,
  grid: RasterGrid,
  x: number,
  y: number,
): { row: number; column: number; value: number | null } | null {
  const column = Math.floor((x - view.x) / view.scale);
  const row = Math.floor((y - view.y) / view.scale);
  if (row < 0 || column < 0 || row >= grid.height || column >= grid.width) return null;
  return { row, column, value: grid.values[row]?.[column] ?? null };
}

/**
 * The latitude and longitude of a cell, when the grid was georeferenced.
 *
 * `null` when it was not — a grid drawn without bounds has a shape and no place, and inventing a frame
 * for it would put a real-looking coordinate under the cursor.
 */
export function cellPosition(
  grid: RasterGrid,
  row: number,
  column: number,
): { lat: number; lon: number } | null {
  if (grid.bounds === null) return null;
  const [south, west, north, east] = grid.bounds;
  return {
    lat: north - ((row + 0.5) / grid.height) * (north - south),
    lon: west + ((column + 0.5) / grid.width) * (east - west),
  };
}

/* ----------------------------------------------------------------------------------- the waveform */

export interface WaveformLayout {
  /** Vertical centre of each trace, in canvas pixels, in the order they were given. */
  centres: number[];
  laneHeight: number;
  left: number;
  width: number;
}

/**
 * Stacked traces, each normalised to its own lane.
 *
 * Per-trace normalisation, because the stations differ by two orders of magnitude and a common scale
 * renders five of six traces as flat lines. The true peak is printed on each lane, so the normalisation
 * is stated rather than hidden — a trace scaled to fill its lane with no number beside it is a picture
 * that says every station shook the same amount.
 */
export function drawWaveform(
  canvas: HTMLCanvasElement,
  traces: ReadonlyArray<{ samples: readonly number[]; key: string }>,
  options: {
    width: number;
    height: number;
    trace: string;
    line: string;
    axis: string;
    /** Pixels reserved on the left for the lane labels. Nothing is drawn inside it. */
    gutter?: number;
    /** Seconds after the trace start where the origin marker goes, per trace. */
    markers?: ReadonlyArray<{ traceKey: string; seconds: number; colour: string }>;
    /** Seconds per drawn sample, for the marker positions. */
    secondsPerSample?: number;
    highlight?: string | null;
  },
): WaveformLayout | null {
  const fitted = fitCanvas(canvas, options.width, options.height);
  const ctx = context2d(canvas);
  if (!ctx || !fitted || traces.length === 0) return null;
  /*
   * A gutter the labels own, so nothing is drawn under them.
   *
   * The station name, the channel and the true peak were positioned over the trace, and on a station
   * that actually shook they sat in the middle of the signal — the one part of the picture somebody
   * opened the panel to look at. The waveform starts where the labels end.
   */
  const left = options.gutter ?? 4;
  const width = Math.max(1, fitted.w - left - 6);
  const laneHeight = fitted.h / traces.length;
  const centres: number[] = [];

  ctx.lineWidth = 1;
  for (const [index, trace] of traces.entries()) {
    const centre = laneHeight * (index + 0.5);
    centres.push(centre);
    const amplitude = laneHeight * 0.46;

    ctx.strokeStyle = options.axis;
    ctx.beginPath();
    ctx.moveTo(left, Math.round(centre) + 0.5);
    ctx.lineTo(left + width, Math.round(centre) + 0.5);
    ctx.stroke();

    const buckets = minMaxDecimate(trace.samples, Math.floor(width));
    ctx.strokeStyle = options.highlight === trace.key ? options.highlight ?? options.trace : options.line;
    ctx.beginPath();
    for (const [column, [low, high]] of buckets.entries()) {
      const x = left + column + 0.5;
      ctx.moveTo(x, centre - high * amplitude);
      ctx.lineTo(x, centre - low * amplitude);
    }
    ctx.stroke();

    for (const marker of options.markers ?? []) {
      if (marker.traceKey !== trace.key) continue;
      const perSample = options.secondsPerSample ?? 0;
      if (perSample <= 0) continue;
      const column = marker.seconds / perSample / Math.max(1, trace.samples.length / width);
      if (column < 0 || column > width) continue;
      ctx.strokeStyle = marker.colour;
      ctx.beginPath();
      ctx.moveTo(left + column + 0.5, centre - laneHeight * 0.46);
      ctx.lineTo(left + column + 0.5, centre + laneHeight * 0.46);
      ctx.stroke();
    }
  }
  return { centres, laneHeight, left, width };
}

/* ------------------------------------------------------------------------------------- the series */

export interface SeriesLayout {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Several bands against one time axis, with the aggregation windows a tool used shaded behind them.
 *
 * The windows are the point. A run that summarised "the 48 hours before the event" made a claim whose
 * whole content is which 48 hours, and a series drawn without them is a picture that cannot be checked
 * against the number it supports.
 */
export function drawSeries(
  canvas: HTMLCanvasElement,
  bands: readonly SeriesBand[],
  options: {
    width: number;
    height: number;
    colours: readonly string[];
    axis: string;
    windowFill: string;
    /** Fractions of the axis, from 0 to 1, for each shaded window. */
    windows?: ReadonlyArray<[number, number]>;
  },
): SeriesLayout | null {
  const fitted = fitCanvas(canvas, options.width, options.height);
  const ctx = context2d(canvas);
  if (!ctx || !fitted) return null;
  const left = 34;
  const top = 4;
  const width = Math.max(1, fitted.w - left - 6);
  const height = Math.max(1, fitted.h - top - 16);

  ctx.fillStyle = options.windowFill;
  for (const [from, to] of options.windows ?? []) {
    ctx.fillRect(left + from * width, top, Math.max(1, (to - from) * width), height);
  }

  ctx.strokeStyle = options.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left + 0.5, top);
  ctx.lineTo(left + 0.5, top + height + 0.5);
  ctx.lineTo(left + width, top + height + 0.5);
  ctx.stroke();

  for (const [index, band] of bands.entries()) {
    const present = band.values.filter((sample): sample is number => sample !== null);
    if (present.length === 0) continue;
    // Folded: a band of a decoded signal is sample-scale, and a spread of it throws before drawing.
    const reach = spanOf(present);
    if (reach === null) continue;
    const { low, high } = reach;
    const span = high - low || 1;
    ctx.strokeStyle = options.colours[index % options.colours.length] ?? options.axis;
    ctx.beginPath();
    let started = false;
    for (const [column, sample] of band.values.entries()) {
      if (sample === null) {
        // A gap is a gap. Joining across it draws a straight line through hours nobody measured.
        started = false;
        continue;
      }
      const x = left + (column / Math.max(1, band.values.length - 1)) * width;
      const y = top + height - ((sample - low) / span) * height;
      if (started) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      started = true;
    }
    ctx.stroke();
  }
  return { left, top, width, height };
}

/* ------------------------------------------------------------------------------------- the points */

export interface PointFrame {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** The frame a set of points needs, padded so nothing sits on the edge. */
export function frameOf(
  points: ReadonlyArray<{ lat: number; lon: number }>,
  under: RasterGrid | null,
): PointFrame | null {
  if (under?.bounds) {
    const [south, west, north, east] = under.bounds;
    return { south, west, north, east };
  }
  if (points.length === 0) return null;
  const lat = spanOf(points.map((point) => point.lat));
  const lon = spanOf(points.map((point) => point.lon));
  if (lat === null || lon === null) return null;
  const padLat = Math.max(0.05, (lat.high - lat.low) * 0.1);
  const padLon = Math.max(0.05, (lon.high - lon.low) * 0.1);
  return {
    south: lat.low - padLat,
    west: lon.low - padLon,
    north: lat.high + padLat,
    east: lon.high + padLon,
  };
}

/** Where a lat/lon lands on the canvas, given the frame. */
export function project(
  frame: PointFrame,
  lat: number,
  lon: number,
  width: number,
  height: number,
): { x: number; y: number } {
  return {
    x: ((lon - frame.west) / (frame.east - frame.west || 1)) * width,
    y: ((frame.north - lat) / (frame.north - frame.south || 1)) * height,
  };
}
