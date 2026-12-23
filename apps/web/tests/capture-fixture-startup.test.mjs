import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
const page = new URL("./capture-ux.html", import.meta.url);
const html = readFileSync(page, "utf8");
const startupScript = html.match(/<script data-capture-startup>([\s\S]*?)<\/script>/)[1];
function fixture() {
  const nodes = new Map(["#startup", "#record", "#storage", "#context", "#check"].map(id => [id, {
    disabled: id !== "#startup", textContent: "", attributes: {}, listeners: new Map(),
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.listeners.set(name, handler); },
  }]));
  const handlers = new Map();
  const window = { addEventListener(name, handler) { handlers.set(name, handler); } };
  vm.runInNewContext(startupScript, { window, document: { querySelector: id => nodes.get(id) } });
  return { nodes, handlers, startup: window.captureFixtureStartup };
}
test("fixture maps the actual contracts dependency to a built local module", () => {
  const map = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]);
  const target = new URL(map.imports["@imbra/client-contracts"], page);
  assert.equal(target.protocol, "file:");
  assert.ok(existsSync(target), "missing contracts browser asset; rebuild web before evaluating this fixture");
  assert.match(html, /id="record" disabled/);
  assert.match(html, /id="storage" disabled/);
});
test("module startup failure is visible and keeps capture controls disabled", () => {
  const { nodes, startup } = fixture();
  startup.fail(new Error("Module dependency missing"));
  assert.match(nodes.get("#startup").textContent, /could not start: Module dependency missing/);
  assert.equal(nodes.get("#startup").attributes.role, "alert");
  assert.equal(nodes.get("#record").disabled, true);
  assert.equal(nodes.get("#storage").disabled, true);
});
test("readiness enables controls with explicit synthetic-only scope", () => {
  const { nodes, startup } = fixture(); startup.ready();
  assert.equal(nodes.get("#record").disabled, false);
  assert.equal(nodes.get("#storage").disabled, false);
  assert.match(nodes.get("#startup").textContent, /No microphone or model is used/);
});
test("uncaught startup and module rejection failures also reach the visible status", () => {
  const { nodes, handlers } = fixture();
  handlers.get("error")({ message: "Syntax error" });
  assert.match(nodes.get("#startup").textContent, /Syntax error/);
  handlers.get("unhandledrejection")({ reason: new Error("Failed import") });
  assert.match(nodes.get("#startup").textContent, /Failed import/);
});


test("standalone context question receives visible synthetic acknowledgement without retrieval", () => {
  const { nodes } = fixture();
  const click = nodes.get("#context").listeners.get("click");
  click({ target: { closest: selector => selector === "[data-context-question]"
    ? { dataset: { contextQuestion: "Find the omitted source slide" } } : null } });
  assert.match(nodes.get("#check").textContent, /Synthetic evidence request acknowledged/);
  assert.match(nodes.get("#check").textContent, /No retrieval or model was called/);
  assert.match(nodes.get("#check").textContent, /Find the omitted source slide/);
  const acknowledged = nodes.get("#check").textContent;
  click({ target: { closest: () => null } });
  assert.equal(nodes.get("#check").textContent, acknowledged, "unrelated context clicks are not generated requests");
});
