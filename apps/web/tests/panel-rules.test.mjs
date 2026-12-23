import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountRules } = await import("../dist/src/panel-rules.js");

/*
 * The rules panel's headline, against replies that do not add up to a clean report.
 *
 * `checks: [null]` filtered to nothing and headlined a green CLEAN — over a reply whose own `clean`
 * said false. A list with nothing readable in it has not shown that any rule held.
 */

const context = { instanceID: "rules", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };

async function check(reply) {
  const body = document.createElement("div");
  const handle = mountRules(body, { check: async () => reply }, context);
  const field = every(body).find((n) => n.tagName === "input" && n.getAttribute?.("aria-label")?.includes("field"));
  if (field) field.value = "depth";
  every(body).find((n) => n.tagName === "textarea").value = '{"well-7":{"depth":3200}}';
  const form = every(body).find((n) => n.tagName === "form");
  for (const run of form.listeners.get("submit") ?? []) run({ preventDefault() {} });
  await settle();
  return { shown: read(body), handle };
}

test("a list of checks that holds nothing readable is not clean", async () => {
  const { shown, handle } = await check({ checks: [null], clean: false, says: "checked" });
  assert.doesNotMatch(shown, /\bCLEAN\b(?! BY)/, "an unreadable check was headlined clean");
  assert.match(shown, /1 NOT CHECKED/);
  assert.match(shown, /One check in the reply could not be read/);
  assert.equal(handle.subtitle(), "0 broken, 1 unchecked");
});

test("an empty list checked nothing, and a reply that says it is not clean is believed", async () => {
  assert.match((await check({ checks: [], clean: true, says: "checked" })).shown, /NOTHING CHECKED/);
  const held = { ruleID: "rule-1", subject: "well-7", outcome: "held", because: "3200 is in range" };
  assert.match((await check({ checks: [held], clean: false, says: "checked" })).shown, /NOT CLEAN BY THE REPLY'S ACCOUNT/);
  assert.match((await check({ checks: [held], clean: true, says: "checked" })).shown, /\bCLEAN\b/);
});

test("a check missing its subject or reason says so rather than printing nothing", async () => {
  const { shown } = await check({ checks: [{ outcome: "held" }], clean: true, says: "checked" });
  assert.match(shown, /record not named/);
  assert.match(shown, /The check carried no reason\./);
});

test("multiple rule rows keep their identities after deletion and send the numeric/text choices", async()=>{
 const body=document.createElement("div"),calls=[];const handle=mountRules(body,{check:async input=>{calls.push(input);return{checks:input.rules.flatMap(r=>input.records.map(record=>({ruleID:r.id,subject:record.id,outcome:"held",because:"Synthetic check"}))),clean:true,says:"Synthetic checks complete"};}},context);
 const add=every(body).find(n=>n.textContent==="Add rule");add.dispatch("click");let groups=every(body).filter(n=>n.className==="rules-rule");const fieldOf=g=>every(g).find(n=>n.getAttribute?.("aria-label")?.startsWith("field,"));fieldOf(groups[1]).value="depth";
 const cmp=every(groups[1]).find(n=>n.tagName==="select");cmp.value="equals";every(groups[1]).find(n=>n.getAttribute?.("aria-label")?.startsWith("value,")).value="3200";every(groups[1]).find(n=>n.type==="checkbox").checked=true;
 every(body).find(n=>n.tagName==="textarea").value='{"well-7":{"depth":"3200","depthReference":"TVDSS"}}';every(body).find(n=>n.tagName==="form").dispatch("submit");await settle();assert.equal(calls[0].rules.length,2);assert.equal(calls[0].rules[1].value,"3200");const retained=calls[0].rules[1].id;every(groups[0]).find(n=>n.textContent==="Remove rule").dispatch("click");add.dispatch("click");groups=every(body).filter(n=>n.className==="rules-rule");fieldOf(groups[1]).value="depthReference";every(body).find(n=>n.tagName==="form").dispatch("submit");await settle();assert.equal(calls[1].rules[0].id,retained);assert.equal(new Set(calls[1].rules.map(r=>r.id)).size,2);handle.destroy();
});
test("one malformed row sends no subset and a missing result never headlines CLEAN",async()=>{
 let calls=0;const body=document.createElement("div");const handle=mountRules(body,{check:async input=>{calls++;return{checks:[{ruleID:input.rules[0].id,subject:input.records[0].id,outcome:"held",because:"Only first checked"}],clean:true,says:"Partial"};}},context);every(body).find(n=>n.textContent==="Add rule").dispatch("click");const form=every(body).find(n=>n.tagName==="form");form.dispatch("submit");await settle();assert.equal(calls,0);const groups=every(body).filter(n=>n.className==="rules-rule");every(groups[1]).find(n=>n.getAttribute?.("aria-label")?.startsWith("field,")).value="depth";form.dispatch("submit");await settle();assert.equal(calls,1);assert.match(read(body),/expected rule and record outcomes were not returned/);assert.doesNotMatch(read(body),/\bCLEAN\b/);handle.destroy();
});
