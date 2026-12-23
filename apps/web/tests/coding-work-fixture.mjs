export const codingRun = {
  schema: "imbra.coding-run/1", id: "synthetic-reader-run", status: "checked", terminal: "done",
  base: "a".repeat(40), head: "b".repeat(40), paths: ["reader.py", "test_reader.py"],
  summary: "Synthetic fixture: added bounded streaming reads and exercised the recorded tests.",
  checks: [{ command: "python3 -m unittest -v", passed: true, output: "Ran 12 tests\nOK", before: "c".repeat(64), after: "c".repeat(64), elapsedMs: 1200, observedAt: "2026-10-27T05:00:00Z" }],
  checkpoints: [{ taskId: "primary-fixture", base: "a".repeat(40), candidate: "b".repeat(40), branch: "tasks/primary-fixture", previous: "a".repeat(40), status: "integrated", integrated: "b".repeat(40), paths: ["reader.py", "test_reader.py"], conflicts: [] }],
  startedAt: "2026-10-27T04:58:00Z", finishedAt: "2026-10-27T05:01:00Z", independentAcceptance: "not_evaluated",
};
export const partialRun = { ...codingRun, id: "synthetic-partial", status: "partial", terminal: "budget_exhausted", summary: "Synthetic fixture: source retained; one test remains failing.", checks: [{ ...codingRun.checks[0], passed: false, output: "FAIL: empty input is not handled" }] };
export const unchangedRun = { ...codingRun, id: "synthetic-unchanged", status: "unchanged", paths: [], checks: [], checkpoints: [], head: codingRun.base, summary: "Synthetic fixture: no source change was made." };
export const job = { job_id: "d".repeat(32), command: "python3 -m unittest -v", state: "running", exit_code: null, started: 1793077080, timeout_seconds: 900, total_bytes: 18, output: "collecting tests…", next_cursor: 18, output_lost: false };
export const event = (sequence, type, payload, run = "run-a") => ({ event_type: type, payload, subject_id: run, event_id: `event-${sequence}`, stream_id: "synthetic-stream", sequence, occurred_at: `2026-10-27T05:00:${String(sequence % 60).padStart(2,"0")}Z` });
export const codingEvents = [
  event(1, "tool_result", { name: "start_job", output: JSON.stringify(job) }),
  event(2, "tool_result", { name: "poll_job", output: JSON.stringify({ ...job, state: "exited", exit_code: 1, output: "FAIL: empty input", total_bytes: 67000, next_cursor: 66000, output_lost: true }) }),
  event(3, "delegation_event", { id: "review-worker", event: { type: "tool_result", name: "poll_job", output: JSON.stringify({ ...job, state: "interrupted" }) } }),
  event(4, "tool_result", { name: "start_job", output: JSON.stringify({ ...job, job_id: "e".repeat(32), command: "python3 -m http.server 8000" }) }),
  event(5, "project.coding_result", { project_id: "project-fixture", ...partialRun }),
  event(6, "run.finished", {}),
];
