import assert from "node:assert/strict";
import test from "node:test";

// The real gateway reads window.location to resolve a relative base URL, and calls fetch. Both are
// stubbed rather than mocked away, so what is under test is the code that actually runs in the app.
globalThis.window = { location: { href: "http://127.0.0.1:8910/production.html" } };

const { HttpGateway } = await import("../dist/src/http-gateway.js");

/** A fetch that records how it was called and answers however the test says. */
function stubFetch(answer) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer(init);
  };
  return calls;
}

const report = { root: "/source", indexed: 1, passages: 1, unchanged: 0, awaitingVision: [], failed: [], skipped: [], summary: "1 file read into 1 passage." };
const ok = () => new Response(JSON.stringify(report), { status: 200 });

test("a request that runs out of time says so, and does not claim the gateway is unreachable", async () => {
  // The app matches on "could not be reached" to mark itself disconnected. A folder that is still
  // being read is not a connection problem, and saying it is took the app offline against a daemon
  // that was answering everything else.
  stubFetch(() => {
    throw new DOMException("signal timed out", "TimeoutError");
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  await assert.rejects(
    gateway.getWorkbench(),
    (error) => {
      assert.equal(error.details?.code ?? error.code, "timeout");
      assert.match(error.message, /did not answer within/);
      assert.doesNotMatch(error.message, /could not be reached/, "the phrase that marks the app offline");
      assert.match(error.message, /may still be working/, "and it usually is");
      return true;
    },
  );
});

test("a gateway that really cannot be reached still says exactly that", async () => {
  stubFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  await assert.rejects(gateway.getWorkbench(), (error) => {
    assert.match(error.message, /could not be reached/);
    return true;
  });
});

// Reading a folder decodes every document and describes every sampled video frame on a local vision
// model. On the ten-second budget the other routes use, adding a folder holding one eight-second clip
// reported failure while the daemon was still working and finished by itself minutes later.
test("reading a folder is given far longer than an ordinary request", async () => {
  const budgets = [];
  const original = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => {
    budgets.push(ms);
    return original(ms);
  };
  try {
    stubFetch(ok);
    const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
    await gateway.getWorkbench();
    await gateway.indexFolder("/somewhere/with/a/video");
    const [ordinary, indexing] = budgets;
    assert.equal(ordinary, 10_000, "an ordinary route should still fail fast");
    assert.ok(indexing >= 300_000, `indexing needs minutes, got ${indexing}ms`);
  } finally {
    AbortSignal.timeout = original;
  }
});

test("the longer budget belongs to the folder route and does not leak to the next request", async () => {
  const budgets = [];
  const original = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => {
    budgets.push(ms);
    return original(ms);
  };
  try {
    stubFetch(ok);
    const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
    await gateway.indexFolder("/somewhere");
    await gateway.getWorkbench();
    assert.ok(budgets[0] >= 300_000);
    assert.equal(budgets[1], 10_000, "a per-request budget must not become the gateway's");
  } finally {
    AbortSignal.timeout = original;
  }
});

test("the folder route still sends the path and the chosen vision model, and asks to queue rather than wait", async () => {
  const calls = stubFetch(ok);
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  await gateway.indexFolder("/photos", "base3.6:27b");
  assert.match(calls[0].url, /v1\/knowledge\/folders$/);
  // No `wait`: waiting read the folder beside the queue, unpaced, unlisted and unstoppable.
  assert.deepEqual(JSON.parse(calls[0].init.body), { path: "/photos", vision_model: "base3.6:27b" });
  // The timeout is the gateway's business, not the daemon's; it must not appear in the payload.
  assert.equal(JSON.parse(calls[0].init.body).timeoutMilliseconds, undefined);
  await gateway.indexFolder("/chat/drop.pdf", undefined, { pace: "fast" });
  assert.deepEqual(JSON.parse(calls[1].init.body), { path: "/chat/drop.pdf", pace: "fast" }, "a file somebody is waiting on goes ahead");
});

/*
 * `system-spec.md`: live output is held to the pinned schemas "through the client's **own decoders** —
 * decodeClientSession, decodeEventPage, decodeArtifactRef", and "a fixture check passes whenever the
 * shape happens to match; this asks whether everything emitted is a legal v1 document."
 *
 * Two of the three were wired. This one was not, and the document it validates is the one carrying
 * authority: the principals, the scopes, and the effects this client may ask for. A daemon a version
 * ahead or behind rendered as ordinary until something failed somewhere unrelated.
 */
const sessionDoc = (session) => ({
  schema_version: "1.0.0",
  session,
  problem: {}, program: {}, execution: {}, event_page: {}, result: {}, knowledge: {}, approvals: [], artifacts: [],
});

const legalSession = {
  schema_version: "1.0.0",
  session_id: "session-1",
  principal_id: "user:someone",
  created_at: "2026-09-07T00:00:00.000Z",
  expires_at: "2026-09-08T00:00:00.000Z",
  authority: { principals: [], readable_scopes: [], writable_scopes: [], allowed_effects: ["pure"], approvals: [] },
  event_cursor: null,
  extensions: {},
};

test("a session that does not match the pinned schema is reported rather than cast", async () => {
  stubFetch(() => new Response(JSON.stringify(sessionDoc(legalSession)), { status: 200 }));
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  await gateway.getWorkbench();
  assert.equal(gateway.sessionComplaint, null, "a legal document complains about nothing");

  const { authority, ...withoutAuthority } = legalSession;
  stubFetch(() => new Response(JSON.stringify(sessionDoc(withoutAuthority)), { status: 200 }));
  const broken = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  const document = await broken.getWorkbench();
  assert.ok(broken.sessionComplaint, "the violation is recorded");
  // Reported, not fatal: the panels render from the document either way.
  assert.ok(document, "and the workbench still comes back");

  // A daemon that has since been fixed stops being complained about.
  stubFetch(() => new Response(JSON.stringify(sessionDoc(legalSession)), { status: 200 }));
  const fixed = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  fixed.sessionComplaint = "something old";
  await fixed.getWorkbench();
  assert.equal(fixed.sessionComplaint, null);
});

/*
 * A request that failed is not an answer about the science.
 *
 * Ten methods caught every error and returned it as a `{code}` reply, and every panel renders a
 * `{code}` reply as a finding about the input. A daemon that was down therefore came back as
 * "INCOHERENT · The Imbra gateway could not be reached" in the belief panel, with the title bar
 * agreeing, and a slow re-run as "DECLINED". Each panel's own `.catch`, written to report exactly
 * those failures, could never run.
 *
 * Only a 4xx is the daemon refusing the input. Everything else must reach the panel as a failure.
 */
const verdictMethods = [
  ["believe", (g) => g.believe({})],
  ["fitModel", (g) => g.fitModel({})],
  ["checkRules", (g) => g.checkRules({})],
  ["checkCoupled", (g) => g.checkCoupled({})],
  ["assimilate", (g) => g.assimilate({})],
  ["comparableResults", (g) => g.comparableResults({})],
  ["rerunDerivations", (g) => g.rerunDerivations([])],
  ["audioEnvelope", (g) => g.audioEnvelope("/x.wav", { buckets: 10 })],
  ["audioSpectrum", (g) => g.audioSpectrum("/x.wav", { from: 0, to: 1 })],
  ["spatialReproject", (g) => g.spatialReproject({ x: 0, y: 0, from: "A", to: "B", shift: null })],
];

test("an unreachable daemon is a failure, never a verdict", async () => {
  stubFetch(() => { throw new TypeError("fetch failed"); });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  for (const [name, call] of verdictMethods) {
    await assert.rejects(call(gateway), /could not be reached/,
      `${name} turned a network failure into an answer`);
  }
});

test("a timeout and a server fault are failures too, not refusals", async () => {
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  stubFetch(() => { throw new DOMException("signal timed out", "TimeoutError"); });
  for (const [name, call] of verdictMethods) {
    await assert.rejects(call(gateway), /did not answer/, `${name} turned a timeout into an answer`);
  }
  stubFetch(() => new Response('{"code":"internal","message":"the daemon broke"}', { status: 500 }));
  for (const [name, call] of verdictMethods) {
    await assert.rejects(call(gateway), /the daemon broke/, `${name} turned a 500 into an answer`);
  }
});

test("a 4xx with a reason is still an answer about the input", async () => {
  // The case these catches exist for, which must keep working: an incoherent set, an ill-posed fit.
  stubFetch(() => new Response('{"code":"incoherent","message":"priors sum past 1"}', { status: 422 }));
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  for (const [name, call] of verdictMethods) {
    const reply = await call(gateway);
    assert.equal(typeof reply?.code, "string", `${name} lost the refusal`);
    assert.equal(reply.message, "priors sum past 1", `${name} lost the daemon's reason`);
  }
});

test("following a citation fails as a failure, and answers only when the daemon refuses the citation", async () => {
  // It turned every failure into "Needs: a gateway that can follow it" — a fact about the citation,
  // said about a daemon that was down — and the explorer's own catch could never run.
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  stubFetch(() => { throw new TypeError("fetch failed"); });
  await assert.rejects(gateway.resolveCitation({ path: "/x" }), /could not be reached/);
  stubFetch(() => new Response('{"code":"internal","message":"the daemon broke"}', { status: 500 }));
  await assert.rejects(gateway.resolveCitation({ path: "/x" }), /the daemon broke/);
  stubFetch(() => new Response('{"code":"invalid","message":"a citation needs a path"}', { status: 422 }));
  const reply = await gateway.resolveCitation({});
  assert.equal(reply.because, "a citation needs a path");
});

test("a route the daemon does not have is a failure, not a refusal of the input", async () => {
  // Live: `404 {"code":"not_found","message":"no route for GET …"}` printed as "INCOHERENT · no route…".
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  stubFetch(() => new Response('{"code":"not_found","message":"no route for POST /v1/belief"}', { status: 404 }));
  for (const [name, call] of verdictMethods) {
    await assert.rejects(call(gateway), /no route for/, `${name} read a missing route as a verdict`);
  }
  await assert.rejects(gateway.resolveCitation({ path: "/x" }), /no route for/);
  // A 404 about a thing, rather than a route, is still the daemon's answer.
  stubFetch(() => new Response('{"code":"not_found","message":"no such derivation"}', { status: 404 }));
  const reply = await gateway.rerunDerivations(["d-1"]);
  assert.equal(reply.message, "no such derivation");
});


test("history recovery requests a bounded page while preserving the opaque returned cursor", async () => {
  const calls = stubFetch(() => new Response(JSON.stringify({ schema_version: "1.0.0", events: [], next_cursor: "next", has_more: false }), { status: 200 }));
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  await gateway.replayEvents("opaque:+/=", 500);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/v1/events");
  assert.equal(url.searchParams.get("cursor"), "opaque:+/=");
  assert.equal(url.searchParams.get("pageSize"), "500");
  await gateway.replayEvents(null);
  assert.equal(new URL(calls[1].url).search, "");
});

test("an accepted indexing job cannot masquerade as a completed unread file", async () => {
  // A queued job is followed, never read as a report; one that does not say which job it is cannot be followed.
  const calls = stubFetch(() => new Response(JSON.stringify({ schema_version: "1.0.0", job: { id: "job-1", state: "queued" }, because: "Queued" }), { status: 202 }));
  await assert.rejects(new HttpGateway({ baseURL: "http://127.0.0.1:8732/" }).indexFolder("/group/cube.hdr"), /without saying which job/); assert.equal(calls.length, 1);
});

const queuedJob = { jobId: "index-1", path: "/somewhere", state: "queued", startedAt: "2026-09-27T01:00:00Z", endedAt: null, report: null, error: null };
const answer = (status, body) => new Response(JSON.stringify(body), { status });

test("a queued read is followed by its id to its report, and the caller hears of the job at once", async () => {
  let asked = 0;
  const calls = stubFetch((init) => {
    if (init?.method === "POST") return answer(202, { schema_version: "1.0.0", job: queuedJob, because: "Queued" });
    asked += 1;
    // A failed request along the way is not the job failing: the daemon may be restarting.
    if (asked === 1) throw new TypeError("Failed to fetch");
    return answer(200, { job: { ...queuedJob, state: asked < 3 ? "reading" : "done", report: asked < 3 ? null : { ...report, root: "/somewhere" } } });
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  gateway.indexPollMilliseconds = 1;
  const heard = [];
  const result = await gateway.indexFolder("/somewhere", undefined, { onQueued: (job) => heard.push(job.jobId) });
  assert.deepEqual(heard, ["index-1"]);
  assert.equal(result.summary, report.summary);
  assert.match(calls[1].url, /v1\/knowledge\/jobs\/index-1$/);
  assert.equal(asked, 3);
});

test("a queued read that fails, stops, or is no longer held says which, in the daemon's words", async () => {
  const run = async (followed) => {
    stubFetch((init) => init?.method === "POST" ? answer(202, { job: queuedJob }) : followed());
    const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
    gateway.indexPollMilliseconds = 1;
    return gateway.indexFolder("/somewhere").then(() => assert.fail("it finished"), (error) => error);
  };
  const failed = await run(() => answer(200, { job: { ...queuedJob, state: "failed", error: "There is nothing at /somewhere any more." } }));
  assert.equal(failed.code, "index_failed");
  assert.equal(failed.message, "There is nothing at /somewhere any more.");
  const stopped = await run(() => answer(200, { job: { ...queuedJob, state: "stopped" } }));
  assert.equal(stopped.code, "index_stopped");
  assert.match(stopped.message, /What was already read is kept/);
  const lost = await run(() => answer(404, { code: "no_such_job", message: "There is no such indexing job." }));
  assert.equal(lost.code, "index_lost");
  assert.match(lost.message, /add the folder again/);
});

test("a daemon without the per-job route is followed through its list", async () => {
  const calls = stubFetch((init) => {
    if (init?.method === "POST") return answer(202, { job: queuedJob });
    if (calls.at(-1).url.endsWith("/v1/knowledge/jobs/index-1")) return answer(404, { code: "not_found", message: "no route for GET /v1/knowledge/jobs/index-1" });
    return answer(200, { jobs: [{ ...queuedJob, state: "done", report: { ...report, root: "/somewhere" } }] });
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  gateway.indexPollMilliseconds = 1;
  assert.equal((await gateway.indexFolder("/somewhere")).summary, report.summary);
});

test("the folders kept up to date are listed, and removing one names it and says what was kept", async () => {
  const calls = stubFetch((init) => init?.method === "DELETE"
    ? answer(200, { forgot: ["/data/survey"], stopped: [], passages_kept: 12, because: "kept" })
    : answer(200, { folders: [
      { path: "/data/survey", added_at: "2026-09-20T00:00:00Z", kind: "folder", last_read_at: "2026-09-27T00:00:00Z", due: false, job: null, sync: null },
      { path: "/Volumes/Gone/x", added_at: "2026-09-20T00:00:00Z", kind: "missing", last_read_at: null, due: false, job: { jobId: "index-2", state: "queued", pace: "idle" } },
      { kind: "folder" },
    ] }));
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  const folders = await gateway.listAddedFolders();
  assert.deepEqual(folders, [
    { path: "/data/survey", addedAt: "2026-09-20T00:00:00Z", kind: "folder", lastReadAt: "2026-09-27T00:00:00Z", due: false, job: null },
    { path: "/Volumes/Gone/x", addedAt: "2026-09-20T00:00:00Z", kind: "missing", lastReadAt: null, due: false, job: { jobId: "index-2", state: "queued" } },
  ]);
  const removed = await gateway.removeAddedFolder("/data/survey");
  assert.equal(calls[1].init.method, "DELETE");
  assert.equal(new URL(calls[1].url).searchParams.get("path"), "/data/survey");
  assert.deepEqual(removed, { forgot: ["/data/survey"], passagesKept: 12, because: "kept" });

  stubFetch(() => answer(404, { code: "not_found", message: "no route for GET /v1/knowledge/folders" }));
  assert.equal(await new HttpGateway({ baseURL: "http://127.0.0.1:8732/" }).listAddedFolders(), null, "a daemon with no such list says nothing rather than failing");

  // What the last read could not read travels with the folder, each file with why.
  stubFetch(() => answer(200, { folders: [
    { path: "/data/corpus", added_at: "2026-09-20T00:00:00Z", kind: "folder", last_read_at: "2026-09-28T13:39:12Z", due: false, job: null,
      sync: { reads: 10, retry: { paths: ["truncated.pdf", 7, "survey-report.pdf"], because: { "truncated.pdf": "the PDF ends before its cross-reference table" }, more: 3, attempts: 6, nextAt: "2026-09-28T21:39:12Z" } } },
    { path: "/data/stuck", added_at: "2026-09-20T00:00:00Z", kind: "folder", last_read_at: null, due: false, job: null,
      sync: { retry: { paths: ["a.wav"], attempts: 9, nextAt: null, needsAttention: true } } },
  ] }));
  const [corpus, stuck] = await new HttpGateway({ baseURL: "http://127.0.0.1:8732/" }).listAddedFolders();
  assert.deepEqual(corpus.unread, { files: [{ path: "truncated.pdf", because: "the PDF ends before its cross-reference table" }, { path: "survey-report.pdf", because: "" }], more: 3, attempts: 6, nextAt: "2026-09-28T21:39:12Z" });
  assert.deepEqual(stuck.unread, { files: [{ path: "a.wav", because: "" }], more: 0, attempts: 9, nextAt: null }, "no longer tried on its own");
  assert.equal(corpus.unreadable, undefined);

  stubFetch(() => answer(200, { folders: [
    { path: "/data/corpus", added_at: "2026-09-20T00:00:00Z", kind: "folder", last_read_at: "2026-09-29T00:00:00Z", due: false, job: null,
      sync: { unreadable: { paths: ["survey-report.pdf"], because: { "survey-report.pdf": "it is not a PDF: it does not begin the way one does" } } } },
  ] }));
  const [broken] = await new HttpGateway({ baseURL: "http://127.0.0.1:8732/" }).listAddedFolders();
  assert.deepEqual(broken.unreadable, { files: [{ path: "survey-report.pdf", because: "it is not a PDF: it does not begin the way one does" }], more: 0 });
  assert.equal(broken.unread, undefined, "nothing is retried for it");
});
test("missing or malformed completion counters are rejected without inventing a reader failure", async () => {
  for (const value of [{ summary: "Reading" }, { ...report, passages: -1 }, { ...report, failed: ["not a recorded issue"] }]) {
    stubFetch(() => new Response(JSON.stringify(value))); await assert.rejects(new HttpGateway({ baseURL: "http://127.0.0.1:8732/" }).indexFolder("/group/file"), /incomplete indexing report/);
  }
});


test("an index that outlives its request is followed on the jobs route to its report", async () => {
  const startedAt = new Date(Date.now() + 1_000).toISOString();
  let asked = 0;
  stubFetch((init) => {
    if (init?.method === "POST") throw new DOMException("signal timed out", "TimeoutError");
    asked += 1;
    const state = asked < 2 ? "reading" : "done";
    return new Response(JSON.stringify({ schema_version: "1.0.0", jobs: [
      { jobId: "job-1", path: "/somewhere", state, startedAt, endedAt: null, report: state === "done" ? { ...report, root: "/somewhere" } : null, error: null },
    ] }), { status: 200 });
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  gateway.indexPollMilliseconds = 1;
  const result = await gateway.indexFolder("/somewhere");
  assert.equal(result.root, "/somewhere");
  assert.equal(result.summary, report.summary);
  assert.ok(asked >= 2, "it kept asking until the job was done");
});

test("a job that failed after the wait ran out is reported as that failure, not as a timeout", async () => {
  const startedAt = new Date(Date.now() + 1_000).toISOString();
  stubFetch((init) => {
    if (init?.method === "POST") throw new DOMException("signal timed out", "TimeoutError");
    return new Response(JSON.stringify({ jobs: [{ jobId: "job-1", path: "/somewhere", state: "failed", startedAt, endedAt: startedAt, report: null, error: "the folder could not be read" }] }), { status: 200 });
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  gateway.indexPollMilliseconds = 1;
  await assert.rejects(gateway.indexFolder("/somewhere"), (error) => {
    assert.equal(error.code, "index_failed");
    assert.match(error.message, /could not be read/);
    return true;
  });
});

test("with no job started for it, a timed-out index stays a timeout", async () => {
  stubFetch((init) => {
    if (init?.method === "POST") throw new DOMException("signal timed out", "TimeoutError");
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  gateway.indexPollMilliseconds = 1;
  await assert.rejects(gateway.indexFolder("/somewhere"), (error) => {
    assert.equal(error.details?.code ?? error.code, "timeout");
    return true;
  });
});

/*
 * A folder added while the daemon restarted was reported as "timed out" while the store held nothing
 * of it: the daemon answered, listed no job, and the client kept the timeout's words.
 */
test("a job the daemon no longer lists is reported as lost, not as a timeout", async () => {
  const startedAt = new Date(Date.now() + 1_000).toISOString();
  let asked = 0;
  stubFetch((init) => {
    if (init?.method === "POST") throw new DOMException("signal timed out", "TimeoutError");
    asked += 1;
    // Listed once, reading; then the daemon that answers is a fresh one with no jobs at all.
    return new Response(JSON.stringify({ schema_version: "1.0.0", jobs: asked < 2
      ? [{ jobId: "job-1", path: "/somewhere", state: "reading", startedAt, endedAt: null, report: null, error: null }]
      : [] }), { status: 200 });
  });
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  gateway.indexPollMilliseconds = 1;
  await assert.rejects(gateway.indexFolder("/somewhere"), (error) => {
    assert.equal(error.code, "index_lost");
    assert.match(error.message, /add the folder again/);
    return true;
  });
});

test("facts are asked for by id on the graph route, as one list the daemon can split", async () => {
  const calls = stubFetch(() => new Response(JSON.stringify({ nodes: [], edges: [] }), { status: 200 }));
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  await gateway.knowledgeGraphNodes(["file:713fc45b#r14.0", "remembered:2a9f4dba"]);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/v1/knowledge/graph");
  assert.equal(url.searchParams.get("ids"), "file:713fc45b#r14.0,remembered:2a9f4dba");
  assert.equal(url.searchParams.has("cursor"), false);
});

test("a run's turn is read off its own route, and a daemon without it fails as a missing route", async () => {
  const calls = stubFetch(() => new Response(JSON.stringify({ run_id: "run-1", objective: "Why?", reply: "Because.", at: "2026-09-25T14:02:00Z", model: "m" }), { status: 200 }));
  const gateway = new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
  const turn = await gateway.runTurn("run-1");
  assert.equal(new URL(calls[0].url).pathname, "/v1/runs/run-1/turn");
  assert.deepEqual(turn, { runId: "run-1", objective: "Why?", reply: "Because.", at: "2026-09-25T14:02:00Z", model: "m" });

  stubFetch(() => new Response(JSON.stringify({ code: "not_found", message: "no route for GET /v1/runs/run-1/turn" }), { status: 404 }));
  await assert.rejects(gateway.runTurn("run-1"), (error) => error.status === 404 && /no route/.test(error.message));
});
