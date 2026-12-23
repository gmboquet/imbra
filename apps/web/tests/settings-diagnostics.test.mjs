import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
const { summariseDiagnostics, DIAGNOSTICS } = await import("../dist/src/settings-diagnostics.js");
const { readToolPolicy, renderToolPolicy } = await import("../dist/src/tool-policy.js");
const { readLearning, readRouting, renderLearning } = await import("../dist/src/learning.js");
const { readCalibration, renderCalibration } = await import("../dist/src/insight.js");

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) if (child && typeof child === "object") collect(child, predicate, found);
  return found;
}
const byId = (root, id) => collect(root, (n) => n.id === id)[0];

/** The Settings markup for the sections: a container and a status line for each. */
function page() {
  const root = new FakeElement("div");
  for (const { id } of DIAGNOSTICS) {
    const status = new FakeElement("span"); status.id = `${id}-status`;
    const body = new FakeElement("div"); body.id = id;
    root.append(status, body);
  }
  return root;
}

/*
 * Settings › Advanced runtime settings was one block about 12,700 pixels tall. Each diagnostic is now a
 * section that says where it stands while closed, in the sentence its own panel opens with.
 */
test("each closed section shows its panel's lead sentence, and the panels draw no heading of their own", () => {
  const root = page();
  renderToolPolicy(byId(root, "admin-tool-policy"), readToolPolicy({ episodes: 27, trained: 18, held_out: 9, may_route: false, verdict: "Not yet." }));
  renderLearning(byId(root, "admin-learning"), readLearning(undefined), {
    routing: readRouting({ examples: { count: 3 } }),
    routingHost: byId(root, "admin-routing"),
  });
  renderCalibration(byId(root, "admin-calibration"), readCalibration(undefined), { headed: false });
  summariseDiagnostics(root);

  for (const id of ["admin-tool-policy", "admin-learning", "admin-routing", "admin-calibration"]) {
    const status = byId(root, `${id}-status`);
    assert.notEqual(status.textContent, "", `${id} has no status line`);
    assert.equal(status.getAttribute("title"), status.textContent, `${id} keeps the whole sentence for a pointer`);
    assert.equal(collect(byId(root, id), (n) => /^h[1-6]$/.test(String(n.tagName))).length, 0, `${id} repeats its heading`);
  }
  assert.equal(byId(root, "admin-tool-policy-status").textContent, collect(byId(root, "admin-tool-policy"), (n) => n.tagName === "p")[0].textContent);
  assert.ok(collect(byId(root, "admin-routing"), (n) => n.dataset?.learning === "routing").length === 1, "routing is drawn in its own section");
  assert.equal(collect(byId(root, "admin-learning"), (n) => n.dataset?.learning === "routing").length, 0, "and not again under what was noticed");
});

test("a section whose panel drew nothing says nothing, rather than a stale or invented line", () => {
  const root = page();
  summariseDiagnostics(root);
  for (const { id } of DIAGNOSTICS) assert.equal(byId(root, `${id}-status`).textContent, "");
  // A panel drawn later fills its line on the next pass.
  renderToolPolicy(byId(root, "admin-tool-policy"), readToolPolicy(undefined));
  summariseDiagnostics(root);
  assert.notEqual(byId(root, "admin-tool-policy-status").textContent, "");
});

test("the page gives every diagnostic a closed section with its heading and a status line", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const advanced = html.slice(html.indexOf('data-i18n="shell.advancedRuntimeSettings"'));
  for (const { id } of DIAGNOSTICS) {
    const section = advanced.match(new RegExp(`<details class="settings-diagnostic"[^>]*>\\s*<summary><h3 [^>]+>[^<]+</h3><span id="${id}-status"[^>]*></span></summary>[\\s\\S]*?<div id="${id}"></div>`));
    assert.ok(section, `${id} is not a section of its own with a heading and a status line`);
    assert.doesNotMatch(section[0], /<details class="settings-diagnostic"[^>]* open/, `${id} starts open`);
  }
  assert.equal((html.match(/data-i18n="shell.language">Language<\/h3>/g) ?? []).length, 0, "Language is headed twice");
});

test("closed, Routing leads with the replies waiting for a verdict, and with its counts when none are", () => {
  const root = page();
  const waiting = { count: 55, runs: [{ run_id: "run-a", at: "2026-09-27T10:00:00.000Z", asked: "when does the shop close", reply: "At nine.", model: "onsite:base3.6:27b", guessed: null }] };
  renderLearning(byId(root, "admin-learning"), readLearning(undefined), {
    routing: readRouting({ runs: 105, examples: { count: 3 }, to_judge: waiting }),
    routingHost: byId(root, "admin-routing"),
    judgeReply: async () => true,
  });
  summariseDiagnostics(root);
  assert.match(byId(root, "admin-routing-status").textContent, /^55 answered replies are waiting for your verdict/);

  const quiet = page();
  renderLearning(byId(quiet, "admin-learning"), readLearning(undefined), {
    routing: readRouting({ runs: 105, examples: { count: 3 }, to_judge: { count: 0, runs: [] } }),
    routingHost: byId(quiet, "admin-routing"),
    judgeReply: async () => true,
  });
  summariseDiagnostics(quiet);
  assert.match(byId(quiet, "admin-routing-status").textContent, /^105 runs/);
});

/*
 * Found on 2026-09-29: closed, Stored knowledge read "…where it can be corrected or retired.Open Facts" —
 * the line's own button run into its sentence — and at 1024px a heading shrank with its status and
 * wrapped onto four lines.
 */
test("a closed section's line is the panel's sentence without its buttons, beside a heading on one line", async () => {
  const { renderStoredSummary } = await import("../dist/src/admin-view.js");
  const root = page();
  renderStoredSummary(byId(root, "admin-stored"), 3394);
  summariseDiagnostics(root);
  const said = byId(root, "admin-stored-status").textContent;
  assert.match(said, /3,394/);
  assert.doesNotMatch(said, /Open Facts/, "the button is not part of the sentence");
  const css = readFileSync(new URL("../styles/admin.css", import.meta.url), "utf8");
  assert.match(css, /\.settings-diagnostic > summary > h3 \{[^}]*flex: 0 0 auto;[^}]*white-space: nowrap;/);
});
