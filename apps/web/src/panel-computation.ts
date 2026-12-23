import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  value as valueCell,
  type PanelDefinition,
  type PanelContext,
} from "./panel-frame.js";
import { numberSeparatorIn, t } from "./i18n.js";
import { spanOf } from "./extent.js";
import { count } from "./presentation.js";
import { velocityFitView } from "./computation-fit-view.js";
import { context2d, fitCanvas, palette } from "./panel-render.js";
import {
  derivationsIn,
  sweepsIn,
  type Derivation,
  type Operand,
  type Sweep,
} from "./derivation.js";

/**
 * The arithmetic behind a run's findings, from the recorded call.
 *
 * A run's conclusions are not measurements. They are the output of an operator applied to operands
 * that came from other calls, and every other panel shows the number and hides that — which leaves a
 * reader taking each figure on trust. This shows the derivation: what went in, what was done, what
 * came out, and whether doing it again here gives the same answer.
 *
 * The recomputation is the point rather than reassurance. A panel wired to the wrong field is the
 * defect this codebase keeps producing, and independent arithmetic is the only thing that catches
 * it — so a derivation this view can reproduce carries its residual, and one it cannot says `NOT
 * CHECKED` with a reason rather than a tick nobody earned.
 *
 * Two things are kept that a tidier panel would drop, both because dropping them deletes the
 * reasoning: derivations that **failed**, paired with whatever redid them, and the **holdout** score
 * of a fit — because a training score is the one number a fit always has and the one that says
 * least.
 */

export const computationPanel: PanelDefinition = {
  type: "computation",
  get name() { return t("panel.computation"); },
  minWidth: 280,
  minHeight: 180,
  expresses: ["call"],
  mount(body, context) {
    const run = context.run;
    const stage = element("div", "wb-stage wb-comp");
    body.append(stage);

    const allDerivations = run === null ? [] : derivationsIn(run.calls);
    const focusCallID = typeof context.params["focusCallID"] === "string" ? context.params["focusCallID"] : null;
    const derivations = focusCallID === null ? allDerivations : allDerivations.filter(item => item.callID === focusCallID);
    const sweeps = (run === null ? [] : sweepsIn(run.calls)).filter(sweep => focusCallID === null || sweep.points.some(point => point.callIDs.includes(focusCallID)));
    if (focusCallID !== null) body.classList.add("wb-comp-focused");
    if (derivations.length === 0 && sweeps.length === 0) {
      stage.append(
        emptyState(
          run === null
            ? t("panels.noRunIsLoaded")
            : t("panels.noCallInThisRun2") +
              t("panels.derivationsIfItHasAny"),
        ),
      );
      return { subtitle: () => "no derivations" };
    }

    /*
     * The swept calls come out of the rows and go into curves.
     *
     * Ten `compute_impoundment` calls at ten water levels are one derivation, and listing them as ten
     * near-identical rows hides the only thing worth checking about them, which is the shape.
     */
    const swept = new Set(sweeps.flatMap((sweep) => sweep.points.flatMap((point) => point.callIDs)));
    const rows = derivations.filter((derivation) => focusCallID !== null || !swept.has(derivation.callID));

    const marked = new Map<string, HTMLElement[]>();
    const register = (callID: string, node: HTMLElement): void => {
      marked.set(callID, [...(marked.get(callID) ?? []), node]);
    };
    const mark = (callID: string | null, scroll: boolean): void => {
      for (const nodes of marked.values()) {
        for (const node of nodes) node.classList.remove("is-selected");
      }
      if (callID === null) return;
      for (const node of marked.get(callID) ?? []) {
        node.classList.add("is-selected");
        if (scroll && typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
      }
    };
    const select = (callID: string): void => {
      context.bus.publish({ kind: "call", callID }, context.instanceID);
      if (focusCallID !== null) {
        // In the guided reader, a retry opens its calculation and an operand opens its source record.
        context.reveal(allDerivations.some(item => item.callID === callID) ? "computation" : "calls", { focusCallID: callID });
        return;
      }
      // The workspace does not hand a selection back to the panel that raised it.
      mark(callID, false);
    };

    stage.append(element("p", "wb-note", t("panels.recordedToolResultsRemainPrimary")));
    const canvases: Array<() => void> = [];
    for (const derivation of rows) {
      stage.append(derivationRow(derivation, register, select));
      if (focusCallID !== null) {
        const fit = velocityFitView(derivation);
        if (fit) { stage.append(fit.node); canvases.push(fit.draw); }
      }
    }
    for (const sweep of sweeps) {
      const { node, draw } = sweepBlock(sweep, register, select, focusCallID !== null);
      stage.append(node);
      if(focusCallID!==null&&run){
        const table=element("table","wb-sweep-values");
        const header=element("tr");for(const title of ["Source","Water level (m)","Volume (Mm³)","Grid boundary"])header.append(element("th","",title));table.append(header);
        for(const point of sweep.points){
          const row=element("tr");const source=element("td");
          for(const id of point.callIDs){const link=element("button","wb-link",id);link.type="button";link.addEventListener("click",()=>select(id));source.append(link);}
          const result=run.byCallID.get(point.callIDs[0]!)?.result as Record<string,unknown>|undefined;
          row.append(source,element("td","",formatNumber(point.x)),element("td","",formatNumber(point.y)),element("td","",result?.["reaches_grid_edge"]===true?t("panels.clippedLowerBound"):result?.["reaches_grid_edge"]===false?t("panels.withinGrid"):t("panels.notRecorded")));table.append(row);
        }
        node.append(table);
      }
      canvases.push(draw);
    }
    for (const draw of canvases) draw();

    return {
      subtitle: () => subtitleOf(derivations, sweeps),
      compact: () => compactOf(derivations, sweeps),
      react: (selection) => mark(selection?.kind === "call" ? selection.callID : null, focusCallID === null),
      resize: () => {
        for (const draw of canvases) draw();
      },
    };
  },
};

function subtitleOf(derivations: readonly Derivation[], sweeps: readonly Sweep[]): string {
  const agreeing = derivations.filter((d) => d.check.state === "agrees").length;
  const differing = derivations.filter((d) => d.check.state === "differs").length;
  return [
    `${count(derivations.length, "derivation")}`,
    `${agreeing} local checks agree`,
    differing > 0 ? `${differing} local checks DISAGREE` : null,
    sweeps.length > 0 ? `${count(sweeps.length, "sweep")}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

function compactOf(derivations: readonly Derivation[], sweeps: readonly Sweep[]): string {
  const differing = derivations.filter((d) => d.check.state === "differs");
  const unchecked = derivations.filter((d) => d.check.state === "not-checked").length;
  return (
    `${count(derivations.length, "derivation")} and ${count(sweeps.length, "swept curve")}. ` +
    (differing.length > 0
      ? `${differing.length} disagree with this view's arithmetic: ${differing.map((d) => d.callID).join(", ")}.`
      : `None disagrees with this view's arithmetic; ${unchecked} could not be checked.`)
  );
}

/* ------------------------------------------------------------------------------------- one row */

/**
 * Operands, operator and result, all three always present.
 *
 * Not a summary line that expands into detail: the three parts *are* the derivation, and a row that
 * shows the result and hides the rest is the panel this one replaces.
 */
function derivationRow(
  derivation: Derivation,
  register: (callID: string, node: HTMLElement) => void,
  select: (callID: string) => void,
): HTMLElement {
  const box = element("div", "wb-comp-row");
  register(derivation.callID, box);
  if (!derivation.ok) box.classList.add("is-failed");
  if (derivation.supersededBy !== null) box.classList.add("is-superseded");

  const head = element("div", "wb-comp-head");
  const id = element("button", "wb-link wb-comp-id", `${derivation.callID} · ${derivation.tool}`);
  (id as HTMLButtonElement).type = "button";
  id.addEventListener("click", () => select(derivation.callID));
  head.append(id);
  // Recognised by tool name against a table, which is guesswork with a shelf life. Saying so on
  // every row keeps it from being read as something the runtime declared.
  head.append(chip(derivation.basis === "declared" ? "DECLARED" : "BY TOOL NAME", "plain"));
  if (!derivation.ok) head.append(chip("FAILED", "bad"));
  if (derivation.supersededBy !== null) {
    const redone = element("button", "wb-link", t("panels.redoneAt", { supersededBy: derivation.supersededBy }));
    (redone as HTMLButtonElement).type = "button";
    redone.addEventListener("click", () => select(derivation.supersededBy!));
    head.append(chip("SUPERSEDED", "warn"), redone);
  }
  box.append(head);

  if (derivation.refusal !== null) {
    /*
     * What the tool said, in its own words.
     *
     * The reference run's velocity fit refused two stations, and the model's answer was to go and
     * fetch a third 1,311 km away. Deleting the refusal deletes the most interesting thing the model
     * did in the whole run.
     */
    box.append(element("p", "wb-comp-refusal", derivation.refusal));
  }

  const three = element("div", "wb-comp-three");
  three.append(operandsColumn(derivation, register, select));
  three.append(operatorColumn(derivation));
  three.append(resultColumn(derivation));
  box.append(three);
  return box;
}

function operandsColumn(
  derivation: Derivation,
  register: (callID: string, node: HTMLElement) => void,
  select: (callID: string) => void,
): HTMLElement {
  const column = element("div", "wb-comp-col");
  column.append(label("operands"));
  for (const operand of derivation.operands) {
    column.append(operandLine(operand, register, select));
  }
  if (derivation.operands.length === 0) {
    column.append(element("p", "wb-note", t("panels.thisCallCarriedNoOperands")));
  }
  return column;
}

/** An operand, and the calls it came from — links rather than literals, which is the whole point. */
function operandLine(
  operand: Operand,
  register: (callID: string, node: HTMLElement) => void,
  select: (callID: string) => void,
): HTMLElement {
  const line = element("div", "wb-comp-operand");
  const name = element("span", "wb-comp-operand-name", `${operand.label} =`);
  line.append(name);
  line.append(
    valueCell(
      operand.values.length === 0
        ? "—"
        : operand.values.length <= 4
          ? `[${operand.values.map(formatNumber).join(numberSeparatorIn())}]`
          : t("panels.values", { join: operand.values.slice(0, 3).map(formatNumber).join(numberSeparatorIn()), numberSeparatorIn: numberSeparatorIn(), length: operand.values.length }),
      "wb-comp-operand-values",
    ),
  );
  if (operand.unit !== "") line.append(element("span", "wb-dim", operand.unit));

  const from = element("span", "wb-comp-operand-from");
  /*
   * Four ways this can go, three of them ways of not knowing, and they are not interchangeable.
   *
   * `NO CALL` means nothing in the run carries these numbers — for `published_range_midpoint` that
   * is the true answer, because the figure came from the task statement. `MATCHES N CALLS` means the
   * numbers are not distinctive enough to place, which is what a precipitation series of zeroes and
   * tenths does to a literal matcher. `SOME NOT FOUND` means part of the operand was traced and part
   * was not, and it is the one a reader most needs told, because arrows for the found half would
   * imply the rest.
   */
  if (operand.binding === "none") {
    from.append(chip("NO CALL", "warn"));
  } else if (operand.binding === "ambiguous") {
    from.append(chip(`MATCHES ${operand.candidates} CALLS`, "warn"));
    from.append(element("span", "wb-dim", t("panels.notDistinctiveEnoughToPlace")));
  } else if (operand.binding === "partial") {
    from.append(chip("SOME NOT FOUND", "warn"));
    from.append(element("span", "wb-dim", t("panels.soNoneIsDrawnRather")));
  } else {
    for (const callID of operand.fromCallIDs) {
      const link = element("button", "wb-link", callID);
      (link as HTMLButtonElement).type = "button";
      link.addEventListener("click", () => select(callID));
      register(callID, link);
      from.append(link);
    }
    from.append(
      element(
        "span",
        "wb-dim",
        // Several modalities and no agreement is the cross-modal join itself, and saying "mixed" is
        // more honest than picking one of them.
        operand.modality === null ? t("panels.mixed") : `(${operand.modality})`,
      ),
    );
  }
  line.append(from);
  return line;
}

function operatorColumn(derivation: Derivation): HTMLElement {
  const column = element("div", "wb-comp-col");
  column.append(label("operator"));
  column.append(element("div", "wb-comp-operator", derivation.operator));
  if (derivation.expression !== null) {
    const expression = element("code", "wb-comp-expression", derivation.expression);
    expression.tabIndex = 0;
    expression.setAttribute("role", "region");
    expression.setAttribute("aria-label", t("panels.scientificFormula"));
    column.append(expression);
  } else {
    // Where a tool applies something this view cannot introspect, it says so rather than inventing
    // an expression that would read as the thing that ran.
    column.append(element("p", "wb-note", t("panels.notClosedFormHereSo")));
  }
  column.append(unitsLine(derivation));
  return column;
}

function unitsLine(derivation: Derivation): HTMLElement {
  const line = element("div", "wb-comp-units");
  line.dataset["computationScope"] = derivation.units.scope;
  line.append(label("local unit-label check"));
  if (derivation.units.state === "does-not-balance") {
    line.append(chip("UNITS DO NOT BALANCE", "warn"));
  } else if (derivation.units.state === "balances") {
    line.append(chip("UNITS BALANCE", "plain"));
  } else {
    line.append(chip("UNITS NOT CHECKED", "plain"));
  }
  line.append(element("span", "wb-dim", derivation.units.why));
  return line;
}

function resultColumn(derivation: Derivation): HTMLElement {
  const column = element("div", "wb-comp-col");
  column.append(label("recorded tool result"));

  const line = element("div", "wb-comp-result");
  line.append(element("span", "wb-comp-operand-name", `${derivation.resultLabel} =`));
  line.append(valueCell(formatNumber(derivation.resultValue)));
  if (derivation.resultUnit !== "") line.append(element("span", "wb-dim", derivation.resultUnit));
  column.append(line);

  const check = element("div", "wb-comp-check");
  check.dataset["computationScope"] = derivation.check.scope;
  check.append(label("local arithmetic diagnostic"));
  if (derivation.check.state === "agrees") {
    check.append(chip("LOCAL RECOMPUTED ✓", "plain"));
    check.append(
      element(
        "span",
        "wb-dim",
        t("panels.hereResidual", { formatNumber: formatNumber(derivation.check.recomputed), formatNumber2: formatNumber(derivation.check.residual) }),
      ),
    );
  } else if (derivation.check.state === "differs") {
    /*
     * A mismatch carries both numbers.
     *
     * A chip saying "disagrees" with one of the two hidden is an accusation nobody can check, and the
     * first question a reader has is which of the two is wrong.
     */
    check.append(chip("LOCAL CHECK DISAGREES", "warn"));
    check.append(
      element(
        "span",
        "",
        t("panels.toolHere", { formatNumber: formatNumber(derivation.check.reported), formatNumber2: formatNumber(derivation.check.recomputed) }) +
          t("panels.offBy", { formatNumber: formatNumber(derivation.check.residual) }),
      ),
    );
  } else {
    check.append(chip("NOT CHECKED", "warn"));
    check.append(element("span", "wb-dim", derivation.check.why));
  }
  column.append(check);

  if (derivation.holdout !== null) column.append(holdoutLine(derivation));
  return column;
}

/**
 * A fit reported by the score that decides whether it is one.
 *
 * `passed` is the headline and the two R² values sit beside each other, because a training score is
 * the number a fit will always have. A law the tool rejected stays on the page, greyed and labelled —
 * dropping it would leave a reader with no idea the run tried and failed to find one.
 */
function holdoutLine(derivation: Derivation): HTMLElement {
  const holdout = derivation.holdout!;
  const line = element("div", "wb-comp-holdout");
  line.dataset["computationScope"] = "producer-record";
  line.append(label("recorded producer holdout"));
  if (holdout.passed === false) {
    line.classList.add("is-rejected");
    line.append(chip("REJECTED BY HOLDOUT", "bad"));
  } else if (holdout.passed === true) {
    line.append(chip("PASSED HOLDOUT", "good"));
  } else {
    line.append(chip("NO HOLDOUT VERDICT", "warn"));
  }
  line.append(
    element(
      "span",
      "",
      t("panels.trainRHoldoutR", { formatNumber: formatNumber(holdout.trainR2), formatNumber2: formatNumber(holdout.holdoutR2) }),
    ),
  );
  return line;
}

/* ------------------------------------------------------------------------------------- a sweep */

/**
 * One argument varied is one derivation, drawn as the curve it is.
 *
 * The monotonicity and the convexity of a stage–volume curve are properties a reader can check by
 * looking, and they are invisible in ten rows of numbers. Each sampled point stays a link to the call
 * that produced it, so the curve does not become a picture with no provenance.
 */
function sweepBlock(
  sweep: Sweep,
  register: (callID: string, node: HTMLElement) => void,
  select: (callID: string) => void,
  focused = false,
): { node: HTMLElement; draw: () => void } {
  const box = element("div", "wb-comp-row wb-comp-sweep");
  const head = element("div", "wb-comp-head");
  head.append(element("span", "wb-comp-id", sweep.tool));
  head.append(chip("SWEPT", "plain"));
  head.append(
    sweep.monotonic
      ? chip("RISES THROUGHOUT", "good")
      : // A stage–volume curve that falls somewhere is a finding, not a rendering glitch.
        chip("NOT MONOTONIC", "warn"),
  );
  const repeated = sweep.calls - sweep.points.length;
  head.append(
    element(
      "span",
      "wb-dim",
      t("panels.in", { count: count(sweep.points.length, sweep.parameter), parameterUnit: sweep.parameterUnit }) +
        // A level computed twice is one point and two calls, and saying so is the difference between
        // a five-sample curve and a five-sample curve somebody ran ten times.
        (repeated > 0 ? t("panels.from3", { count: count(sweep.calls, "call") }) : ""),
    ),
  );
  if (sweep.points.some((point) => point.disagrees)) {
    head.append(chip("REPEATS DISAGREE", "bad"));
  }
  box.append(head);

  const plot = element("div", "wb-comp-plot");
  const canvas = document.createElement("canvas");
  canvas.className = "wb-comp-canvas";
  const dots = element("div", "wb-comp-dots");
  plot.append(canvas, dots);
  box.append(plot);

  const xs = sweep.points.map((point) => point.x);
  const ys = sweep.points.map((point) => point.y);
  const xRange = spanOf(xs);
  const yRange = spanOf(ys);
  const xLow = xRange?.low ?? 0;
  const xHigh = xRange?.high ?? 0;
  // From zero, because a volume curve read off a floating baseline exaggerates every rise in it.
  const yLow = Math.min(0, yRange?.low ?? 0);
  const yHigh = yRange?.high ?? 0;
  const atX = (x: number): number => (xHigh > xLow ? (x - xLow) / (xHigh - xLow) : 0.5);
  const atY = (y: number): number => (yHigh > yLow ? (y - yLow) / (yHigh - yLow) : 0.5);

  for (const point of sweep.points) {
    const dot = element("button", "wb-comp-dot");
    (dot as HTMLButtonElement).type = "button";
    if (point.disagrees) dot.classList.add("is-disagreeing");
    dot.style.left = `${(atX(point.x) * 100).toFixed(3)}%`;
    dot.style.bottom = `${(atY(point.y) * 100).toFixed(3)}%`;
    dot.title =
      `${sweep.parameter} ${formatNumber(point.x)} ${sweep.parameterUnit} → ` +
      (point.disagrees
        ? // Named on the dot, because a point drawn once for two contradictory answers is the one
          // rendering in which the contradiction cannot be seen.
            t("panels.theseDisagree", { join: point.values.map(formatNumber).join(" and "), resultUnit: sweep.resultUnit })
        : `${formatNumber(point.y)} ${sweep.resultUnit}`) +
      ` · ${point.callIDs.join(", ")}`;
    dot.setAttribute("aria-label", dot.title);
    dot.addEventListener("click", () => select(point.callIDs[0]!));
    for (const callID of point.callIDs) register(callID, dot);
    dots.append(dot);
  }

  const scale = element("div", "wb-comp-scale");
  scale.append(
    element("span", "wb-num", `${formatNumber(xLow)}–${formatNumber(xHigh)} ${sweep.parameterUnit}`),
  );
  scale.append(
    element(
      "span",
      "wb-num",
      `${sweep.resultLabel} ${formatNumber(yLow)}–${formatNumber(yHigh)} ${sweep.resultUnit}`,
    ),
  );
  box.append(scale);

  const draw = (): void => {
    const size = fitCanvas(canvas, plot.clientWidth || 240, plot.clientHeight || 64);
    const ctx = context2d(canvas);
    const paint = palette(plot);
    // No canvas is a test fixture or a browser refusing one. The dots and the numbers are still
    // there, so the panel loses its line and none of its facts.
    if (ctx === null || size === null) return;
    const left=focused?60:1,right=focused?size.w-28:size.w-1,top=focused?20:1,bottom=focused?size.h-36:size.h-1;
    if(focused){
      ctx.font="11px -apple-system,sans-serif";ctx.fillStyle=paint.muted;ctx.strokeStyle=paint.border;ctx.lineWidth=1;
      for(let i=0;i<=4;i++){const y=bottom-(bottom-top)*i/4;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(right,y);ctx.stroke();ctx.textAlign="right";ctx.fillText(formatNumber(Math.round((yHigh-yLow)*i/4+yLow)),left-8,y+4);}
      for(const point of sweep.points){const x=left+atX(point.x)*(right-left);ctx.textAlign="center";ctx.fillText(formatNumber(point.x),x,size.h-15);}
      ctx.textAlign="left";ctx.fillText(sweep.resultUnit,left,11);ctx.textAlign="right";ctx.fillText(sweep.parameterUnit,right+16,size.h-15);
      for(const [index,dot] of [...dots.children].entries()){const point=sweep.points[index]!;(dot as HTMLElement).style.left=`${left+atX(point.x)*(right-left)}px`;(dot as HTMLElement).style.bottom=`${size.h-bottom+atY(point.y)*(bottom-top)}px`;}
    }
    ctx.strokeStyle = paint.text;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [index, point] of sweep.points.entries()) {
      const x = left+atX(point.x)*(right-left);
      const y = bottom-atY(point.y)*(bottom-top);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };
  return { node: box, draw };
}

export type { PanelContext };
