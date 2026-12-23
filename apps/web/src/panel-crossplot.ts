import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { spanOf } from "./extent.js";
import { context2d, fitCanvas,
  palette,
} from "./panel-render.js";
import { t } from "./i18n.js";
import { computableOn, type LogCurve, type Well } from "./well-log.js";

/**
 * Pair readings by depth within the stated tolerance and count unpaired samples.
 * Fit a line only when both curves are eligible for computation.
 */

export interface PairedPoint {
  x: number;
  y: number;
  depth: number;
  /** How far apart the two readings were in depth. Shown, because it is the pairing's error bar. */
  apartM: number;
}

export interface Crossplot {
  x: LogCurve;
  y: LogCurve;
  points: PairedPoint[];
  /** Readings in x with no partner within tolerance. Counted, never silently dropped. */
  unpaired: number;
  toleranceM: number;
  /** Whether a line may be fitted through this at all, and why not when it may not. */
  fittable: { ok: boolean; why: string };
}

/**
 * Pair two curves by depth.
 *
 * By depth and never by index: two curves sampled differently have nothing to do with each other
 * position by position, and an index pairing produces a scatter that looks like data and is an
 * artefact of two array lengths.
 */
export function pairByDepth(x: LogCurve, y: LogCurve, toleranceM = 0.5): Crossplot {
  const points: PairedPoint[] = [];
  let unpaired = 0;
  /*
   * The other curve's readings, in depth order, searched rather than scanned.
   *
   * This was a scan of every y reading for every x reading. Two 8,000-sample curves is 64 million
   * comparisons for one pair, and `bestPair` runs it over every pair at mount: six curves froze the
   * panel for 4.4 seconds before it drew anything, with nothing on screen to say why.
   *
   * Sorted here rather than assumed sorted, because a reader that returns depths out of order would
   * otherwise pair against the wrong readings silently. In a sorted list the nearest depth is one of
   * the two either side of the insertion point, so only those are measured.
   */
  const others = y.depths
    .map((depth, index) => ({ depth, value: y.values[index], index }))
    .filter((item): item is { depth: number; value: number; index: number } =>
      item.value !== null && item.value !== undefined)
    .sort((a, b) => a.depth - b.depth || a.index - b.index);

  for (const [index, depth] of x.depths.entries()) {
    const xValue = x.values[index];
    if (xValue === null || xValue === undefined) continue;
    let low = 0;
    let high = others.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (others[middle]!.depth < depth) low = middle + 1;
      else high = middle;
    }
    /*
     * The nearest, and on a tie the reading that comes first in the curve — exactly what the scan this
     * replaces chose.
     *
     * An earlier version of this said a tie went to "the order the scan would have met them in" and
     * then took whichever neighbour the binary search checked first, which is depth order. The scan met
     * readings in array order. On curves with repeated depths the two disagreed on 11,550 of 20,000
     * random pairs: a sample at 99.5 against two readings at 99 picked the second instead of the first.
     * Every reading at either neighbouring depth is a candidate, so a run of duplicates is weighed in
     * full, and a tie is broken by original position.
     */
    let best: { value: number; apart: number; index: number } | null = null;
    for (const edge of [low - 1, low]) {
      const anchor = others[edge];
      if (anchor === undefined) continue;
      // Walk the whole run of readings sharing this depth, not just the one the search landed on.
      let from = edge;
      while (from > 0 && others[from - 1]!.depth === anchor.depth) from -= 1;
      for (let at = from; at < others.length && others[at]!.depth === anchor.depth; at += 1) {
        const other = others[at]!;
        const apart = Math.abs(other.depth - depth);
        if (apart > toleranceM) continue;
        if (best === null || apart < best.apart || (apart === best.apart && other.index < best.index)) {
          best = { value: other.value, apart, index: other.index };
        }
      }
    }
    if (best === null) unpaired += 1;
    else points.push({ x: xValue, y: best.value, depth, apartM: best.apart });
  }
  const xUsable = computableOn(x);
  const yUsable = computableOn(y);
  return {
    x,
    y,
    points,
    unpaired,
    toleranceM,
    fittable: xUsable.ok ? (yUsable.ok ? { ok: true, why: "" } : yUsable) : xUsable,
  };
}

export const crossplotPanel: PanelDefinition = {
  type: "crossplot",
  get name() {
    return t("panel.crossplot");
  },
  minWidth: 240,
  minHeight: 200,
  expresses: ["call"],
  mount(body, context) {
    const wells: Well[] = context.run?.wells ?? [];
    const curves = wells.flatMap((well) => well.curves.map((curve) => ({ well, curve })));
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-crossplot");
    body.append(toolbar, stage);

    if (curves.length < 2) {
      stage.append(
        emptyState(
          curves.length === 0
            ? (context.run?.absences["well"] ?? t("geoscience.noRunIsLoaded"))
            : t("geoscience.onlyOneCurveIsLoaded"),
        ),
      );
      return { subtitle: () => "no pair" };
    }

    const pick = (name: string, initial: number): HTMLSelectElement => {
      const select = document.createElement("select");
      select.className = "wb-select";
      select.setAttribute("aria-label", name);
      for (const [index, item] of curves.entries()) {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = `${item.well.name} · ${item.curve.mnemonic}`;
        select.append(option);
      }
      select.value = String(initial);
      return select;
    };
    /*
     * Open on a pair that actually pairs.
     *
     * The first two curves in the archive are as likely as not to share no depths — core samples and
     * a log run rarely land within half a metre of each other — and a crossplot whose first sight is
     * an empty box teaches a reader that the panel is broken rather than that the two do not pair.
     * The chosen pair is still shown in the pickers, so nothing is hidden about which it picked.
     */
    const [firstX, firstY] = bestPair(curves.map((item) => item.curve));
    const xPick = pick(t("geoscience.horizontalAxis"), readIndex(context.params["x"], curves.length, firstX));
    const yPick = pick(t("geoscience.verticalAxis"), readIndex(context.params["y"], curves.length, firstY));
    toolbar.append(label("x"), xPick, label("y"), yPick);

    const canvasBox = element("div", "wb-crossplot-stage");
    const canvas = document.createElement("canvas");
    canvas.className = "wb-crossplot-canvas";
    canvasBox.append(canvas);
    const notes = element("div", "wb-crossplot-notes");
    stage.append(canvasBox, notes);

    let plot = pairByDepth(curves[Number(xPick.value)]!.curve, curves[Number(yPick.value)]!.curve);

    const paint = (): void => {
      const x = curves[Number(xPick.value)]!;
      const y = curves[Number(yPick.value)]!;
      plot = pairByDepth(x.curve, y.curve);
      draw(canvas, canvasBox, plot);
      paintNotes(notes, plot, x.well.name, y.well.name);
    };

    for (const select of [xPick, yPick]) {
      select.addEventListener("change", () => {
        context.setParams({ ...context.params, x: Number(xPick.value), y: Number(yPick.value) });
        paint();
      });
    }
    paint();

    return {
      subtitle: () =>
        `${plot.x.mnemonic} × ${plot.y.mnemonic} · ${count(plot.points.length, "pair")}` +
        (plot.unpaired > 0 ? ` · ${plot.unpaired} unpaired` : ""),
      compact: () =>
        `${plot.x.mnemonic} against ${plot.y.mnemonic}: ${count(plot.points.length, "pair")} within ` +
        `${plot.toleranceM} m, ${plot.unpaired} readings with no partner. ` +
        // The compact line had the same silence: no line is drawn in either case, so it says so.
        (plot.fittable.ok ? "No line fitted; none is drawn here." : `No line fitted — ${plot.fittable.why}`),
      resize: () => paint(),
    };
  },
};

function readIndex(raw: unknown, length: number, fallback: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : Math.min(fallback, length - 1);
}

/**
 * What the plot is and is not.
 *
 * The pairing rule, the dropped readings, and whether a line may be drawn — all three above the plot
 * rather than in a caption, because a scatter is read before anything beside it.
 */
function paintNotes(box: HTMLElement, plot: Crossplot, xWell: string, yWell: string): void {
  box.replaceChildren();
  const head = element("div", "wb-progress-head");
  head.append(label("paired by depth"));
  head.append(
    element("span", "wb-progress-head-note", t("geoscience.withinMNearestReading", { toleranceM: plot.toleranceM })),
  );
  box.append(head);

  const line = element("div", "wb-crossplot-line");
  line.append(element("span", "", `${count(plot.points.length, t("geoscience.pair"))}`));
  if (plot.unpaired > 0) {
    // A plot showing six of forty-one looks like a plot of forty-one unless it says so.
    line.append(chip(`${plot.unpaired} WITH NO PARTNER`, "warn"));
  }
  if (xWell !== yWell) {
    // Two different wells on one crossplot is a comparison across holes, which is a different claim.
    line.append(chip("TWO WELLS", "warn"));
    line.append(element("span", "wb-dim", t("geoscience.against", { xWell, yWell })));
  }
  box.append(line);

  /*
   * Both halves of this are said, because the silent half was read as the opposite.
   *
   * `fittable` is a *permission* — whether a regression would be allowed on these two curves — and
   * nothing here draws one either way. So the refused case chipped "NO LINE FITTED" and the permitted
   * case chipped nothing at all, which reads as "a line was fitted and simply is not drawn". Saying
   * "allowed, and still not drawn" costs one line and stops a reader inferring a relationship that
   * was never computed.
   */
  const fitLine = element("div", "wb-crossplot-line");
  if (plot.fittable.ok) {
    fitLine.append(chip("NO LINE FITTED", "plain"));
    fitLine.append(element("span", "wb-dim",
      t("geoscience.theseTwoCurvesMayBe") +
      t("geoscience.areTheMeasurementAndA")));
  } else {
    fitLine.append(chip("NO LINE FITTED", "bad"));
    fitLine.append(element("span", "wb-dim", plot.fittable.why));
  }
  box.append(fitLine);
  if (plot.points.length > 0) {
    const spread = plot.points.reduce((most, point) => Math.max(most, point.apartM), 0);
    box.append(
      element(
        "p",
        "wb-note",
        t("geoscience.theFurthestPairIsM", { formatNumber: formatNumber(spread) }) +
          t("geoscience.fromDifferentDepthsNotOne"),
      ),
    );
  }
}

function draw(canvas: HTMLCanvasElement, host: HTMLElement, plot: Crossplot): void {
  const rect = host.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const size = fitCanvas(canvas, rect.width || host.clientWidth || 240, rect.height || host.clientHeight || 200);
  const ctx = context2d(canvas);
  const paint = palette(host);
  // No canvas is a test fixture. Every count and caveat is in the notes; the panel loses its dots.
  if (ctx === null || size === null || plot.points.length === 0) return;

  const pad = 26;
  const xs = plot.points.map((point) => point.x);
  const ys = plot.points.map((point) => point.y);
  // Folded: a crossplot of two 8,000-sample curves is already 16,000 arguments, and the panels this
  // shares a scale with are larger still.
  const x = spanOf(xs), y = spanOf(ys);
  if (x === null || y === null) return;
  const xLow = x.low, xHigh = x.high, yLow = y.low, yHigh = y.high;
  const atX = (v: number): number => pad + ((v - xLow) / (xHigh - xLow || 1)) * (size.w - pad - 8);
  const atY = (v: number): number => size.h - pad - ((v - yLow) / (yHigh - yLow || 1)) * (size.h - pad - 8);

  ctx.fillStyle = paint.surface;
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.strokeStyle = paint.borderStrong;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.moveTo(pad, 4);
  ctx.lineTo(pad, size.h - pad);
  ctx.lineTo(size.w - 4, size.h - pad);
  ctx.stroke();

  ctx.fillStyle = paint.muted;
  ctx.font = "9px ui-monospace, monospace";
  ctx.fillText(`${formatNumber(xLow)}`, pad, size.h - pad + 11);
  ctx.fillText(`${formatNumber(xHigh)}`, size.w - 40, size.h - pad + 11);
  ctx.fillText(`${formatNumber(yHigh)}`, 2, 12);
  ctx.fillText(`${formatNumber(yLow)}`, 2, size.h - pad - 2);

  for (const point of plot.points) {
    /*
     * Shaded by how far apart the pair was.
     *
     * Every point here is two readings from two depths, and the ones half a metre apart are weaker
     * evidence than the ones on the same depth. Drawing them identically hides that.
     */
    const closeness = 1 - Math.min(point.apartM / Math.max(plot.toleranceM, 1e-9), 1);
    // The theme's accent with the closeness as opacity. A hard-coded rgba(13,122,90) was the light
    // accent, and on a dark ground it drew at about 2.9:1 against the theme accent's 5.5:1.
    ctx.globalAlpha = 0.35 + closeness * 0.55;
    ctx.fillStyle = paint.accent;
    ctx.beginPath();
    ctx.arc(atX(point.x), atY(point.y), 3, 0, Math.PI * 2);
    ctx.fill();
  }
  // Or the next redraw paints its background at the last point's opacity.
  ctx.globalAlpha = 1;
}

/**
 * The pair with the most points in common, or the first two when nothing pairs.
 *
 * A default, not a claim: which two curves are worth crossplotting is a geologist's question. What
 * this avoids is opening on an empty box, which reads as a broken panel rather than as two curves
 * that share no depths.
 */
export function bestPair(curves: readonly LogCurve[]): [number, number] {
  let best: [number, number] = [0, Math.min(1, curves.length - 1)];
  let most = -1;
  for (let i = 0; i < curves.length; i += 1) {
    for (let j = i + 1; j < curves.length; j += 1) {
      const paired = pairByDepth(curves[i]!, curves[j]!).points.length;
      if (paired > most) {
        most = paired;
        best = [i, j];
      }
    }
  }
  return best;
}
