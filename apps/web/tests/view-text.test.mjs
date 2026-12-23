import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * Lines a working view carried on every visit, found on 2026-09-29 walking Info, Team and Resources. Each
 * restated what the view already shows, or spoke of project budgets to somebody working alone with no team
 * workspace; the rule these follow is that every extra line on a working view is friction.
 */

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const english = (namespace) => JSON.parse(readFileSync(new URL(`../../localization/messages/en/${namespace}.json`, import.meta.url), "utf8"));
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));

test("Info's Facts and Files open on their lists, not on a paragraph about them", () => {
  const facts = between('data-info-pane="facts"', "</section>");
  assert.doesNotMatch(facts, /<p class="lede"/, "each row says where its claim came from and offers Correct");
  const files = between('data-info-pane="files"', "</div>");
  assert.doesNotMatch(files, /<p /, "the views under Files say what they list");
});

test("Resources and Team describe themselves without a team's budgets", () => {
  const shell = english("shell");
  const team = english("team");
  assert.doesNotMatch(shell["shell.seeTheCapacityAvailableTo"], /budget|project/i);
  assert.doesNotMatch(team["team.recordResourcesAndTheirAvailability"], /budget|project/i);
  assert.ok(shell["shell.existingRuntimeSpecialistsTheirRecorded"].length < 50, "one short line under Built-in specialists");
});
