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
import { numberOrNull } from "./read-number.js";
import { context2d, fitCanvas,
  palette,
} from "./panel-render.js";
import { t } from "./i18n.js";
import { datumsAgree, depthRange, segmentsOf, type LogCurve, type Well } from "./well-log.js";

/**
 * Show the chosen vertical reference explicitly. Sea level preserves elevation
 * differences while aligning a shared marker highlights changes in thickness.
 * Omit any curves lacking the reference and explain their absence.
 */

export type HangOn = "sea-level" | "measured-depth" | "marker";

export const HANG_LABEL: Record<HangOn, string> = {
  "sea-level": t("geoscience.seaLevelRecordedElevations"),
  "measured-depth": t("geoscience.measuredDepthAsDrilledSo"),
  marker: t("geoscience.aMarkerThatSurfaceIs"),
};

export interface HungCurve {
  well: Well;
  curve: LogCurve;
  /**
   * How far to move this curve's depths to bring it onto the section, in metres.
   *
   * `null` when it cannot be hung at all — no datum elevation for sea level, no pick for a marker —
   * and the view leaves such a well off the section rather than drawing it where it happens to land.
   */
  shiftM: number | null;
  why: string;
}

/**
 * Work out the shift for each well, or refuse it.
 *
 * The refusal matters more than the arithmetic. A well with no recorded kelly-bushing elevation
 * cannot be put on a sea-level section; drawing it at measured depth beside wells that were shifted
 * puts it hundreds of metres out of place while looking exactly like the others.
 */
export function hang(wells: readonly Well[], how: HangOn, marker: string | null): HungCurve[] {
  return wells.flatMap((well) =>
    well.curves.map((curve): HungCurve => {
      if (how === "measured-depth") {
        return { well, curve, shiftM: 0, why: "drawn at measured depth, as drilled" };
      }
      if (how === "sea-level") {
        if (curve.datum.kind === "unstated" || curve.datum.elevationM === null) {
          return {
            well,
            curve,
            shiftM: null,
            why: "no datum elevation recorded, so it cannot be put on a sea-level section",
          };
        }
        // Depth below the reference point becomes elevation: subtract from the reference's height.
        return {
          well,
          curve,
          shiftM: -curve.datum.elevationM,
          why: `${curve.datum.kind} at ${curve.datum.elevationM} m`,
        };
      }
      const pick = marker === null ? null : topOf(well, marker);
      return pick === null
        ? {
            well,
            curve,
            shiftM: null,
            why:
              marker === null
                ? "no marker chosen to hang on"
                : `no pick for ${marker} in this well, so it is not hung on it`,
          }
        // "MD", not "m": a top's depth is the measured depth the well recorded, and its unit and
        // datum are what `topsNote` says is unrecorded — so it is not claimed as metres.
        : { well, curve, shiftM: -pick, why: `${marker} flattened at MD ${formatNumber(pick)}` };
    }),
  );
}

/** Only use recorded formation tops. Numeric method fields can encode unrelated units. */
function topOf(well: Well, marker: string): number | null {
  const top = (well.tops ?? []).find((item) => item.name === marker);
  return top === undefined || !Number.isFinite(top.md) ? null : top.md;
}

export const sectionPanel: PanelDefinition = {
  type: "section",
  get name() {
    return t("panel.section");
  },
  minWidth: 280,
  minHeight: 200,
  expresses: ["call"],
  mount(body, context) {
    const wells: Well[] = context.run?.wells ?? [];
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-section");
    body.append(toolbar, stage);

    if (wells.length < 2) {
      stage.append(
        emptyState(
          wells.length === 0
            ? (context.run?.absences["well"] ?? t("geoscience.noRunIsLoaded"))
            : t("geoscience.onlyOneWellIsLoaded"),
        ),
      );
      return { subtitle: () => "no section" };
    }

    const hangPick = document.createElement("select");
    hangPick.className = "wb-select";
    hangPick.setAttribute("aria-label", t("geoscience.hangTheWellsOn"));
    for (const [value, text] of [
      ["sea-level", "sea level"],
      ["measured-depth", "measured depth"],
      ["marker", "a marker"],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      hangPick.append(option);
    }
    let how: HangOn = readHang(context.params["hang"]);
    hangPick.value = how;
    toolbar.append(label("hang on"), hangPick);

    /*
     * The markers there are to hang on, which nothing offered before.
     *
     * "a marker" was in the list and `hang` was always called with `null`, so choosing it drew
     * nothing and every curve said "no marker chosen to hang on" — and the choice persisted, so a
     * saved layout reopened permanently blank. The names are the formation tops the wells record, which
     * is where `topOf` reads a marker's depth from.
     *
     * Only markers that appear in more than one well are offered: hanging a section on a marker one
     * well has is hanging it on one well, and the shifts for the rest would all be refusals.
     */
    const seen = new Map<string, number>();
    for (const well of wells) {
      // Formation tops the well records, each counted once per well.
      const here = new Set((well.tops ?? []).map((top) => top.name));
      for (const name of here) seen.set(name, (seen.get(name) ?? 0) + 1);
    }
    const shared = [...seen].filter(([, wellCount]) => wellCount > 1).map(([name]) => name).sort();
    const markerPick = document.createElement("select");
    markerPick.className = "wb-select";
    markerPick.setAttribute("aria-label", t("geoscience.whichMarkerToHangOn"));
    for (const name of shared) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      markerPick.append(option);
    }
    const storedMarker = typeof context.params["marker"] === "string" ? context.params["marker"] : "";
    let marker: string | null = shared.includes(storedMarker) ? storedMarker : shared[0] ?? null;
    if (marker !== null) markerPick.value = marker;
    const markerLabel = label("marker");
    const noneShared = element("span", "wb-dim",
      t("geoscience.noMarkerIsRecordedIn"));
    toolbar.append(markerLabel, shared.length > 0 ? markerPick : noneShared);
    const showMarker = (): void => {
      const on = how === "marker";
      markerLabel.hidden = !on;
      markerPick.hidden = !on || shared.length === 0;
      noneShared.hidden = !on || shared.length > 0;
    };
    showMarker();

    const canvasBox = element("div", "wb-section-stage");
    const canvas = document.createElement("canvas");
    canvas.className = "wb-section-canvas";
    canvasBox.append(canvas);
    const notes = element("div", "wb-section-notes");
    stage.append(canvasBox, notes);

    let hung = hang(wells, how, marker);

    const paint = (): void => {
      hung = hang(wells, how, marker);
      draw(canvas, canvasBox, hung);
      paintNotes(notes, hung, how, (callID) =>
        context.bus.publish({ kind: "call", callID }, context.instanceID),
      );
    };

    hangPick.addEventListener("change", () => {
      how = readHang(hangPick.value);
      showMarker();
      context.setParams({ ...context.params, hang: how });
      paint();
    });
    markerPick.addEventListener("change", () => {
      marker = markerPick.value === "" ? null : markerPick.value;
      context.setParams({ ...context.params, marker });
      paint();
    });
    paint();

    return {
      subtitle: () => {
        const drawn = hung.filter((item) => item.shiftM !== null).length;
        return `${count(wells.length, "well")} · ${drawn} of ${hung.length} curves hung on ${how}`;
      },
      compact: () => {
        const refused = hung.filter((item) => item.shiftM === null).length;
        return (
          `${count(wells.length, "well")} hung on ${how}. ` +
          (refused === 0
            ? "Every curve could be placed."
            : `${count(refused, "curve")} could not be placed and ${refused === 1 ? "is" : "are"} ` +
              "left off rather than drawn where it lands.")
        );
      },
      resize: () => paint(),
    };
  },
};

function readHang(raw: unknown): HangOn {
  return raw === "measured-depth" || raw === "marker" ? raw : "sea-level";
}

/**
 * What the section is hung on, and which wells could not be hung on it.
 *
 * Both above the picture. Which datum is in force decides what the section means, and a reader who
 * does not know it is reading a claim about structure or a claim about thickness without being told
 * which.
 */
function paintNotes(
  box: HTMLElement,
  hung: readonly HungCurve[],
  how: HangOn,
  select: (callID: string) => void,
): void {
  box.replaceChildren();
  const head = element("div", "wb-progress-head");
  head.append(label("hung on"));
  head.append(element("span", "wb-progress-head-note", HANG_LABEL[how]));
  box.append(head);

  const refused = hung.filter((item) => item.shiftM === null);
  for (const item of refused) {
    const row = element("div", "wb-section-line");
    row.append(element("span", "wb-section-name", `${item.well.name} · ${item.curve.mnemonic}`));
    // Left off, not drawn where it happens to land — which beside shifted wells would be hundreds of
    // metres out of place while looking exactly like them.
    row.append(chip("NOT ON THIS SECTION", "bad"));
    row.append(element("span", "wb-dim", item.why));
    box.append(row);
  }

  /*
   * Whether the wells that are drawn share a frame at all.
   *
   * A correlation line between two wells in different datums joins two reference frames, which is a
   * picture of an arithmetic mistake. Checked against the first drawn curve, and stated.
   */
  const drawn = hung.filter((item) => item.shiftM !== null);
  const [first, ...rest] = drawn;
  if (first !== undefined && how !== "measured-depth") {
    for (const other of rest) {
      if (other.well.wellID === first.well.wellID) continue;
      const verdict = datumsAgree(first.curve.datum, other.curve.datum);
      if (verdict.agree) continue;
      const row = element("div", "wb-section-line");
      row.append(
        element("span", "wb-section-name", `${first.well.name} ↔ ${other.well.name}`),
      );
      row.append(chip("DIFFERENT DATUMS", "warn"));
      row.append(element("span", "wb-dim", verdict.why));
      box.append(row);
    }
  }

  // Keep the section readable as text even for imported curves without a producing call.
  for (const item of drawn) {
    const row = element("div", "wb-section-line");
    row.append(element("span", "wb-section-name", `${item.well.name} · ${item.curve.mnemonic}`));
    row.append(element("span", "wb-dim", item.why));
    const callID = item.curve.fromCallID;
    if (callID !== null) {
      const link = element("button", "wb-link", callID);
      (link as HTMLButtonElement).type = "button";
      link.addEventListener("click", () => select(callID));
      row.append(link);
    }
    box.append(row);
  }

  box.append(
    element(
      "p",
      "wb-note",
      t("geoscience.noCorrelationLinesAreDrawn") +
        t("geoscience.nextIsAnInterpretationAnd"),
    ),
  );
}

/** One column per well, curves hung on the chosen datum, gaps still gaps. */
function draw(canvas: HTMLCanvasElement, host: HTMLElement, hung: readonly HungCurve[]): void {
  const rect = host.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const size = fitCanvas(canvas, rect.width || host.clientWidth || 300, rect.height || host.clientHeight || 220);
  const ctx = context2d(canvas);
  const paint = palette(host);
  // No canvas is a test fixture. Which wells are on the section, and why the rest are not, is in the
  // notes; the panel loses its picture and none of its content.
  if (ctx === null || size === null) return;

  const drawn = hung.filter((item) => item.shiftM !== null);
  if (drawn.length === 0) return;

  // The vertical extent of everything after shifting, so no well falls off the top.
  let top = Infinity;
  let bottom = -Infinity;
  for (const item of drawn) {
    const range = depthRange([item.curve]);
    if (range === null) continue;
    top = Math.min(top, range.top + item.shiftM!);
    bottom = Math.max(bottom, range.bottom + item.shiftM!);
  }
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) return;
  const span = bottom - top || 1;

  const wells = [...new Set(drawn.map((item) => item.well.wellID))];
  const columnWidth = size.w / wells.length;
  const gutter = 30;

  ctx.fillStyle = paint.surface;
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.strokeStyle = paint.border;
  ctx.fillStyle = paint.muted;
  ctx.font = "9px ui-monospace, monospace";
  ctx.lineWidth = 0.5;
  const step = niceStep(span);
  for (let at = Math.ceil(top / step) * step; at <= bottom; at += step) {
    const y = ((at - top) / span) * (size.h - 16) + 8;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size.w, y);
    ctx.stroke();
    ctx.fillText(String(Math.round(at)), 2, y - 2);
  }

  for (const [index, wellID] of wells.entries()) {
    const left = index * columnWidth;
    const mine = drawn.filter((item) => item.well.wellID === wellID);
    ctx.strokeStyle = paint.borderStrong;
    ctx.beginPath();
    ctx.moveTo(left, 0);
    ctx.lineTo(left, size.h);
    ctx.stroke();
    ctx.fillStyle = paint.text;
    ctx.font = "10px system-ui, sans-serif";
    ctx.fillText(mine[0]?.well.name ?? wellID, left + gutter + 2, 11);

    for (const item of mine) {
      const readings = item.curve.values.filter((v): v is number => v !== null);
      // `reach`, not `span`: `span` is already the depth range this section is drawn over, and
      // shadowing it made the curve's value range the divisor for every y coordinate.
      const reach = spanOf(readings);
      if (reach === null) continue;
      const { low, high } = reach;
      const width = high - low || 1;
      ctx.strokeStyle = item.curve.source === "core" ? paint.warning : paint.accent;
      ctx.lineWidth = 1.2;
      // Segment by segment: an interval nobody logged gets no line, here as everywhere.
      for (const segment of segmentsOf(item.curve)) {
        ctx.beginPath();
        for (const [at, point] of segment.entries()) {
          const x = left + gutter + ((point.value - low) / width) * (columnWidth - gutter - 8);
          const y = ((point.depth + item.shiftM! - top) / span) * (size.h - 16) + 8;
          if (at === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  }
}

function niceStep(span: number): number {
  const raw = span / 6;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  for (const factor of [1, 2, 5]) {
    if (raw <= factor * power) return factor * power;
  }
  return 10 * power;
}
