import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * Found on 2026-09-29 walking Settings and Resources at 1440 and 1024 wide: the outline beside them cut names
 * short — "Connect a team workspac…", "Connected computers and…", and "Manage model connectio…" whenever it
 * was the one marked. Settings opened on a team's connection, second only to the connection check, for
 * somebody working alone, with a "Workspace connection" button above it doing what the section's own did;
 * and its credentials were a section called "Model connections" headed "Credentials", while models are
 * added in Resources.
 */

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const english = (namespace) => JSON.parse(readFileSync(new URL(`../../localization/messages/en/${namespace}.json`, import.meta.url), "utf8"));
const shell = english("shell");
const panel = (id) => {
  const start = html.indexOf(`<section id="${id}"`);
  const end = html.indexOf('<section id="panel-', start + 1);
  return html.slice(start, end === -1 ? undefined : end);
};

test("the outline's names are a few words each", () => {
  assert.equal(shell["shell.connectATeamWorkspace"], "Team workspace");
  assert.equal(shell["shell.connectedComputersAndDevices"], "Paired devices");
  assert.equal(shell["shell.manageModelConnections"], "Model connections");
  // Pointers to the section say its name.
  assert.match(english("team")["team.allowancesComeFromATeamWorkspace"], /Settings › Team workspace\./);
  assert.match(english("settings")["settings.readinessAndTeamWorkspace"], /Settings › Team workspace\./);
});

test("Settings puts the team workspace last but the advanced settings, and names credentials once", () => {
  const settings = panel("panel-admin");
  const at = (key) => settings.indexOf(`<summary data-i18n="${key}">`);
  assert.ok(at("shell.connectATeamWorkspace") > at("readers.heading"), "after everything one person sets");
  assert.ok(at("shell.connectATeamWorkspace") < at("shell.advancedRuntimeSettings"));
  assert.ok(at("shell.credentials") > 0, "the section is called what it holds");
  assert.doesNotMatch(settings, /<summary data-i18n="shell\.modelConnections">/, "models are added in Resources, not here");
  assert.doesNotMatch(settings, /<h3 data-i18n="shell\.credentials">/, "and it is not headed twice");
  for (const page of ["local.html", "production.html", "demo.html"]) {
    const generated = readFileSync(new URL(`../${page}`, import.meta.url), "utf8");
    assert.ok(generated.includes('<summary data-i18n="shell.connectATeamWorkspace">Team workspace</summary>'), `${page} is regenerated`);
  }
});

test("the connection box offers the check, not a second way into the team workspace", () => {
  const root = document.createElement("main");
  const settings = document.createElement("section");
  settings.id = "panel-admin";
  const body = document.createElement("div");
  body.className = "view-body";
  settings.append(body);
  root.append(settings);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { root, gateway: { where: "127.0.0.1:8744" }, state: null, projectWorkspace: { openConnection: () => assert.fail("not offered here") } });
  app.renderConnectionDetails({ history: "ready", submission: "ready", action: "none", message: "", checkedAt: null }, null);
  const box = root.querySelector("#connection-details");
  assert.ok(box, "the box is drawn");
  assert.deepEqual(box.querySelectorAll("button").map((button) => button.textContent), ["Recheck connection"]);
});

/*
 * Found on 2026-09-29: Request defaults opened on a second heading, "How requests run", and Language said
 * three times that it followed the system language — a paragraph, the picker's "System default (English)"
 * and the note under it.
 */
test("a Settings section is headed once, and the language it follows is said once", () => {
  const settings = panel("panel-admin");
  const requests = settings.slice(settings.indexOf('<summary data-i18n="shell.requestDefaults">'));
  assert.doesNotMatch(requests.slice(0, 200), /<h3/, "the summary is the section's heading");
  const language = settings.slice(settings.indexOf('<summary data-i18n="shell.language">')).split("</details>")[0];
  const security = settings.slice(settings.indexOf('<summary data-i18n="settings.security">')).split("</details>")[0];
  assert.match(security, /id="default-approval"/);
  assert.match(security, /id="security-review"/);
  assert.doesNotMatch(security, /value="bypass"/);
  assert.doesNotMatch(language, /<p class="muted" data-i18n=/, "only the note that says which language, and why");
  assert.match(language, /<p id="language-note"/);
});
