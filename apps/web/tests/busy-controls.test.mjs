import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * What a busy spell gives back when it ends.
 *
 * `busy(false)` set `disabled = false` on every control outside the exempt areas, including the ones the
 * page had disabled on purpose. Sending a chat message is busy every second and a half, so within four
 * seconds the claims pager's Previous — disabled on its first page — was enabled, and pressing it showed
 * "-11–0 / 38" over an empty list.
 */

function control(name, { disabled = false, inComposer = false, within = null, viewTarget } = {}) {
  return {
    name, id: "", disabled, dataset: viewTarget ? { viewTarget } : {},
    closest: (selector) => ((inComposer && selector.includes("#messenger-composer")) || (within && selector.split(", ").includes(within)) ? {} : null),
  };
}

function appWith(controls) {
  const attributes = {};
  const connectionAttributes = {};
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    busyDepth: 0,
    root: {
      setAttribute: (key, value) => { attributes[key] = value; },
      querySelectorAll: () => controls,
      querySelector: (selector) => selector === "#connection-state" ? { setAttribute(key, value) { connectionAttributes[key] = value; } } : null,
    },
  });
  return { app, attributes, connectionAttributes };
}

test("a control the page disabled on purpose stays disabled after a busy spell", () => {
  const previous = control("Previous", { disabled: true });
  const next = control("Next");
  const send = control("Send", { inComposer: true });
  const { app, attributes, connectionAttributes } = appWith([previous, next, send]);

  app.busy(true);
  assert.equal(next.disabled, true, "an ordinary control is held while busy");
  assert.equal(previous.disabled, true);
  assert.equal(send.disabled, false, "the composer stays live");
  assert.equal(attributes["aria-busy"], "false", "local UI must remain in the accessibility tree while the gateway is busy");
  assert.equal(connectionAttributes["aria-busy"], "true");

  app.busy(false);
  assert.equal(next.disabled, false, "what the spell disabled is given back");
  assert.equal(previous.disabled, true, "the pager's Previous on its first page was enabled");
  assert.equal(attributes["aria-busy"], "false");
  assert.equal(connectionAttributes["aria-busy"], "false");
  assert.deepEqual(next.dataset, {}, "the mark is removed with the hold");
});

test("controls come back when the last of several overlapping operations ends, not the first", () => {
  const next = control("Next");
  const { app } = appWith([next]);
  app.busy(true);
  app.busy(true);
  app.busy(false);
  assert.equal(next.disabled, true, "the first operation to finish released the second one's hold");
  app.busy(false);
  assert.equal(next.disabled, false);
  // An unmatched release does not leave the next spell unable to hold anything.
  app.busy(false);
  app.busy(true);
  assert.equal(next.disabled, true);
});


test("local navigation, settings and recovery remain available during overlapping reads and lost transport", () => {
  const local = [
    control("Research", { viewTarget: "research" }),
    control("Collapse sidebar", { within: ".sidebar" }),
    control("Search commands", { within: ".workspace-command-button" }),
    control("Command input", { within: ".workspace-command-dialog" }),
    control("Appearance", { within: "#panel-admin" }),
    control("Recheck connection", { within: "#connection-details" }),
    control("Connection details", { within: "#open-connection-details" }),
    control("Local projects", { within: "#managed-projects" }),
  ];
  const previous = control("Unavailable previous page", { disabled: true });
  const { app, attributes, connectionAttributes } = appWith([...local, previous]);
  app.connected = false;
  app.busy(true); app.busy(true);
  for (const item of local) assert.equal(item.disabled, false, `${item.name} became unavailable during a lost-transport read`);
  assert.equal(attributes["aria-busy"], "false"); assert.equal(connectionAttributes["aria-busy"], "true");
  app.busy(false);
  for (const item of local) assert.equal(item.disabled, false, `${item.name} became unavailable during overlap`);
  app.busy(false);
  assert.equal(previous.disabled, true, "unavailable data actions must not be re-enabled by recovery");
  assert.equal(connectionAttributes["aria-busy"], "false");
});


test("the actual local project draft host remains editable during a reconnect read",()=>{
 const root=document.createElement("main"),host=document.createElement("div"),create=document.createElement("button"),name=document.createElement("input");
 host.id="project-workspace";create.disabled=false;name.disabled=false;host.append(create,name);root.append(host);
 // Extend this lightweight DOM fixture with selector lists/closest over its actual parent tree.
 const query=root.querySelectorAll.bind(root);
 root.querySelectorAll=selector=>[...new Set(selector.split(",").flatMap(part=>query(part.trim())))];
 for(const field of [create,name])field.closest=selector=>{
  const matches=root.querySelectorAll(selector);
  for(let node=field;node;node=node.parentElement)if(matches.includes(node))return node;
  return null;
 };
 const app=Object.create(WorkbenchApp.prototype);Object.assign(app,{root,busyDepth:0});
 app.busy(true);assert.equal(create.disabled,false);assert.equal(name.disabled,false);
 app.busy(false);assert.equal(create.disabled,false);assert.equal(name.disabled,false);
});
