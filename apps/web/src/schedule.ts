/**
 * Turning tasks with dependencies into bars on a chart.
 *
 * The scheduling arithmetic, kept out of the view for the reason the rest of this codebase keeps it
 * out: a chart that puts a bar in the wrong week is wrong in a way nobody can see by looking, and a
 * dependency cycle that hangs the layout is a frozen tab rather than an error.
 *
 * **A Gantt is the most confident-looking chart there is**, and most of what it shows is guesses.
 * Two things here exist to stop it lying. Every task carries a `confidence` the author had to state,
 * which the view renders differently. And an estimate is three numbers, not one, so the bar can
 * carry a band and a reader can see the difference between "four days" and "two to fifteen days".
 */

import { largestOf } from "./extent.js";

export class ScheduleError extends Error {}

export type Confidence = "measured" | "estimated" | "guessed";

export interface ScheduledTask {
  id: string;
  title: string;
  /** A person or an agent. Both are items, so a swimlane holds either. */
  assignee: string | null;
  dependencies: readonly string[];
  milestone: string | null;
  /** Earliest it may begin, whatever the dependencies allow. */
  startsAfter: string | null;
  estimate: { optimistic: number | null; likely: number; pessimistic: number | null } | null;
  needs: readonly { kind: string; label: string; state: "absent" | "in_progress" | "ready" }[];
  confidence: Confidence;
  state: string;
}

export interface Bar {
  task: ScheduledTask;
  /** Days from the project's start. Fractional days are not worth the precision they imply. */
  startDay: number;
  endDay: number;
  /** The optimistic and pessimistic ends, when the task gave three numbers. */
  bandStartDay: number | null;
  bandEndDay: number | null;
  /** Which lane it sits in: the assignee, or the shared lane for unassigned work. */
  lane: string;
  /** True when nothing can start until this does — the chain that sets the end date. */
  critical: boolean;
}

export const UNASSIGNED = "Nobody yet";
const DAY = 86_400_000;

/** A task with no estimate still gets a bar, because a task with no duration is still work. */
const likelyDays = (task: ScheduledTask): number => Math.max(task.estimate?.likely ?? 1, 0.5);

/**
 * Order tasks so every task comes after the ones it depends on.
 *
 * Returns the cycle rather than throwing, because a cycle is a thing a person made and has to fix,
 * and the useful response is to show them which tasks are in it. Throwing would take the chart down
 * over a data problem the chart is the best place to see.
 */
export function order(tasks: readonly ScheduledTask[]): { ordered: ScheduledTask[]; cycle: string[] } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, "open" | "done">();
  const ordered: ScheduledTask[] = [];
  let cycle: string[] = [];

  const visit = (task: ScheduledTask, path: string[]): void => {
    if (cycle.length > 0) return;
    const seen = state.get(task.id);
    if (seen === "done") return;
    if (seen === "open") {
      cycle = [...path.slice(path.indexOf(task.id)), task.id];
      return;
    }
    state.set(task.id, "open");
    for (const id of task.dependencies) {
      const next = byId.get(id);
      // A dependency on something not in this set is not a cycle and not an error: it may be a task
      // in another project, or one somebody deleted. It simply cannot constrain the start.
      if (next) visit(next, [...path, task.id]);
    }
    state.set(task.id, "done");
    ordered.push(task);
  };

  for (const task of tasks) visit(task, []);
  return { ordered, cycle };
}

/**
 * Place every task on a day axis.
 *
 * Earliest-start scheduling: a task begins when its last dependency ends, or on its own
 * `startsAfter`, whichever is later. No resource levelling — two tasks assigned to the same person
 * may overlap, and that overlap is *shown* rather than silently resolved, because a chart that
 * quietly pushed work out would hide the fact that somebody is double-booked.
 */
export function layout(
  tasks: readonly ScheduledTask[],
  origin: Date = new Date(),
): { bars: Bar[]; cycle: string[]; days: number; lanes: string[] } {
  const { ordered, cycle } = order(tasks);
  if (cycle.length > 0) return { bars: [], cycle, days: 0, lanes: [] };

  const start = new Map<string, number>();
  const end = new Map<string, number>();
  const bars: Bar[] = [];

  for (const task of ordered) {
    const afterDeps = task.dependencies.reduce((latest, id) => Math.max(latest, end.get(id) ?? 0), 0);
    const own = task.startsAfter === null ? 0 : (new Date(task.startsAfter).getTime() - origin.getTime()) / DAY;
    const from = Math.max(afterDeps, Number.isFinite(own) ? own : 0, 0);
    const to = from + likelyDays(task);
    start.set(task.id, from);
    end.set(task.id, to);

    const optimistic = task.estimate?.optimistic;
    const pessimistic = task.estimate?.pessimistic;
    bars.push({
      task,
      startDay: from,
      endDay: to,
      // Only when the task actually gave a range. A band invented from the likely figure would
      // manufacture a confidence interval nobody stated.
      bandStartDay: typeof optimistic === "number" ? from + optimistic - likelyDays(task) : null,
      bandEndDay: typeof pessimistic === "number" ? from + pessimistic : null,
      lane: task.assignee ?? UNASSIGNED,
      critical: false,
    });
  }

  const finish = Math.max(0, largestOf(bars.map((b) => b.endDay)) ?? 0);
  for (const bar of criticalPath(bars, end)) bar.critical = true;

  const lanes = [...new Set(bars.map((b) => b.lane))].sort((a, b) =>
    // The shared lane last: it is a bucket, not a person.
    a === UNASSIGNED ? 1 : b === UNASSIGNED ? -1 : a.localeCompare(b));
  return { bars, cycle: [], days: Math.ceil(finish), lanes };
}

/**
 * The chain that decides the end date.
 *
 * Walked backwards from whatever finishes last. Worth marking because it answers the only question
 * anybody asks a Gantt chart — "what do I have to fix to finish sooner" — and everything not on it
 * is slack.
 */
function criticalPath(bars: readonly Bar[], end: ReadonlyMap<string, number>): Bar[] {
  if (bars.length === 0) return [];
  const byId = new Map(bars.map((b) => [b.task.id, b]));
  let at = bars.reduce((last, bar) => (bar.endDay > last.endDay ? bar : last), bars[0]!);
  const path: Bar[] = [];
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(at.task.id)) break; // A cycle cannot reach here, but a bounded walk is cheap.
    seen.add(at.task.id);
    path.push(at);
    const driver = at.task.dependencies
      .map((id) => byId.get(id))
      .filter((b): b is Bar => b !== undefined)
      // The dependency that actually set this start, not merely one of them.
      .filter((b) => Math.abs((end.get(b.task.id) ?? 0) - at.startDay) < 1e-9)
      .sort((a, b) => b.endDay - a.endDay)[0];
    if (!driver) break;
    at = driver;
  }
  return path;
}

/**
 * What is blocking a task and is not itself a task.
 *
 * A technology that has to be developed, a dataset that has to be created, a machine that has to be
 * bought, somebody who has to be hired. These sit outside the dependency graph — nothing schedules
 * them — and a chart that omitted them would show a plan starting on a date that is impossible.
 */
export function blockers(tasks: readonly ScheduledTask[]): Array<{ task: ScheduledTask; missing: ScheduledTask["needs"][number][] }> {
  return tasks
    .map((task) => ({ task, missing: task.needs.filter((n) => n.state !== "ready") }))
    .filter((row) => row.missing.length > 0);
}

/**
 * How much of this plan is actually known.
 *
 * The headline a schedule should open with, because a Gantt of entirely guessed durations looks
 * exactly like one built from measurements.
 */
export function howKnown(tasks: readonly ScheduledTask[]): { counts: Record<Confidence, number>; says: string } {
  const counts: Record<Confidence, number> = { measured: 0, estimated: 0, guessed: 0 };
  for (const task of tasks) counts[task.confidence] += 1;
  const total = tasks.length;
  if (total === 0) return { counts, says: "Nothing is scheduled." };
  const ranged = tasks.filter((t) => t.estimate?.optimistic !== null && t.estimate?.optimistic !== undefined).length;
  const parts = [`${total} task${total === 1 ? "" : "s"}: ${counts.measured} measured, ${counts.estimated} estimated, ${counts.guessed} guessed.`];
  if (ranged === 0) parts.push("None carries a range, so every bar is a single number and the chart shows no uncertainty at all.");
  else if (ranged < total) parts.push(`${ranged} carr${ranged === 1 ? "ies" : "y"} a range; the rest are drawn as if their duration were certain.`);
  return { counts, says: parts.join(" ") };
}

/** A date for a day offset, for the axis. */
export function dayDate(origin: Date, day: number): Date {
  return new Date(origin.getTime() + day * DAY);
}
