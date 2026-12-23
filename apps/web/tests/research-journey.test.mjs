import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { installFakeDOM } from "./dom-fixture.mjs";
import { researchRunFromCalls, readResearchRun } from "../dist/src/research-run.js";
import { journeyFacts } from "../dist/src/research-journey-model.js";
import { mountResearchJourney } from "../dist/src/research-journey.js";
import { computationPanel } from "../dist/src/panel-computation.js";
import { SelectionBus } from "../dist/src/selection.js";

const words = node => [node.textContent, ...(node.children ?? []).map(words)].join(" ");
const click = (root, text) => {
  const item = root.querySelectorAll("button").find(node => words(node).trim() === text);
  assert.ok(item, `Missing button: ${text}`); item.dispatch("click");
};
const archive = () => readResearchRun(JSON.parse(readFileSync(new URL("../../reference-fixtures/research-run.reference.json", import.meta.url))), "archive");
const empty = () => researchRunFromCalls([], "live");
function mount(run, overrides = {}) {
  installFakeDOM(); const root = document.createElement("div"); const bus = new SelectionBus();
  const view = mountResearchJourney(root, {run, problem:null, bus, panels:[], sharedParams:{}, ...overrides});
  return {root, bus, view};
}

test("a missing verdict stays unknown; rejected claims and absent bindings remain separate", () => {
  const run = empty();
  assert.equal(journeyFacts(run).verdict, "unknown");
  run.claims = [
    {claimID:"a", text:"no verdict", verdict:null, supportingCallIDs:null},
    {claimID:"b", text:"explicitly unsupported", verdict:"unsupported", supportingCallIDs:[]},
  ];
  run.verdictPassed = false;
  const facts = journeyFacts(run);
  assert.equal(facts.verdict, "rejected"); assert.equal(facts.unsupported, 1);
  assert.equal(facts.unchecked, 1); assert.equal(facts.unlinked, 1);
  assert.equal(facts.assets, 0); assert.equal(facts.calls, 0);
});

test("synthetic evidence retains all 16 rejected claims and 137 calls", () => {
  const facts = journeyFacts(archive());
  assert.equal(facts.calls, 137); assert.equal(facts.unsupported, 16); assert.equal(facts.claims, 38);
  assert.equal(facts.verdict, "rejected");
});

test("live updates wait for the reader, retain the stage, and ignore identical heartbeats", () => {
  // A run with a claim to review, so the reader has a stage to lose. A run with nothing to arrange shows what arrives at once.
  const claimed = () => ({...empty(), claims:[{claimID:"c1", text:"a first claim", verdict:null, supportingCallIDs:null}]});
  const {root, view} = mount(claimed());
  root.querySelector('[data-stage="review"]').dispatch("click");
  click(root, "Answer");
  const before = root.querySelector(".rw-controls");
  view.update(claimed(), null);
  assert.equal(root.querySelector(".rw-controls"), before);
  const next = {...claimed(), answer:"A newly published answer", verdictPassed:false};
  view.update(next, null);
  assert.doesNotMatch(words(root), /A newly published answer/);
  assert.equal(root.querySelector(".rw-updates").hidden, false);
  click(root, "Load updates");
  assert.match(words(root), /A newly published answer/);
  assert.match(words(root), /Verifier rejected/);
  assert.equal(root.querySelector('[data-stage="review"]').getAttribute("aria-pressed"), "true");
  assert.equal(root.querySelector(".rw-updates").hidden, true);
  view.destroy();
});

test("a plan source opens its exact call; follow-up only drafts an editable request", () => {
  // The call the plan names ran, and an answer came back, so there is analysis to open and an answer to follow up.
  const run = researchRunFromCalls([{callID:"station-call",sequence:1,tool:"station",args:{},result:null,ok:true,startedAtSeconds:null,
    durationSeconds:null,phases:null,modality:null,derivedFromCallIDs:null,replay:null}], "live");
  run.plan = [{ordinal:1,text:"Inspect station",state:"ran",callIDs:["station-call"],reason:null}]; run.answer = "The station was read.";
  let draft = ""; let shown;
  const {root, bus, view} = mount(run, {request:text => {draft=text;},panels:[{type:"calls",name:"Calls",mount:(_body, context)=>{shown=context;return {subtitle:()=>""};}}]});
  // A run with calls opens on Analysis; the plan is on Overview.
  root.querySelector('[data-stage="overview"]').dispatch("click");
  click(root, "station-call");
  assert.deepEqual(bus.selection,{kind:"call",callID:"station-call"});
  root.querySelector('[data-stage="analysis"]').dispatch("click");
  click(root, "Source records");
  assert.equal(shown.run,run);
  root.querySelector('[data-stage="review"]').dispatch("click");
  assert.equal(draft, ""); click(root, "Draft follow-up");
  assert.match(draft,/missing source bindings/); assert.match(draft,/Run: live/);
  view.destroy();
});

test("focused calculation keeps failed attempts reachable and opens operand source records", () => {
  installFakeDOM(); const root=document.createElement("div"); const bus=new SelectionBus(); const reveals=[];
  const handle=computationPanel.mount(root,{instanceID:"test",params:{focusCallID:"call-40"},run:archive(),bus,setParams:()=>{},reveal:(...args)=>reveals.push(args)});
  assert.equal(root.querySelectorAll(".wb-comp-row").length,1);
  assert.match(words(root),/need at least 3 stations/);
  click(root,"redone at call-64");
  assert.deepEqual(reveals.pop(),["computation",{focusCallID:"call-64"}]);
  click(root,"call-36");
  assert.deepEqual(reveals.pop(),["calls",{focusCallID:"call-36"}]);
  assert.deepEqual(bus.selection,{kind:"call",callID:"call-36"});
  handle.destroy?.();
});

test("a question the length of a brief is held to a few lines over the reply, and opens on request", () => {
  const reply = {runId:"r1", model:"standard-flash", because:null, text:"The answer.", picture:null, ended:null, verdict:null};
  const {root} = mount(empty(), {objective: "Summarise the thousand-year climate record, by period, and say what is inferred. ".repeat(4), reply});
  const heading = root.querySelectorAll("h3").find(h => h.className.split(" ").includes("rw-reply-question"));
  assert.ok(heading.className.split(" ").includes("rw-reply-question-long"), "a long question is clamped");
  click(root, "Show the whole question");
  assert.ok(heading.className.split(" ").includes("rw-reply-question-open"));
  click(root, "Show less");
  assert.ok(!heading.className.split(" ").includes("rw-reply-question-open"));
  const short = mount(empty(), {objective: "What changed?", reply}).root;
  assert.ok(!short.querySelectorAll("h3").some(h => h.className.includes("long")), "a short one is not");
  assert.equal(short.querySelectorAll("button").find(b => words(b).trim() === "Show the whole question"), undefined);
});
