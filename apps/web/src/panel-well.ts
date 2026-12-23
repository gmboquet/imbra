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
import {
  AVAILABILITY_LABEL,
  compareCurves,
  datumComparisonLabel,
  computableOn,
  readingsOver,
  depthRange,
  segmentsOf,
  type DepthRange,
  type LogCurve,
  type Well,
} from "./well-log.js";

/**
 * Show depth curves with gaps intact. Flag mismatched datums and identify
 * fields extracted from the report that still need human confirmation.
 */

export const wellPanel: PanelDefinition = {
  type: "well",
  get name() {
    return t("panel.well");
  },
  minWidth: 260,
  minHeight: 220,
  expresses: ["call"],
  mount(body, context) {
    const wells = context.run?.wells ?? [];
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-well");
    body.append(toolbar, stage);

    if (wells.length === 0) {
      stage.append(
        emptyState(
          context.run?.absences["well"] ??
            t("geoscience.noRunIsLoadedSo5"),
        ),
      );
      return { subtitle: () => "no wells" };
    }

    const picker = document.createElement("select");
    picker.className = "wb-select";
    picker.setAttribute("aria-label", t("geoscience.whichWell"));
    for (const [index, well] of wells.entries()) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = well.name;
      picker.append(option);
    }
    let showing = readIndex(context.params["well"], wells.length);
    picker.value = String(showing);
    toolbar.append(label("well"), picker);

    const inventoryBox = element("div", "wb-well-inventory");
    const tracksBox = element("div", "wb-well-tracks");
    const canvas = document.createElement("canvas");
    canvas.className = "wb-well-canvas";
    tracksBox.append(canvas);
    const headsBox = element("div", "wb-well-heads");
    const notesBox = element("div", "wb-well-notes");
    const topsBox=element("div","wb-well-tops");
    stage.append(inventoryBox, topsBox, headsBox, tracksBox, notesBox);

    const paint = (): void => {
      const well = wells[showing]!;
      topsBox.replaceChildren();tracksBox.hidden=well.curves.length===0&&Boolean(well.tops?.length);
      if(well.tops?.length){
        const table=element("table","wb-table"),head=element("tr");head.append(element("th","",t("wells.topName")),element("th","",t("wells.topDepth")));table.append(head);
        for(const top of well.tops){const row=element("tr");row.append(element("td","",top.name),element("td","",String(top.md)));table.append(row);}
        topsBox.append(table,element("p","wb-dim",well.topsNote));
        if(well.fromCallID){const link=element("button","wb-link",well.fromCallID);link.type="button";link.addEventListener("click",()=>context.bus.publish({kind:"call",callID:well.fromCallID!},context.instanceID));topsBox.append(link);}
      }
      paintInventory(inventoryBox, well);
      paintHeads(headsBox, well, (callID) =>
        context.bus.publish({ kind: "call", callID }, context.instanceID),
      );
      const range = depthRange(well.curves);
      drawTracks(canvas, tracksBox, well.curves, range);
      paintNotes(notesBox, well);
    };

    picker.addEventListener("change", () => {
      showing = readIndex(picker.value, wells.length);
      context.setParams({ ...context.params, well: showing });
      paint();
    });
    paint();

    return {
      subtitle: () => {
        const well = wells[showing]!;
        const range = depthRange(well.curves);
        return (
          `${well.name} · ${count(well.curves.length, "curve")}` +
          (range === null ? " · no logged interval" : ` · ${formatNumber(range.top)}–${formatNumber(range.bottom)} m`)
        );
      },
      compact: () => {
        const well = wells[showing]!;
        const notFound = Object.values(well.inventory).filter((item) => item.state === "not-found").length;
        return (
          `${well.name}: ${count(well.curves.length, "curve")}, ` +
          `${notFound} of ${Object.keys(well.inventory).length} archive entries not found in what was searched.`
        );
      },
      resize: () => paint(),
      react: (selection) => {
        for (const head of headsBox.querySelectorAll<HTMLElement>(".wb-well-head")) {
          head.classList.toggle(
            "is-selected",
            selection?.kind === "call" && head.dataset["callId"] === selection.callID,
          );
        }
      },
    };
  },
};

function readIndex(raw: unknown, length: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
}

/* ------------------------------------------------------------------------------- the inventory */

/** Display each inventory state together with its search or document source. */
function paintInventory(box: HTMLElement, well: Well): void {
  box.replaceChildren();
  const entries = Object.entries(well.inventory);
  if (entries.length === 0) return;
  const head = element("div", "wb-progress-head");
  head.append(label("archive"));
  const notFound = entries.filter(([, item]) => item.state === "not-found").length;
  head.append(
    element(
      "span",
      "wb-progress-head-note",
      t("geoscience.ofFoundInWhatWas", { value: entries.length - notFound, length: entries.length }),
    ),
  );
  box.append(head);

  for (const [name, item] of entries) {
    const row = element("div", "wb-well-row");
    row.append(element("span", "wb-well-item", name));
    row.append(
      chip(
        item.state === "held" ? "HELD" : item.state === "absent" ? "NOT DONE" : "NOT FOUND",
        item.state === "held" ? "good" : item.state === "absent" ? "plain" : "warn",
      ),
    );
    if (item.value !== null) row.append(element("span", "wb-well-value", item.value));
    // The source is on every row, including the ones that found nothing — "where we looked" is the
    // whole content of a not-found.
    row.append(element("span", "wb-dim wb-well-source", item.source));
    row.title = AVAILABILITY_LABEL[item.state];
    box.append(row);
  }
}

/* --------------------------------------------------------------------------------- the headers */

/** A curve's header: what it is, where it came from, its datum, and whether it may be computed on. */
function paintHeads(box: HTMLElement, well: Well, select: (callID: string) => void): void {
  box.replaceChildren();
  const range = depthRange(well.curves);
  for (const curve of well.curves) {
    const head = element("div", "wb-well-head");
    if (curve.fromCallID !== null) head.dataset["callId"] = curve.fromCallID;
    head.append(element("span", "wb-well-mnemonic", curve.mnemonic));
    head.append(element("span", "wb-well-label", `${curve.label}${curve.unit === "" ? "" : ` (${curve.unit})`}`));
    head.append(chip(curve.source.toUpperCase(), curve.source === "core" ? "warn" : "plain"));

    // The datum, always, and named as unstated when it is. A depth without one cannot be compared.
    head.append(
      element(
        "span",
        curve.datum.kind === "unstated" ? "wb-well-datum is-unstated" : "wb-well-datum",
        curve.datum.kind === "unstated"
          ? t("geoscience.datumNotStated")
          : `${curve.datum.kind}${curve.datum.elevationM === null ? "" : ` ${curve.datum.elevationM} m`}` +
            (curve.datum.note === null ? "" : ` · ${curve.datum.note}`),
      ),
    );

    if (range !== null) {
      /*
       * The count and the span, not a share of the interval.
       *
       * A share needs a reference sampling nothing here has, and the one this used made a dense log
       * wear the sparse-curve warning while a single core reading wore none. Six readings over 30 m
       * of a 33 m interval is a sentence a reader can judge; "91%" is one that decides for them.
       */
      const readings = readingsOver(curve, range);
      const interval = range.bottom - range.top;
      head.append(chip(
        readings.count === 0
          ? "NONE IN THIS INTERVAL"
          : readings.count === 1
            ? `1 READING AT ${formatNumber(readings.first ?? 0)}`
            : `${formatNumber(readings.count)} READINGS OVER ` +
              `${formatNumber(Number(((readings.last ?? 0) - (readings.first ?? 0)).toFixed(1)))} ` +
              `OF ${formatNumber(Number(interval.toFixed(1)))} M`,
        readings.count === 0 ? "bad" : "plain",
      ));
    }

    const usable = computableOn(curve);
    if (!usable.ok) {
      const mark = chip("NOT AN INPUT", "bad");
      mark.title = usable.why;
      head.append(mark);
    }

    if (curve.fromCallID !== null) {
      const link = element("button", "wb-link", curve.fromCallID);
      (link as HTMLButtonElement).type = "button";
      link.addEventListener("click", () => select(curve.fromCallID!));
      head.append(link);
    } else {
      head.append(element("span", "wb-dim wb-well-source", t("geoscience.noProducingCallRecorded")));
    }
    box.append(head);
  }
}

/* ---------------------------------------------------------------------------------- the notes */

/** Show unconfirmed fields and explain any depth alignment issues. */
function paintNotes(box: HTMLElement, well: Well): void {
  box.replaceChildren();

  const withCandidates = well.curves.filter((curve) => curve.candidates.length > 0);
  if (withCandidates.length > 0) {
    const head = element("div", "wb-progress-head");
    head.append(label("read out of prose"));
    head.append(
      element("span", "wb-progress-head-note", t("geoscience.candidatesForAPersonTo")),
    );
    box.append(head);
    for (const curve of withCandidates) {
      for (const candidate of curve.candidates) {
        const row = element("div", "wb-well-row");
        row.append(element("span", "wb-well-item", `${curve.mnemonic} · ${candidate.name}`));
        row.append(element("span", "wb-well-value", candidate.value));
        row.append(chip("NEEDS A PERSON", "warn"));
        // The locator, so checking it is one step rather than a search.
        row.append(element("span", "wb-dim wb-well-source", candidate.locator));
        box.append(row);
      }
    }
  }

  /*
   * Whether the curves belong on one axis, answered rather than assumed.
   *
   * Every pair is checked against the first curve, because that is the one the axis is drawn from.
   * A pair that does not agree is still drawn — hiding it would answer a question nobody asked — and
   * the disagreement is on the page beside it.
   */
  const [first, ...rest] = well.curves;
  if (first !== undefined && rest.length > 0) {
    const head = element("div", "wb-progress-head");
    head.append(label("Depth alignment"));
    box.append(head);
    for (const other of rest) {
      const comparison = compareCurves(first, other);
      const row = element("div", "wb-well-row");
      row.append(element("span", "wb-well-item", `${first.mnemonic} ↔ ${other.mnemonic}`));
      const datum = datumComparisonLabel(first.datum, other.datum);
      row.append(chip(datum, comparison.agree ? "good" : datum === "Different datums" ? "bad" : "warn"));
      row.append(element("span", "wb-dim wb-well-source", comparison.why));
      row.append(
        element("span", "wb-well-value", t("geoscience.inCommon", { count: count(comparison.shared, t("geoscience.depth")) })),
      );
      box.append(row);
    }
  }

  box.append(element("p", "wb-note", t("geoscience.recordedReadingsMissingSamplesRemain")));
}

/* -------------------------------------------------------------------------------- the drawing */

/**
 * One track per curve, depth increasing downwards, gaps left as gaps.
 *
 * Downwards because that is how a well is read and how every log in the archive is printed; an axis
 * that runs the other way is a picture a geologist has to translate before they can look at it.
 */
function drawTracks(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  curves: readonly LogCurve[],
  range: DepthRange | null,
): void {
  const rect = host.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const size = fitCanvas(canvas, rect.width || host.clientWidth || 320, rect.height || host.clientHeight || 260);
  const ctx = context2d(canvas);
  const paint = palette(host);
  // No canvas is a test fixture or a browser refusing one. Every fact is in the headers and the
  // notes; the panel loses its curves and none of its content.
  if (ctx === null || size === null || range === null || curves.length === 0) return;

  const gutter = 34;
  const trackWidth = (size.w - gutter) / curves.length;
  const span = range.bottom - range.top || 1;
  const atDepth = (depth: number): number => ((depth - range.top) / span) * (size.h - 14) + 7;

  ctx.fillStyle = paint.surface;
  ctx.fillRect(0, 0, size.w, size.h);

  // The depth scale, once, in the gutter — one axis for every track, which is what makes them
  // comparable at all.
  ctx.fillStyle = paint.muted;
  ctx.font = "9px ui-monospace, monospace";
  ctx.strokeStyle = paint.border;
  ctx.lineWidth = 0.5;
  const step = niceStep(span);
  for (let depth = Math.ceil(range.top / step) * step; depth <= range.bottom; depth += step) {
    const y = atDepth(depth);
    ctx.beginPath();
    ctx.moveTo(gutter, y);
    ctx.lineTo(size.w, y);
    ctx.stroke();
    ctx.fillText(String(Math.round(depth)), 2, y + 3);
  }

  for (const [index, curve] of curves.entries()) {
    const left = gutter + index * trackWidth;
    const readings = curve.values.filter((v): v is number => v !== null);
    // Folded, not spread: a 120,000-reading log is an ordinary one, and spreading it throws.
    const span = spanOf(readings);
    if (span === null) continue;
    const { low, high } = span;
    const width = high - low || 1;
    const atValue = (value: number): number => left + 4 + ((value - low) / width) * (trackWidth - 10);

    ctx.strokeStyle = paint.borderStrong;
    ctx.beginPath();
    ctx.moveTo(left, 0);
    ctx.lineTo(left, size.h);
    ctx.stroke();

    ctx.strokeStyle = curve.source === "core" ? paint.warning : paint.accent;
    ctx.lineWidth = 1.2;
    /*
     * Segment by segment, so an interval with no readings has no line over it.
     *
     * A polyline through a null joins the reading above to the reading below and draws a line across
     * ground nobody logged — the same failure as filling a blank from a neighbouring well, in the
     * one place a reader is least likely to notice it.
     */
    for (const segment of segmentsOf(curve)) {
      if (segment.length === 1) {
        // A lone reading is a point, not a line of length zero that vanishes.
        const only = segment[0]!;
        ctx.beginPath();
        ctx.arc(atValue(only.value), atDepth(only.depth), 1.8, 0, Math.PI * 2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      for (const [at, point] of segment.entries()) {
        const x = atValue(point.value);
        const y = atDepth(point.depth);
        if (at === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Core samples are marks rather than a curve: six measurements are not a log.
    if (curve.source === "core") {
      ctx.fillStyle = paint.warning;
      for (const [at, depth] of curve.depths.entries()) {
        const value = curve.values[at];
        if (value === null || value === undefined) continue;
        ctx.beginPath();
        ctx.arc(atValue(value), atDepth(depth), 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/** A round-ish depth interval for the scale. */
function niceStep(span: number): number {
  const raw = span / 6;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  for (const factor of [1, 2, 5]) {
    if (raw <= factor * power) return factor * power;
  }
  return 10 * power;
}
