import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { readResearchRun } from "../dist/src/research-run.js";
import { renderResearchResultSummary } from "../dist/src/research-result-summary.js";
import { mountResearchJourney } from "../dist/src/research-journey.js";
import { journeyRevision } from "../dist/src/research-journey-model.js";
import { SelectionBus } from "../dist/src/selection.js";
import { callsPanel } from "../dist/src/panel-chain.js";

const words = node => [node.textContent, ...(node.children ?? []).map(words)].join(" ");
const record = () => readResearchRun({chain:[
  {call_id:"export",tool:"export",ok:true,result:{file:"result.pdf"}},
  {call_id:"failed",tool:"solve",ok:false,result:{error:"numerical failure"}},
  {call_id:"refused",tool:"fit",ok:true,result:{error:"insufficient observations"}},
],reasoning:{answer:"An answer was returned.",verdict_passed:false,stopped_reason:"budget_exhausted",
  decision:{value:"defer",key_uncertainty:"One event cannot establish generalization."}}}, "exact-source-run");
const press = (root, label) => {
  const target = root.querySelectorAll("button").find(item => words(item).trim() === label);
  assert.ok(target, label); target.dispatch("click"); return target;
};

test("returned output retains execution failures, refusals and rejected review without a scientific verdict", () => {
  installFakeDOM(); const run=record(), opened=[];
  const root=renderResearchResultSummary(run,{recordedModel:"GeoLens-VL",recordedReviewer:"Archived reviewer",open:(...args)=>opened.push(args)});
  const text=words(root);
  assert.match(text,/Tool calls: 3 · Reported failures: 1 · Tool refusals: 1/);
  assert.match(text,/Verifier rejected/); assert.match(text,/Separate verdicts not available/);
  assert.match(text,/budget_exhausted/); assert.match(text,/One event cannot establish generalization/);
  assert.match(text,/GeoLens-VL/); assert.match(text,/exact-source-run/);
  press(root,"refused · fit"); assert.deepEqual(opened.pop(),["calls","refused"]);
  press(root,"Review claims"); assert.deepEqual(opened.pop(),["claim-review",undefined]);
});

test("a verifier pass, export, or absent producer never supplies scientific assessment or model identity", () => {
  installFakeDOM(); const run=record(); run.verdictPassed=true; run.validation={caseID:"fixture"};
  const root=renderResearchResultSummary(run,{open:()=>{}});
  assert.match(words(root),/Verifier passed/);
  assert.match(words(root),/Separate verdicts not available/);
  assert.match(words(root),/Recorded model Not recorded/);
  assert.doesNotMatch(words(root),/GeoLens-VL|validated|100%/);
  assert.ok(root.querySelector('[data-result-target="validation"]'));
  const absent=renderResearchResultSummary(null,{open:()=>assert.fail("No action should be offered")});
  assert.match(words(absent),/No tool execution records/);
  assert.equal(absent.querySelectorAll("button").length,0);
});

test("same-run source navigation returns to the exact result trigger on Overview and Answer", () => {
  installFakeDOM(); const root=document.createElement("div"), run=record(), bus=new SelectionBus(); let opened;
  const view=mountResearchJourney(root,{run,problem:null,bus,sharedParams:{},panels:[{type:"calls",name:"Calls",mount:(body,context)=>{opened=context;return {};}}]});
  press(root,"Overview");
  press(root,"failed · solve");
  assert.equal(opened.run,run);
  assert.deepEqual(bus.selection,{kind:"call",callID:"failed"});
  press(root,"Back to result");
  let summary=root.querySelector(".rw-result-summary");
  assert.ok(summary.querySelector('[data-result-call="failed"]').focused);
  assert.equal(summary.querySelector("details").open,true);
  press(root,"Review"); press(root,"Answer");
  assert.match(words(root.querySelector(".rw-answer")),/An answer was returned/);
  press(summary=root.querySelector(".rw-result-summary"),"Review claims");
  press(root,"Back to result");
  assert.ok(root.querySelector(".rw-answer"));
  assert.ok(root.querySelector(".rw-result-summary").querySelector('[data-result-target="claim-review"]').focused);
  view.destroy();
});

test("the production source panel selects the linked call, including when reused", () => {
  installFakeDOM(); const root=document.createElement("div"), run=record(), bus=new SelectionBus();
  const view=mountResearchJourney(root,{run,problem:null,bus,sharedParams:{},panels:[callsPanel]});
  for(const [id, tool] of [["failed","solve"],["refused","fit"]]) {
    press(root,"Overview"); press(root,`${id} · ${tool}`);
    const selected=root.querySelector(".rw-viewer").querySelector(".is-selected");
    assert.equal(selected.dataset.callId,id); assert.equal(selected.scrolledIntoView,true);
    const filter=root.querySelector('[aria-label="Filter calls"]');
    filter.value="export"; filter.dispatch("input");
    press(root,"Back to result");
  }
  view.destroy();
});

test("new evaluation metadata causes an update while identical heartbeats do not", () => {
  const run=record(); const before=journeyRevision(run,"question");
  assert.equal(journeyRevision({...run},"question"),before);
  assert.notEqual(journeyRevision({...run,validation:{caseID:"new-evaluation"}},"question"),before);
});
