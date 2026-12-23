import assert from "node:assert/strict";
import test from "node:test";

import { answeredOnce, clockTime, commandHeadline, initialsOf, onlyOnce, renderInline, renderMessengerView, showsAt, withoutShownFigures, worthShowing } from "../dist/src/messenger-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");
const posts = (root) => collect(root, (n) => n.dataset?.postId !== undefined);

let n = 0;
const post = (over = {}) => ({
  postId: `p${n++}`,
  author: "researcher",
  addressedTo: null,
  summary: "something happened",
  kind: "system",
  eventType: "assistant_text",
  status: null,
  occurredAt: "2030-01-01T08:00:00.000Z",
  ...over,
});
const thread = (list) => [{ problemId: "prob-1", posts: list, replies: [] }];

// ------------------------------------------------------------------------------------- identities

test("initials come from the name, so two participants are never the same blank circle", () => {
  assert.equal(initialsOf("researcher"), "R");
  assert.equal(initialsOf("code writer"), "CW");
  assert.equal(initialsOf("@user:local"), "UL");
  assert.equal(initialsOf(""), "?");
});

// A full ISO stamp on every line shoulders the message sideways; the exact value stays on the element.
test("a timestamp reads as clock time, and an unparseable one is shown as given", () => {
  assert.match(clockTime("2030-01-01T08:00:00.000Z"), /\d{1,2}:\d{2}/);
  assert.equal(clockTime("not a date"), "not a date");
});

// ---------------------------------------------------------------------------------------- reading

test("consecutive messages from one author drop the repeated header but keep it readable", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([post(), post(), post({ author: "someone else" })]), []);
  const rows = posts(root);
  assert.equal(rows[0].dataset.grouped, "false", "the first of a run keeps its header");
  assert.equal(rows[1].dataset.grouped, "true");
  assert.equal(rows[2].dataset.grouped, "false", "a new author starts a new run");

  // Hidden from sight, never from the tree: a screen reader moving message by message has no line
  // above to carry an author down from.
  const hidden = collect(rows[1], (x) => x.className === "space-post-header visually-hidden");
  assert.equal(hidden.length, 1);
  assert.match(text(rows[1]), /researcher/);
});

// "→ someone" is the part that changed, so it must not be swallowed by grouping.
test("an addressed message always keeps its header, even mid-run", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([post(), post({ addressedTo: "@auditor" })]), [], {
    showAgentTraffic: true,
  });
  const rows = posts(root);
  assert.equal(rows[1].dataset.grouped, "false");
  assert.match(text(rows[1]), /researcher → @auditor/);
});

test("the reader's own messages are marked, and nobody else's are", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([post({ author: "user:local" }), post()]), [], { me: "user:local" });
  const rows = posts(root);
  assert.equal(rows[0].dataset.mine, "true");
  assert.equal(rows[1].dataset.mine, undefined);
});

// A reader who cannot see that messages were dropped reads the remainder as the whole conversation.
test("the newest messages are kept and the drop is stated", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const many = Array.from({ length: 10 }, (_, i) => post({ summary: `message ${i}` }));
  renderMessengerView(root, thread(many), [], { maxPosts: 3 });
  assert.equal(posts(root).length, 3 + 0);
  assert.match(text(root), /message 9/, "the newest is kept");
  assert.doesNotMatch(text(root), /message 0\b/, "the oldest is cut");
  assert.equal(collect(root, (x) => x.dataset?.omitted === "7").length, 1);
});

test("a nonsensical budget is refused rather than rendering something arbitrary", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  for (const bad of [0, -1, 2.5]) {
    assert.throws(() => renderMessengerView(root, thread([post()]), [], { maxPosts: bad }), /positive safe integer/);
  }
});

// A blank panel cannot be told from one that failed to load, and a reader assumes the second.
test("an empty conversation says it is empty", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, [], []);
  assert.match(text(root), /Nothing has been said yet/);
});

// The ordering decision the surface turns on: a decision buried three screens up is one nobody makes.
test("a decision waiting is lifted out of time order", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(
    root,
    thread([
      post({ postId: "approval-1", kind: "approval", eventType: "approval_requested", status: "undecided" }),
      post({ summary: "newer" }),
    ]),
    [],
    // The daemon still holds this one. A transcript alone cannot know that.
    { pendingApprovals: ["approval-1"] },
  );
  const waiting = collect(root, (x) => x.attributes?.get?.("aria-label") === "Waiting for you");
  assert.equal(waiting.length, 1);
  assert.match(text(waiting[0]), /1 decision waiting/);
  // The controls live on Activity. A panel headed "1 decision waiting" with nothing clickable in it
  // tells somebody they are blocking something and gives them no way to stop.
  assert.match(text(waiting[0]), /Answer these under Activity/);
});

test("an approval that has been answered stops claiming to be waiting", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(
    root,
    thread([post({ postId: "approval-1", kind: "approval", eventType: "approval_requested", status: "undecided" })]),
    [],
    // Answered, so the daemon no longer lists it. An archived post keeps the status it was stored with,
    // so without checking the live list the chat announced "1 decision waiting" for ever — beside an
    // Activity tab correctly reporting none.
    { pendingApprovals: [] },
  );

  assert.equal(collect(root, (x) => x.attributes?.get?.("aria-label") === "Waiting for you").length, 0);
});

test("the roster keeps its detail reachable without printing it on the rail", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, [], [
    { agentId: "a1", displayName: "auditor", description: "check work", capabilities: [], maxConcurrency: 2 },
  ]);
  const row = collect(root, (x) => x.dataset?.agentId === "a1")[0];
  assert.match(row.attributes.get("title"), /check work/);
  assert.match(row.attributes.get("title"), /up to 2 at once/);
  assert.match(text(row), /auditor/);
});

// The projection falls back to the raw event type when a payload has no summary, so a `usage` event
// arrived as a post whose entire text was the word "usage" and the transcript read as an event log.
test("machinery is not rendered as conversation", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(
    root,
    thread([
      post({ eventType: "usage", summary: "usage" }),
      post({ eventType: "step", summary: "step" }),
      post({ eventType: "done", summary: "done" }),
      post({ eventType: "run.finished", summary: "run.finished" }),
      post({ eventType: "problem.submitted", summary: "What is 17 plus 25?" }),
      post({ eventType: "assistant_text", summary: "42" }),
    ]),
    [],
  );
  const shown = posts(root);
  assert.equal(shown.length, 2, "only what was said");
  assert.match(text(root), /What is 17 plus 25\?/);
  assert.match(text(root), /42/);
  for (const noise of ["usage", "step", "run.finished"]) {
    assert.ok(!text(root).includes(noise), `${noise} must not appear`);
  }
});

// A new event type upstream should be absent until somebody decides it belongs, not present as its
// own name — which is why this is an allow-list rather than a deny-list.
test("an unknown event type is absent rather than shown as itself", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([post({ eventType: "some.new.event", summary: "some.new.event" })]), []);
  assert.equal(posts(root).length, 0);
  assert.match(text(root), /Nothing has been said yet/);
});

// The projection saying "I found nothing to report" is not a message either.
test("an allowed type whose summary is only its own name is still dropped", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([post({ eventType: "assistant_text", summary: "assistant_text" })]), []);
  assert.equal(posts(root).length, 0);
});

// Every message read as though the system had said it, including the ones just typed.
test("a submitted problem is attributed to the reader, and marked as theirs", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(
    root,
    thread([post({ author: "you", eventType: "problem.submitted", summary: "do the thing" })]),
    [],
    { me: "you" },
  );
  const row = posts(root)[0];
  assert.equal(row.dataset.mine, "true");
  assert.match(text(row), /you/);
});

// ------------------------------------------------------------- agent traffic inside a group chat

test("Simple view presents one participant and withholds internal traffic even with an Expert preference", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const answer = post({ author: "scientist-model", summary: "The evidence supports a follow-up experiment." });
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", summary: "Review the evidence" }),
    post({ author: "scientist-model", addressedTo: "@reviewer", summary: "internal coordination" }),
    answer,
  ]), [{ agentId: "reviewer", displayName: "Private reviewer", description: "Internal worker", capabilities: [], maxConcurrency: 2 }], {
    experience: "simple", me: "you", showAgentTraffic: true,
    waitingOn: [{ id: "decision-1", action: "Start the experiment", reason: "Requires access to the instrument", expires: null }],
  });
  assert.equal(posts(root).length, 2);
  assert.match(text(root), /Imbra/);
  assert.match(text(root), /You/);
  assert.match(text(root), /Start the experiment/);
  assert.doesNotMatch(text(root), /scientist-model|Private reviewer|internal coordination|messages hidden/);
  assert.equal(answer.author, "scientist-model", "the stored authorship remains intact");
});

test("agent-to-agent traffic is hidden by default, and said to be hidden", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");

  renderMessengerView(
    root,
    thread([
      post({ author: "you", eventType: "problem.submitted", summary: "do the thing" }),
      post({ author: "assistant", eventType: "assistant_text", summary: "done" }),
      post({ author: "assistant", eventType: "delegation_start", summary: "handing over" }),
      post({ author: "researcher", addressedTo: "@auditor", summary: "your turn" }),
    ]),
    [],
  );

  assert.equal(posts(root).length, 2, "delegation and agent-addressed messages stay out");

  const [note] = collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined);
  assert.ok(note, "the reader must be told that messages were withheld");
  assert.equal(note.dataset.agentTrafficHidden, "2");
});

/*
 * A failed or skipped piece is the runtime telling the reader that part of the work did not happen. A
 * skipped one was never shown and a failed one was hidden with the handovers; each is now one line in
 * the conversation, at every level, while a finished delegate's answer stays with the agents' traffic.
 */
test("a failed or skipped piece is one line in the conversation at every level", () => {
  for (const detail of ["minimal", "standard", "full"]) {
    const { FakeElement } = installFakeDOM();
    const root = new FakeElement("div");
    renderMessengerView(root, thread([
      post({ author: "you", eventType: "problem.submitted", summary: "fit it, then use it" }),
      post({ author: "platform", eventType: "delegation_end", status: "failed", summary: '"t1" (modeling) failed: Model returned an empty response.' }),
      post({ author: "platform", eventType: "delegation_skipped", status: "skipped", summary: '"t2" (runner) was not run: it needed "t1", which did not succeed.' }),
      post({ author: "platform", eventType: "delegation_end", summary: "There are 82 files." }),
    ]), [], { detail });
    const shown = text(root);
    assert.match(shown, /"t1" \(modeling\) failed: Model returned an empty response\./, detail);
    assert.match(shown, /"t2" \(runner\) was not run: it needed "t1", which did not succeed\./, detail);
    assert.doesNotMatch(shown, /There are 82 files/, `${detail}: a finished delegate's answer is agents' traffic`);
    const [note] = collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined);
    assert.equal(note?.dataset.agentTrafficHidden, detail === "full" ? "1" : undefined, `${detail}: the failure is not counted as hidden traffic`);
  }
});

test("agent-to-agent traffic can be shown", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");

  renderMessengerView(
    root,
    thread([
      post({ author: "you", eventType: "problem.submitted", summary: "do the thing" }),
      post({ author: "assistant", eventType: "delegation_start", summary: "handing over" }),
    ]),
    [],
    { showAgentTraffic: true },
  );

  assert.equal(posts(root).length, 2);
  assert.equal(collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined).length, 0);
});

test("a reply's markdown becomes formatting, and never becomes markup", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");

  renderMessengerView(
    root,
    thread([
      post({
        author: "assistant",
        summary: "It is **Lincoln**, not <img src=x onerror=alert(1)>.",
      }),
    ]),
    [],
  );

  const [strong] = collect(root, (n) => n.tagName === "strong");
  assert.ok(strong, "bold markers should produce an element");
  assert.equal(strong.textContent, "Lincoln");

  // The model's text came from a web page, a file, or a tool result. It must never become elements —
  // this window is a desktop shell with host bindings behind it.
  assert.equal(collect(root, (n) => n.tagName === "img").length, 0);
  assert.match(text(root), /<img src=x onerror=alert\(1\)>/);
  assert.doesNotMatch(text(root), /\*\*/);
});

test("an image produced by a message is shown in it, not just named elsewhere", async () => {
  const oldFetch=globalThis.fetch, oldReader=globalThis.FileReader;
  globalThis.fetch=async()=>new Response(new Uint8Array([1,2,3]),{headers:{"content-type":"image/png"}});
  globalThis.FileReader=class { readAsDataURL(){this.result="data:image/png;base64,AQID";queueMicrotask(()=>this.onload());} };
  try {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");

  renderMessengerView(
    root,
    thread([
      post({
        author: "assistant",
        summary: "Here is the chart.",
        artifacts: [{ id: "abc123", mediaType: "image/png", label: "Revenue by quarter" }],
      }),
    ]),
    [],
    { artifactUrl: (id) => `http://127.0.0.1:8732/v1/artifacts/${id}` },
  );

  const [image] = collect(root, (n) => n.tagName === "img");
  assert.ok(image, "an image artifact should be displayed");
  for(let i=0;i<30 && !image.src;i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src, "data:image/png;base64,AQID", "desktop previews use the permitted data image source");
  assert.ok(collect(root,n=>n.tagName==="button" && n.getAttribute?.("aria-label") === "Preview Revenue by quarter").length);
  // Never the hash: "73475cb4…" describes nothing to a screen reader either.
  assert.equal(image.alt, "Revenue by quarter");
  } finally {globalThis.fetch=oldFetch;globalThis.FileReader=oldReader;}
});

test("a deployment that cannot serve bytes names the file rather than drawing a broken image", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");

  renderMessengerView(
    root,
    thread([
      post({ author: "assistant", summary: "Done.", artifacts: [{ id: "x", mediaType: "image/png", label: "chart" }] }),
    ]),
    [],
    // No artifactUrl: the view has no opinion about where the gateway is.
    {},
  );

  assert.equal(collect(root, (n) => n.tagName === "img").length, 0);
});

test("a document has separate preview and download controls without an eager render", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");

  renderMessengerView(
    root,
    thread([
      post({
        author: "assistant",
        summary: "The report.",
        artifacts: [{ id: "pdf1", mediaType: "application/pdf", label: "Q3 report" }],
      }),
    ]),
    [],
    { artifactUrl: (id) => `/v1/artifacts/${id}` },
  );

  // The file stays compact until the reader opens its inline preview.
  assert.equal(collect(root, (n) => n.tagName === "img").length, 0);
  const [link] = collect(root, (n) => n.tagName === "a");
  assert.equal(link.getAttribute("aria-label"), "Download Q3 report");
  assert.equal(link.download, "Q3 report");
  assert.equal(link.href, "/v1/artifacts/pdf1");
  assert.ok(collect(root, n => n.tagName === "button" && n.textContent === "Q3 report").length);
  assert.ok(collect(root, n => n.tagName === "summary" && n.textContent === "Preview inline").length);
});

test("the context disclosure is labelled with what it opens", () => {
  // This read "Analyse raw data" — the run's routing objective, hardcoded — so somebody clicking it for
  // something about analysing data got a token ledger, and the one disclosure that explains the system
  // to a person was the one thing in the app labelled wrongly.
  const root = document.createElement("div");
  renderMessengerView(
    root,
    thread([
      post({
        summary: "4.",
        manifest: "Context: 0 \u2192 4 tokens (+4)\n\nEntered the context:\n  + instruction  your message",
      }),
    ]),
    [],
  );

  const summary = collect(root, (n) => n.tagName?.toLowerCase() === "summary")[0];
  assert.equal(summary.textContent, "What the model was given (4 tokens, 4 more)");
});

test("a one-token context is not described as tokens", () => {
  const root = document.createElement("div");
  renderMessengerView(root, thread([post({ manifest: "Context: 2 \u2192 1 tokens (-1)" })]), []);
  const summary = collect(root, (n) => n.tagName?.toLowerCase() === "summary")[0];
  assert.equal(summary.textContent, "What the model was given (1 token, 1 fewer)");
});

// Seen on screen in the running app: a context that shrank from 192 to 27 was labelled "What the
// model was given (-165 tokens)". Nothing is given minus a hundred and sixty-five tokens. The label
// was printing the change as though it were the amount, and the amount was the part a reader wanted.
test("a context that shrank says what is in it, not a negative quantity", () => {
  const root = document.createElement("div");
  renderMessengerView(root, thread([post({ manifest: "Context: 192 \u2192 27 tokens (-165)" })]), []);
  const summary = collect(root, (n) => n.tagName?.toLowerCase() === "summary")[0];
  assert.equal(summary.textContent, "What the model was given (27 tokens, 165 fewer)");
  assert.doesNotMatch(summary.textContent, /-\d/, "no negative quantity anywhere in the label");
});

test("a context that did not change says so, rather than reporting zero of something", () => {
  const root = document.createElement("div");
  renderMessengerView(root, thread([post({ manifest: "Context: 40 \u2192 40 tokens (+0)" })]), []);
  const summary = collect(root, (n) => n.tagName?.toLowerCase() === "summary")[0];
  assert.equal(summary.textContent, "What the model was given (40 tokens, unchanged)");
});

test("a manifest with no measured line still gets a label", () => {
  const root = document.createElement("div");
  renderMessengerView(root, thread([post({ manifest: "Nothing measurable here" })]), []);
  const summary = collect(root, (n) => n.tagName?.toLowerCase() === "summary")[0];
  assert.equal(summary.textContent, "What the model was given");
});

test("inline text preserves identifiers with underscores", () => {
  installFakeDOM();
  const host = document.createElement("p");
  renderInline(host, "Set SAMPLE_GRID_PATH, which is unset. Export SAMPLE_GRID_PATH.");
  assert.match(host.textContent, /SAMPLE_GRID_PATH, which is unset/);
  assert.match(host.textContent, /Export SAMPLE_GRID_PATH\./);
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "em").length, 0);
});

test("underscore emphasis between words still works", () => {
  installFakeDOM();
  const host = document.createElement("p");
  renderInline(host, "say _this_ softly");
  const ems = collect(host, (n) => n.tagName?.toLowerCase() === "em");
  assert.equal(ems.length, 1);
  assert.equal(ems[0].textContent, "this");
});

test("bold may hold an italic word, and a glob is still not emphasis", () => {
  installFakeDOM();
  const host = document.createElement("p");
  renderInline(host, "There is **no record of *why* the sample changed** here, and **/*.ts is a glob");
  const strong = collect(host, (n) => n.tagName?.toLowerCase() === "strong");
  assert.equal(strong.length, 1);
  assert.equal(collect(strong[0], (n) => n.tagName?.toLowerCase() === "em")[0]?.textContent, "why");
  assert.equal(text(host).includes("**no"), false, "no stars are left around the bold");
  assert.match(text(host), /\*\*\/\*\.ts is a glob/, "the glob keeps its punctuation");
});

test("asterisk emphasis keeps working inside a word, as the spec has it", () => {
  // The asymmetry is deliberate: `*` is not what identifiers are made of.
  installFakeDOM();
  const host = document.createElement("p");
  renderInline(host, "un*frozen*able");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "em").length, 1);
});

/*
 * A fenced code block is the single most common thing a model emits when writing code.
 *
 * Seen in the chat window: ```json\n{"name": "ls", "arguments": {}}\n``` came out as
 * ``<code>json\n{...}\n</code>`` — four stray backticks around a code span holding its own language
 * tag — because the inline rule matched the third backtick to the fourth. Every model answering a
 * coding question in this harness hits it.
 */
test("a fenced block is a block, not a code span with backticks around it", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderInline(host, '```json\n{"name": "ls", "arguments": {}}\n```');
  const pre = collect(host, (n) => n.tagName?.toLowerCase() === "pre");
  assert.equal(pre.length, 1, "one block");
  assert.equal(text(host).includes("`"), false, "no backticks survive");
  assert.equal(text(host).trim(), '{"name": "ls", "arguments": {}}');
  // The language names the block; it is not a line of it, and it was being shown as one.
  const code = collect(host, (n) => n.tagName?.toLowerCase() === "code")[0];
  assert.equal(code.dataset.language, "json");
});

test("prose around a fence keeps its ordinary formatting", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderInline(host, "Try **this**:\n```sh\nls -la\n```\nand then _stop_.");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "strong")[0].textContent, "this");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "em")[0].textContent, "stop");
  const fenced = collect(host, (n) => n.tagName?.toLowerCase() === "pre")[0];
  assert.equal(collect(fenced, (n) => n.tagName?.toLowerCase() === "code")[0].textContent, "ls -la");
});

test("markdown inside a fence stays literal", () => {
  // A code block is code. Emphasising part of it would change what the reader is told to type.
  installFakeDOM();
  const host = document.createElement("div");
  renderInline(host, "```\nexport A_B_C=1 and **not** bold\n```");
  assert.equal(collect(host, (n) => ["strong", "em"].includes(n.tagName?.toLowerCase())).length, 0);
  assert.equal(text(host).trim(), "export A_B_C=1 and **not** bold");
});

test("a fence still being streamed does not swallow the rest of the reply", () => {
  // A model that opens a fence and stops mid-stream is the ordinary case while an answer is arriving.
  installFakeDOM();
  const host = document.createElement("div");
  renderInline(host, "Here you go:\n```py\nprint(1)");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "pre").length, 0);
  assert.match(text(host), /Here you go/);
});

test("a fence with no language is still a block", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderInline(host, "```\nplain\n```");
  const code = collect(host, (n) => n.tagName?.toLowerCase() === "code")[0];
  assert.equal(code.textContent, "plain");
  assert.equal(code.dataset.language, undefined);
});

/*
 * A command is not prose, and must never be read as markdown.
 *
 * A delegate proposed `find … \( -name '*.ts' -o -name '*.tsx' \)`, and the emphasis rule paired the
 * two asterisks: the screen showed `-name '.ts' -o -name '.tsx'`, which matches only files literally
 * called `.ts`. Both asterisks were deleted, and `'*test*'` went the same way.
 *
 * On an approval line that is not a formatting complaint. Somebody deciding whether to allow a command
 * was shown a different command from the one that would run -- the decision is made on the displayed
 * text, and the displayed text was wrong in a way nothing on screen indicated.
 */
const COMMAND = `find synthetic/source -type f \\( -name '*.ts' -o -name '*.tsx' \\) -name '*test*' | wc -l`;

test("an approval shows the exact characters of the command it is approving", () => {
  installFakeDOM();
  const root = document.createElement("div");
  renderMessengerView(root, thread([post({ kind: "approval", eventType: "approval.requested", summary: `Denied: ${COMMAND}` })]), []);
  const shown = text(root);
  assert.ok(shown.includes("-name '*.ts'"), `the asterisk must survive: ${shown}`);
  assert.ok(shown.includes("-name '*test*'"), "and so must a pair inside one word");
  assert.equal(collect(root, (n) => n.tagName?.toLowerCase() === "em").length, 0, "no emphasis in a command");
});

test("an approval request appears at all, whichever way the daemon spells it", () => {
  /*
   * The daemon emits `approval.requested`, `approval.decided` and `approval_decided`. The allow-list
   * held `approval_requested`, which it has never emitted once -- so a request to approve a command
   * was filtered out of the transcript and only the decision afterwards appeared. A person saw
   * "Denied: find ..." with no record of having been asked.
   */
  installFakeDOM();
  for (const eventType of ["approval.requested", "approval.decided", "approval_decided"]) {
    const root = document.createElement("div");
    renderMessengerView(root, thread([post({ kind: "approval", eventType, summary: COMMAND })]), []);
    assert.ok(text(root).includes("'*.ts'"), `${eventType} should reach the transcript: ${text(root)}`);
  }
});

test("prose is still prose, and still gets its formatting", () => {
  // The fix is about which text is a command, not about turning markdown off.
  installFakeDOM();
  const root = document.createElement("div");
  renderMessengerView(root, thread([post({ summary: "That is **important**." })]), []);
  assert.equal(collect(root, (n) => n.tagName?.toLowerCase() === "strong")[0]?.textContent, "important");
});

// A declined preference and a routine model choice have different visibility rules.
test("a routing mode that found nothing to prefer is said at full detail only", () => {
  const declined = { eventType: "routing.declined", summary: 'Asked for "cheap": none of 7 candidates qualified', problemId: "p", author: "platform" };
  assert.equal(showsAt(declined, "full"), true);
  assert.equal(showsAt(declined, "standard"), false);
  assert.equal(showsAt(declined, "minimal"), false);
  assert.equal(showsAt({ ...declined, eventType: "model_selected", summary: "onsite sample-model:small — runs here at no cost" }, "standard"), true);
  // The verdict row shows what was pressed; the verdict's own line would say it again.
  const verdict = { ...declined, eventType: "feedback.verdict", summary: "You said this answered." };
  assert.equal(showsAt(verdict, "standard"), false);
  assert.equal(showsAt(verdict, "full"), true);
  // A reader's answer holding numbers nothing it read holds changes what the answer can be trusted for.
  const unfounded = { ...verdict, author: "platform", eventType: "delegation_grounded", status: "unfounded", summary: '"read" (reader) said 0.24, which appear in nothing it read.' };
  assert.equal(showsAt(unfounded, "minimal"), true);
  assert.equal(worthShowing(unfounded), true);
  assert.equal(showsAt({ ...unfounded, status: null }, "standard"), false, "a check that passed is the runtime's own note");
});

test("what an answer could not draw on is said in the conversation", () => {
  const note = (eventType, summary) => ({ eventType, summary, problemId: "p", author: "platform" });
  const failed = note("recall_failed", "Your knowledge could not be read for this answer, so it was answered without it: the history could not be read");
  assert.equal(worthShowing(failed), true);
  assert.equal(showsAt(failed, "minimal"), true, "it changes what the answer could be");
  for (const eventType of ["recall_left_out", "session.toolless"]) {
    const line = note(eventType, "One item file of the store did not read and was left out: items/x.json");
    assert.equal(worthShowing(line), true, eventType);
    assert.equal(showsAt(line, "standard"), true, eventType);
    assert.equal(showsAt(line, "minimal"), false, eventType);
  }
});

test("a run's ending reaches the conversation, and a satisfied one still does not", () => {
  const post = (eventType, summary) => ({ eventType, summary, problemId: "p", author: "platform" });
  assert.equal(worthShowing(post("run.finished", "Model returned an empty response.")), true);
  assert.equal(worthShowing(post("run.stopped", "Stopped before it finished.")), true);
  assert.equal(worthShowing(post("run.failed", "gone wrong")), true);
  // A satisfied run arrives with its summary set to the event type, which is the projection's own way
  // of saying it found nothing to report -- and an answer is its own report.
  assert.equal(worthShowing(post("run.finished", "run.finished")), false);
  // The routing preference somebody typed, when it could not be honoured.
  assert.equal(worthShowing(post("routing.declined", 'Asked for "fast": none of 1 candidate qualified')), true);
  // A reply that is only an opening bracket is a model stopped mid-token, not an answer of its own;
  // one such "\\[" sat under a stopped run. A short real answer still shows.
  assert.equal(worthShowing(post("assistant_text", "\\[")), false);
  assert.equal(worthShowing(post("assistant_text", "*")), false);
  assert.equal(worthShowing(post("assistant_text", "42")), true);
  assert.equal(worthShowing(post("assistant_text", "No.")), true);
});

test("identical error and completion messages appear once per run", () => {
  const say = (eventType, summary, problemId = "run-1") => ({
    eventType, summary, problemId, author: "platform", postId: `${eventType}-${problemId}`,
  });
  const reason = "The sample table lacks a depth column.";
  const kept = onlyOnce([
    say("problem.submitted", "count the files"),
    say("error", reason),
    say("run.finished", reason),
  ]);
  assert.equal(kept.length, 2);
  assert.deepEqual(kept.map((p) => p.eventType), ["problem.submitted", "error"]);
});

test("two different stop notices for the same run produce one post", () => {
  const say = (eventType, summary) => ({ eventType, summary, problemId: "run-1", author: "platform" });
  const kept = onlyOnce([
    say("run.stopped", "Stopped. The first two sample rows are saved."),
    say("run.finished", "The sample import ended early."),
  ]);
  assert.equal(kept.length, 1);
  assert.match(kept[0].summary, /first two sample rows are saved/);
});

test("an error before an ending is still its own message", () => {
  // A run can report a problem and then end for a different reason; only the repeat is dropped.
  const say = (eventType, summary) => ({ eventType, summary, problemId: "run-1", author: "platform" });
  const kept = onlyOnce([
    say("error", "The sample table has no units."),
    say("run.finished", "The run stopped without finishing, and did not say why."),
  ]);
  assert.equal(kept.length, 2, "two different facts about one run");
});

test("two runs failing the same way are two facts, not one", () => {
  const say = (eventType, summary, problemId) => ({ eventType, summary, problemId, author: "platform" });
  const reason = "Sample column missing";
  assert.equal(onlyOnce([say("error", reason, "run-1"), say("error", reason, "run-2")]).length, 2);
  // And a different sentence about the same run is a different sentence.
  assert.equal(onlyOnce([say("error", "a", "run-1"), say("run.finished", "b", "run-1")]).length, 2);
});

test("ordinary messages are never deduplicated, however alike", () => {
  const same = { eventType: "assistant_text", summary: "ok", problemId: "run-1", author: "assistant" };
  assert.equal(onlyOnce([same, { ...same }, { ...same }]).length, 3);
});

/*
 * A glob is not decoration.
 *
 * Typed into this app's own composer and read back off the screen: a pattern of the form
 * star-star-slash-star-dot-ts came back with half its punctuation gone. The `**` alternative cannot
 * match it -- there is no closing `**` -- so the single-star rule opened emphasis on the second star
 * and closed it on the third, silently altering a pattern somebody had written in order to run it.
 *
 * The same failure as the underscore rule turning SAMPLE_GRID_PATH into SAMPLEGRIDPATH, and the same
 * reason: this app writes identifiers, globs and shell commands into chat constantly.
 */
test("a glob keeps its stars", () => {
  installFakeDOM();
  const host = document.createElement("div");
  const glob = "count files matching " + "**" + "/*.ts under src";
  renderInline(host, glob);
  assert.equal(text(host).replace(/\s+/g, " ").trim(), glob, "the pattern must survive verbatim");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "em").length, 0);
});

test("arithmetic is not emphasis either", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderInline(host, "the budget is 2 * 3 * 4 tokens");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "em").length, 0);
  assert.match(text(host), /2 \* 3 \* 4/);
});

test("emphasis that was always meant still works", () => {
  installFakeDOM();
  const bold = document.createElement("div");
  renderInline(bold, "this is **important** and this is *stressed*");
  assert.equal(collect(bold, (n) => n.tagName?.toLowerCase() === "strong")[0]?.textContent, "important");
  assert.equal(collect(bold, (n) => n.tagName?.toLowerCase() === "em")[0]?.textContent, "stressed");

  // The rule that came first, still holding: a variable name is not two words in italics.
  const ident = document.createElement("div");
  renderInline(ident, "Export SAMPLE_GRID_PATH, then open the grid.");
  assert.match(text(ident), /SAMPLE_GRID_PATH/);

  // And a star span inside backticks stays literal, which is the ordering this file relies on.
  const code = document.createElement("div");
  renderInline(code, "run `ls *.ts` here");
  assert.equal(collect(code, (n) => n.tagName?.toLowerCase() === "code")[0]?.textContent, "ls *.ts");
});

/*
 * How far work may be handed on, said beside the agents that hand it.
 *
 * R8 asks that no behaviour depend on a value a person cannot see or change. This one decided whether
 * a delegate may delegate and appeared nowhere: a run at the limit got "Delegation depth limit
 * reached" addressed to the *model*, and the only trace a reader ever saw was a delegate explaining
 * in its own words that it could not pass the piece on.
 */
const roster = [{ agentId: "lead", displayName: "lead", description: "Decompose.", capabilities: [], maxConcurrency: 1 }];

test("the roster says how far work may be handed on, and who set that", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderMessengerView(host, [], roster, {
    delegationDepth: { maxDepth: 2, summary: "Work may be handed on 2 times.", setBy: "the default" },
  });
  const note = collect(host, (n) => n.dataset?.delegationDepth !== undefined)[0];
  assert.ok(note, "the limit must be on screen somewhere");
  assert.equal(note.textContent, "Work may be handed on 2 times.");
  assert.match(note.getAttribute("title"), /Set by the default/);
});

test("a daemon that says nothing about depth is not a daemon that forbids delegation", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderMessengerView(host, [], roster, {});
  assert.equal(collect(host, (n) => n.dataset?.delegationDepth !== undefined).length, 0);
  // The roster itself is still there; only the claim nobody made is absent.
  assert.match(text(host), /lead/);
});

/*
 * The same decision, asked in two places, said two different things.
 *
 * The Activity card showed what allowing it would permit, when it lapses, that there is no recorded
 * way to undo it, and four ways to answer. The card in the conversation showed the action and two
 * buttons. The conversation is the default view -- somebody watching "Sending…" is looking there, not
 * at a tab they have no reason to open -- so the reduced version is the one most people decide from,
 * and the sentence it dropped was the safety one.
 */
test("the decision in the conversation says what the one in Activity says", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderMessengerView(host, [], [], {
    waitingOn: [{
      id: "approval-1",
      action: "Write notes/approval-test.txt",
      reason: "8 bytes",
      expires: new Date(Date.now() + 2 * 60_000).toISOString(),
      effects: "change your files",
      rollback: "If you allow this, there is no recorded way to undo it.",
      standing: "write",
    }],
  });
  const said = text(host);
  assert.match(said, /Would be allowed to: change your files/, "what it would permit");
  assert.match(said, /lapses in 2 minutes/, "and for how long");
  // A question that waits most of a day says nothing about lapsing; minutes by the hundred decide nothing.
  const later = document.createElement("div");
  renderMessengerView(later, [], [], { waitingOn: [{ id: "approval-2", action: "Run Python", reason: "porosity", expires: new Date(Date.now() + 12 * 60 * 60_000).toISOString(), effects: "run an external action" }] });
  assert.doesNotMatch(text(later), /lapses/);
  assert.match(text(later), /Would be allowed to: run an external action/);
  assert.match(said, /no recorded way to undo it/, "and whether it can be taken back");

  const buttons = collect(host, (n) => n.tagName?.toLowerCase() === "button");
  assert.deepEqual(
    buttons.map((b) => b.textContent),
    ["Deny", "Narrow", "Approve once", "Allow writes for the rest of this run"],
    "the same answers Activity offers, including the standing grant",
  );
  assert.equal(collect(host, (n) => n.dataset?.stand === "write").length, 1);
});

test("a decision whose window has closed offers only what the daemon will still do", () => {
  // A lapsed decision can only be dismissed.
  installFakeDOM();
  const host = document.createElement("div");
  renderMessengerView(host, [], [], {
    waitingOn: [{
      id: "approval-old", action: "Write notes/late.txt", reason: "", effects: "change your files",
      expires: "2000-01-01T00:00:00.000Z", standing: "write",
    }],
  });
  const buttons = collect(host, (n) => n.tagName?.toLowerCase() === "button");
  assert.deepEqual(buttons.map((b) => [b.textContent, b.dataset.decide ?? b.dataset.stand]), [["Dismiss", "denied"]],
    "a lapsed approval still offered to allow something, or a standing grant");
});

test("an approval carrying none of that still renders, rather than showing empty lines", () => {
  // An older daemon publishes the action and nothing else, and a blank "Would be allowed to:" would
  // read as a permission nobody can name.
  installFakeDOM();
  const host = document.createElement("div");
  renderMessengerView(host, [], [], {
    waitingOn: [{ id: "a", action: "Run something", reason: "", expires: null }],
  });
  const said = text(host);
  assert.match(said, /Run something/);
  assert.doesNotMatch(said, /Would be allowed to/);
  assert.doesNotMatch(said, /lapses/);
  assert.deepEqual(
    collect(host, (n) => n.tagName?.toLowerCase() === "button").map((b) => b.textContent),
    ["Deny", "Narrow", "Approve once"],
  );
});

/*
 * R2: "agent-to-agent traffic is hidden by default — once work is delegated the handovers outnumber
 * the lines actually addressed to the human. Hidden is never discarded: the count is always shown and
 * revealing it is one click."
 *
 * The count is the safety property of the whole feature. Without it, hiding is indistinguishable from
 * dropping, and a reader sees an edited conversation presented as the whole of it. It was implemented
 * and guarded by nothing.
 */
test("what is hidden is counted, so hiding is never mistaken for dropping", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const conversation = [
    post({ author: "you", summary: "find me the survey" }),
    post({ author: "lead", addressedTo: "@runner", summary: "read the sheet" }),
    post({ author: "runner", addressedTo: "@lead", summary: "read it" }),
    post({ author: "lead", summary: "here is the answer" }),
  ];
  renderMessengerView(root, thread(conversation), [], { showAgentTraffic: false });

  const note = collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined)[0];
  assert.ok(note, "hiding without saying so presents an edited conversation as the whole of it");
  assert.equal(note.dataset.agentTrafficHidden, "2", "both handovers are counted");
  assert.match(note.textContent, /2 messages between agents hidden/);
  // Revealing it is one click, and the note says which control.
  assert.match(note.textContent, /tick the box below/);
});

test("showing the traffic removes the note rather than leaving a stale count", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const conversation = [post({ author: "you" }), post({ author: "lead", addressedTo: "@runner" })];
  renderMessengerView(root, thread(conversation), [], { showAgentTraffic: true });
  assert.equal(collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined).length, 0);
});

// A conversation nobody delegated has nothing hidden, and must not claim it does.
test("a conversation with no agent traffic says nothing about hidden messages", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([post({ author: "you" }), post({ author: "lead" })]), [], {
    showAgentTraffic: false,
  });
  assert.equal(collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined).length, 0);
});

test("a reply carries the person's verdict buttons, and a recorded verdict shows as pressed and as a note", () => {
  installFakeDOM();
  const judged = [];
  const root = document.createElement("div");
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "draw it struggling", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Here is a phone.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "run.finished", kind: "system", summary: "run.finished", subjectId: "run-1", problemId: "prob-1" }),
  ]), [], { judgeReply: (runId, delivered) => { judged.push([runId, delivered]); } });
  const buttons = collect(root, (n) => n.dataset?.verdict !== undefined);
  assert.equal(buttons.length, 2, "one button for each verdict, under the reply");
  assert.deepEqual(buttons.map((b) => b.getAttribute("aria-pressed")), ["false", "false"]);
  buttons[1].dispatch("click");
  assert.deepEqual(judged, [["run-1", false]], "the verdict names the run and what the person said");
  assert.ok(buttons.every((b) => b.disabled), "pressed once, not twice");

  const withVerdict = document.createElement("div");
  renderMessengerView(withVerdict, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "draw it struggling", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Here is a phone.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "run.finished", kind: "system", summary: "run.finished", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "you", eventType: "feedback.verdict", kind: "system", summary: "You said this did not answer. — I said struggling", subjectId: "run-1", problemId: "prob-1" }),
  ]), [], { judgeReply: () => undefined });
  const pressed = collect(withVerdict, (n) => n.dataset?.verdict !== undefined).map((b) => b.getAttribute("aria-pressed"));
  assert.deepEqual(pressed, ["false", "true"], "what was recorded is what is shown");
  assert.match(text(withVerdict), /I said struggling/, "the note is in the transcript");
  const silent = document.createElement("div");
  renderMessengerView(silent, thread([post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "A", subjectId: "run-1" })]), [], {});
  assert.equal(collect(silent, (n) => n.dataset?.verdict !== undefined).length, 0, "no way to record a verdict, no buttons");
});

test("a recorded verdict shows as pressed at the standard detail level too", () => {
  installFakeDOM();
  const root = document.createElement("div");
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "which station was lowest?", subjectId: "run-2", problemId: "prob-2" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "K-12, at 0.3 L/s.", subjectId: "run-2", problemId: "prob-2" }),
    post({ author: "assistant", eventType: "run.finished", kind: "system", summary: "run.finished", subjectId: "run-2", problemId: "prob-2" }),
    post({ author: "you", eventType: "feedback.verdict", kind: "system", summary: "You said this answered.", subjectId: "run-2", problemId: "prob-2" }),
  ]), [], { judgeReply: () => undefined, detail: "standard" });
  const pressed = collect(root, (n) => n.dataset?.verdict !== undefined).map((b) => b.getAttribute("aria-pressed"));
  assert.deepEqual(pressed, ["true", "false"], "the verdict on record is the one shown");
  assert.doesNotMatch(text(root), /Did this answer you\?/, "and the row does not ask again");
});

test("the chat detail level decides how much of the run's own talk surrounds the messages", () => {
  installFakeDOM();
  const conversation = [
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "hello", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "runtime", eventType: "model_selected", kind: "system", summary: "Using sample-model:small — runs here at no cost", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "runtime", eventType: "evidence.review", kind: "system", summary: "Claim review · unchecked", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "hi", subjectId: "run-1", problemId: "prob-1", manifest: "the ledger" }),
  ];
  const render = (detail) => { const root = document.createElement("div"); renderMessengerView(root, thread(conversation), [], { detail }); return root; };
  const full = text(render("full"));
  assert.match(full, /runs here at no cost/, "full keeps the routing arithmetic");
  assert.match(full, /Claim review/, "and the review");
  const standard = text(render("standard"));
  assert.match(standard, /Answered by sample-model:small/, "standard says who answered");
  assert.doesNotMatch(standard, /runs here at no cost/, "without the arithmetic");
  assert.doesNotMatch(standard, /Claim review/, "and without the runtime's notes");
  const minimal = text(render("minimal"));
  assert.doesNotMatch(minimal, /Answered by|sample-model/, "minimal is the messages");
  assert.match(minimal, /hello/); assert.match(minimal, /hi/);
  assert.equal(collect(render("full"), (n) => n.className === "post-manifest").length, 1, "the context ledger is there in full");
  assert.equal(collect(render("standard"), (n) => n.className === "post-manifest").length, 1, "and folded to a line at standard");
  assert.equal(collect(render("minimal"), (n) => n.className === "post-manifest").length, 0, "minimal is the messages");
});

/*
 * The first reply streamed, the daemon read it and declined it, and the second reply is the plan. The
 * transcript shows the plan as the reply at every level, and says why at standard and full.
 */
test("a corrected reply is shown once, as the plan, with a line saying why", () => {
  installFakeDOM();
  const conversation = [
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "Prove that the sample sequence is bounded.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "I can't prove that bound.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "runtime", eventType: "reply.corrected", kind: "system", summary: "The first reply declined the objective instead of planning it, so the model was asked again for a research plan.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Objective and acceptance criteria for the sample sequence. First define the recurrence.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Untouched reply of another run.", subjectId: "run-2", problemId: "prob-1" }),
  ];
  const render = (detail) => { const root = document.createElement("div"); renderMessengerView(root, thread(conversation), [], { detail }); return root; };
  for (const detail of ["minimal", "standard", "full"]) {
    const shown = text(render(detail));
    assert.doesNotMatch(shown, /I can't prove/, `${detail}: the refusal is gone`);
    assert.match(shown, /Objective and acceptance/, `${detail}: the plan is the reply`);
    assert.match(shown, /Untouched reply of another run/, `${detail}: another run's reply is not touched`);
  }
  assert.doesNotMatch(text(render("minimal")), /Asked again/, "minimal is messages only");
  for (const detail of ["standard", "full"]) {
    const root = render(detail);
    assert.match(text(root), /Asked again: the first reply declined the objective/, `${detail}: the line says why`);
    assert.equal(collect(root, (n) => n.dataset?.corrected === "run-1").length, 1);
  }
});

test("a tool call sent as text receives its own correction notice", () => {
  installFakeDOM();
  const conversation = [
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "Prove that the sample sequence is bounded.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: '{"name": "inspect_table", "arguments": {"column": "temperature"}}', subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "runtime", eventType: "reply.corrected", kind: "system", summary: "The first reply was a tool call written as text, not an answer, so the model was asked again.", correctionKind: "not_an_answer", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Objective and acceptance criteria for the sample sequence. First define the recurrence.", subjectId: "run-1", problemId: "prob-1" }),
  ];
  const root = document.createElement("div");
  renderMessengerView(root, thread(conversation), [], { detail: "standard" });
  const shown = text(root);
  assert.doesNotMatch(shown, /inspect_table/, "the call written as text is gone");
  assert.match(shown, /Asked again: the first reply was a tool call written as text/);
  assert.doesNotMatch(shown, /declined the objective/);
  // A plan that skipped stages is the third kind, and reads as that.
  conversation[2] = post({ ...conversation[2], correctionKind: "incomplete_plan", summary: "The first plan lacked a plain statement of whether an answer exists." });
  const again = document.createElement("div");
  renderMessengerView(again, thread(conversation), [], { detail: "standard" });
  assert.match(text(again), /Asked again: the first plan did not say whether an answer exists/);
  // An echoed passage has a separate correction notice.
  conversation[2] = post({ ...conversation[2], correctionKind: "echoed_note", summary: "The first reply was a note from a stored passage, not an answer, so the model was asked again." });
  const echoed = document.createElement("div");
  renderMessengerView(echoed, thread(conversation), [], { detail: "standard" });
  assert.match(text(echoed), /only a note from what the model was given, not an answer/);
  // Figures nothing in the run held are the fourth, and the line names them.
  conversation[2] = post({ ...conversation[2], correctionKind: "unfound_figures", correctionFigures: ["≈11,500 m/s", "3.3 m/s"], summary: "The first reply stated figures nothing held." });
  const figures = document.createElement("div");
  renderMessengerView(figures, thread(conversation), [], { detail: "standard" });
  assert.match(text(figures), /Asked again: the first reply stated ≈11,500 m\/s, 3\.3 m\/s, which nothing it read or computed held/);
});

/*
 * A reply whose steps read as a plan offers to keep them beside the chat; a plain reply offers
 * nothing. The press hands over the run, the question that named it, and the whole reply, in order.
 */
test("a reply that proposes a plan offers to track it, with the question and the whole reply", () => {
  installFakeDOM();
  const tracked = [];
  const root = document.createElement("div");
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "Prove that the sample sequence is bounded.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "## Gaps\n1. Missing recurrence.\n2. No bound.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "## Plan per gap\n1. Define the recurrence in one day.\n2. Check the bound in two days.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "run.finished", kind: "system", summary: "run.finished", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "what is 2+2", subjectId: "run-2", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "4", subjectId: "run-2", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "run.finished", kind: "system", summary: "run.finished", subjectId: "run-2", problemId: "prob-1" }),
  ]), [], { trackPlan: (runId, objective, text) => { tracked.push([runId, objective, text]); } });
  const buttons = collect(root, (n) => n.dataset?.trackPlan !== undefined);
  assert.deepEqual(buttons.map((b) => b.dataset.trackPlan), ["run-1"], "offered under the plan, not under the number");
  buttons[0].dispatch("click");
  assert.equal(tracked.length, 1);
  assert.equal(tracked[0][0], "run-1");
  assert.equal(tracked[0][1], "Prove that the sample sequence is bounded.");
  assert.match(tracked[0][2], /^## Gaps[\s\S]*## Plan per gap/, "the whole reply, in order");
  assert.ok(buttons[0].disabled, "pressed once");
  const silent = document.createElement("div");
  renderMessengerView(silent, thread([post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "## Gaps\n1. a\n2. b", subjectId: "run-1" })]), [], {});
  assert.equal(collect(silent, (n) => n.dataset?.trackPlan !== undefined).length, 0, "nothing to open a plan with, no button");
});

/*
 * A run cut by its time limit ends with a note; the verdict belongs after that note, not between the
 * reply and it, and the note offers one press to carry on. A run that ended satisfied offers nothing.
 */
test("the verdict row follows the run's ending, and a run cut by its time limit offers to continue", () => {
  installFakeDOM();
  const sent = [];
  const root = document.createElement("div");
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "prove it", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Let me lay out the plan.", subjectId: "run-1", problemId: "prob-1" }),
    post({ postId: "stopped-1", author: "runtime", eventType: "run.finished", kind: "system", status: "budget_exhausted", summary: "Stopped after the 5 minutes allowed for a request.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "2+2", subjectId: "run-2", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "4", subjectId: "run-2", problemId: "prob-1" }),
    post({ author: "runtime", eventType: "run.finished", kind: "system", status: "satisfied", summary: "run.finished", subjectId: "run-2", problemId: "prob-1" }),
  ]), [], { judgeReply: () => undefined, continueRun: (text) => { sent.push(text); } });
  const order = collect(root, (n) => n.dataset?.postId !== undefined || n.className === "space-post-verdict" || n.dataset?.continueRun !== undefined)
    .map((n) => n.dataset?.continueRun !== undefined ? "continue" : n.className === "space-post-verdict" ? "verdict" : n.dataset.postId === "stopped-1" ? "Stopped" : "post");
  const stoppedAt = order.indexOf("Stopped");
  const verdictAt = order.indexOf("verdict");
  assert.ok(stoppedAt >= 0 && verdictAt > stoppedAt, `the verdict comes after the ending: ${order.join(" > ")}`);
  const buttons = collect(root, (n) => n.dataset?.continueRun !== undefined);
  assert.deepEqual(buttons.map((b) => b.dataset.continueRun), ["run-1"], "offered under the run the limit cut, not under the one that finished");
  buttons[0].dispatch("click");
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Continue where you stopped/);
  assert.ok(buttons[0].disabled, "pressed once");
});

test("no verdict row under a reply while its run is still going", () => {
  installFakeDOM();
  const root = document.createElement("div");
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "Read the sample report.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "Checking the sample report.", subjectId: "run-1", problemId: "prob-1" }),
  ]), [], { judgeReply: () => {} });
  assert.equal(collect(root, (n) => n.dataset?.verdict !== undefined).length, 0, "nothing to judge yet");

  const finished = document.createElement("div");
  renderMessengerView(finished, thread([
    post({ author: "you", eventType: "problem.submitted", kind: "utterance", summary: "Read the sample report.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "assistant_text", kind: "utterance", summary: "The test gauge averaged 14 mm.", subjectId: "run-1", problemId: "prob-1" }),
    post({ author: "assistant", eventType: "run.finished", kind: "system", summary: "run.finished", subjectId: "run-1", problemId: "prob-1" }),
  ]), [], { judgeReply: () => {} });
  assert.equal(collect(finished, (n) => n.dataset?.verdict !== undefined).length, 2, "judged once the daemon has closed the run");
});

/*
 * Three folded scripts in a row read "Asked to run: python3 -c "" and nothing else, because an
 * interpreter's launcher is all the first line holds.
 */
test("a folded command's headline says what the script is for", () => {
  assert.equal(
    commandHeadline(["python3 -c \"", "import subprocess", "# Table 2 from the synthetic survey", "result = subprocess.run([...])", "\" 2>&1"]),
    "python3 -c \" … Table 2 from the synthetic survey",
  );
  assert.equal(commandHeadline(["python3 -c \"", "import fitz", "doc = fitz.open('/x.pdf')", "\""]), "python3 -c \" … doc = fitz.open('/x.pdf')");
  assert.equal(commandHeadline(["find . -name '*.pdf' | head -20", "", ""]), "find . -name '*.pdf' | head -20");
  assert.equal(commandHeadline(["cat <<'EOF' > notes.md", "# Findings", "one", "EOF"]), "cat <<'EOF' > notes.md … Findings");
  assert.ok(commandHeadline(["x".repeat(300)]).length <= 240);
});

/*
 * Hidden is never discarded. The Simple view offers no toggle, so a delegated run there showed only
 * the lead's narration with nothing saying three specialists had spoken; the count is now said in both
 * views, with the Simple view told where to read them.
 */
test("the simple view says how many messages between agents are hidden", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, thread([
    post({ author: "you", eventType: "problem.submitted", summary: "do the thing" }),
    post({ author: "assistant", eventType: "assistant_text", summary: "done" }),
    post({ author: "assistant", eventType: "delegation_start", summary: "handing over" }),
    post({ author: "researcher", addressedTo: "@auditor", summary: "your turn" }),
  ]), [], { experience: "simple" });
  const [note] = collect(root, (n) => n.dataset?.agentTrafficHidden !== undefined);
  assert.ok(note, "the simple view must say that messages were withheld");
  assert.equal(note.dataset.agentTrafficHidden, "2");
  assert.match(note.textContent, /Expert view/);
});

// A model that has just saved a figure writes `![name](attachment)` into its reply, and the prose
// renderer has no pictures: the line reached the screen as itself, above the figure it named.
test("image markdown for a figure shown under the message goes; a picture that is not here is its caption", () => {
  const post = {
    summary: "The tie:\n\n![synthetic_and_impedance.png](attachment)\n\nand ![the section](/tmp/section.png) for comparison.",
    artifacts: [{ id: "f".repeat(64), mediaType: "image/png", label: "synthetic_and_impedance.png" }],
  };
  assert.equal(withoutShownFigures(post), "The tie:\n\n\n\nand the section for comparison.");
  assert.equal(withoutShownFigures({ summary: "no pictures here", artifacts: [] }), "no pictures here");
  // Named by the path when the caption is empty.
  assert.equal(withoutShownFigures({ summary: "![](outputs/synthetic_and_impedance.png)", artifacts: post.artifacts }), "");
});

test("a stopped run without a reply clears the working indicator", () => {
  installFakeDOM();
  const at = "2030-01-01T08:00:00.000Z";
  const asked = { postId: "p1", subjectId: "run-1", author: "you", kind: "draft_problem", eventType: "problem.submitted", summary: "Inspect the sample table.", occurredAt: at, problemId: "run-1", parentProblemId: null, addressedTo: null, status: null };
  const stopped = { ...asked, postId: "p2", author: "platform", kind: "system", eventType: "run.stopped", summary: "Stopped. The previous rows are saved." };
  const activity = new Map([["run-1", [{ id: "check-1", tool: "inspect_table", detail: "Inspect table", output: "Column missing", outcome: "failed", occurredAt: at }]]]);
  const live = document.createElement("div");
  renderMessengerView(live, thread([asked]), [], { experience: "simple", activity });
  assert.match(text(live), /Working · 1 tool call/, "while it runs, it says so");
  const ended = document.createElement("div");
  renderMessengerView(ended, thread([asked, stopped]), [], { experience: "simple", activity });
  assert.doesNotMatch(text(ended), /Working on your request/);
  assert.match(text(ended), /Stopped\./);
});

// ----------------------------------------------------------------------- files the person sent

test("the files a message carried are drawn under it, once, and an unread format offers to be taught", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const taught = [];
  const source = (path) => ({ path, label: path.split("/").pop(), kind: path.endsWith(".png") ? "image" : null, href: null, mediaType: null, sizeBytes: null });
  renderMessengerView(
    root,
    thread([
      post({ author: "you", kind: "you", eventType: "problem.submitted", summary: "What is on this line?", files: ["/data/line-01.sgy", "/data/core.cscan"] }),
      post({ author: "assistant", summary: "Three reflectors." }),
      // A chat sends every file it holds with each message; the second message carried both again.
      post({ author: "you", kind: "you", eventType: "problem.submitted", summary: "And this photo?", files: ["/data/line-01.sgy", "/data/core.cscan", "/data/thin.png"] }),
    ]),
    [],
    { fileSource: source, teachFormat: (path) => taught.push(path) },
  );
  const cards = collect(root, (n) => n.className === "artifact-file");
  assert.deepEqual(cards.map((card) => collect(card, (n) => n.className === "artifact-file-open")[0].textContent),
    ["line-01.sgy", "core.cscan", "thin.png"], "each file under the message that first carried it");
  const [teach] = collect(root, (n) => n.tagName === "button" && /Teach Imbra to read \.cscan files/.test(n.textContent));
  assert.ok(teach, "a format nothing here reads offers to be taught");
  assert.equal(collect(root, (n) => n.tagName === "button" && /Teach Imbra/.test(n.textContent)).length, 1, "a SEG-Y line and a picture need no teaching");
  teach.dispatch("click");
  assert.deepEqual(taught, ["/data/core.cscan"]);
  assert.equal(teach.disabled, true, "pressed once, not queued twice");
});

test("a reader waiting on a decision offers to be used or discarded, and a decided one does not", () => {
  const { FakeElement } = installFakeDOM();
  const decided = [];
  const proposal = post({ eventType: "format.proposed", summary: "A reader for .cscan files is ready to check: A core scan of 14 bytes.", formatProposal: { id: "format-1", extension: ".cscan" } });
  const root = new FakeElement("div");
  renderMessengerView(root, thread([proposal]), [], { decideFormat: (id, use) => decided.push([id, use]), openProposals: new Set(["format-1"]) });
  const [use] = collect(root, (n) => n.tagName === "button" && n.textContent === "Use this reader for .cscan files");
  const [discard] = collect(root, (n) => n.tagName === "button" && n.textContent === "Discard");
  assert.ok(use && discard);
  use.dispatch("click");
  assert.deepEqual(decided, [["format-1", true]]);

  const later = new FakeElement("div");
  renderMessengerView(later, thread([proposal]), [], { decideFormat: () => {}, openProposals: new Set() });
  assert.equal(collect(later, (n) => n.tagName === "button" && /Use this reader/.test(n.textContent)).length, 0, "approved or discarded already: no buttons");
});

test("a code span inside bold or italic is code, not backticks", () => {
  // Models write **`porosity.csv`** to put a file name in bold; the reader was shown the backticks.
  installFakeDOM();
  const host = document.createElement("p");
  renderInline(host, "It is in **`porosity.csv`** and *`well-tops.xlsx`*.");
  const strong = collect(host, (n) => n.tagName?.toLowerCase() === "strong");
  assert.equal(strong.length, 1);
  assert.equal(collect(strong[0], (n) => n.tagName?.toLowerCase() === "code")[0]?.textContent, "porosity.csv");
  assert.equal(collect(host, (n) => n.tagName?.toLowerCase() === "code").length, 2);
  assert.doesNotMatch(host.textContent, /`/);
});

test("a live run with no tool calls still says it is working, and names its model as working until it answers", () => {
  installFakeDOM();
  const at = "2030-01-01T08:00:00.000Z";
  const asked = { postId: "q1", subjectId: "run-9", author: "you", kind: "draft_problem", eventType: "problem.submitted", summary: "What does this chart show?", occurredAt: at, problemId: "run-9", parentProblemId: null, addressedTo: null, status: null };
  const chosen = { ...asked, postId: "q2", author: "runtime", kind: "system", eventType: "model_selected", summary: "Using sample-model:large — the configured default" };
  const reply = { ...asked, postId: "q3", author: "assistant", kind: "utterance", eventType: "assistant_text", summary: "A line chart." };
  const draw = (posts, liveRun) => { const root = document.createElement("div"); renderMessengerView(root, thread(posts), [], { experience: "simple", detail: "standard", liveRun }); return text(root); };
  assert.match(draw([asked], "run-9"), /Working on your request/, "before a model is chosen");
  const choosing = draw([asked, chosen], "run-9");
  assert.match(choosing, /Working with sample-model:large/);
  assert.doesNotMatch(choosing, /Answered by|Working on your request/, "one working line, and no answer claimed");
  assert.match(draw([asked, chosen, reply], "run-9"), /Working with sample-model:large/, "interim words do not end an active run");
  assert.doesNotMatch(draw([asked, chosen, reply], "run-9"), /Answered by/);
  assert.match(draw([asked, chosen, reply], null), /Answered by sample-model:large/, "who answered, once the run actually finishes");
  assert.doesNotMatch(draw([asked], null), /Working on your request/, "a run that is not live is not said to be working");
});

test("a model whose run failed before it said anything is said not to have answered", () => {
  installFakeDOM();
  const at = "2030-01-01T08:00:00.000Z";
  const asked = { postId: "g1", subjectId: "run-g", author: "you", kind: "draft_problem", eventType: "problem.submitted", summary: "Say hello in five words.", occurredAt: at, problemId: "run-g", parentProblemId: null, addressedTo: null, status: null };
  const chosen = { ...asked, postId: "g2", author: "runtime", kind: "system", eventType: "model_selected", summary: "Using ghost-three — selected connection" };
  const failed = { ...asked, postId: "g3", author: "assistant", kind: "system", eventType: "error", summary: "Configured model request failed: nothing answered at http://127.0.0.1:9/v1." };
  const finished = { ...asked, postId: "g4", author: "assistant", kind: "system", eventType: "run.finished", status: "failed", summary: "Configured model request failed: nothing answered at http://127.0.0.1:9/v1." };
  const draw = (posts) => { const root = document.createElement("div"); renderMessengerView(root, thread(posts), [], { experience: "simple", detail: "standard" }); return text(root); };
  const silent = draw([asked, chosen, failed, finished]);
  assert.match(silent, /ghost-three did not answer/);
  assert.doesNotMatch(silent, /Answered by/);
  const partly = { ...asked, postId: "g5", author: "assistant", kind: "utterance", eventType: "assistant_text", summary: "Hello there, how are" };
  assert.match(draw([asked, chosen, partly, failed, finished]), /Answered by ghost-three/, "it said something before failing");

  // And it can be asked again from its question, once, rather than retyped.
  const again = [];
  const root = document.createElement("div");
  renderMessengerView(root, thread([asked, chosen, failed, finished]), [], { experience: "simple", detail: "standard", askAgain: (text) => again.push(text) });
  const buttons = collect(root, (n) => n.dataset?.askAgain === "run-g");
  assert.equal(buttons.length, 1, "offered once, however many names the ending came under");
  buttons[0].dispatch("click");
  assert.deepEqual(again, ["Say hello in five words."]);
  const answered = document.createElement("div");
  renderMessengerView(answered, thread([asked, chosen, partly, failed, finished]), [], { experience: "simple", detail: "standard", askAgain: () => {} });
  assert.equal(collect(answered, (n) => n.dataset?.askAgain !== undefined).length, 0, "not under a run its model answered");
});

test("what the model wrote before its tool calls is folded above its answer", () => {
  installFakeDOM();
  const at = "2030-01-01T08:00:00.000Z";
  const asked = { postId: "w1", subjectId: "run-w", author: "you", kind: "draft_problem", eventType: "problem.submitted", summary: "What depth does the synthetic grid show?", occurredAt: at, problemId: "run-w", parentProblemId: null, addressedTo: null, status: null };
  const note1 = { ...asked, postId: "w2", author: "assistant", kind: "utterance", eventType: "assistant_text", summary: "Checking the grid.", workingNote: true };
  const note2 = { ...note1, postId: "w3", summary: "Checking the scale." };
  const answer = { ...note1, postId: "w4", summary: "About 1.20 km.", workingNote: undefined };
  const ended = { ...asked, postId: "w5", author: "assistant", kind: "system", eventType: "run.finished", summary: "run.finished" };
  const draw = (posts, detail) => { const root = document.createElement("div"); renderMessengerView(root, thread(posts), [], { experience: "simple", detail }); return root; };
  const root = draw([asked, note1, note2, answer, ended], "standard");
  const folded = collect(root, (n) => n.className === "working-notes");
  assert.equal(folded.length, 1, "one line for all of it");
  assert.match(text(folded[0]), /Working notes/);
  assert.match(text(folded[0]), /Checking the grid\..*Checking the scale\./s);
  const replies = collect(root, (n) => n.className === "space-post" && n.dataset?.kind === "utterance" && /About 1\.20 km/.test(text(n)));
  assert.equal(replies.length, 1, "the answer is the reply");
  assert.equal(collect(root, (n) => n.className === "space-post" && /Checking the grid/.test(text(n))).length, 0, "and the working is not one");
  assert.equal(collect(draw([asked, note1, note2, answer, ended], "minimal"), (n) => n.className === "working-notes").length, 0);

  // A reply restored from the finished run carries its working the same way.
  const restored = { ...answer, postId: "assistant:run-w@completed", working: "Checking the grid." };
  const again = draw([asked, restored, ended], "standard");
  assert.match(text(collect(again, (n) => n.className === "working-notes")[0]), /Checking the grid\./);
});

test("a decision with its card at the end is asked once, there", () => {
  installFakeDOM();
  // As projected: the post's own id is its event's, and the approval it asks for rides beside it.
  const asked = post({ postId: "event-41", approvalId: "approval-7", kind: "approval", eventType: "approval_requested", status: "undecided", summary: "Asked to run: MCP station-lookup/station_lookup {\"station\":\"K-9\"}" });
  const card = { id: "approval-7", action: "MCP station-lookup/station_lookup {\"station\":\"K-9\"}", reason: "", expires: null, effects: "run an external action (such as a program or network request)", rollback: "If you allow this, there is no recorded way to undo it." };
  const root = document.createElement("div");
  renderMessengerView(root, thread([asked]), [], { pendingApprovals: ["approval-7"], waitingOn: [card] });
  assert.equal(collect(root, (x) => x.attributes?.get?.("aria-label") === "Waiting for you").length, 0, "not lifted to the top as well");
  assert.doesNotMatch(text(root), /Asked to run:/, "nor printed above its own card");
  assert.match(text(root), /MCP station-lookup\/station_lookup/, "the card says it");
  // Once it is answered, the request stays in the transcript as what happened.
  const after = document.createElement("div");
  renderMessengerView(after, thread([asked]), [], { pendingApprovals: [], waitingOn: [] });
  assert.match(text(after), /Asked to run:/);
});

test("an answered request is said once, as its answer, with its code still folded under it", () => {
  installFakeDOM();
  const code = Array.from({ length: 12 }, (_, i) => `line_${i} = ${i}`).join("\n");
  const step = (over) => post({ kind: "approval", subjectId: "run-1", ...over });
  const list = [
    step({ postId: "a1", eventType: "approval.requested", summary: `Asked to run: Run Python — ${code}` }),
    step({ postId: "a2", eventType: "approval_decided", summary: "Allowed: Run Python" }),
    step({ postId: "a3", eventType: "approval.requested", summary: "Asked to run: ls -la" }),
    step({ postId: "a4", eventType: "approval_decided", summary: "Denied: ls -la" }),
    step({ postId: "a5", eventType: "approval_decided", subjectId: "run-2", summary: "Allowed: wc -l a.txt" }),
    step({ postId: "a6", eventType: "approval.requested", summary: "Asked to run: wc -l a.txt" }),
  ];
  assert.deepEqual(answeredOnce(list).map((p) => `${p.postId} ${p.summary.split("\n")[0]}`), [
    "a1 Allowed: Run Python — line_0 = 0",
    "a3 Denied: ls -la",
    "a5 Allowed: wc -l a.txt",
    "a6 Asked to run: wc -l a.txt",
  ], "another run's answer, and a request asked after it, are each left as they were");

  // As the daemon writes them: the request's subject is its approval, and it names its run.
  const lookup = 'MCP stations/station_lookup {"station":"K-7"}';
  assert.deepEqual(answeredOnce([
    step({ postId: "m1", eventType: "approval.requested", subjectId: "approval-1", approvalRun: "run-1", summary: `Asked to run: ${lookup}` }),
    step({ postId: "m2", eventType: "approval_decided", summary: `Allowed: ${lookup}` }),
    step({ postId: "m3", eventType: "approval.requested", subjectId: "approval-2", approvalRun: "run-3", summary: `Asked to run: ${lookup}` }),
  ]).map((p) => `${p.postId} ${p.summary}`), [`m1 Allowed: ${lookup}`, `m3 Asked to run: ${lookup}`], "paired in its run, and not across runs");

  const root = document.createElement("div");
  renderMessengerView(root, thread(list.slice(0, 2)), []);
  assert.equal(posts(root).length, 1, "one line for the step, not a request and then its answer");
  assert.match(text(root), /Allowed: Run Python/);
  assert.match(text(root), /Show the code \(12 lines\)/, "the code it ran is still one click away");
});

test("a window that did not start the run still names its model as working while the run's steps arrive", () => {
  installFakeDOM();
  const at = "2030-01-01T08:00:00.000Z";
  const asked = { postId: "w1", subjectId: "run-5", author: "you", kind: "draft_problem", eventType: "problem.submitted", summary: "Where is K-9?", occurredAt: at, problemId: "run-5", parentProblemId: null, addressedTo: null, status: null };
  const chosen = { ...asked, postId: "w2", author: "runtime", kind: "system", eventType: "model_selected", summary: "Using sample-model:large — the prior" };
  const activity = new Map([["run-5", [{ tool: "station-lookup__station_lookup", summary: "station_lookup", outcome: "running", occurredAt: at }]]]);
  const root = document.createElement("div");
  renderMessengerView(root, thread([asked, chosen]), [], { experience: "simple", detail: "standard", activity, liveRun: null });
  assert.match(text(root), /Working with sample-model:large/);
  assert.doesNotMatch(text(root), /Answered by|Working on your request/);
});


test("simple chat folds completed approvals into working notes while keeping denials visible", () => {
  installFakeDOM(); const root = document.createElement('div');
  renderMessengerView(root, thread([
    post({ subjectId: 'run-1', workingNote: true, summary: 'Checking the observations' }),
    post({ subjectId: 'run-1', eventType: 'approval_decided', summary: 'Allowed: python3 analysis.py' }),
    post({ subjectId: 'run-1', eventType: 'approval_decided', summary: 'Allowed: Edit analysis.py' }),
    post({ subjectId: 'run-1', eventType: 'approval_decided', summary: 'Denied: outside-file access' }),
  ]), [], { experience: 'simple', detail: 'standard' });
  const notes = collect(root, n => n.className === 'working-notes');
  assert.equal(notes.length, 1);
  assert.match(text(notes[0]), /Allowed: python3 analysis.py.*Allowed: Edit analysis.py/s);
  assert.equal(collect(root, n => n.className === 'space-post' && text(n).includes('Allowed:')).length, 0);
  assert.equal(collect(root, n => n.className === 'space-post' && text(n).includes('Denied:')).length, 1);
});


test("repeated artifact bytes are deduplicated and earlier same-name outputs stay available behind a disclosure", () => {
  installFakeDOM(); const root = document.createElement('div');
  renderMessengerView(root, thread([post({ artifacts: [
    { id: 'old', mediaType: 'application/json', label: 'findings.json' },
    { id: 'new', mediaType: 'application/json', label: 'findings.json' },
    { id: 'new', mediaType: 'application/json', label: 'findings.json' },
  ] })]), [], { artifactUrl: id => '/artifacts/' + id });
  const earlier = collect(root, n => n.className === 'earlier-artifacts');
  assert.equal(earlier.length, 1); assert.match(text(earlier[0]), /Earlier outputs \(1\)/);
  const links = collect(root, n => n.tagName === 'a' && n.href);
  assert.deepEqual(links.map(n => n.href).sort(), ['/artifacts/new', '/artifacts/old']);
  assert.deepEqual(collect(earlier[0], n => n.tagName === 'a' && n.href).map(n => n.href), ['/artifacts/old']);
});


test("simple research chat keeps actual progress folded at the bottom and preserves failed attempts", () => {
  const { FakeElement } = installFakeDOM(); const root = new FakeElement("div");
  const run = "research-run";
  renderMessengerView(root, thread([post({ author: "you", eventType: "problem.submitted", subjectId: run }),
    post({ author: "assistant", subjectId: run, workingNote: true, summary: "Inspecting observations" })]), [], {
    experience: "simple", liveRun: run,
    activity: new Map([[run, [
      { id: "1", tool: "delegate_to_agent", detail: "review", outcome: "failed", output: "Token budget exhausted", occurredAt: "now" },
      { id: "2", tool: "read", by: "data", model: "review-model", detail: "quality.json", outcome: "running", output: "", occurredAt: "now" },
    ]]]) });
  const progress = collect(root, x => x.className === "activity compact-research-activity");
  assert.equal(progress.length, 1);
  const details = collect(progress[0], x => x.tagName?.toLowerCase() === "details");
  assert.equal(details[0].open, false);
  assert.match(text(progress[0]), /Working · 2 tool calls · 1 failed attempt · Running: read/);
  assert.doesNotMatch(text(progress[0]), /Token budget exhausted/, "collapsed history does not build heavy output nodes");
  details[0].open = true; details[0].dispatch("toggle");
  assert.match(text(progress[0]), /data · review-model/);
  assert.match(text(progress[0]), /Token budget exhausted/);
});
