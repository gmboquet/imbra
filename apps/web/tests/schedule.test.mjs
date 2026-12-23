import assert from "node:assert/strict";
import test from "node:test";

import { UNASSIGNED, blockers, howKnown, layout, order } from "../dist/src/schedule.js";

/*
 * Bars on a chart, from tasks with dependencies.
 *
 * A Gantt is the most confident-looking chart there is and most of what it shows is guesses, so
 * most of what is asserted here is the chart declining to imply more than it knows: no invented
 * uncertainty bands, no silently resolved double-booking, and a cycle reported rather than hung on.
 */

const task = (over = {}) => ({
  id: "t", title: "A task", assignee: null, dependencies: [], milestone: null,
  startsAfter: null, estimate: { optimistic: null, likely: 2, pessimistic: null },
  needs: [], confidence: "estimated", state: "queued", ...over,
});
const origin = new Date("2026-01-01T00:00:00Z");

test("a dependency pushes the dependent's start to where the other ends", () => {
  const { bars } = layout([
    task({ id: "a", estimate: { optimistic: null, likely: 3, pessimistic: null } }),
    task({ id: "b", dependencies: ["a"] }),
  ], origin);
  const b = bars.find((x) => x.task.id === "b");
  assert.equal(b.startDay, 3);
  assert.equal(b.endDay, 5);
});

test("a cycle is reported, not hung on", () => {
  /*
   * A cycle is something a person made and has to fix, and the chart is the best place to see it.
   * Throwing would take the whole view down over a data problem.
   */
  const { cycle, bars } = layout([
    task({ id: "a", dependencies: ["b"] }),
    task({ id: "b", dependencies: ["a"] }),
  ], origin);
  assert.ok(cycle.length >= 2, JSON.stringify(cycle));
  assert.deepEqual(bars, [], "no bars are drawn from an impossible plan");
});

test("a dependency on a task that is not here does not constrain, and is not an error", () => {
  // It may be in another project, or somebody deleted it. Either way it cannot set a start.
  const { bars, cycle } = layout([task({ id: "a", dependencies: ["gone"] })], origin);
  assert.deepEqual(cycle, []);
  assert.equal(bars[0].startDay, 0);
});

test("startsAfter holds a task back even when nothing depends on it", () => {
  const { bars } = layout([task({ id: "a", startsAfter: "2026-01-11T00:00:00Z" })], origin);
  assert.equal(bars[0].startDay, 10);
});

test("a band is drawn only when the task gave a range", () => {
  /*
   * The one that keeps the chart honest. A band computed from the likely figure would manufacture a
   * confidence interval nobody stated — and it would look exactly like a real one.
   */
  const bare = layout([task({ id: "a" })], origin).bars[0];
  assert.equal(bare.bandStartDay, null);
  assert.equal(bare.bandEndDay, null);

  const ranged = layout([task({ id: "a", estimate: { optimistic: 1, likely: 2, pessimistic: 9 } })], origin).bars[0];
  assert.equal(ranged.bandEndDay, 9);
  assert.ok(ranged.bandStartDay < ranged.endDay);
});

test("two tasks on one person are allowed to overlap, visibly", () => {
  /*
   * No resource levelling. A chart that quietly pushed the second one out would hide that somebody
   * is double-booked, which is the thing the reader most needs to see.
   */
  const { bars, lanes } = layout([
    task({ id: "a", assignee: "person:ana" }),
    task({ id: "b", assignee: "person:ana" }),
  ], origin);
  assert.equal(lanes.length, 1);
  assert.equal(bars[0].startDay, bars[1].startDay, "both start at zero and overlap");
});

test("unassigned work gets its own lane, sorted last", () => {
  const { lanes } = layout([
    task({ id: "a", assignee: null }),
    task({ id: "b", assignee: "person:ana" }),
  ], origin);
  assert.deepEqual(lanes, ["person:ana", UNASSIGNED], "the bucket is not a person");
});

test("an agent and a person share the lane mechanism", () => {
  // Both are items, so a swimlane holds either. Nothing here knows the difference.
  const { lanes } = layout([
    task({ id: "a", assignee: "agent:modeling" }),
    task({ id: "b", assignee: "person:ana" }),
  ], origin);
  assert.equal(lanes.length, 2);
});

test("the critical path is the chain that sets the end date", () => {
  // The only question anybody asks a Gantt: what do I fix to finish sooner.
  const { bars } = layout([
    task({ id: "a", estimate: { optimistic: null, likely: 5, pessimistic: null } }),
    task({ id: "short", estimate: { optimistic: null, likely: 1, pessimistic: null } }),
    task({ id: "b", dependencies: ["a"], estimate: { optimistic: null, likely: 2, pessimistic: null } }),
  ], origin);
  const critical = bars.filter((b) => b.critical).map((b) => b.task.id).sort();
  assert.deepEqual(critical, ["a", "b"]);
  assert.equal(bars.find((b) => b.task.id === "short").critical, false, "slack is not critical");
});

test("a task with no estimate still gets a bar", () => {
  // A task with no duration is still work, and omitting it would shorten the plan on screen.
  const { bars } = layout([task({ id: "a", estimate: null })], origin);
  assert.equal(bars.length, 1);
  assert.ok(bars[0].endDay > bars[0].startDay);
});

test("things that are not tasks can still block a task", () => {
  /*
   * A technology to develop, a dataset to create, a machine to buy, somebody to hire. Nothing
   * schedules these, and a chart omitting them shows a plan starting on an impossible date.
   */
  const blocked = blockers([
    task({ id: "a", needs: [{ kind: "hardware", label: "GPU box", state: "absent" }, { kind: "dataset", label: "Survey", state: "ready" }] }),
    task({ id: "b" }),
  ]);
  assert.equal(blocked.length, 1);
  assert.deepEqual(blocked[0].missing.map((m) => m.label), ["GPU box"]);
});

test("the plan says how much of itself is actually known", () => {
  // A Gantt of entirely guessed durations looks exactly like one built from measurements.
  const all = howKnown([task({ id: "a", confidence: "guessed" }), task({ id: "b", confidence: "guessed" })]);
  assert.deepEqual(all.counts, { measured: 0, estimated: 0, guessed: 2 });
  assert.match(all.says, /0 measured, 0 estimated, 2 guessed/);
  assert.match(all.says, /no uncertainty at all/);

  const some = howKnown([task({ id: "a", estimate: { optimistic: 1, likely: 2, pessimistic: 3 } }), task({ id: "b" })]);
  assert.match(some.says, /1 carries a range; the rest are drawn as if their duration were certain/);
  assert.equal(howKnown([]).says, "Nothing is scheduled.");
});

test("ordering puts every task after the ones it depends on", () => {
  const { ordered, cycle } = order([
    task({ id: "c", dependencies: ["b"] }),
    task({ id: "a" }),
    task({ id: "b", dependencies: ["a"] }),
  ]);
  assert.deepEqual(cycle, []);
  assert.deepEqual(ordered.map((t) => t.id), ["a", "b", "c"]);
});
