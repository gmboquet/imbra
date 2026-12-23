import { boundedPanelRead, PanelReadEnded } from "./bounded-panel-read.js";
import { chip, element, emptyState, errorState, listOf, numberOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import type { Selection } from "./selection.js";
import { t } from "./i18n.js";

/**
 * Which parts of a surface are held up by data, and which are the drawing.
 *
 * A contoured map looks equally confident everywhere. It never is: it is pinned at the wells and
 * invented between them, and the invention is usually most of the picture. Every map in this product
 * renders the interpolation with exactly the weight of the measurement, which is not a neutral
 * presentation — it asserts, in the only language a map has, that the two are the same.
 *
 * This is the panel that says otherwise. Three bands, scaled by the observations' own typical
 * spacing rather than by a constant, because fifty wells in one field and fifty across a basin have
 * different resolutions and a fixed radius would flatter the first and condemn the second.
 *
 * **The percentage is the headline, not the picture.** A reader who takes one thing from this should
 * take the share that is drawn rather than measured; the grid is how they find *where*. So the
 * sentence goes above the canvas and says the number outright.
 */

export interface SupportField {
  cells: string[];
  width: number;
  height: number;
  counts: Record<string, number>;
  scale: { spacing: number; footprint: [number, number, number, number]; n: number; because: string };
  says: string;
}

export interface SupportReply {
  field: SupportField | null;
  crs: string | null;
  leftOut: string[];
  because: string;
}

/**
 * A support reply as the render may read it.
 *
 * Read raw, an omitted `crs` was `undefined`, which is neither a system nor null: it passed the
 * "no system recorded" check and then threw on `.trim()` the moment somebody brushed a region. An
 * omitted `field` passed `=== null` the same way and threw reading its footprint, and the catch said
 * "Support could not be computed" about a reply that had simply left something out.
 */
export interface SupportRead extends SupportReply {
  /**
   * Why there is no field: the reply said so (`stated`), left it out, or sent one nobody can read.
   * Null when there is a field. Three different sentences, and only the first means no observations.
   */
  fieldAbsence: "stated" | "omitted" | "unreadable" | null;
}

const ABSENT_FIELD = {
  omitted: { says: "The reply carried no field for that extent.", subtitle: "no field returned" },
  unreadable: { says: "The field in the reply could not be read.", subtitle: "field unreadable" },
} as const;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function readSupportReply(raw: unknown): SupportRead {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const crs = typeof r["crs"] === "string" && r["crs"].trim() !== "" ? r["crs"] : null;
  const leftOut = Array.isArray(r["leftOut"]) ? (r["leftOut"] as unknown[]).filter((v): v is string => typeof v === "string") : [];
  const because = typeof r["because"] === "string" ? r["because"] : "";
  if (!("field" in r)) return { field: null, crs, leftOut, because, fieldAbsence: "omitted" };
  if (r["field"] === null) return { field: null, crs, leftOut, because, fieldAbsence: "stated" };
  const f = (typeof r["field"] === "object" ? r["field"] : {}) as Record<string, unknown>;
  const scale = (typeof f["scale"] === "object" && f["scale"] !== null ? f["scale"] : {}) as Record<string, unknown>;
  const footprint = Array.isArray(scale["footprint"]) ? (scale["footprint"] as unknown[]) : [];
  const cells = Array.isArray(f["cells"]) ? (f["cells"] as unknown[]) : [];
  const width = f["width"];
  const height = f["height"];
  const readable = Number.isInteger(width) && (width as number) > 0 && Number.isInteger(height) && (height as number) > 0
    && cells.length === (width as number) * (height as number) && cells.every((c) => typeof c === "string")
    && footprint.length === 4 && footprint.every(finite);
  if (!readable) return { field: null, crs, leftOut, because, fieldAbsence: "unreadable" };
  const counts = typeof f["counts"] === "object" && f["counts"] !== null ? (f["counts"] as Record<string, number>) : {};
  return {
    field: {
      cells: cells as string[],
      width: width as number,
      height: height as number,
      counts,
      scale: {
        spacing: finite(scale["spacing"]) ? scale["spacing"] : Number.NaN,
        footprint: footprint as [number, number, number, number],
        n: finite(scale["n"]) ? scale["n"] : 0,
        because: typeof scale["because"] === "string" ? scale["because"] : "",
      },
      says: typeof f["says"] === "string" ? f["says"] : "",
    },
    crs, leftOut, because, fieldAbsence: null,
  };
}

export interface SupportOptions {
  /**
   * What holds up one point, rather than a whole grid.
   *
   * The picture answers "how much of this surface is measured"; this answers "is the place I am
   * looking at one of them", which is the question somebody actually has when they point at a spot.
   * Absent on a gateway without the route, in which case the picture stays a picture.
   */
  supportAt?(x: number, y: number, signal?: AbortSignal): Promise<{
    at: { x: number; y: number };
    crs: string | null;
    reading: { support: string; distance: number; nearest: string | null; because: string } | null;
    because: string;
  }>;
  /** Ask the daemon for support over a grid. Absent on a gateway without the route. */
  supportOver?(grid: {
    west: number; south: number; east: number; north: number; width: number; height: number;
  }, signal?: AbortSignal): Promise<SupportReply>;
}

/** How many cells across to draw. Beyond this the request costs more than the picture is worth. */
const CELLS = 72;
/** Whole initial read, including footprint and grid; never an unbounded asking state. */
export const SUPPORT_READ_DEADLINE_MS = 15_000;

/**
 * The colours, by custom property, resolved at draw time.
 *
 * A canvas cannot use `var(--x)` in `fillStyle`: an unparseable value is *ignored*, the previous
 * style stands, and a fresh context's previous style is black. The legend swatches set
 * `style.background`, which does resolve it — so the legend rendered correctly while the picture was
 * a black square, and the percentages beside it were right the whole time. Reading the canvas back
 * is what caught it.
 */
const VARIABLE: Record<string, string> = {
  constrained: "--support-measured",
  interpolated: "--support-between",
  extrapolated: "--support-drawn",
};

const FALLBACK: Record<string, string> = {
  constrained: "#2e7d32",
  interpolated: "#b8860b",
  extrapolated: "#b0bec5",
};

/** Read the palette off the stylesheet, so light and dark stay defined in one place. */
function palette(host: HTMLElement): Record<string, string> {
  const style = getComputedStyle(host);
  return Object.fromEntries(Object.entries(VARIABLE).map(([band, variable]) => {
    const value = style.getPropertyValue(variable).trim();
    return [band, value === "" ? FALLBACK[band]! : value];
  }));
}

const WORDS: Record<string, string> = {
  constrained: t("evidence.withinTheObservationsOwnSpacing"),
  interpolated: t("evidence.insideTheSurveyedAreaBetween"),
  extrapolated: t("evidence.beyondTheObservationsEntirelyNothing"),
};

function draw(canvas: HTMLCanvasElement, field: SupportField): void {
  const context = canvas.getContext("2d");
  if (context === null) return;
  const colours = palette(canvas);
  // Sized from the canvas's own box rather than the panel's, and only after layout: reading a parent
  // width before it has one gives a 7-pixel picture that looks like a rendering bug.
  const box = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round((box.width * field.height) / field.width) * scale);
  const cellW = canvas.width / field.width;
  const cellH = canvas.height / field.height;
  for (let row = 0; row < field.height; row += 1) {
    for (let column = 0; column < field.width; column += 1) {
      const band = field.cells[row * field.width + column];
      context.fillStyle = colours[band ?? "extrapolated"] ?? colours["extrapolated"]!;
      // A whole pixel more than the cell, so the seams between cells do not show as a grid the data
      // does not have.
      context.fillRect(column * cellW, row * cellH, cellW + 1, cellH + 1);
    }
  }
}

export function mountSupport(
  body: HTMLElement,
  options: SupportOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void; resize(): void; react?(selection: Selection, origin: string): void } {
  const stage = element("div", "wb-stage support");
  body.append(stage);
  const headline = element("p", "sup-says", "");
  const legend = element("div", "sup-legend");
  const point = element("div", "sup-point");
  const canvasBox = element("div", "sup-stage");
  const canvas = document.createElement("canvas");
  canvas.className = "sup-canvas";
  canvasBox.append(canvas);
  const scope = element("p", "sup-word", t("evidence.workspaceObservationsThisViewDoes"));
  const controls = element("div", "wb-field-top");
  const retry = element("button", "wb-button", t("evidence.readWorkspaceSupport"));
  retry.type = "button";
  const cancel = element("button", "wb-link", t("evidence.cancelRead"));
  cancel.type = "button";
  cancel.disabled = true;
  const status = element("p", "sup-word");
  status.setAttribute("role", "status");
  point.setAttribute("aria-live", "polite");
  controls.append(retry, cancel);
  stage.append(scope, controls, status, headline, canvasBox, point, legend);
  let destroyed = false;
  let asked = 0;
  const pending = new Set<{ cancel(): void }>();
  const controlsState = (): void => {
    cancel.disabled = pending.size === 0;
    retry.disabled = pending.size > 0;
    stage.setAttribute("aria-busy", String(pending.size > 0));
    status.textContent = pending.size > 0 ? t("evidence.waitingForTheWorkspaceThis") : "";
  };
  const read = <T>(fetch: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const request = boundedPanelRead(fetch, SUPPORT_READ_DEADLINE_MS);
    pending.add(request);
    controlsState();
    return request.promise.finally(() => {
      pending.delete(request);
      if (!destroyed) controlsState();
    });
  };
  const failure = (error: unknown, message: string, route: string): HTMLElement =>
    error instanceof PanelReadEnded ? element("p", "sup-word", error.reason === "deadline"
      ? t("evidence.theWorkspaceDidNotAnswer")
      : t("evidence.stoppedWaitingForThisRead"))
      : errorState(message + t("evidence.tryReadWorkspaceSupportAgain"), route);
  cancel.addEventListener("click", () => {
    ++turn; ++asked; held = null; answered = true;
    for (const request of pending) request.cancel();
    report(failure(new PanelReadEnded("cancelled"), "", ""));
    drawn = "read cancelled";
    retry.disabled = false;
    retry.focus();
  });

  if (options.supportAt !== undefined) {
    canvas.style.cursor = "crosshair";
    /*
     * The latest click wins, by number rather than by luck.
     *
     * Two clicks left whichever reply was slower on screen — under *its own* coordinates, so it read
     * as a correct answer about a place the reader was no longer pointing at.
     */

    /*
     * Named and focusable, because clicking it is the only way to probe a point.
     *
     * It had no role, no accessible name and no tab stop, so the one thing this panel lets a reader
     * do was unavailable from a keyboard and invisible to a screen reader.
     */
    canvas.setAttribute("role", "application");
    canvas.setAttribute("tabindex", "0");
    canvas.setAttribute("aria-label",
      t("evidence.supportFieldClickAPlace"));
    canvas.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      // The centre of the drawn extent: a keyboard has no pointer, and the middle is the one place
      // that needs no arbitrary choice.
      const box = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new MouseEvent("click", {
        clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true,
      }));
    });
    canvas.addEventListener("click", (event) => {
      if (drawnOver === null || options.supportAt === undefined) return;
      const mine = ++asked;
      const box = canvas.getBoundingClientRect();
      const [west, south, east, north] = drawnOver;
      const x = west + ((event.clientX - box.left) / Math.max(1, box.width)) * (east - west);
      // Canvas y runs down and northings run up.
      const y = north - ((event.clientY - box.top) / Math.max(1, box.height)) * (north - south);
      point.replaceChildren(element("p", "sup-word", t("evidence.asking")));
      void read((signal) => options.supportAt!(x, y, signal))
        .then((reply) => {
          if (destroyed || mine !== asked) return;
          point.replaceChildren();
          /*
           * A reading is only a reading when it carries the band it is drawn in.
           *
           * `=== null` let an omitted `reading` through as undefined, and a reading without its
           * `support` or `distance` threw on `.toUpperCase` or `.toLocaleString` after the point had
           * started to render — so the catch replaced it with "That point could not be checked", about
           * a point the daemon had answered for.
           */
          const reading = reply.reading;
          if (reading === null || reading === undefined || typeof reading.support !== "string") {
            point.append(element("p", "sup-word",
              textOf(reply.because) ?? t("evidence.theReplyDidNotSay")));
            return;
          }
          const band = reading.support;
          point.append(chip(band.toUpperCase(), band === "constrained" ? "good" : band === "interpolated" ? "warn" : "bad"));
          point.append(element("span", "sup-at",
            `${x.toLocaleString("en", { maximumFractionDigits: 1 })}, ${y.toLocaleString("en", { maximumFractionDigits: 1 })}`));
          point.append(element("p", "sup-word", textOf(reading.because) ?? t("evidence.theReplyGaveNoReason")));
          if (typeof reading.nearest === "string" && reading.nearest !== "") {
            const distance = numberOf(reading.distance);
            point.append(element("p", "sup-word",
              t("evidence.nearestObservation", { nearest: reading.nearest }) +
              (distance === null
                ? t("evidence.atADistanceTheReply")
                : t("evidence.awayInTheUnitsOf", { toLocaleString: distance.toLocaleString("en", { maximumFractionDigits: 1 }) }) +
                  `${textOf(reply.crs) ?? t("evidence.anUnrecordedSystem")}.`)));
          }
        })
        .catch((error: unknown) => {
          if (destroyed || mine !== asked) return;
          point.replaceChildren(failure(error, t("evidence.thatPointCouldNotBe"), t("evidence.getV1SupportAt")));
          drawn = "point not checked";
        });
    });
  }

  let field: SupportField | null = null;
  let drawn = "nothing measured";
  /*
   * The extent the picture was drawn over, kept because a click has to become a coordinate.
   *
   * `field.scale.footprint` is where the observations are, which is not the same rectangle: the
   * drawing adds a margin so the edge of the data reads as an edge. Mapping a click through the
   * footprint instead would land every point about ten per cent off, in the direction that makes
   * extrapolated cells look measured.
   */
  let drawnOver: [number, number, number, number] | null = null;
  /** The system the observations are in, learned from the first reply. Needed to refuse a region. */
  let fieldCrs: string | null = null;
  /*
   * Whether a reply has arrived at all, which `fieldCrs === null` does not tell us.
   *
   * `null` is also a legitimate answer — `observations()` returns whatever it holds, including no
   * recorded system — so treating it as "not known yet" meant a workspace whose observations carry no
   * CRS held every brushed region forever, with no message, no chip and no change of subtitle.
   */
  let answered = false;
  /** The latest request wins, so the opening probe cannot overwrite a region asked for since. */
  let turn = 0;
  /*
   * A region that arrived before the panel knew what system it was in.
   *
   * The dock hands a newly mounted panel the standing selection in a microtask, which is long before
   * the two requests that learn the observations' footprint have answered — so `fieldCrs` is still
   * null and the guard below would have waved the region through on exactly the path that matters
   * most, the one where somebody brushed first and opened this second.
   */
  let held: { bbox: [number, number, number, number]; crs: string } | null = null;

  const useRegion = (region: { bbox: [number, number, number, number]; crs: string }): void => {
    // `[south, west, north, east]`, as the Selection type states. Reading it longitude-first
    // transposed every brushed rectangle into the wrong hemisphere and answered about it.
    const [south, west, north, east] = region.bbox;
    if (options.supportOver === undefined) return;
    // A brush with no area is a point, and "how much of this is measured" has no answer over one.
    if (!(east > west) || !(north > south)) {
      report(element("p", "sup-word",
        t("evidence.thatSelectionHasNoArea") +
        t("evidence.measuredSoThereIsNothing")));
      return;
    }
    /*
     * A region in another coordinate system is refused, not re-gridded.
     *
     * `v1/support` takes a bare extent and no system, so it reads whatever numbers it is given as the
     * observations' own. The study area published by the case bar is in EPSG:4326 and this
     * workspace's observations are in a projected system whose numbers run to millions — handing the
     * degrees over would have drawn a field of pure extrapolation and called it a finding about the
     * licence block. The spatial panel makes the same refusal; there the daemon can make it, here
     * nothing downstream can, so it is made here.
     */
    if (!answered) { held = region; return; }
    if (fieldCrs === null) {
      report(element("p", "sup-word",
        t("evidence.thatRegionIsInAnd2", { crs: region.crs }) +
        t("evidence.thisRouteTakesAnExtent") +
        t("evidence.andUsingItAnywayIs")));
      return;
    }
    if (region.crs.trim() !== fieldCrs.trim()) {
      point.replaceChildren(
        chip("REGION NOT USED", "warn"),
        element("p", "sup-word",
          t("evidence.thatRegionIsInAnd", { crs: region.crs, fieldCrs }) +
          t("evidence.anExtentWithNoSystem") +
          t("evidence.ofTheObservationsOwnFootprint")));
      return;
    }
    const mine = ++turn;
    point.replaceChildren();
    void read((signal) => options.supportOver!({ west, south, east, north, width: CELLS, height: CELLS }, signal))
      /*
       * `drawnOver` moves only once the picture does.
       *
       * Setting it beside the request left a failed region pointing the click probe at an extent that
       * was never drawn: the canvas still showed the footprint while a click at its centre asked
       * about the middle of the rejected box. That is the mapping error the `drawnOver` comment
       * warns about, three orders of magnitude larger.
       */
      .then((reply) => {
        if (destroyed || mine !== turn) return;
        drawnOver = [west, south, east, north];
        show(readSupportReply(reply));
      })
      .catch((error: unknown) => {
        if (destroyed || mine !== turn) return;
        report(failure(error, t("evidence.supportCouldNotBeComputed2"), t("evidence.getV1Support")));
        drawn = "region not computed";
      });
  };

  /*
   * A failure is reported *into* the panel, never by replacing it.
   *
   * `stage.replaceChildren(...)` detached `headline`, the canvas, `point` and `legend` — nodes made
   * once at mount and never re-appended. One failed region left the panel permanently unable to draw:
   * a later successful reply updated the subtitle to "62% measured" while the body still read
   * "Support could not be computed", and the canvas it drew into had been sized from a detached box.
   */
  const report = (node: HTMLElement): void => {
    point.replaceChildren(node);
  };

  /*
   * Set the moment the panel knows what it is dealing with, however that turned out.
   *
   * `answered` was set inside `show`'s success path only, so a probe that rejected left it false for
   * ever and every later brush went into `held` and was dropped in silence — the very behaviour the
   * flag was added to end, one branch over. It is now set by the probe's failure path too, and the
   * held region is replayed from here rather than from the bottom of `show`, which an early return
   * could skip.
   */
  const settled = (): void => {
    answered = true;
    if (held !== null) { const region = held; held = null; useRegion(region); }
  };

  const show = (reply: SupportRead): void => {
    // `point` is shared with the click probe and with region refusals, so a fresh picture clears it —
    // otherwise "Support could not be computed for that region" sat above a field that had just been
    // drawn successfully.
    point.replaceChildren();
    /*
     * A reply that carries no system does not erase one already learned.
     *
     * Assigning unconditionally threw away the probe's CRS whenever the drawing request came back
     * with `crs: null` — which is a legitimate reply meaning "no observations in that extent" — and a
     * region then brushed *in the observations' own system* was refused as being in a system nothing
     * had recorded. That is the false sentence the last round's fix says it removed; it covered the
     * request rejecting and not the request answering with nothing.
     */
    if (reply.crs !== null) fieldCrs = reply.crs;
    field = reply.field;
    if (field === null) {
      /*
       * The headline and the canvas describe the same absent field, so both go with it.
       *
       * `field` was cleared and the legend emptied while the headline still read "62% of this surface
       * is measured" above "No observations fall in that extent", with the previous bitmap left on
       * the canvas — three statements about two different extents at once.
       */
      const absent = reply.fieldAbsence === "omitted" || reply.fieldAbsence === "unreadable" ? ABSENT_FIELD[reply.fieldAbsence] : null;
      report(emptyState(absent?.says ?? textOf(reply.because) ?? t("evidence.noFieldWasReturnedFor")));
      if (reply.fieldAbsence === "stated") point.append(element("p", "sup-word",
        t("evidence.toInspectSupportAddObservations")));
      legend.replaceChildren();
      headline.textContent = "";
      const context = canvas.getContext("2d");
      if (context !== null) context.clearRect(0, 0, canvas.width, canvas.height);
      drawn = absent?.subtitle ?? "no observations";
      settled();
      return;
    }
    const total = field.cells.length;
    /*
     * Tallied from the cells this panel draws, not from a `counts` field beside them.
     *
     * The legend and the picture came from two places and nothing checked they agreed. A reply
     * carrying four cells and `counts: { constrained: 1 }` drew one green, one amber and two grey
     * cells under a legend reading 25% / 0% / 0%; a reply whose `counts` used the daemon's own words
     * (`measured`, `between`, `drawn`) put 0% against every band beside a fully painted field, and
     * the subtitle said "0% measured" about it. The cells are what the reader is looking at, so they
     * are what the legend counts.
     */
    const tally = new Map<string, number>();
    for (const cell of field.cells) tally.set(cell, (tally.get(cell) ?? 0) + 1);
    // A field with no cells divides to NaN, which rendered "NaN% within the observations' own spacing".
    const share = (band: string): number =>
      total === 0 ? 0 : Math.round(((tally.get(band) ?? 0) / total) * 100);
    drawn = `${share("constrained")}% measured`;
    headline.textContent = textOf(reply.because) ?? "";
    legend.replaceChildren();
    for (const band of ["constrained", "interpolated", "extrapolated"]) {
      const swatch = element("span", `sup-swatch sup-${band}`);
      swatch.style.background = `var(${VARIABLE[band]}, ${FALLBACK[band]})`;
      const line = element("div", "sup-key");
      line.append(swatch, chip(`${share(band)}%`, band === "constrained" ? "good" : "plain"),
        element("span", "sup-word", WORDS[band]!));
      legend.append(line);
    }
    const leftOut = listOf(reply.leftOut).items.filter((s): s is string => typeof s === "string");
    if (leftOut.length > 0) {
      // Observations in another coordinate system are left out rather than mixed in, which is right
      // and means this picture is of fewer observations than the store holds. Saying so is the point.
      legend.append(element("p", "sup-word",
        (leftOut.length === 1 ? t("evidence.observationsInOtherCoordinateSystem", { length: leftOut.length }) : t("evidence.observationsInOtherCoordinateSystems", { length: leftOut.length })) +
        t("evidence.wereLeftOutRatherThan", { join: leftOut.join(", ") })));
    }
    // Before the drawing, so a throw in the canvas code cannot lose a region somebody asked for.
    settled();
    draw(canvas, field);
  };

  const load = (): void => {
    if (options.supportOver === undefined || destroyed) return;
    const mine = ++turn;
    ++asked;
    for (const request of pending) request.cancel();
    report(element("p", "sup-word", t("evidence.askingWhichPartsOfThis")));
    drawn = "reading workspace support";
    // No run-layer gate: support is scoped to the workspace and can exist without current-run layers.
    void read(async (signal) => {
      const probe = readSupportReply(await options.supportOver!(
        { west: 0, south: 0, east: 1, north: 1, width: 2, height: 2 }, signal));
      if (signal.aborted || destroyed || mine !== turn) throw new PanelReadEnded("cancelled");
      fieldCrs = probe.crs;
      if (probe.field === null) return { reply: probe, extent: null };
      const [west, south, east, north] = probe.field.scale.footprint;
      const padX = (east - west) * 0.1 || 1;
      const padY = (north - south) * 0.1 || 1;
      const extent: [number, number, number, number] = [west - padX, south - padY, east + padX, north + padY];
      const full = await options.supportOver!({
        west: extent[0], south: extent[1], east: extent[2], north: extent[3], width: CELLS, height: CELLS,
      }, signal);
      return { reply: readSupportReply(full), extent };
    }).then(({ reply, extent }) => {
      if (destroyed || mine !== turn) return;
      drawnOver = extent;
      show(reply);
    }).catch((error: unknown) => {
      if (destroyed || mine !== turn) return;
      report(failure(error, t("evidence.supportCouldNotBeComputed"), t("evidence.getV1Support")));
      drawn = error instanceof PanelReadEnded && error.reason === "deadline" ? "read timed out" : "not computed";
      settled();
    });
  };
  retry.addEventListener("click", load);
  if (options.supportOver === undefined) {
    stage.replaceChildren(emptyState(
      t("evidence.thisGatewayCannotSayWhich")));
    drawn = "support reader unavailable";
  } else load();

  return {
    subtitle: () => drawn,
    destroy: () => {
      destroyed = true; ++turn; ++asked; held = null;
      for (const request of pending) request.cancel();
      pending.clear(); stage.remove();
    },
    resize: () => { if (field !== null) draw(canvas, field); },
    /*
     * A brushed region is redrawn over, because "how much of *this* is measured" is the question.
     *
     * The panel opens over the observations' own footprint, which answers it for the whole workspace.
     * Somebody who brushes a licence block is asking a narrower question, and answering it by
     * re-gridding is the one case where re-rendering on a selection is right rather than the scroll-
     * position theft the contract warns about: there is no scroll position here, only a picture of
     * whatever extent was last asked for.
     */
    react(selection) {
      if (selection === null || selection.kind !== "region") return;
      useRegion({ bbox: selection.bbox, crs: selection.crs });
    },
  };
}

export const supportPanel: PanelDefinition = {
  type: "support",
  get name() {
    return "Measured or drawn";
  },
  minWidth: 280,
  minHeight: 280,
  // A region is a narrower version of this panel's own question, so it answers one. Nothing else
  // selectable here has a bearing on which parts of a surface are measured.
  expresses: ["region"],
  mount(body, context) {
    const options = (context.params["support"] ?? {}) as SupportOptions;
    return mountSupport(body, options, context);
  },
};
