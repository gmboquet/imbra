import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { numberOrNull } from "./read-number.js";
import { count } from "./presentation.js";
import { context2d, fitCanvas } from "./panel-render.js";
import {
  areaOf,
  atCurrentSample,
  framesOf,
  layersOf,
  legendOf,
  outOfBand,
  placeInFrame,
  hitLayer,
  registrationOf,
  representationOf,
  scrubsIn,
  toWorld,
  type Bounds,
  type LegendEntry,
  type MapFrame,
  type MapLayer,
  type ScrubAxis,
} from "./map-layers.js";
import type { RasterGrid } from "./research-run.js";

/** The exported image is paper, not a screen: see `exportPNG`. */
const EXPORT_PAPER = "#ffffff";
const EXPORT_INK = "#15201c";
const EXPORT_MARK = "#b3261e";

/**
 * A georeferenced result as layers over one frame, not as a picture of one.
 *
 * Every geospatial figure this project has shipped was a matplotlib PNG, and a picture of a map is a
 * claim that the georeferencing, the routing and the fill were right — a claim nothing in the image
 * can be clicked to check. Two registration errors survived inside such pictures during this work,
 * both silent, both plausible-looking, and one of them was caught only because a number somewhere
 * else looked wrong.
 *
 * So this panel does three things a PNG cannot. It **names the call behind every layer**, in the
 * legend, where a layer with no producer says `NO CALL` rather than showing an empty column. It
 * **checks registration and states the answer** in the title bar, so `REGISTRATION UNCHECKED` is a
 * thing a reader sees rather than a thing they have to suspect. And it **moves through a computed
 * sweep** by snapping to the samples that were computed, because the lake between two of them was
 * never calculated and animating it would be drawing a result nobody has.
 */

/**
 * The sun, as a visualisation parameter rather than a constant in a render script.
 *
 * Which way the light comes from decides which ridges read as ridges and which read as valleys, and a
 * reader checking a traced runout against the terrain needs to be able to move it. Baked into a
 * script it is a decision somebody made once, off screen, for every map.
 */
interface Sun {
  azimuth: number;
  altitude: number;
  zFactor: number;
}

const DEFAULT_SUN: Sun = { azimuth: 315, altitude: 45, zFactor: 2.0 };

/**
 * The colours, read from the stylesheet at draw time.
 *
 * Defined once, in CSS, where the light and dark palettes already live — a canvas with its own
 * hex literals is a second palette that goes out of step with the first, and in dark mode it was
 * painting light-grey ground under dark-grey text. The hillshade is re-ranged per theme rather than
 * inverted, because inverting relief turns every ridge into a valley.
 */
interface Palette {
  outside: string;
  ground: string;
  ink: string;
  muted: string;
  accent: string;
  point: string;
  shadeLow: number;
  shadeHigh: number;
  dark: boolean;
}

/**
 * The theme's colours, or — given no element — the light palette they fall back to.
 *
 * `null` is how the export asks for paper rather than screen. See `exportPNG`.
 */
function palette(host: HTMLElement | null): Palette {
  const read = (name: string, fallback: string): string => {
    if (host === null || typeof getComputedStyle !== "function") return fallback;
    const value = getComputedStyle(host).getPropertyValue(name).trim();
    return value === "" ? fallback : value;
  };
  const bg = read("--bg", "#f6f7f6");
  // The theme's own background decides the range, so a palette change carries the relief with it.
  const dark = luminance(bg) < 0.5;
  return {
    outside: read("--surface-3", "#e8ebe9"),
    ground: read("--surface-2", "#f1f3f1"),
    ink: read("--text", "#15201c"),
    muted: read("--text-3", "#5f6c67"),
    accent: read("--accent", "#0d7a5a"),
    point: read("--error", "#b3261e"),
    shadeLow: dark ? 24 : 60,
    shadeHigh: dark ? 168 : 225,
    dark,
  };
}

/** Rough perceived lightness of a `#rgb`/`#rrggbb` colour, for deciding which way the theme runs. */
function luminance(colour: string): number {
  const hex = colour.replace("#", "");
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  if (full.length < 6) return 1;
  const [r, g, b] = [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16) / 255);
  return 0.2126 * (r ?? 1) + 0.7152 * (g ?? 1) + 0.0722 * (b ?? 1);
}

export const mapPanel: PanelDefinition = {
  type: "map",
  get name() { return t("panel.map"); },
  minWidth: 260,
  minHeight: 200,
  expresses: ["call", "region"],
  mount(body, context) {
    const run = context.run;
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-map");
    body.append(toolbar, stage);

    const layers = run === null ? [] : layersOf(run);
    const frames = framesOf(layers);
    if (layers.length === 0) {
      stage.append(
        emptyState(
          run === null ? t("geoscience.noRunIsLoaded") : t("geoscience.noGeoreferencedLayersInThis"),
        ),
      );
      return { subtitle: () => "no layers" };
    }

    /*
     * Which frame. The reference run holds two DEMs 1,300 km apart, and compositing them over one
     * extent would be two specks in a frame containing nothing between them.
     */
    const requestedLayer = typeof context.params["layer"] === "string" ? context.params["layer"] : null;
    const requestedFrame = requestedLayer === null
      ? -1
      : frames.findIndex((candidate) => candidate.layerIDs.includes(requestedLayer));
    let frame: MapFrame | null = frames[
      requestedFrame >= 0 ? requestedFrame : readFrame(context.params["frame"], frames.length)
    ] ?? null;
    const framePick = document.createElement("select");
    framePick.className = "wb-select";
    framePick.setAttribute("aria-label", t("geoscience.whichExtentToShow"));
    for (const [index, item] of frames.entries()) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = item.label;
      framePick.append(option);
    }
    framePick.value = String(frames.findIndex((item) => item.frameID === frame?.frameID));
    toolbar.append(label("extent"), framePick);

    const registered = element("span", "wb-map-registration");
    // From the catalogue: `map.export` was translated into twelve languages and this read the literal.
      const save = element("button", "wb-bar-button", t("map.export"));
    (save as HTMLButtonElement).type = "button";
    save.title = t("geoscience.saveThisFrameAsA");
    // Where a save that could not happen says so. It cleared the workspace selection instead, which is
    // unrelated to saving and happened without a word.
    const saveNote = element("span", "wb-map-save-note");
    saveNote.hidden = true;
    saveNote.setAttribute("role", "status");
    toolbar.append(save, registered, saveNote);

    const canvasBox = element("div", "wb-map-stage");
    const canvas = document.createElement("canvas");
    canvas.className = "wb-map-canvas";
    const overlay = element("div", "wb-map-overlay");
    canvasBox.append(canvas, overlay);
    const sunRow = element("div", "wb-map-sun");
    const legendBox = element("div", "wb-map-legend");
    const scrubBox = element("div", "wb-map-scrub");
    const readout = element("div", "wb-map-readout");
    stage.append(canvasBox, sunRow, scrubBox, readout, legendBox);

    // What the reader has changed: which layers are on, where the scrub sits, and where the light is.
    const hidden = new Set(layers.filter(layer => !layer.visible).map(layer => layer.layerID));
    const sun: Sun = { ...DEFAULT_SUN };
    const scrubs = run === null ? [] : scrubsIn(run);
    let axis: ScrubAxis | null = scrubs[0] ?? null;
    let atSample = axis === null ? 0 : axis.samples.length - 1;
    let playing: ReturnType<typeof setInterval> | null = null;
    // Where the last paint put the frame, so a pointer and the drawing agree about where things are.
    let drawn: DrawnBox | null = null;

    const inFrame = (): MapLayer[] =>
      layers
        .filter((layer) => frame === null || frame.layerIDs.includes(layer.layerID) || layer.bounds === null)
        // A layer bound to a scrub position — the lake at one stage of ten — is a picture of that
        // stage alone. Showing it at another position draws a lake beside its own blockage that
        // nothing computed, which is exactly what snapping the slider to samples exists to prevent.
        .filter((layer) => atCurrentSample(layer, axis?.samples[atSample]?.at ?? null))
        .map((layer) => ({ ...layer, visible: !hidden.has(layer.layerID) }));

    const paint = (): void => {
      const shown = inFrame();
      const registration = registrationOf(shown, frame?.bounds ?? null);
      /*
       * The verdict lives in the title bar, which is what §7.8.2 asks for and where a reader looking
       * at the picture will see it. What sits here is only what the title bar has no room for: which
       * layer was reprojected, and how far this view's own projection missed doing it.
       */
      registered.replaceChildren();
      /*
       * One line, with the whole of it a pointer away.
       *
       * Wrapped, these two sentences became a block four lines deep that pushed the map down the
       * pane — a caption taking the room from the thing it captions. The legend below carries the
       * same facts per layer, at length, which is where a reader reads them.
       */
      const notes = [
        ...registration.unplaceable.map((item) => `${item.label}: ${item.why}`),
        ...registration.reprojected.map(
          // Reprojection performed here is a step a reader is entitled to know happened, and the
          // residual is this view saying how far its own projection missed doing it.
          (item) => `${item.from.split("|")[0]} → WGS 84, ±${item.errorMetres.toFixed(2)} m`,
        ),
      ];
      if (notes.length > 0) {
        const line = element("span", "wb-dim wb-map-note is-one-line", notes.join(" · "));
        line.title = notes.join("\n");
        registered.append(line);
      }

      drawn = drawFrame(canvas, canvasBox, shown, frame?.bounds ?? null, sun, palette(stage));
      paintSun(sunRow, sun, shown.some((layer) => layer.kind === "hillshade" && layer.visible), paint);
      paintLegend(legendBox, legendOf(shown, frame?.bounds ?? null), hidden, (layerID) => {
        if (hidden.has(layerID)) hidden.delete(layerID);
        else hidden.add(layerID);
        paint();
      }, (callID) => context.bus.publish({ kind: "call", callID }, context.instanceID));
      paintScrub();
    };

    /* ------------------------------------------------------------------------------- the scrub */

    const paintScrub = (): void => {
      scrubBox.replaceChildren();
      readout.replaceChildren();
      if (axis === null || axis.samples.length === 0) return;
      const sample = axis.samples[atSample]!;

      const slider = document.createElement("input");
      slider.type = "range";
      slider.className = "wb-map-slider";
      slider.min = "0";
      slider.max = String(axis.samples.length - 1);
      slider.step = "1";
      slider.value = String(atSample);
      slider.setAttribute("aria-label", t("geoscience.in", { parameter: axis.parameter, unit: axis.unit }));
      /*
       * Indexed by sample, not by value.
       *
       * A slider over the parameter's range would let somebody stop between two computed levels, and
       * the lake at that level was never computed. Snapping to the samples is the difference between
       * moving through a result and animating a guess.
       */
      slider.addEventListener("input", () => {
        const focused = slider.ownerDocument.activeElement === slider;
        atSample = Number(slider.value);
        paint();
        // Repainting replaces the range input; keep keyboard navigation on its replacement.
        if (focused) scrubBox.querySelector<HTMLInputElement>(".wb-map-slider")?.focus({ preventScroll: true });
      });

      const play = element("button", "wb-bar-button", playing === null ? t("map.play") : t("map.pause"));
      (play as HTMLButtonElement).type = "button";
      play.addEventListener("click", () => {
        if (playing !== null) {
          clearInterval(playing);
          playing = null;
        } else {
          playing = setInterval(() => {
            atSample = (atSample + 1) % (axis?.samples.length ?? 1);
            paint();
          }, 700);
        }
        paintScrub();
      });

      scrubBox.append(label(axis.parameter), slider);
      scrubBox.append(element("span", "wb-num", `${formatNumber(sample.at)} ${axis.unit}`));
      scrubBox.append(play);
      if (axis.samples.length > 1) {
        scrubBox.append(
          element("span", "wb-dim wb-map-note", `${count(axis.samples.length, t("geoscience.computedSample"))}`),
        );
      }

      for (const item of sample.readout) {
        const cell = element("span", "wb-map-readout-cell");
        cell.append(element("span", "wb-num", `${formatNumber(item.value)} ${item.unit}`));
        cell.append(element("span", "wb-dim wb-map-note", item.label));
        readout.append(cell);
      }
      for (const callID of sample.callIDs) {
        const link = element("button", "wb-link", callID);
        (link as HTMLButtonElement).type = "button";
        link.addEventListener("click", () => context.bus.publish({ kind: "call", callID }, context.instanceID));
        readout.append(link);
      }
      if (axis.geometryNote !== null) {
        // The axis moves the numbers and not the map, and saying so is the difference between an
        // honest readout and a lake somebody expects to see move.
        readout.append(element("span", "wb-dim wb-map-note", axis.geometryNote));
      }
    };

    /* ------------------------------------------------------------------- taking an area from the map */

    /*
     * The value under the cursor, from the topmost raster, with the layer named.
     *
     * Naming the layer is the part that matters: two rasters over one frame have two values at every
     * pixel, and a bare number is a number from whichever of them somebody assumes.
     */
    const hover = element("div", "wb-map-hover");
    hover.hidden = true;
    overlay.append(hover);
    canvas.addEventListener("pointermove", (event) => {
      if (drawn === null || frame === null) {
        hover.hidden = true;
        return;
      }
      const [lon, lat] = toWorld(drawn, frame.bounds, event.offsetX, event.offsetY);
      const found = readValue(inFrame(), lon, lat);
      hover.hidden = found === null;
      if (found === null) return;
      hover.textContent = `${found.label}: ${formatNumber(found.value)}${found.unit === null ? "" : ` ${found.unit}`}`;
      hover.style.left = `${Math.min(event.offsetX + 8, drawn.canvasWidth - 8)}px`;
      hover.style.top = `${Math.max(event.offsetY - 18, 0)}px`;
    });
    canvas.addEventListener("pointerleave", () => {
      hover.hidden = true;
    });

    let dragFrom: [number, number] | null = null;
    canvas.addEventListener("pointerdown", (event) => {
      dragFrom = [event.offsetX, event.offsetY];
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        /* A drag without capture still works while the pointer stays over the canvas. */
      }
    });
    canvas.addEventListener("pointerup", (event) => {
      const from = dragFrom;
      dragFrom = null;
      if (from === null || frame === null) return;
      if (drawn === null || drawn.w <= 0 || drawn.h <= 0) return;
      const moved = Math.hypot(event.offsetX - from[0], event.offsetY - from[1]);
      const at = (x: number, y: number): [number, number] => toWorld(drawn!, frame!.bounds, x, y);
      if (moved < 4) {
        // A click, not a drag: select whatever is under it, topmost first. Four pixels of slack,
        // expressed in the frame's own units so it means the same thing at any zoom.
        const [lon, lat] = at(event.offsetX, event.offsetY);
        const near = (4 / Math.max(drawn.w, 1)) * (frame.bounds[3] - frame.bounds[1]);
        const hit = hitLayer(inFrame(), lon, lat, near);
        if (hit?.callID) context.bus.publish({ kind: "call", callID: hit.callID }, context.instanceID);
        return;
      }
      /*
       * An area taken from the map rather than typed.
       *
       * Published in the frame's own CRS with the CRS named, because a bounding box whose units are
       * assumed is the registration problem in a smaller box.
       */
      const [lonA, latA] = at(from[0], from[1]);
      const [lonB, latB] = at(event.offsetX, event.offsetY);
      context.bus.publish(
        {
          kind: "region",
          bbox: [Math.min(latA, latB), Math.min(lonA, lonB), Math.max(latA, latB), Math.max(lonA, lonB)],
          crs: "EPSG:4326",
        },
        context.instanceID,
      );
    });

    save.addEventListener("click", () => {
      const shown = inFrame();
      /*
       * Drawn again on paper, not copied off the screen.
       *
       * The export copied the on-screen canvas and then painted a white footer under it, so in dark
       * mode a report got a dark map above a white strip — the one outcome the fixed footer colours
       * exist to prevent. The frame is redrawn into its own canvas in the light palette, so the whole
       * image is the same page whichever theme the reader happened to be using.
       */
      const paper = document.createElement("canvas");
      drawFrame(paper, canvasBox, shown, frame?.bounds ?? null, sun, palette(null));
      const url = exportPNG(paper, {
        runID: run?.runID ?? "no run",
        frame: frame?.label ?? "no frame",
        registration: registrationOf(shown, frame?.bounds ?? null).line,
        legend: legendOf(shown, frame?.bounds ?? null).filter((entry) => entry.visible),
        at: axis === null ? null : `${axis.parameter} ${formatNumber(axis.samples[atSample]?.at ?? 0)} ${axis.unit}`,
      });
      if (url === null) {
        saveNote.textContent = t("map.exportFailed");
        saveNote.hidden = false;
        return;
      }
      saveNote.hidden = true;
      const link = document.createElement("a");
      link.href = url;
      link.download = `${frame?.label ?? "map"}.png`.replace(/[^\w.-]+/g, "-");
      link.click();
    });

    framePick.addEventListener("change", () => {
      frame = frames[Number(framePick.value)] ?? null;
      const { layer: _requestedLayer, ...rest } = context.params;
      context.setParams({ ...rest, frame: Number(framePick.value) });
      paint();
    });
    paint();

    return {
      subtitle: () => {
        const shown = inFrame();
        const registration = registrationOf(shown, frame?.bounds ?? null);
        return `${count(shown.filter((l) => l.visible).length, "layer")} · ${registration.line}`;
      },
      compact: () => {
        const shown = inFrame();
        const registration = registrationOf(shown, frame?.bounds ?? null);
        return (
          `${count(shown.length, "layer")} over ${frame?.label ?? "no frame"}, ` +
          `${registration.line.toLowerCase()}. ` +
          (registration.unplaceable.length > 0
            ? `${count(registration.unplaceable.length, "layer")} could not be placed.`
            : "")
        );
      },
      resize: () => paint(),
      react: (selection) => {
        for (const row of legendBox.querySelectorAll<HTMLElement>(".wb-map-layer")) {
          row.classList.toggle(
            "is-selected",
            selection?.kind === "call" && row.dataset["callId"] === selection.callID,
          );
        }
      },
      destroy: () => {
        if (playing !== null) clearInterval(playing);
      },
    };
  },
};

function readFrame(raw: unknown, length: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
}

/* -------------------------------------------------------------------------------------- the legend */

/**
 * Every layer, with what it measures and what is wrong with it.
 *
 * A layer absent from the legend is a bug, not a style choice: the legend is the only place a reader
 * can check that what they are looking at is what they think it is. So an unplaceable layer gets a
 * row saying why, rather than being quietly dropped from a picture that then looks complete.
 */
function paintLegend(
  box: HTMLElement,
  entries: readonly LegendEntry[],
  hidden: ReadonlySet<string>,
  toggle: (layerID: string) => void,
  select: (callID: string) => void,
): void {
  box.replaceChildren();
  for (const entry of entries) {
    const row = element("div", "wb-map-layer");
    if (entry.callID !== null) row.dataset["callId"] = entry.callID;

    const eye = element("button", "wb-map-eye", hidden.has(entry.layerID) ? "○" : "●");
    (eye as HTMLButtonElement).type = "button";
    eye.title = hidden.has(entry.layerID) ? t("geoscience.show", { label: entry.label }) : t("geoscience.hide", { label: entry.label });
    eye.setAttribute("aria-label", eye.title);
    eye.addEventListener("click", () => toggle(entry.layerID));
    row.append(eye);

    const swatch = element("span", `wb-map-swatch is-${entry.kind} is-${entry.representation}`);
    row.append(swatch);
    row.append(element("span", "wb-map-layer-label", entry.label));
    row.append(element("span", "wb-dim wb-map-note", entry.extent));
    if (entry.score !== null) row.append(element("span", "wb-map-note", entry.score));

    for (const mark of entry.marks) {
      row.append(chip(mark, mark === "REPROJECTED" ? "plain" : "warn"));
    }
    if (entry.callID === null) {
      row.append(element("span", "wb-dim wb-map-note", t("geoscience.noProducingCallRecorded")));
    } else {
      const link = element("button", "wb-link", entry.callID);
      (link as HTMLButtonElement).type = "button";
      link.addEventListener("click", () => select(entry.callID!));
      row.append(link);
    }
    box.append(row);
  }
}

/* --------------------------------------------------------------------------------- the drawing */

/**
 * The frame, its layers and its furniture.
 *
 * Everything is drawn from the layer's declared bounds into the frame's, so a layer in the wrong
 * place is in the wrong place on screen rather than stretched to fit — which is precisely how a tile
 * indexed into the wrong extent stops being a plausible picture.
 */
function drawFrame(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  layers: readonly MapLayer[],
  frame: Bounds | null,
  sun: Sun,
  colours: Palette,
): DrawnBox | null {
  const rect = host.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const size = fitCanvas(canvas, rect.width || host.clientWidth || 320, rect.height || host.clientHeight || 240);
  const ctx = context2d(canvas);
  // No canvas is a test fixture or a browser refusing one. The legend and every fact in it are still
  // on the page; the panel loses its picture and none of its content.
  if (ctx === null || size === null || frame === null) return null;

  const [south, west, north, east] = frame;
  const spanX = east - west || 1;
  const spanY = north - south || 1;

  /*
   * Letterboxed to the frame's true shape rather than stretched to the pane's.
   *
   * A degree of longitude is `cos(latitude)` of a degree of latitude, so a 0.35° × 0.40° box at 28°N
   * is very nearly square — and stretched across a wide short pane it came out three times as wide as
   * it is tall. That is not a cosmetic problem: on a stretched map a slope is the wrong steepness, a
   * runout is the wrong direction and a scale bar is only true along one axis. A map that misstates
   * shape is a map whose errors are invisible.
   */
  const metresPerDegreeLon = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const aspect = (spanX * metresPerDegreeLon) / spanY;
  const width = Math.min(size.w, size.h * aspect);
  const height = width / aspect;
  const left = (size.w - width) / 2;
  const top = (size.h - height) / 2;

  const atX = (lon: number): number => left + ((lon - west) / spanX) * width;
  const atY = (lat: number): number => top + ((north - lat) / spanY) * height;

  // The pane outside the frame is not part of the map, and must not look like empty ground.
  ctx.fillStyle = colours.outside;
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.fillStyle = colours.ground;
  ctx.fillRect(left, top, width, height);

  for (const layer of layers) {
    if (!layer.visible) continue;
    const placed = placeInFrame(layer);
    if ("why" in placed) continue;
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    if (layer.kind === "hillshade" && layer.grid !== null) {
      drawHillshade(ctx, layer.grid, placed.bounds, atX, atY, sun, colours);
    } else if (layer.kind === "raster" && layer.grid !== null) drawRaster(ctx, layer, placed.bounds, atX, atY);
    else if (layer.geometry !== null) drawPoints(ctx, layer, atX, atY, colours);
    else if (layer.rings !== null) drawRings(ctx, layer, atX, atY, colours);
    else drawOutline(ctx, placed.bounds, atX, atY, colours);
    ctx.restore();
  }

  const box = { w: width, h: height, left, top };
  drawGraticule(ctx, frame, box, atX, atY, colours);
  drawScaleBar(ctx, frame, box, colours);
  drawNorthArrow(ctx, box, colours);
  // Handed back so a click lands where the drawing put it. Two copies of this arithmetic is how a
  // pointer comes to select the layer next to the one under it.
  return { ...box, canvasWidth: size.w, canvasHeight: size.h };
}

/** The rectangle the frame was actually drawn into, in CSS pixels. */
interface DrawnBox {
  left: number;
  top: number;
  w: number;
  h: number;
  canvasWidth: number;
  canvasHeight: number;
}

/** Relief from the grid, with the azimuth and altitude exposed rather than baked into a script. */
function drawHillshade(
  ctx: CanvasRenderingContext2D,
  grid: RasterGrid,
  bounds: Bounds,
  atX: (lon: number) => number,
  atY: (lat: number) => number,
  sun: Sun,
  colours: Palette,
): void {
  // A DEM whose samples fall outside its own declared range is refused: a grid read into the wrong
  // extent produces elevations that are not elevations, and shaded relief of them looks like terrain.
  if (outOfBand(grid) !== null) return;
  const [south, west, north, east] = bounds;
  const cellW = (atX(east) - atX(west)) / Math.max(grid.width, 1);
  const cellH = (atY(south) - atY(north)) / Math.max(grid.height, 1);
  const azimuth = ((360 - sun.azimuth + 90) * Math.PI) / 180;
  const zenith = ((90 - sun.altitude) * Math.PI) / 180;
  const metresPerCell = ((east - west) / Math.max(grid.width, 1)) * 111320;

  for (let row = 0; row < grid.height; row += 1) {
    for (let col = 0; col < grid.width; col += 1) {
      const here = grid.values[row]?.[col];
      if (here === null || here === undefined) continue;
      const right = grid.values[row]?.[Math.min(col + 1, grid.width - 1)] ?? here;
      const below = grid.values[Math.min(row + 1, grid.height - 1)]?.[col] ?? here;
      const dzdx = ((right - here) * sun.zFactor) / Math.max(metresPerCell, 1);
      const dzdy = ((below - here) * sun.zFactor) / Math.max(metresPerCell, 1);
      const slope = Math.atan(Math.hypot(dzdx, dzdy));
      const aspect = Math.atan2(dzdy, -dzdx);
      const shade =
        Math.cos(zenith) * Math.cos(slope) + Math.sin(zenith) * Math.sin(slope) * Math.cos(azimuth - aspect);
      const value = Math.max(0, Math.min(1, shade));
      // Re-ranged per theme rather than inverted: inverting relief turns every ridge into a valley.
      const grey = Math.round(colours.shadeLow + value * (colours.shadeHigh - colours.shadeLow));
      ctx.fillStyle = `rgb(${grey},${grey},${grey})`;
      ctx.fillRect(atX(west) + col * cellW, atY(north) + row * cellH, cellW + 1, cellH + 1);
    }
  }
}

/** A scalar field under a ramp whose ends are the grid's own declared range. */
function drawRaster(
  ctx: CanvasRenderingContext2D,
  layer: MapLayer,
  bounds: Bounds,
  atX: (lon: number) => number,
  atY: (lat: number) => number,
): void {
  const grid = layer.grid!;
  const [south, west, north, east] = bounds;
  const cellW = (atX(east) - atX(west)) / Math.max(grid.width, 1);
  const cellH = (atY(south) - atY(north)) / Math.max(grid.height, 1);
  const span = grid.max - grid.min || 1;
  const hatched = layer.derivationID !== null && layer.validation === null;
  for (let row = 0; row < grid.height; row += 1) {
    for (let col = 0; col < grid.width; col += 1) {
      const here = grid.values[row]?.[col];
      if (here === null || here === undefined) continue;
      const t = Math.max(0, Math.min(1, (here - grid.min) / span));
      // An unvalidated derived layer is drawn as a ranking and never as an extent, so it is banded
      // rather than filled: a hatch says "more here than there" and does not claim a boundary.
      if (hatched && (row + col) % 2 === 0) continue;
      ctx.fillStyle = `rgba(${Math.round(40 + t * 180)},${Math.round(90 + t * 70)},${Math.round(150 - t * 90)},0.85)`;
      ctx.fillRect(atX(west) + col * cellW, atY(north) + row * cellH, cellW + 1, cellH + 1);
    }
  }
}

function drawPoints(
  ctx: CanvasRenderingContext2D,
  layer: MapLayer,
  atX: (lon: number) => number,
  atY: (lat: number) => number,
  colours: Palette,
): void {
  ctx.fillStyle = colours.point;
  ctx.strokeStyle = colours.ground;
  ctx.lineWidth = 1;
  for (const [lon, lat] of layer.geometry ?? []) {
    const x = atX(lon);
    const y = atY(lat);
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * Every ring in a vector or mask layer, none silently dropped for the largest.
 *
 * A mask is a region and not a traced line, so it is filled as well as stroked — the corridor and the
 * impounded lake are both extents, and 207 glacier outlines drawn as strokes alone would read as a
 * net over the ice rather than the ice itself. An unvalidated derived layer is dashed and never
 * filled, the same demotion `drawRaster` gives a hatched raster: a boundary nobody has scored must not
 * read as one that was measured.
 */
function drawRings(
  ctx: CanvasRenderingContext2D,
  layer: MapLayer,
  atX: (lon: number) => number,
  atY: (lat: number) => number,
  colours: Palette,
): void {
  const hatched = representationOf(layer) === "hatched";
  const baseAlpha = ctx.globalAlpha;
  ctx.strokeStyle = colours.accent;
  ctx.fillStyle = colours.accent;
  ctx.lineWidth = 1.2;
  ctx.setLineDash(hatched ? [4, 3] : []);
  for (const ring of layer.rings ?? []) {
    if (ring.length === 0) continue;
    ctx.beginPath();
    for (const [index, [lon, lat]] of ring.entries()) {
      const x = atX(lon);
      const y = atY(lat);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    if (layer.kind === "mask" && !hatched) {
      ctx.globalAlpha = baseAlpha * 0.3;
      ctx.fill();
      ctx.globalAlpha = baseAlpha;
    }
    ctx.stroke();
  }
}

/** A footprint as an outline, which is what makes a tile in the wrong place look wrong. */
function drawOutline(
  ctx: CanvasRenderingContext2D,
  bounds: Bounds,
  atX: (lon: number) => number,
  atY: (lat: number) => number,
  colours: Palette,
): void {
  const [south, west, north, east] = bounds;
  ctx.strokeStyle = colours.accent;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 3]);
  ctx.strokeRect(atX(west), atY(north), atX(east) - atX(west), atY(south) - atY(north));
}

/* ----------------------------------------------------------------------------------- furniture */

/** A graticule at an interval chosen from the span, labelled on two edges. */
function drawGraticule(
  ctx: CanvasRenderingContext2D,
  frame: Bounds,
  size: { w: number; h: number; left: number; top: number },
  atX: (lon: number) => number,
  atY: (lat: number) => number,
  colours: Palette,
): void {
  const [south, west, north, east] = frame;
  const step = niceStep(Math.max(north - south, east - west));
  ctx.save();
  ctx.globalAlpha = 0.4;
  ctx.strokeStyle = colours.muted;
  ctx.fillStyle = colours.muted;
  ctx.lineWidth = 0.5;
  ctx.font = "9px ui-monospace, monospace";
  for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
    const y = atY(lat);
    ctx.beginPath();
    ctx.moveTo(size.left, y);
    ctx.lineTo(size.left + size.w, y);
    ctx.stroke();
    ctx.fillText(`${lat.toFixed(2)}°`, size.left + 2, y - 2);
  }
  for (let lon = Math.ceil(west / step) * step; lon <= east; lon += step) {
    const x = atX(lon);
    ctx.beginPath();
    ctx.moveTo(x, size.top);
    ctx.lineTo(x, size.top + size.h);
    ctx.stroke();
    ctx.fillText(`${lon.toFixed(2)}°`, x + 2, size.top + size.h - 3);
  }
  ctx.restore();
}

/** A round-ish interval: 1, 0.5, 0.25, 0.1 of the leading power of ten. */
function niceStep(span: number): number {
  const raw = span / 4;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  for (const factor of [1, 2, 5]) {
    if (raw <= factor * power) return factor * power;
  }
  return 10 * power;
}

/** Metric, recomputed from the frame rather than drawn at a fixed length. */
function drawScaleBar(
  ctx: CanvasRenderingContext2D,
  frame: Bounds,
  size: { w: number; h: number; left: number; top: number },
  colours: Palette,
): void {
  const [south, west, north, east] = frame;
  const midLat = ((south + north) / 2) * (Math.PI / 180);
  const kmAcross = (east - west) * 111.32 * Math.cos(midLat);
  if (!(kmAcross > 0)) return;
  const target = kmAcross / 4;
  const power = 10 ** Math.floor(Math.log10(target || 1));
  const km = [1, 2, 5].map((f) => f * power).find((v) => v >= target * 0.6) ?? 10 * power;
  const pixels = (km / kmAcross) * size.w;
  const x = size.left + 10;
  const y = size.top + size.h - 14;
  ctx.save();
  // A halo in the ground colour, so the bar reads over relief in either theme.
  ctx.fillStyle = colours.ink;
  ctx.strokeStyle = colours.ground;
  ctx.lineWidth = 2.4;
  ctx.font = "10px system-ui, sans-serif";
  ctx.strokeText(`${km} km`, x, y - 4);
  ctx.fillText(`${km} km`, x, y - 4);
  ctx.fillRect(x, y, pixels, 3);
  ctx.restore();
}

/** North-up here, because the frame is WGS 84; a rotated frame would rotate this rather than drop it. */
function drawNorthArrow(
  ctx: CanvasRenderingContext2D,
  size: { w: number; h: number; left: number; top: number },
  colours: Palette,
): void {
  const x = size.left + size.w - 16;
  const y = size.top + 18;
  ctx.save();
  ctx.fillStyle = colours.ink;
  ctx.strokeStyle = colours.ground;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(x, y - 10);
  ctx.lineTo(x - 4, y + 4);
  ctx.lineTo(x, y + 1);
  ctx.lineTo(x + 4, y + 4);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  ctx.font = "9px system-ui, sans-serif";
  ctx.strokeText("N", x - 3, y + 14);
  ctx.fillText("N", x - 3, y + 14);
  ctx.restore();
}

export { areaOf };

/* -------------------------------------------------------------------------------------- export */

export interface ExportFooter {
  runID: string;
  frame: string;
  registration: string;
  legend: readonly LegendEntry[];
  /** Where the scrub sat, because a frame from a sweep is a frame at a value. */
  at: string | null;
}

/**
 * The frame as a PNG, with its provenance written into the image.
 *
 * The footer is not optional and not editable. An exported map that has lost its provenance is the
 * matplotlib PNG again — the exact thing this panel exists to replace — and the moment a picture
 * leaves the workbench is the moment nobody can click it to find out where it came from. So the run,
 * the extent, the registration verdict, every visible layer with its producing call, and every
 * `UNVALIDATED` chip are baked into the pixels rather than offered alongside them.
 */
export function footerLines(footer: ExportFooter): string[] {
  return [
    `run ${footer.runID} · ${footer.frame}${footer.at === null ? "" : ` · ${footer.at}`}`,
    footer.registration,
    ...footer.legend.map(
      (entry) =>
        // Every visible layer, its measured extent, and the call behind it. A layer that has no
        // producing call says so here in the same words it says on screen.
        `${entry.label} — ${entry.extent} — ${entry.callID ?? "no call"}` +
        (entry.marks.length > 0 ? ` [${entry.marks.join(" ")}]` : ""),
    ),
  ];
}

export function exportPNG(source: HTMLCanvasElement, footer: ExportFooter): string | null {
  if (typeof document.createElement !== "function") return null;
  const out = document.createElement("canvas");
  const ctx = context2d(out);
  const from = context2d(source);
  if (ctx === null || from === null) return null;

  const lineHeight = 13;
  const lines = footerLines(footer);
  const height = source.height + lines.length * lineHeight + 14;
  out.width = source.width;
  out.height = height;

  /*
   * Fixed, unlike everything drawn on screen: this is a PNG somebody will put in a report, and an
   * export that carried the viewer's dark theme would arrive as white text on black in a document
   * that is neither. Named rather than inlined so it reads as a decision.
   */
  ctx.fillStyle = EXPORT_PAPER;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(source, 0, 0);
  ctx.fillStyle = EXPORT_INK;
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  for (const [index, line] of lines.entries()) {
    // An unvalidated layer is marked in the footer in the same words it is marked on screen, so a
    // reader who only ever sees the exported file learns the same thing.
    ctx.fillStyle = line.includes("UNVALIDATED") || line.includes("UNCHECKED") ? EXPORT_MARK : EXPORT_INK;
    ctx.fillText(line, 8, source.height + 14 + index * lineHeight);
  }
  return typeof out.toDataURL === "function" ? out.toDataURL("image/png") : null;
}

/* -------------------------------------------------------------------------------- the sun row */

/**
 * Where the light comes from, as a control rather than a constant.
 *
 * §7.8.5 puts this in the UI on purpose: which way the sun falls decides which ridges read as ridges
 * and which read as valleys, and a reader checking a traced path against the terrain has to be able
 * to move it. Hidden when no relief is drawn, because a control over nothing is a control that
 * teaches somebody it does nothing.
 */
function paintSun(row: HTMLElement, sun: Sun, relief: boolean, changed: () => void): void {
  row.replaceChildren();
  row.hidden = !relief;
  if (!relief) return;
  row.append(label("sun"));
  const fields: Array<[keyof Sun, string, number, number, number]> = [
    ["azimuth", "°", 0, 360, 5],
    ["altitude", "°", 0, 90, 5],
    ["zFactor", "×", 0.5, 6, 0.5],
  ];
  for (const [key, unit, low, high, step] of fields) {
    const field = element("label", "wb-field");
    field.append(element("span", "wb-progress-legend-text",
      t(key === "zFactor" ? "map.exaggeration" : key === "azimuth" ? "map.azimuth" : "map.altitude")));
    const input = document.createElement("input");
    input.type = "number";
    input.className = "wb-input";
    input.min = String(low);
    input.max = String(high);
    input.step = String(step);
    input.value = String(sun[key]);
    input.setAttribute("aria-label", t("geoscience.hillshade", { key }));
    input.addEventListener("change", () => {
      /*
       * `numberOrNull`, not `Number`. An emptied `type="number"` box reads as "", and `Number("")` is
       * 0 — which is inside every range here, so clearing the azimuth silently lit the relief from due
       * north and wrote a 0 back into the box that nobody typed.
       */
      const typed = numberOrNull(input.value);
      // Out of range leaves it alone rather than clamping silently: a value somebody typed and a
      // value the panel chose should not look the same in the box.
      if (typed !== null && typed >= low && typed <= high) {
        sun[key] = typed;
        changed();
      } else {
        input.value = String(sun[key]);
      }
    });
    field.append(input);
    field.append(element("span", "wb-dim wb-map-note", unit));
    row.append(field);
  }
}

/* ---------------------------------------------------------------------------------- the readout */

/** The value at a point, from the topmost raster that has one there. */
export function readValue(
  layers: readonly MapLayer[],
  lon: number,
  lat: number,
): { label: string; value: number; unit: string | null } | null {
  for (const layer of [...layers].reverse()) {
    if (!layer.visible || layer.grid === null) continue;
    const placed = placeInFrame(layer);
    if ("why" in placed) continue;
    const [south, west, north, east] = placed.bounds;
    if (lat < south || lat > north || lon < west || lon > east) continue;
    const col = Math.floor(((lon - west) / (east - west)) * layer.grid.width);
    const row = Math.floor(((north - lat) / (north - south)) * layer.grid.height);
    const value = layer.grid.values[Math.min(row, layer.grid.height - 1)]?.[Math.min(col, layer.grid.width - 1)];
    // A cell with no data is not a zero, and skipping to the layer below is what says so.
    if (value === null || value === undefined) continue;
    return { label: layer.label, value, unit: layer.grid.units };
  }
  return null;
}
