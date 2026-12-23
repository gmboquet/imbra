import { chip, element, errorState, label, listOf, numberOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { numberOrNull, pairsIn } from "./read-number.js";
import type { Selection } from "./selection.js";
import { t } from "./i18n.js";

/**
 * What is near a place, and what falls inside a shape — in a coordinate system somebody named.
 *
 * **The coordinate system is required and never defaulted.** Defaulting it to whatever the store
 * happens to hold turns the one refusal this is built around into a silent agreement: two eastings
 * from different projections subtract to a number that looks like a distance and is not one. So a
 * mismatch comes back as a refusal with both systems named, and this panel renders that as an answer
 * rather than as an error — then offers the workspace's own system as one click, because a refusal
 * that tells you what to do next is worth more than one that only says no.
 *
 * **A distance is not a number.** The store reports the unit it worked in, and for a user-defined
 * projection that unit is "projected units, which this cannot prove are metres". Quoting 3,263,027
 * without that is quoting a figure nobody can act on, so the unit sits beside every distance and the
 * unprovable case is said in words.
 *
 * **Inside is tested against the boundary, not its bounding box.** A licence block is not a
 * rectangle, and a bounding-box answer includes every well in the bay of a concave boundary. The
 * reply says which was tested and the panel repeats it, because the two answers differ silently.
 */

export interface Near {
  crs: string | null;
  found: { id: string; point: { x: number; y: number }; distance: number }[];
  unit: string | null;
  because: string;
}

export interface Inside {
  crs: string | null;
  inside: { id: string; point: { x: number; y: number } }[];
  considered: number;
  because: string;
}

export interface Moved {
  longitude?: number; latitude?: number; easting?: number; northing?: number; zone?: number;
  path?: { from: string; to: string; method: string; accuracyM: number; because: string }[];
  code?: string; message?: string;
}

export interface SpatialOptions {
  near?(query: { x: number; y: number; crs: string; radius: number | null; limit: number }): Promise<Near>;
  inside?(shape: { crs: string; ring: { x: number; y: number }[] | null; extent: number[] | null }): Promise<Inside>;
  /**
   * Move a point between systems, which is what the other two modes refuse to do implicitly.
   *
   * Here it is the whole question, so the refusals are the answer: a datum change without its
   * parameters is declined rather than warned about, and when the parameters are supplied the reply
   * carries every step and what each one cost. All four parameters or none — three with no stated
   * accuracy give a coordinate whose error nobody can quote.
   */
  reproject?(query: {
    x: number; y: number; from: string; to: string;
    shift: { dx: number; dy: number; dz: number; accuracy: number; source: string } | null;
  }): Promise<Moved>;
}

function field(placeholder: string, value: string, basis: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  // `label()` renders a span, not a <label for>, so nothing here would name this control to a screen
  // reader — and a placeholder is not an accessible name: it is gone the moment somebody types.
  input.setAttribute("aria-label", placeholder);
  input.value = value;
  input.style.flex = `1 1 ${basis}`;
  input.style.minWidth = "4rem";
  input.style.width = "auto";
  return input;
}

/*
 * Corners are read through `pairsIn`, which refuses rather than repairs.
 *
 * Splitting on a separator run yields an empty leading token for any text that starts with one, and
 * `Number("")` is 0 — so a single leading space turned "0, 3262000  4000, 3262000 …" into corners
 * shifted by one place and drew a polygon nobody typed, with nothing on screen able to show it. An
 * odd count is refused for the same reason: dropping the stray silently is a shape one corner short.
 */

export function mountSpatial(
  body: HTMLElement,
  options: SpatialOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void; react?(selection: Selection, origin: string): void } {
  const stage = element("div", "wb-stage geo");
  body.append(stage);
  let subtitle = "nothing asked";

  if (options.near === undefined) {
    stage.append(element("p", "geo-why",
      t("geoscience.thisGatewayCannotAnswerWhere") +
      t("geoscience.formWithNowhereToSend")));
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  let mode: "near" | "inside" | "move" = "near";
  // The later ask wins across all three modes: switching mode and asking again must not be
  // overwritten by the previous mode's reply arriving late under this mode's heading.
  let turn = 0;
  const crs = field(t("geoscience.theSystemTheseCoordinatesAre"), "", "12rem");
  const x = field(t("geoscience.xEasting"), "0", "5rem");
  const y = field(t("geoscience.yNorthing"), "0", "5rem");
  const radius = field(t("geoscience.radiusBlankNoLimit"), "", "6rem");
  const ring = field(t("geoscience.boundaryXYXY"), "0, 3262000  4000, 3262000  4000, 3264000  0, 3264000", "16rem");
  const toCrs = field(t("geoscience.intoWhichSystem"), "WGS 84 / UTM zone 11N", "12rem");
  const dx = field(t("geoscience.dx"), "", "3rem");
  const dy = field(t("geoscience.dy"), "", "3rem");
  const dz = field(t("geoscience.dz"), "", "3rem");
  const accuracy = field("± m", "", "3rem");
  const source = field(t("geoscience.whoPublishedThisShift"), "", "10rem");

  const nearLine = element("div", "geo-row");
  nearLine.append(x, y, radius);
  const insideLine = element("div", "geo-row");
  insideLine.append(ring);
  insideLine.hidden = true;
  const moveLine = element("div", "geo-row");
  moveLine.append(toCrs);
  const shiftLine = element("div", "geo-row");
  shiftLine.append(dx, dy, dz, accuracy, source);
  const shiftNote = element("p", "geo-why",
    t("geoscience.leaveTheShiftBlankTo") +
    t("geoscience.parametersWithNoStatedAccuracy2") +
    t("geoscience.withNoPublishedSourceIs"));
  const moveBlock = element("div", "geo-move");
  moveBlock.append(moveLine, shiftLine, shiftNote);
  moveBlock.hidden = true;

  const run = element("button", "geo-go", t("geoscience.whatIsNearIt"));
  run.setAttribute("type", "submit");
  const tabs = element("div", "geo-modes");
  const nearTab = element("button", "geo-mode on", t("geoscience.whatIsNearAPoint"));
  const insideTab = element("button", "geo-mode", t("geoscience.whatIsInsideAShape"));
  const moveTab = element("button", "geo-mode", t("geoscience.moveAPoint"));
  for (const tab of [nearTab, insideTab, moveTab]) tab.setAttribute("type", "button");
  const choose = (next: "near" | "inside" | "move"): void => {
    mode = next;
    nearTab.className = next === "near" ? "geo-mode on" : "geo-mode";
    insideTab.className = next === "inside" ? "geo-mode on" : "geo-mode";
    moveTab.className = next === "move" ? "geo-mode on" : "geo-mode";
    /*
     * Said in the markup and in the button, not only in a background tint.
     *
     * The selected mode differed from the others by a 5%-black background and a text colour, with
     * nothing in the accessibility tree — and the submit button read "Ask" in all three, so there was
     * no non-colour cue anywhere as to which question was about to be asked.
     */
    nearTab.setAttribute("aria-pressed", String(next === "near"));
    insideTab.setAttribute("aria-pressed", String(next === "inside"));
    moveTab.setAttribute("aria-pressed", String(next === "move"));
    run.textContent = next === "near" ? t("geoscience.whatIsNearIt") : next === "inside" ? t("geoscience.whatIsInsideIt") : t("geoscience.moveIt");
    // The point inputs are shared: moving a point needs the same x and y as asking what is near it.
    nearLine.hidden = next === "inside";
    radius.hidden = next !== "near";
    insideLine.hidden = next !== "inside";
    moveBlock.hidden = next !== "move";
  };
  nearTab.addEventListener("click", () => choose("near"));
  insideTab.addEventListener("click", () => choose("inside"));
  moveTab.addEventListener("click", () => choose("move"));
  tabs.append(nearTab, insideTab, moveTab);

  const form = element("form", "geo-form");
  form.append(tabs, label("coordinate system"), crs, nearLine, insideLine, moveBlock, run);
  const answer = element("div", "geo-answer");
  stage.append(form, answer);

  /*
   * The workspace's own system, offered rather than assumed.
   *
   * Every reply names it, including a refusal — so after one mismatch the panel can hand over the
   * exact string that would have worked. Assuming it instead is the silent agreement this refuses.
   */
  const offer = (held: unknown): HTMLElement | null => {
    // A string or nothing. `=== null` let an omitted `crs` through as undefined, and calling `.trim()`
    // on it threw after the answer had rendered — so the catch replaced a correct result with "That
    // shape could not be tested", about a reply that had simply not named its system.
    if (typeof held !== "string" || held.trim() === "" || held.trim() === crs.value.trim()) return null;
    const line = element("p", "geo-offer");
    const use = element("button", "geo-use", t("geoscience.use", { held }));
    use.setAttribute("type", "button");
    use.addEventListener("click", () => { crs.value = held; run.click(); });
    line.append(element("span", "geo-word", t("geoscience.thisWorkspaceSObservationsAre")), use);
    return line;
  };

  /*
   * A distance always carries the unit it was measured in.
   *
   * For a user-defined projection the store says outright that it cannot prove the unit is metres,
   * and that sentence must travel with the number: 3,263,027 of something unnamed is not a distance
   * anybody can act on.
   */
  const distance = (value: number, unit: string | null): string =>
    `${value.toLocaleString("en", { maximumFractionDigits: 1 })} ${unit ?? t("geoscience.inAnUnrecordedUnit")}`;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    // Bumped before NO SYSTEM and NOT A COORDINATE, so an in-flight reply cannot replace either.
    const mine = ++turn;
    const system = crs.value.trim();
    if (system === "") {
      answer.replaceChildren(chip("NO SYSTEM", "bad"), element("p", "geo-why",
        t("geoscience.aCoordinateSystemIsRequired") +
        t("geoscience.twoOfThemFromDifferent")));
      subtitle = "no system";
      return;
    }
    /*
     * A coordinate that will not parse is refused, never replaced with the origin.
     *
     * `Number(x.value) || 0` sent (0, 0) for anything unreadable, and the daemon's own
     * `Number.isFinite` guard could never fire because the client had already substituted a finite
     * number. The likeliest way in is this panel's own output: every distance and coordinate it
     * prints goes through `toLocaleString`, so "3,263,027" copied from the result list and pasted
     * back is NaN — and the answer would have come back measured from the origin, silently.
     */
    const at = mode === "inside" ? { x: 0, y: 0 } : { x: numberOrNull(x.value), y: numberOrNull(y.value) };
    if (at.x === null || at.y === null) {
      /*
       * Name the field that failed, and say why that one failed.
       *
       * This named both fields whatever happened, so typing "abc" into x was answered with `"abc" and
       * "2000" are not [numbers]` — and 2000 is a number. That is the same falsehood `settingsIn` was
       * fixed for, where a valid parameter beside an unreadable one got reported as unreadable too: a
       * reader who believes it goes and edits the field that was right.
       *
       * The thousands-separator note went out with every refusal, including for a blank box and for
       * text with no separator in it. Advice that does not apply to what you typed reads as the panel
       * not having looked.
       */
      const bad = ([["x", x.value], ["y", y.value]] as const)
        .filter(([, raw]) => numberOrNull(raw) === null)
        .map(([name, raw]) => {
          const typed = raw.trim();
          if (typed === "") return `${name} is empty`;
          if (/\d,\d/.test(typed)) {
            return `${name} is "${typed}", where a comma sits between two digits — a thousands mark, a ` +
              "decimal comma and a separator all look like that, so nothing can tell which was meant";
          }
          return `${name} is "${typed}", which is not a number`;
        });
      answer.replaceChildren(chip("NOT A COORDINATE", "bad"), element("p", "geo-why",
        t("geoscience.treatingItAsZeroWould", { join: bad.join("; ") }) +
        t("geoscience.aboutHere")));
      subtitle = "not a coordinate";
      return;
    }

    // The caption follows the body: leaving the last run's verdict here puts a finished
    // answer over a body saying the next one is still being computed.
    answer.replaceChildren(element("p", "geo-why", t("geoscience.asking")));
    subtitle = "asking…";

    if (mode === "move") {
      if (options.reproject === undefined) {
        answer.replaceChildren(element("p", "geo-why", t("geoscience.thisGatewayCannotMoveA")));
        // A missing route, not an answer about this point: without this the title bar kept the last
        // query's "1 near" over a body saying the move cannot be done at all.
        subtitle = "cannot move a point here";
        return;
      }
      /*
       * Counted by what parses, not by what is non-blank.
       *
       * `given` counted boxes with text in them and the numbers were then read with a bare `Number`,
       * so "1,000" or "abc" in dx passed this completeness check, reached the daemon as `NaN`, was
       * dropped there, and came back as the 400 about an incomplete transformation — which this panel
       * renders as NO ROUTE. A mistyped digit was reported as a refusal about the transformation
       * while all four boxes visibly held text.
       */
      const parts = [dx, dy, dz, accuracy].map((f) => f.value.trim());
      const read = [dx, dy, dz, accuracy].map((f) => numberOrNull(f.value));
      const filled = parts.filter((v) => v !== "").length;
      const parsed = read.filter((v) => v !== null).length;
      if (filled > 0 && parsed < filled) {
        const bad = [t("geoscience.dx"), t("geoscience.dy"), t("geoscience.dz"), t("geoscience.accuracy")].filter((_, n) => parts[n] !== "" && read[n] === null);
        answer.replaceChildren(chip("SHIFT NOT A NUMBER", "bad"), element("p", "geo-why",
          (bad.length === 1 ? (bad.length === 1 ? t("geoscience.isNotANumber", { join: bad.join(", ") }) : t("geoscience.isNotNumbers", { join: bad.join(", ") })) : (bad.length === 1 ? t("geoscience.areNotANumber", { join: bad.join(", ") }) : t("geoscience.areNotNumbers", { join: bad.join(", ") }))) +
          t("geoscience.aShiftWithAnUnreadable") +
          t("geoscience.oneTheDifferenceIsBetween")));
        subtitle = "shift not a number";
        return;
      }
      const given = parsed;
      if (given > 0 && (given < 4 || source.value.trim() === "")) {
        answer.replaceChildren(chip("INCOMPLETE SHIFT", "bad"), element("p", "geo-why",
          t("geoscience.aDatumTransformationNeedsDx") +
          t("geoscience.parametersWithNoStatedAccuracy") +
          t("geoscience.theFailureThisRefusesTo")));
        subtitle = "incomplete shift";
        return;
      }
      void options.reproject({
        x: at.x,
        y: at.y,
        from: system,
        to: toCrs.value.trim(),
        shift: given === 4
          ? { dx: read[0]!, dy: read[1]!, dz: read[2]!, accuracy: read[3]!, source: source.value.trim() }
          : null,
      })
        .then((reply) => {
          if (mine !== turn) return;
          answer.replaceChildren();
          if (reply.code !== undefined) {
            /*
             * A refused move is the answer, not a failure.
             *
             * "These datums are 200 m apart, supply the transformation" is the most useful sentence
             * this panel produces, and showing it as an error would read as the tool being broken
             * rather than as the coordinate not being movable without stating what it costs.
             */
            answer.append(chip("NO ROUTE", "warn"), element("p", "geo-why", reply.message ?? t("geoscience.noRoute")));
            subtitle = "no route";
            return;
          }
          /*
           * The worst step, said as the worst step — and rounded.
           *
           * This summed the steps while the comment beside it claimed it took the worst, which is two
           * different numbers and neither is the statistically standard combination. Summing
           * overstates a chain whose errors are independent; the largest single step is the bound a
           * reader can defend without asserting independence nobody established, so that is what is
           * shown, and the sum is not. Rounded because 0.1 + 0.2 rendered as ±0.30000000000000004 m.
           */
          /*
           * A reply with no coordinate in it is not a coordinate of zero, and a reply with no path is
           * not an exact one.
           *
           * Every field of `Moved` is optional and the gateway hands the daemon's JSON over
           * unvalidated, so `{}` rendered "MOVED, EXACT" over "0.00000000, 0.00000000" — the origin,
           * presented as an answer, in the panel whose own comment says a coordinate is never
           * replaced with one. An absent `accuracyM` did the same through `Math.max(NaN)`.
           */
          const steps = (reply.path ?? []).filter((step) =>
            typeof step?.accuracyM === "number" && Number.isFinite(step.accuracyM));
          const lostSteps = (reply.path ?? []).length - steps.length;
          const east = typeof reply.easting === "number" && Number.isFinite(reply.easting) ? reply.easting : null;
          const north = typeof reply.northing === "number" && Number.isFinite(reply.northing) ? reply.northing : null;
          const lon = typeof reply.longitude === "number" && Number.isFinite(reply.longitude) ? reply.longitude : null;
          const lat = typeof reply.latitude === "number" && Number.isFinite(reply.latitude) ? reply.latitude : null;
          const placed = (east !== null && north !== null) || (lon !== null && lat !== null);
          if (!placed) {
            answer.append(chip("NO COORDINATE", "bad"), element("p", "geo-why",
              t("geoscience.theMoveCameBackWithout") +
              t("geoscience.printingTheOriginHereWould")));
            subtitle = "no coordinate";
            return;
          }
          const worst = steps.reduce((most, step) => Math.max(most, step.accuracyM), 0);
          const shown = Math.round(worst * 1000) / 1000;
          answer.append(chip(
            lostSteps > 0 ? "MOVED, ACCURACY INCOMPLETE"
              : worst > 0 ? `MOVED, AT BEST ±${shown} m`
              : (reply.path ?? []).length === 0 ? "MOVED, NO PATH RECORDED" : "MOVED, EXACT",
            lostSteps > 0 || (reply.path ?? []).length === 0 ? "warn" : worst > 0 ? "warn" : "good",
          ));
          if (lostSteps > 0) {
            answer.append(element("p", "geo-why",
              t("geoscience.ofStepsStateNoAccuracy", { lostSteps, length: (reply.path ?? []).length }) +
              t("geoscience.givenTheWorstOfThe") +
              t("geoscience.andTheRealWorstMay", { value: steps.length === 0 ? t("geoscience.unavailable") : `±${shown} m` })));
          }
          answer.append(element("p", "geo-why",
            east !== null && north !== null
              ? `${east.toLocaleString("en", { maximumFractionDigits: 3 })}, ` +
                `${north.toLocaleString("en", { maximumFractionDigits: 3 })}` +
                // A zone the reply names; `null` is no zone, and printing it gave "in zone null".
                `${typeof reply.zone === "number" && Number.isFinite(reply.zone) ? t("geoscience.inZone", { zone: reply.zone }) : ""}`
              : `${lon!.toFixed(8)}, ${lat!.toFixed(8)}`));
          // Every step, because the headline is only the worst of them and a single number hides
          // which step it came from — and whether the others are close behind it or negligible.
          for (const step of reply.path ?? []) {
            const line = element("div", "geo-found");
            // `from`, `to` and `because` come off the same unvalidated JSON as the accuracy, and an
            // absent one rendered "undefined → undefined" beside the coordinate fields guarded above.
            const named = typeof step.from === "string" && typeof step.to === "string";
            line.append(element("span", "geo-id",
              named ? `${step.from} → ${step.to}` : t("geoscience.aStepThatDoesNot")));
            // The headline counts these; the list used to format them, so the step said ±undefined m.
            line.append(element("span", "geo-dist",
              typeof step.accuracyM !== "number" || !Number.isFinite(step.accuracyM) ? t("geoscience.accuracyNotStated")
                : step.accuracyM === 0 ? t("geoscience.exact")
                : `±${step.accuracyM} m`));
            answer.append(line);
            if (typeof step.because === "string" && step.because !== "") {
              answer.append(element("p", "geo-why", step.because));
            }
          }
          // The same verdict the chip makes. It read "moved, at best ±2 m" while the chip said
          // ACCURACY INCOMPLETE and deliberately printed no figure, and the dock puts both on screen.
          subtitle = lostSteps > 0 ? "moved, accuracy incomplete"
            : worst > 0 ? `moved, at best ±${shown} m`
            : (reply.path ?? []).length === 0 ? "moved, no path recorded" : "moved, exact";
        })
        .catch(() => {
          // An abandoned request's rejection must not replace the answer to the question that
          // replaced it — an error for a query the reader has already moved on from.
          if (mine !== turn) return;
          answer.replaceChildren(errorState(t("geoscience.thatPointCouldNotBe"), t("geoscience.getV1SpatialReproject")));
          subtitle = "could not be moved";
        });
      return;
    }

    if (mode === "near" && options.near !== undefined) {
      /*
       * A radius that will not parse is refused, not dropped.
       *
       * The old ternary turned "1,000" and "abc" alike into `null`, the gateway then omitted the
       * parameter, and the daemon answered with the nearest twelve *regardless of distance* under a
       * heading reading "12 NEAREST". A reader who asked for a limit got an unlimited answer with
       * nothing saying the limit was discarded.
       */
      const asked = radius.value.trim();
      const r = asked === "" ? null : numberOrNull(asked);
      if (asked !== "" && (r === null || r <= 0)) {
        answer.replaceChildren(chip("RADIUS NOT USABLE", "bad"), element("p", "geo-why",
          t("geoscience.isNotADistanceGreater", { asked }) +
          t("geoscience.anyDistanceWhichIsA")));
        subtitle = "radius not usable";
        return;
      }
      void options.near({
        x: at.x,
        y: at.y,
        crs: system,
        radius: r,
        limit: 12,
      })
        .then((reply) => {
          if (mine !== turn) return;
          answer.replaceChildren();
          // An empty list is the shape both a refusal and a genuine "none within that radius" take,
          // and the reason is the only thing that separates them. So the reason is always shown.
          /*
           * Every place the reply found, with or without its distance.
           *
           * One with no `distance` was filtered out, so a reply listing three places whose distances
           * it forgot came back as NOTHING RETURNED — an answer about the neighbourhood that the reply
           * contradicts. A place found at an unstated distance is still a place found.
           */
          const found = listOf(reply.found).items
            .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
            .map((f) => ({
              id: typeof f["id"] === "string" ? f["id"] : "",
              distance: typeof f["distance"] === "number" && Number.isFinite(f["distance"]) ? f["distance"] : null,
            }));
          const refused = found.length === 0;
          answer.append(chip(refused ? "NOTHING RETURNED" : `${found.length} NEAREST`, refused ? "warn" : "good"));
          answer.append(element("p", "geo-why", textOf(reply.because) ?? t("geoscience.theReplyCarriedNoReason")));
          const hint = offer(reply.crs);
          if (hint !== null) answer.append(hint);
          for (const near of found) {
            const line = element("div", "geo-found");
            line.append(element("span", "geo-id", near.id === "" ? t("geoscience.anUnnamedPlace") : near.id));
            line.append(element("span", "geo-dist",
              near.distance === null ? t("geoscience.distanceNotStated") : distance(near.distance, reply.unit)));
            answer.append(line);
          }
          subtitle = refused ? "nothing returned" : `${found.length} near`;
        })
        .catch(() => {
          // An abandoned request's rejection must not replace the answer to the question that
          // replaced it — an error for a query the reader has already moved on from.
          if (mine !== turn) return;
          answer.replaceChildren(errorState(t("geoscience.thatCouldNotBeAsked"), "GET v1/spatial/near" /* i18n-exempt: an identifier, the same in every language */));
          subtitle = "could not be asked";
        });
      return;
    }

    if (options.inside === undefined) {
      answer.replaceChildren(element("p", "geo-why", t("geoscience.thisGatewayCannotTestA")));
      subtitle = "cannot test a shape here";
      return;
    }
    const read = pairsIn(ring.value);
    if (read.problem !== null) {
      answer.replaceChildren(chip("NOT A SHAPE", "bad"), element("p", "geo-why", read.problem));
      subtitle = "not a shape";
      return;
    }
    const boundary = read.points;
    if (boundary.length < 3) {
      answer.replaceChildren(chip("NOT A SHAPE", "bad"), element("p", "geo-why",
        t("geoscience.aBoundaryNeedsAtLeast", { length: boundary.length }) +
        (boundary.length === 1 ? t("geoscience.wasGivenWriteThemAs") : t("geoscience.wereGivenWriteThemAs"))));
      subtitle = "not a shape";
      return;
    }
    void options.inside({ crs: system, ring: boundary, extent: null })
      .then((reply) => {
        if (mine !== turn) return;
        answer.replaceChildren();
        /*
         * Every place the reply says is inside, whether or not it gave the position.
         *
         * Filtering out entries without a whole point kept the rendering from throwing, and then
         * counted them out: five places inside with their points omitted read "0 OF 5". The count is
         * the answer; a missing position is a missing detail, and is said as one on the row.
         */
        const inside = listOf(reply.inside).items
          .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
          .map((f) => {
            const at = typeof f["point"] === "object" && f["point"] !== null ? (f["point"] as Record<string, unknown>) : {};
            const x = typeof at["x"] === "number" && Number.isFinite(at["x"]) ? at["x"] : null;
            const y = typeof at["y"] === "number" && Number.isFinite(at["y"]) ? at["y"] : null;
            return { id: typeof f["id"] === "string" ? f["id"] : "", point: x !== null && y !== null ? { x, y } : null };
          });
        // `considered` printed the word undefined when the reply omitted it.
        const considered = numberOf(reply.considered);
        answer.append(chip(
          considered === null ? `${inside.length} INSIDE, OF AN UNSTATED TOTAL` : `${inside.length} OF ${considered}`,
          inside.length > 0 ? "good" : "warn"));
        answer.append(element("p", "geo-why", textOf(reply.because) ?? t("geoscience.theReplyCarriedNoReason")));
        const hint = offer(reply.crs);
        if (hint !== null) answer.append(hint);
        for (const found of inside.slice(0, 40)) {
          const line = element("div", "geo-found");
          line.append(element("span", "geo-id", found.id === "" ? t("geoscience.anUnnamedPlace") : found.id));
          line.append(element("span", "geo-dist", found.point === null
            ? t("geoscience.positionNotStated")
            : `${found.point.x.toLocaleString("en", { maximumFractionDigits: 1 })}, ` +
              `${found.point.y.toLocaleString("en", { maximumFractionDigits: 1 })}`));
          answer.append(line);
        }
        if (inside.length > 40) {
          answer.append(element("p", "geo-why", t("geoscience.moreNotListed", { value: inside.length - 40 })));
        }
        subtitle = considered === null
          ? `${inside.length} inside, total unstated`
          : `${inside.length} of ${considered} inside`;
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("geoscience.thatShapeCouldNotBe"), "GET v1/spatial/inside" /* i18n-exempt: an identifier, the same in every language */));
        subtitle = "could not be tested";
      });
  });

  return {
    subtitle: () => subtitle,
    destroy: () => stage.remove(),
    /*
     * A region brushed on the map becomes the shape this panel asks about.
     *
     * The corners are filled in and the mode is switched, and nothing is sent: the reader presses the
     * button. A panel that answered on its own would run a query every time somebody dragged across
     * the map, and the point of the region is that it is a *question*, not an answer.
     *
     * The CRS travels with the selection and is written into the box rather than assumed, because the
     * whole panel exists to refuse a coordinate whose system nobody stated.
     */
    react(selection) {
      if (selection === null || selection.kind !== "region") return;
      // `[south, west, north, east]`, as the Selection type states.
      const [south, west, north, east] = selection.bbox;
      crs.value = selection.crs;
      ring.value = `${west}, ${south}  ${east}, ${south}  ${east}, ${north}  ${west}, ${north}`;
      choose("inside");
      subtitle = "a region is selected";
    },
  };
}

export const spatialPanel: PanelDefinition = {
  type: "spatial",
  get name() {
    return "Where things are";
  },
  minWidth: 320,
  minHeight: 260,
  // A brushed region is a shape to ask about, so this panel has something to say about one. The other
  // kinds it genuinely has not, and dimming for those is the true statement rather than a missed link.
  expresses: ["region"],
  mount(body, context) {
    const options = (context.params["spatial"] ?? {}) as SpatialOptions;
    return mountSpatial(body, options, context);
  },
};
