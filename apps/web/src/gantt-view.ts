import { largestOf } from "./extent.js";
import { UNASSIGNED, blockers, dayDate, howKnown, layout, type Bar, type ScheduledTask } from "./schedule.js";
import { t } from "./i18n.js";

/**
 * The timeline, drawn.
 *
 * SVG rather than canvas, deliberately: this chart gets printed, pasted into documents and read at
 * whatever zoom somebody's eyes need. A canvas bar is a smear at 200% and cannot be selected,
 * focused or found by a screen reader; an SVG rect is all four.
 *
 * **The rendering rule this file exists to enforce:** a bar whose duration was guessed must not look
 * like one that was measured. Hatched against solid, in the fill, not in a legend — because the
 * whole failure mode of a Gantt is that it makes a pile of guesses look like a plan, and a legend is
 * something nobody reads while scanning bars.
 */

const NS = "http://www.w3.org/2000/svg";
const ROW = 26;
const LANE_GAP = 8;
const LEFT = 150;
const TOP = 34;

const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

export interface GanttOptions {
  /** What a lane is called. An assignee id is `person:ana` or `agent:modeling`; this names it. */
  nameOf?: (assignee: string) => string;
  onPick?: (taskId: string) => void;
  origin?: Date;
}

export interface GanttHandle {
  draw(tasks: readonly ScheduledTask[]): void;
}

export function mountGantt(root: HTMLElement, options: GanttOptions = {}): GanttHandle {
  root.classList.add("gantt");
  const summary = el("p", "gantt-summary muted");
  summary.setAttribute("role", "status");
  const problems = el("div", "gantt-problems");
  const scroll = el("div", "gantt-scroll");
  root.append(summary, problems, scroll);

  function draw(tasks: readonly ScheduledTask[]): void {
    problems.replaceChildren();
    scroll.replaceChildren();

    if (tasks.length === 0) {
      summary.textContent = t("projectData.noTasksAreScheduled");
      return;
    }

    const origin = options.origin ?? new Date();
    const { bars, cycle, days, lanes } = layout(tasks, origin);

    if (cycle.length > 0) {
      /*
       * A cycle is a plan that cannot happen, and naming the tasks in it is the only useful
       * response. Drawing the rest and quietly omitting these would show a schedule that is not the
       * one somebody wrote.
       */
      summary.textContent = t("projectData.thisPlanCannotBeDrawn");
      const note = el("p", "gantt-problem",
        t("projectData.theseTasksDependOnEach", { join: cycle.join(" → ") }) +
        t("projectData.breakTheLoopAndThe"));
      problems.append(note);
      return;
    }

    const known = howKnown(tasks);
    summary.textContent = known.says;
    // Amber when nothing is measured, because that is the chart most likely to be believed too readily.
    summary.dataset["shaky"] = String(known.counts.measured === 0);

    for (const { task, missing } of blockers(tasks)) {
      problems.append(el("p", "gantt-problem",
        t("projectData.needs", { title: task.title, join: missing.map((m) => `${m.label} (${m.kind}, ${m.state.replace(/_/g, " ")})`).join(", ") }) +
        t("projectData.noneOfWhichIsA")));
    }

    /*
     * The day scale is fixed and the canvas grows to fit; the reverse does not work.
     *
     * Deriving pixels-per-day from a total width means any room added for labels is immediately
     * eaten by wider bars, and the last label still runs off the edge — which reads as a truncated
     * task name rather than a chart that needs scrolling.
     */
    const perDay = days > 120 ? 6 : days > 60 ? 10 : days > 20 ? 22 : 36;
    const widestLabel = largestOf(bars.map((b) => Math.min(b.task.title.length, 40) * 6.2)) ?? 0;
    const width = Math.max(640, LEFT + Math.max(days, 1) * perDay + widestLabel + 56);
    const height = TOP + lanes.reduce((h, lane) => h + LANE_GAP + rowsIn(bars, lane) * ROW, 0) + 16;
    const chart = svg("svg", { width, height, viewBox: `0 0 ${width} ${height}`, class: "gantt-chart", role: "img" });
    chart.setAttribute("aria-label", t("projectData.timelineOfTasksAcrossAssignees", { length: tasks.length, length2: lanes.length, days }));

    // Hatch, defined once, used by every guessed bar.
    const defs = svg("defs");
    const hatch = svg("pattern", { id: "gantt-guessed", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    hatch.append(svg("rect", { width: 6, height: 6, class: "gantt-hatch-bg" }), svg("rect", { width: 2, height: 6, class: "gantt-hatch-line" }));
    const arrow = svg("marker", { id: "gantt-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: "auto" });
    arrow.append(svg("path", { d: "M 0 0 L 8 4 L 0 8 z", class: "gantt-arrowhead" }));
    defs.append(hatch, arrow);
    chart.append(defs);

    /** Where each bar ended up, so the arrows can be drawn between them afterwards. */
    const placed = new Map<string, { bar: Bar; y: number }>();

    // Week gridlines and dates. Weekly rather than daily: a line per day on a six-month plan is a
    // grey block.
    const step = days > 90 ? 28 : days > 28 ? 7 : 1;
    for (let day = 0; day <= days; day += step) {
      const x = LEFT + day * perDay;
      chart.append(svg("line", { x1: x, y1: TOP - 8, x2: x, y2: height - 8, class: "gantt-grid" }));
      const label = svg("text", { x, y: TOP - 14, class: "gantt-axis" });
      label.textContent = dayDate(origin, day).toISOString().slice(5, 10);
      chart.append(label);
    }

    let y = TOP;
    for (const lane of lanes) {
      const mine = bars.filter((b) => b.lane === lane);
      const name = lane === UNASSIGNED ? UNASSIGNED : options.nameOf?.(lane) ?? lane;
      const laneLabel = svg("text", { x: 8, y: y + 16, class: "gantt-lane" });
      laneLabel.textContent = name.length > 20 ? `${name.slice(0, 19)}…` : name;
      // The full name in a tooltip, since the visible one is cut to fit the gutter.
      const laneTitle = svg("title");
      laneTitle.textContent = name;
      laneLabel.append(laneTitle);
      chart.append(laneLabel);

      for (const bar of mine) {
        placed.set(bar.task.id, { bar, y });
        chart.append(...barShapes(bar, y, perDay, options.onPick));
        y += ROW;
      }
      y += LANE_GAP;
    }

    /*
     * Dependency arrows, drawn last so they sit over the bars.
     *
     * Elbowed rather than straight: a diagonal across four lanes is impossible to follow back to
     * its source, and following it back is the entire reason the arrow is there.
     */
    for (const { bar, y: toY } of placed.values()) {
      for (const id of bar.task.dependencies) {
        const from = placed.get(id);
        if (!from) continue;
        const x1 = LEFT + from.bar.endDay * perDay;
        const y1 = from.y + 12;
        const x2 = LEFT + bar.startDay * perDay;
        const y2 = toY + 12;
        const mid = x1 + Math.max(6, (x2 - x1) / 2);
        const critical = from.bar.critical && bar.critical;
        chart.append(svg("path", {
          d: `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`,
          class: `gantt-dep${critical ? " gantt-dep-critical" : ""}`,
          "marker-end": "url(#gantt-arrow)",
        }));
      }
    }

    scroll.append(chart);
  }

  draw([]);
  return { draw };
}

const rowsIn = (bars: readonly Bar[], lane: string): number => bars.filter((b) => b.lane === lane).length;

function barShapes(bar: Bar, y: number, perDay: number, onPick?: (id: string) => void): SVGElement[] {
  const out: SVGElement[] = [];
  const x = LEFT + bar.startDay * perDay;
  const w = Math.max(3, (bar.endDay - bar.startDay) * perDay);

  // The uncertainty band, behind the bar and only when the task actually gave one.
  if (bar.bandStartDay !== null || bar.bandEndDay !== null) {
    const from = LEFT + (bar.bandStartDay ?? bar.startDay) * perDay;
    const to = LEFT + (bar.bandEndDay ?? bar.endDay) * perDay;
    out.push(svg("rect", { x: Math.min(from, x), y: y + 9, width: Math.max(2, to - Math.min(from, x)), height: 6, rx: 3, class: "gantt-band" }));
  }

  const rect = svg("rect", {
    x, y: y + 4, width: w, height: 16, rx: 3,
    class: `gantt-bar gantt-${bar.task.confidence}${bar.critical ? " gantt-critical" : ""}`,
    // Guessed bars are hatched. The rule this file exists for.
    ...(bar.task.confidence === "guessed" ? { fill: "url(#gantt-guessed)" } : {}),
    tabindex: 0, role: "button",
  });
  rect.setAttribute("aria-label",
    t("projectData.durationDayTo", { title: bar.task.title, confidence: bar.task.confidence, round: Math.round(bar.startDay), round2: Math.round(bar.endDay) }) +
    `${bar.critical ? t("projectData.onTheCriticalPath") : ""}`);
  const title = svg("title");
  title.textContent = `${bar.task.title}\n${bar.task.confidence}${bar.critical ? t("projectData.criticalPath") : ""}`;
  rect.append(title);
  if (onPick) {
    rect.addEventListener("click", () => onPick(bar.task.id));
    rect.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Enter" || key === " ") { event.preventDefault(); onPick(bar.task.id); }
    });
  }
  out.push(rect);

  const label = svg("text", { x: x + w + 6, y: y + 16, class: "gantt-label" });
  label.textContent = bar.task.title.length > 40 ? `${bar.task.title.slice(0, 39)}…` : bar.task.title;
  out.push(label);
  return out;
}
