import { layout as programLayout, operationOf, shapeOf, type ProgramNode } from "./decomposition.js";
import { largestOf } from "./extent.js";
import {
  chip,
  element,
  emptyState,
  formatSeconds,
  label,
  type PanelContext,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { context2d, fitCanvas, themeColour } from "./panel-render.js";
import {
  EDGE_DEFINITION_LABEL,
  EDGE_DEFINITION_NOTE,
  rowOf,
  runHeadline,
  type ResearchRun,
} from "./research-run.js";
import { summariseCall, type ToolCallEntry } from "./tool-call.js";
import type { Selection } from "./selection.js";

/**
 * The processing chain: what ran, in what order, and where it crossed a modality boundary.
 *
 * Calls on the x axis in execution order, one row per modality on the y. The row is the whole point —
 * it is what turns "a list of 137 things that happened" into a picture in which a switch between kinds
 * of data is a visible diagonal rather than a fact you would have to count for yourself. Modality is a
 * field on the call precisely so this layout does not have to be guessed at.
 *
 * Drawn on a canvas, and only the columns on screen are drawn. A run of 137 calls does not need that;
 * a run of 2,000 does, and the difference between the two is one `scrollLeft` and an offset.
 */

const ROW_H = 26;
const COL_W = 14;
const NODE_W = 9;

interface Hit {
  call: ToolCallEntry;
  x: number;
  y: number;
}

export const chainPanel: PanelDefinition = {
  type: "chain",
  get name() { return t("panel.chain"); },
  minWidth: 260,
  minHeight: 120,
  expresses: ["call"],
  mount(body, context) {
    const run = context.run;
    const head = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-chain");
    body.append(head, stage);

    if (run === null || run.calls.length === 0) {
      stage.append(emptyState(run?.absences["chain"] ?? t("panels.noRunIsLoadedSo")));
      return { subtitle: () => "no calls" };
    }

    /*
     * Two readings of the same work, side by side rather than one replacing the other.
     *
     * The chain is per call; the program is per node, and `decomposition.ts` already gets the program
     * right — what waits on what, and which pieces became problems of their own. Neither is a better
     * version of the other: a reader following the execution wants the first, and a reader asking what
     * the plan was wants the second.
     */
    let view: "chain" | "program" = context.params["view"] === "program" ? "program" : "chain";
    const toggle = element("button", "wb-toggle", t("panels.program"));
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      view = view === "chain" ? "program" : "chain";
      toggle.textContent = view === "chain" ? t("panels.program") : t("panels.chain");
      context.setParams({ ...context.params, view });
      build();
    });
    head.append(toggle);

    /*
     * The definition, reachable rather than resident.
     *
     * It has to be gettable — a reader must not be able to mistake adjacency for dependency — but it
     * was three lines of prose wedged into a 22-pixel strip, wrapping and pushing the chain down. The
     * count already carries its label in the title bar ("cross-modal transitions (execution order)");
     * this is the paragraph explaining what that label means, and it belongs one click away.
     */
    const why = document.createElement("details");
    why.className = "wb-why";
    const summary = document.createElement("summary");
    summary.textContent = t("panels.whatCountsAsAnEdge");
    why.append(summary, element("p", "wb-why-note", EDGE_DEFINITION_NOTE[run.edgeDefinition]));
    head.append(why);

    let redraw = (): void => undefined;
    let react = (_selection: Selection): void => undefined;

    const build = (): void => {
      stage.replaceChildren();
      if (view === "program") {
        renderProgram(stage, context);
        redraw = () => undefined;
        react = () => undefined;
        return;
      }
      const drawn = renderChain(stage, run, context);
      redraw = drawn.redraw;
      react = drawn.react;
    };

    build();

    return {
      subtitle: () => {
        if (view === "program") return shapeOf(programLayout(programNodes(context)));
        const timing =
          run.timedCalls === 0
            ? " · no call was timed"
            : run.failedSeconds !== null && run.failedSeconds > 0
              ? ` · ${formatSeconds(run.failedSeconds)} on calls that returned nothing`
              : "";
        return `${runHeadline(run)}${timing}`;
      },
      react: (selection) => react(selection),
      resize: () => redraw(),
    };
  },
};

/* --------------------------------------------------------------------------------- the chain view */

function renderChain(
  stage: HTMLElement,
  run: ResearchRun,
  context: PanelContext,
): { redraw(): void; react(selection: Selection): void } {
  const rows = run.modalityRows;
  const gutter = element("div", "wb-chain-gutter");
  const scroller = element("div", "wb-chain-scroll");
  const spacer = element("div", "wb-spacer");
  const canvas = document.createElement("canvas");
  canvas.className = "wb-canvas wb-chain-canvas";
  const popover = element("div", "wb-popover");
  popover.hidden = true;
  scroller.append(spacer, canvas);
  stage.append(gutter, scroller, popover);

  for (const row of rows) {
    const line = element("div", "wb-chain-row", row);
    line.style.height = `${ROW_H}px`;
    gutter.append(line);
  }

  const width = () => (typeof scroller.clientWidth === "number" && scroller.clientWidth > 0 ? scroller.clientWidth : 480);
  const height = () => rows.length * ROW_H + 8;
  const rowIndex = new Map(rows.map((row, index) => [row, index]));
  const positionOf = (call: ToolCallEntry): { x: number; y: number } => ({
    x: (call.sequence - 1) * COL_W + COL_W / 2,
    y: (rowIndex.get(rowOf(call)) ?? 0) * ROW_H + ROW_H / 2,
  });

  let hits: Hit[] = [];
  let selectedCallID: string | null = null;

  const longest = largestOf(run.calls.map((call) => call.durationSeconds ?? 0)) ?? 0;

  const draw = (): void => {
    spacer.style.width = `${run.calls.length * COL_W + COL_W}px`;
    spacer.style.height = `${height()}px`;
    const fitted = fitCanvas(canvas, width(), height());
    const ctx = context2d(canvas);
    if (!ctx || !fitted) return;
    const offset = typeof scroller.scrollLeft === "number" ? scroller.scrollLeft : 0;
    canvas.style.left = `${offset}px`;
    ctx.translate(-offset, 0);

    const from = Math.max(0, Math.floor(offset / COL_W) - 2);
    const to = Math.min(run.calls.length, from + Math.ceil(fitted.w / COL_W) + 4);
    const visible = run.calls.slice(from, to);
    const inView = new Set(visible.map((call) => call.callID));

    const rule = themeColour(stage, "--border", "#e2e6e3");
    const ink = themeColour(stage, "--text-2", "#5b6a65");
    const accent = themeColour(stage, "--accent", "#0d7a5a");
    const bad = themeColour(stage, "--error", "#b3261e");

    ctx.strokeStyle = rule;
    ctx.lineWidth = 1;
    for (const [index] of rows.entries()) {
      const y = index * ROW_H + ROW_H / 2 + 0.5;
      ctx.beginPath();
      ctx.moveTo(offset, y);
      ctx.lineTo(offset + fitted.w, y);
      ctx.stroke();
    }

    for (const edge of run.edges) {
      const a = run.byCallID.get(edge.fromCallID);
      const b = run.byCallID.get(edge.toCallID);
      if (!a || !b) continue;
      if (!inView.has(a.callID) && !inView.has(b.callID)) continue;
      const pa = positionOf(a);
      const pb = positionOf(b);
      // Cross-modal edges in the accent colour and a pixel heavier: they are the count in the title
      // bar, and a reader must be able to find the twenty among the hundred and sixteen.
      ctx.strokeStyle = edge.crossModal ? accent : rule;
      ctx.lineWidth = edge.crossModal ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    // A failed call and the attempt that repeated it, joined. Drawn above the ordinary edges so the
    // pair reads as one event with two parts rather than two unrelated calls.
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = bad;
    for (const [failedID, retryID] of run.retries) {
      const a = run.byCallID.get(failedID);
      const b = run.byCallID.get(retryID);
      if (!a || !b || (!inView.has(a.callID) && !inView.has(b.callID))) continue;
      const pa = positionOf(a);
      const pb = positionOf(b);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y - 8);
      ctx.lineTo(pb.x, pb.y - 8);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    hits = [];
    for (const call of visible) {
      const at = positionOf(call);
      hits.push({ call, x: at.x, y: at.y });
      /*
       * Duration as bar height, and only when the run measured one.
       *
       * `longest` is zero on a run that timed nothing, and the bar collapses to the minimum — which is
       * the honest picture. Defaulting an untimed call to a full-height bar would draw 137 identical
       * measurements of something nobody measured.
       */
      /*
       * Height means duration, and only when duration was measured.
       *
       * With `longest` at zero — a run that timed nothing, which the reference run is — every bar came
       * out at the 4-pixel floor and the chain read as a dotted line rather than a row of calls. So an
       * untimed run draws every node at one readable size: no variation, because no variation was
       * measured, and the title bar says so in words.
       */
      const share = longest > 0 ? (call.durationSeconds ?? 0) / longest : 0;
      const barH = longest > 0 ? 5 + share * (ROW_H - 11) : 12;
      ctx.fillStyle = call.ok ? ink : bad;
      ctx.globalAlpha = call.ok ? 1 : 0.45;
      ctx.fillRect(at.x - NODE_W / 2, at.y - barH / 2, NODE_W, barH);
      ctx.globalAlpha = 1;
      if (!call.ok) {
        // Hatched rather than hidden. Five of the reference run's calls failed and the model retried;
        // hiding them hides the retry.
        ctx.strokeStyle = bad;
        ctx.lineWidth = 1;
        for (let step = -barH / 2; step < barH / 2; step += 3) {
          ctx.beginPath();
          ctx.moveTo(at.x - NODE_W / 2, at.y + step);
          ctx.lineTo(at.x + NODE_W / 2, at.y + step - 3);
          ctx.stroke();
        }
      }
      if (call.phases) {
        // Waiting is not working. A connect that dominates the call is drawn as its own segment, so a
        // seventy-five-second timeout cannot pass for seventy-five seconds of computation.
        const total =
          (call.phases.connect ?? 0) + (call.phases.transfer ?? 0) + (call.phases.compute ?? 0) || 1;
        const connectShare = (call.phases.connect ?? 0) / total;
        ctx.fillStyle = themeColour(stage, "--warning", "#9a6100");
        ctx.fillRect(at.x - NODE_W / 2, at.y - barH / 2, NODE_W, barH * connectShare);
      }
      if (call.replay === "recomputed") {
        ctx.fillStyle = accent;
        ctx.fillRect(at.x - 1, at.y + barH / 2 + 2, 2, 2);
      }
      if (call.callID === selectedCallID) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(at.x - NODE_W / 2 - 2, at.y - barH / 2 - 2, NODE_W + 4, barH + 4);
      }
    }

    /*
     * Steps that were planned and never ran, at the right-hand end of the chain.
     *
     * They belong in this picture rather than only in the plan tab: a reader counting what happened is
     * looking here, and a chain that ends with the last executed call reads as a complete account of
     * the run. Silence is what makes a not-done step look done.
     */
    const notRun = run.plan.filter((step) => step.state === "not_run");
    if (notRun.length > 0) {
      const x = run.calls.length * COL_W + COL_W;
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = ink;
      ctx.globalAlpha = 0.5;
      for (const [index] of notRun.slice(0, rows.length).entries()) {
        const y = index * ROW_H + ROW_H / 2;
        ctx.strokeRect(x, y - 6, NODE_W, 12);
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    }
  };

  const nearest = (x: number, y: number): ToolCallEntry | null => {
    let best: { call: ToolCallEntry; distance: number } | null = null;
    for (const hit of hits) {
      const distance = Math.hypot(hit.x - x, hit.y - y);
      if (best === null || distance < best.distance) best = { call: hit.call, distance };
    }
    return best !== null && best.distance < 14 ? best.call : null;
  };

  const pointerXY = (event: MouseEvent): { x: number; y: number } => ({
    x: event.offsetX + (typeof scroller.scrollLeft === "number" ? scroller.scrollLeft : 0),
    y: event.offsetY,
  });

  canvas.addEventListener("click", (event) => {
    const at = pointerXY(event as MouseEvent);
    const call = nearest(at.x, at.y);
    if (!call) return;
    selectedCallID = call.callID;
    draw();
    context.bus.publish({ kind: "call", callID: call.callID }, context.instanceID);
  });

  /**
   * A popover, not a tooltip.
   *
   * 320 pixels wide and holding the arguments and the result, because "what was this call given" is
   * the question a reader has at the moment they point at a node, and a one-line title attribute
   * cannot hold the answer.
   */
  canvas.addEventListener("pointermove", (event) => {
    const at = pointerXY(event as MouseEvent);
    const call = nearest(at.x, at.y);
    if (!call) {
      popover.hidden = true;
      return;
    }
    popover.replaceChildren(...callPreview(call, run));
    popover.hidden = false;
    popover.style.left = `${Math.min(Math.max(0, (event as MouseEvent).offsetX - 40), Math.max(0, width() - 330))}px`;
    popover.style.top = `${Math.min(at.y + 12, height())}px`;
  });
  canvas.addEventListener("pointerleave", () => {
    popover.hidden = true;
  });
  scroller.addEventListener("scroll", draw);

  draw();
  return {
    redraw: draw,
    react: (selection) => {
      if (selection?.kind !== "call") return;
      selectedCallID = selection.callID;
      const call = run.byCallID.get(selection.callID);
      if (call && typeof scroller.scrollTo === "function") {
        // Scrolled into view, never rebuilt. The reader keeps the column they were looking at unless
        // the thing they followed is somewhere else.
        const target = positionOf(call).x - width() / 2;
        scroller.scrollTo({ left: Math.max(0, target), behavior: "smooth" });
      }
      draw();
    },
  };
}

/** The card that opens under the cursor: what this call was, what it was given, what came back. */
function callPreview(call: ToolCallEntry, run: ResearchRun): HTMLElement[] {
  const head = element("div", "wb-popover-head");
  head.append(element("strong", "", call.tool), label(`#${call.sequence}`), label(rowOf(call)));
  if (!call.ok) head.append(chip("FAILED", "bad"));
  const retry = run.retries.get(call.callID);
  if (retry) head.append(chip(`RETRIED AS ${retry}`, "warn"));
  if (call.replay === "recomputed") head.append(chip("RECOMPUTED", "good"));
  if (call.replay === "differed") head.append(chip("DIFFERED ON REPLAY", "bad"));

  const timing = element("div", "wb-popover-timing");
  if (call.durationSeconds === null) {
    // Absent, and said so. The alternative — showing zero — is a measurement.
    timing.append(label("not timed"));
  } else {
    timing.append(label(`took ${formatSeconds(call.durationSeconds)}`));
    if (call.phases) {
      const parts = [
        call.phases.connect === null ? null : `connect ${formatSeconds(call.phases.connect)}`,
        call.phases.transfer === null ? null : `transfer ${formatSeconds(call.phases.transfer)}`,
        call.phases.compute === null ? null : `compute ${formatSeconds(call.phases.compute)}`,
      ].filter((part): part is string => part !== null);
      timing.append(label(parts.join(" · ")));
    }
  }

  const args = element("pre", "wb-popover-code", stringify(call.args));
  const result = element("pre", "wb-popover-code", stringify(call.result));
  return [head, timing, element("div", "wb-popover-label", t("panels.arguments")), args, element("div", "wb-popover-label", t("panels.result2")), result];
}

/**
 * A preview of a value, cut to a readable length.
 *
 * The cut is safe here and only here: the whole record stays on the entry, and this string is a
 * preview inside a 320-pixel card. Where it does cut, it says by how much, so nobody reads a truncated
 * array as a short one.
 */
function stringify(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value, null, 1) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > 1_200 ? t("panels.moreCharacters", { slice: text.slice(0, 1_200), value: text.length - 1_200 }) : text;
}

/* ------------------------------------------------------------------------------- the program view */

function programNodes(context: PanelContext): ProgramNode[] {
  const raw = context.params["programNodes"];
  return Array.isArray(raw) ? (raw as ProgramNode[]) : [];
}

/**
 * The plan as the program declared it: what waits on what, and which pieces became problems of
 * their own.
 *
 * This reuses `decomposition.ts` rather than reimplementing it. That module is already correct about
 * the two facts a flat list loses, and a second implementation of them here would be a second thing to
 * keep right.
 */
function renderProgram(stage: HTMLElement, context: PanelContext): void {
  const nodes = programNodes(context);
  if (nodes.length === 0) {
    stage.append(emptyState(t("panels.thisRunPublishedNoProgram")));
    return;
  }
  const list = element("ol", "wb-program");
  for (const row of programLayout(nodes)) {
    const item = element("li", "wb-program-row");
    item.style.paddingLeft = `${row.depth * 12}px`;
    item.append(element("span", "wb-program-name", row.node.node_id), label(operationOf(row.node)));
    if (row.waitsFor.length > 0) item.append(label(`waits for ${row.waitsFor.join(", ")}`));
    if (row.delegated) item.append(chip("DELEGATED", "warn"));
    list.append(item);
  }
  stage.append(list);
}

/* --------------------------------------------------------------------------------- the calls list */

/**
 * The same calls as a table, for the *Audit* layout.
 *
 * A chain is the right picture for "what shape was this run" and the wrong one for "show me call 34's
 * arguments beside the claim that cites them". Both exist because they answer different questions, and
 * neither is a smaller version of the other.
 */
export const callsPanel: PanelDefinition = {
  type: "calls",
  get name() { return t("panel.calls"); },
  minWidth: 220,
  minHeight: 120,
  expresses: ["call", "claim"],
  mount(body, context) {
    const run = context.run;
    const toolbar = element("div", "wb-toolbar");
    const scroller = element("div", "wb-stage wb-calls");
    body.append(toolbar, scroller);
    if (run === null || run.calls.length === 0) {
      scroller.append(emptyState(run?.absences["chain"] ?? t("panels.noRunIsLoaded")));
      return { subtitle: () => "no calls" };
    }

    const filter = document.createElement("input");
    filter.type = "search";
    filter.className = "wb-input";
    filter.placeholder = t("panels.filterByTool");
    filter.setAttribute("aria-label", t("panels.filterCalls"));
    const onlyFailed = document.createElement("input");
    onlyFailed.type = "checkbox";
    const failedLabel = element("label", "wb-field");
    failedLabel.append(onlyFailed, label("failed only"));
    toolbar.append(filter, failedLabel);

    const rowsByCallID = new Map<string, HTMLElement>();

    const paint = (): void => {
      const needle = filter.value.trim().toLowerCase();
      scroller.replaceChildren();
      rowsByCallID.clear();
      const shown = run.calls.filter(
        (call) =>
          (!onlyFailed.checked || !call.ok) &&
          (needle === "" || call.tool.toLowerCase().includes(needle)),
      );
      if (shown.length === 0) {
        scroller.append(
          emptyState(
            onlyFailed.checked && needle === ""
              ? t("panels.noCallInThisRun")
              : t("panels.noCallMatchesThisFilter"),
          ),
        );
        return;
      }
      for (const call of shown) {
        const row = element("div", "wb-tr wb-call-row");
        row.dataset["callId"] = call.callID;
        row.append(element("span", "wb-td is-num", String(call.sequence)));
        row.append(element("span", "wb-td", call.tool));
        row.append(element("span", "wb-td wb-dim", rowOf(call)));
        row.append(element("span", "wb-td is-num", formatSeconds(call.durationSeconds)));
        row.append(element("span", "wb-td wb-dim", summariseCall(call)));
        /*
         * The marks get a column of their own, kept even when a row has none.
         *
         * Appended bare, a chip was a sixth flex child in the rows that had one and absent in the rows
         * that did not — so `flex: 1 1 0` handed those rows five shares instead of six and every cell
         * in them started at a different x. A reader scanning the tool column down the list was
         * following a line that moved whenever a call had failed, which is exactly the row they were
         * looking for.
         */
        const marks = element("span", "wb-td wb-call-marks");
        if (!call.ok) marks.append(chip("FAILED", "bad"));
        const retry = run.retries.get(call.callID);
        if (retry) marks.append(chip("RETRIED", "warn"));
        row.append(marks);
        row.addEventListener("click", () =>
          context.bus.publish({ kind: "call", callID: call.callID }, context.instanceID),
        );
        rowsByCallID.set(call.callID, row);
        scroller.append(row);
      }
    };

    filter.addEventListener("input", paint);
    onlyFailed.addEventListener("change", paint);
    paint();

    return {
      subtitle: () => `${run.calls.length} calls · ${run.failedCalls} failed · ${run.retries.size} retried`,
      react: (selection) => {
        for (const row of rowsByCallID.values()) row.classList.remove("is-selected");
        if (selection?.kind !== "call") return;
        const row = rowsByCallID.get(selection.callID);
        if (!row) return;
        row.classList.add("is-selected");
        if (typeof row.scrollIntoView === "function") {
          row.scrollIntoView({ block: "nearest" });
        }
      },
    };
  },
};
