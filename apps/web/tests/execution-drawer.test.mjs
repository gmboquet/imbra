import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  elapsedOf,
  formatElapsed,
  mountExecutionDrawer,
  readJobs,
  refusedJobs,
  summarise,
} = await import("../dist/src/execution-drawer.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The execution drawer, checked on its clock.
 *
 * Almost everything here is one question asked five ways: what does this view say about a job whose
 * duration is not a number? "0.0 s" against a queued job reads as a job that ran instantly; a bare
 * "2m 3s" against a running one reads as the time it took; a failed job with its time hidden takes
 * the first thing a diagnosis needs off the screen. The clock is injected so each of these can be
 * asked at a fixed instant rather than against the wall.
 */

const T0 = Date.parse("2026-09-09T10:00:00Z");
const at = (seconds) => T0 + seconds * 1000;

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

function mount(jobs, options = {}) {
  const host = document.createElement("div");
  const bus = options.bus ?? new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const handle = mountExecutionDrawer(
    host,
    jobs,
    {
      instanceID: "execution-drawer-under-test",
      params: {},
      // `??` would turn a deliberate `run: null` back into a run, and two of these tests turn on it.
      run: "run" in options ? options.run : { runID: "run-1" },
      bus,
      setParams() {},
      reveal() {},
    },
    { now: () => options.now ?? at(300), refused: options.refused ?? 0 },
  );
  return { host, handle, bus, published, text: () => textOf(host) };
}

const job = (over = {}) => ({
  jobID: "job-1",
  label: "Invert the 3D volume",
  state: "completed",
  startedAt: at(0),
  finishedAt: at(123),
  artifactIDs: ["artifact-3"],
  callID: "call-7",
  ...over,
});

const jobText = (drawer, jobID) =>
  textOf(drawer.host.querySelectorAll(".execution-job").find((item) => item.dataset.jobId === jobID));

/* ---------------------------------------------------------------------------------- the reading */

test("a job list is read from its wrapper or from the array alone", () => {
  assert.equal(readJobs({ jobs: [job()] }).length, 1);
  assert.equal(readJobs([job()]).length, 1);
  assert.deepEqual(readJobs("jobs"), []);
});

test("a job whose state cannot be read is refused, not defaulted", () => {
  /*
   * There is no safe default. `queued` would put work on screen that may have finished hours ago and
   * `failed` would raise an alarm nothing supports, so the job is refused and the refusal is shown.
   */
  const raw = { jobs: [job(), job({ jobID: "job-2", state: "cancelled" })] };
  const jobs = readJobs(raw);
  assert.equal(jobs.length, 1);
  assert.equal(refusedJobs(raw, jobs), 1);
  assert.match(mount(jobs, { refused: 1 }).text(), /1 UNREADABLE/);
});

test("timestamps arrive as epochs or as ISO strings, and nothing unreadable becomes a time", () => {
  const iso = readJobs([job({ startedAt: "2026-09-09T10:00:00Z", finishedAt: "2026-09-09T10:02:03Z" })])[0];
  assert.equal(iso.startedAt, at(0));
  assert.equal(iso.finishedAt, at(123));
  // A string no clock can parse is not a time. Letting it through as NaN would make every comparison
  // below false and every duration "NaN ms".
  const broken = readJobs([job({ startedAt: "shortly after lunch" })])[0];
  assert.equal(broken.startedAt, null);
});

test("no artifact field and an empty artifact list are different answers", () => {
  const unrecorded = readJobs([job({ jobID: "a", artifactIDs: undefined })])[0];
  const none = readJobs([job({ jobID: "b", artifactIDs: [] })])[0];
  assert.equal(unrecorded.artifactIDs, null);
  assert.deepEqual(none.artifactIDs, []);
});

/* ------------------------------------------------------------------------------- elapsed time */

test("a job that never started shows nothing, not zero", () => {
  /*
   * The collapse this drawer exists to prevent. `0.0 s` next to a queued job reads as a job that ran
   * and took no time; it has not run at all.
   */
  const queued = readJobs([job({ state: "queued", startedAt: undefined, finishedAt: undefined })])[0];
  const elapsed = elapsedOf(queued, at(300));
  assert.equal(elapsed.kind, "never-started");
  assert.equal(formatElapsed(elapsed), "—");
  assert.doesNotMatch(formatElapsed(elapsed), /0/);

  const drawer = mount([queued]);
  assert.match(jobText(drawer, "job-1"), /—/);
  assert.match(jobText(drawer, "job-1"), /not started, so there is no time to report/);
});

test("a running job shows the time so far, and says that it is so far", () => {
  // A bare "5m 0s" beside a running job is read as its duration. It is not; the job is still going.
  const running = readJobs([job({ state: "running", startedAt: at(0), finishedAt: undefined })])[0];
  const elapsed = elapsedOf(running, at(300));
  assert.deepEqual(elapsed, { kind: "measured", ms: 300_000, stillRunning: true });
  assert.equal(formatElapsed(elapsed), "5m 0s so far");
  assert.match(jobText(mount([running]), "job-1"), /5m 0s so far/);
});

test("a failed job keeps its elapsed time", () => {
  /*
   * The most tempting of the three to hide and the most costly: how long something ran before it
   * failed is the first thing a diagnosis wants, and it is the difference between a timeout and an
   * immediate rejection.
   */
  const failed = readJobs([job({ state: "failed", startedAt: at(0), finishedAt: at(1.4), failure: "the tile server returned 503" })])[0];
  assert.deepEqual(elapsedOf(failed, at(300)), { kind: "measured", ms: 1400, stillRunning: false });
  const text = jobText(mount([failed]), "job-1");
  assert.match(text, /1\.4 s/);
  assert.match(text, /503/);
});

test("a failure with no recorded reason says that, rather than saying nothing", () => {
  const failed = readJobs([job({ state: "failed", failure: undefined })])[0];
  const text = jobText(mount([failed]), "job-1");
  assert.match(text, /NO REASON RECORDED/);
  assert.match(text, /does not say what went wrong/);
});

test("timing that does not add up is unknown, not repaired into a plausible number", () => {
  /*
   * Each of these has something wrong in the record. Computing the number that is nearly available —
   * now minus the start for a finished job, say — would produce a duration nobody measured and hide
   * the fault that produced it.
   */
  const cases = [
    [job({ state: "completed", finishedAt: undefined }), /no finish time recorded/],
    [job({ state: "completed", startedAt: undefined }), /no start time recorded/],
    [job({ state: "completed", startedAt: undefined, finishedAt: undefined }), /neither a start nor a finish/],
    [job({ state: "completed", startedAt: at(200), finishedAt: at(100) }), /finish is earlier than the recorded start/],
    [job({ state: "running", startedAt: undefined }), /reported running, with no start time/],
    [job({ state: "running", startedAt: at(900) }), /start is later than the current time/],
    [job({ state: "queued", startedAt: at(0) }), /reported queued, and carries a start time/],
  ];
  for (const [raw, why] of cases) {
    const read = readJobs([raw])[0];
    const elapsed = elapsedOf(read, at(300));
    assert.equal(elapsed.kind, "unknown", JSON.stringify(raw));
    assert.match(elapsed.why, why);
    assert.equal(formatElapsed(elapsed), "—");
  }
});

test("a dash never appears without the sentence that explains it", () => {
  // A bare em dash reads as a bug in the display rather than as a statement about the job.
  const drawer = mount(
    readJobs([
      job({ jobID: "a", state: "queued", startedAt: undefined, finishedAt: undefined }),
      job({ jobID: "b", state: "completed", finishedAt: undefined }),
    ]),
  );
  for (const item of drawer.host.querySelectorAll(".execution-job")) {
    const why = item.querySelector(".execution-why");
    assert.notEqual(why, null, `${textOf(item)} shows a dash with no reason`);
  }
});

test("a completed job reports the time it took, not the time since it started", () => {
  const done = readJobs([job({ startedAt: at(0), finishedAt: at(123) })])[0];
  assert.deepEqual(elapsedOf(done, at(9_999)), { kind: "measured", ms: 123_000, stillRunning: false });
  assert.equal(formatElapsed(elapsedOf(done, at(9_999))), "2m 3s");
});

/* ---------------------------------------------------------------------------------- artifacts */

test("artifacts have three states and the row writes whichever one is true", () => {
  const drawer = mount(
    readJobs([
      job({ jobID: "unrecorded", artifactIDs: undefined }),
      job({ jobID: "running", state: "running", finishedAt: undefined, artifactIDs: [] }),
      job({ jobID: "finished", artifactIDs: [] }),
      job({ jobID: "produced", artifactIDs: ["artifact-3", "artifact-4"] }),
    ]),
  );
  assert.match(jobText(drawer, "unrecorded"), /NOT RECORDED/);
  assert.match(jobText(drawer, "unrecorded"), /nobody said whether it produced any/);

  assert.match(jobText(drawer, "running"), /NONE YET/);
  assert.match(jobText(drawer, "running"), /nothing has landed yet/);

  assert.match(jobText(drawer, "finished"), /PRODUCED NONE/);
  assert.match(jobText(drawer, "finished"), /finished having written nothing/);

  assert.match(jobText(drawer, "produced"), /artifact-3/);
  assert.match(jobText(drawer, "produced"), /artifact-4/);
});

/* ----------------------------------------------------------------------------------- the drawer */

test("the drawer is closed until somebody opens it", () => {
  /*
   * Execution is a side channel. A drawer that opens itself because a job changed state takes the
   * section the reader is actually looking at off the screen to announce something they did not ask
   * about.
   */
  const drawer = mount(readJobs([job({ state: "running", finishedAt: undefined })]));
  const details = drawer.host.querySelector("details");
  assert.notEqual(details, null);
  assert.equal(details.hasAttribute("open"), false);
  assert.equal(details.open, undefined, "nothing in here opens it");
});

test("the closed line carries the counts and the timings that do not add up", () => {
  const jobs = readJobs([
    job({ jobID: "a", state: "running", startedAt: at(0), finishedAt: undefined }),
    job({ jobID: "b", state: "running", startedAt: at(240), finishedAt: undefined }),
    job({ jobID: "c", state: "queued", startedAt: undefined, finishedAt: undefined }),
    job({ jobID: "d", state: "failed", startedAt: at(0), finishedAt: at(4) }),
    job({ jobID: "e", state: "completed", finishedAt: undefined }),
  ]);
  const line = summarise(jobs, at(300));
  assert.match(line, /5 jobs: 1 queued, 2 running, 1 completed, 1 failed/);
  // the longest of the two running jobs, so the number is one somebody can act on
  assert.match(line, /longest running 5m 0s so far/);
  // and the reader who never opens the drawer is still told the counts are not the whole story
  assert.match(line, /1 with no usable timing/);
  assert.match(textOf(mount(jobs).host.querySelector(".execution-summary")), /5 jobs/);
});

test("the summary says nothing about a running time when nothing is running", () => {
  const line = summarise(readJobs([job()]), at(300));
  assert.match(line, /1 job: 1 completed/);
  assert.doesNotMatch(line, /so far/);
  assert.doesNotMatch(line, /no usable timing/);
});

test("an empty drawer says whether there is no run or no jobs", () => {
  /*
   * Different sentences for different facts. A run that queued nothing is a finding about the run; no
   * run at all is a fact about the window, and a reader shown the first when the second is true goes
   * looking for a scheduler problem that does not exist.
   */
  const noRun = mount([], { run: null });
  assert.match(noRun.text(), /No run is loaded, so nothing has been queued/);
  assert.match(textOf(noRun.host.querySelector(".execution-summary")), /no run is loaded/);

  const noJobs = mount([]);
  assert.match(noJobs.text(), /This run queued no jobs/);
  assert.match(textOf(noJobs.host.querySelector(".execution-summary")), /this run queued no jobs/);
});

test("a job that names a call can be opened in the chain, and one that does not says so", () => {
  const drawer = mount(readJobs([job({ jobID: "linked" }), job({ jobID: "loose", callID: undefined })]));
  drawer.host.querySelector(".execution-job-open").dispatch("click");
  assert.deepEqual(drawer.published[0].selection, { kind: "call", callID: "call-7" });
  assert.equal(drawer.published[0].origin, "execution-drawer-under-test");

  assert.match(jobText(drawer, "loose"), /NO CALL ID/);
  assert.match(jobText(drawer, "loose"), /cannot be opened in the chain/);
  assert.equal(
    drawer.host.querySelectorAll(".execution-job-open").length,
    1,
    "the job with no call id is not given a control that would do nothing",
  );
});

test("a failed job is not marked like a completed one", () => {
  const failed = mount(readJobs([job({ state: "failed" })]));
  const completed = mount(readJobs([job()]));
  assert.notEqual(
    failed.host.querySelector(".execution-state").className,
    completed.host.querySelector(".execution-state").className,
  );
});

test("update advances the drawer and destroy takes it off the page", () => {
  const drawer = mount(readJobs([job({ state: "running", finishedAt: undefined })]));
  assert.match(drawer.text(), /RUNNING/);
  drawer.handle.update(readJobs([job({ state: "completed", finishedAt: at(200) })]));
  assert.match(drawer.text(), /COMPLETED/);
  assert.doesNotMatch(drawer.text(), /so far/);
  drawer.handle.destroy();
  assert.equal(drawer.host.children.length, 0);
});
