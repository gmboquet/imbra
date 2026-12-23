import assert from "node:assert/strict";
import test from "node:test";
import { readCodingRun, readCodingRuns, readCodingActivity, codingActivityByRun, mergeCodingActivity } from "../dist/src/coding-work.js";
import { renderCodingRun, renderCodingHistory, renderCodingActivity } from "../dist/src/coding-work-view.js";
import { readCodeProjectDetail } from "../dist/src/team-execution.js";
import { mountTeamExecution } from "../dist/src/team-execution-view.js";
import { merge, readArchive } from "../dist/src/transcript-archive.js";
import { installFakeDOM } from "./dom-fixture.mjs";
import { codingRun, partialRun, unchangedRun, job, event, codingEvents } from "./coding-work-fixture.mjs";
import { projects, detail } from "./team-execution-fixture.mjs";
import { executionCatalog } from "./execution-fixture.mjs";
const text = n => [n.textContent, ...n.children.map(text)].join(" ");
const environment = { protocol: "imbra.execution/1", profile: "native", revision: "native-1", approval: "manual" };
test("coding receipts keep checked, partial, unchanged and not-evaluated independent acceptance distinct", () => {
  for (const row of [codingRun, partialRun, unchangedRun]) assert.deepEqual(readCodingRun(row), row);
  assert.equal(readCodingRuns(undefined), null);
  for (const bad of [{...codingRun,schema:"future"},{...codingRun,independentAcceptance:"passed"},{...codingRun,paths:[]},{...codingRun,checks:partialRun.checks},{...codingRun,terminal:"error"},{...unchangedRun,paths:["changed.py"]},
    {...codingRun,checks:[{...codingRun.checks[0],after:"f".repeat(64)}]}, {...codingRun,checkpoints:[{...codingRun.checkpoints[0],integrated:"bad"}]}]) assert.throws(()=>readCodingRun(bad));
  assert.throws(()=>readCodingRuns([codingRun,codingRun]));
});
test("optional malformed coding records do not hide valid history or project controls", () => {
  installFakeDOM();
  const parsed = readCodeProjectDetail({...detail,coding_runs:[{schema:"future"}]},detail.project.project_id);
  assert.equal(parsed.history,detail.history);
  assert.match(text(renderCodingHistory(parsed.coding_runs)),/unavailable or unsupported/);
  assert.equal(renderCodingHistory(undefined),null);
});
test("results render literal commands, manifests and checkpoints without promoting passing checks", () => {
  installFakeDOM();
  const row = renderCodingRun({...partialRun,summary:"<img src=x onerror=alert(1)>",checks:codingRun.checks});
  const shown=text(row);assert.match(shown,/Partial/);assert.match(shown,/Independent acceptance: not evaluated/);assert.match(shown,/Source manifest before/);assert.match(shown,/Git checkpoints/);
  assert.match(shown,/<img src=x/);assert.equal(row.querySelector("img"),null);
  assert.equal(row.querySelector("pre").tabIndex,0);
  assert.equal(row.querySelector("button"),null);
});
test("job state follows its own run and delegation, without treating tool success as process success", () => {
  const all=codingActivityByRun([...codingEvents,event(10,"tool_result",{name:"start_job",output:JSON.stringify(job)},"run-b")]);
  const a=all.get("run-a"), b=all.get("run-b");
  assert.equal(a.jobs.length,3);assert.equal(a.jobs[0].state,"exited");assert.equal(a.jobs[0].exit_code,1);assert.equal(a.jobs[1].state,"interrupted");assert.equal(b.jobs[0].state,"running");
  assert.equal(a.result.status,"partial");assert.equal(a.ended,true);assert.equal(b.ended,undefined);
  installFakeDOM();const shown=text(renderCodingActivity(a));assert.match(shown,/Earlier output was discarded/);assert.match(shown,/More output was available/);assert.match(shown,/run has ended/);assert.match(shown,/FAIL: empty input/);
});
test("state-only lists retain the prior excerpt with its original observation time",()=>{
  const initial=codingActivityByRun([codingEvents[0]]).get("run-a");
  const {output,next_cursor,output_lost,...state}=job;
  const fresh=codingActivityByRun([event(9,"tool_result",{name:"list_jobs",output:JSON.stringify([{...state,state:"exited",exit_code:0}])})]).get("run-a");
  const result=mergeCodingActivity(initial,fresh);
  assert.equal(result.jobs[0].output,output);assert.equal(result.jobs[0].outputObservedAt,initial.jobs[0].observedAt);assert.equal(result.jobs[0].state,"exited");
  assert.deepEqual(mergeCodingActivity(result,initial),result);
});
test("malformed, unsuccessful and oversized job output is explicit rather than a fabricated running job",()=>{
  for(const output of ["not JSON",JSON.stringify({...job,state:"success"}),JSON.stringify({...job,next_cursor:999}),JSON.stringify({...job,state:"exited"}),"x".repeat(60001)]){
    const r=codingActivityByRun([event(1,"tool_result",{name:"poll_job",output})]).get("run-a");assert.equal(r.jobsUnavailable,true);assert.equal(r.jobs.length,0);
  }
  const r=codingActivityByRun([event(1,"tool_result",{name:"poll_job",output:JSON.stringify(job),isError:true})]).get("run-a");assert.equal(r.jobs.length,0);
  assert.equal(readCodingActivity({jobs:[{}]}).jobsUnavailable,true);
  installFakeDOM();assert.doesNotThrow(()=>renderCodingActivity({jobs:null}));
});
test("coding results and job terminal observations survive archive reload and older event windows",()=>{
  const activity=codingActivityByRun(codingEvents).get("run-a");
  const post={postId:"question",subjectId:"run-a",occurredAt:"2026-10-27T04:59:00Z",summary:"Implement streaming reads",author:"you",eventType:"problem.submitted",kind:"draft_problem",codingActivity:activity};
  const first=merge({},"chat",[post]);const {codingActivity,...bare}=post;
  const replay=merge(first,"chat",[{...bare,codingActivity:codingActivityByRun([codingEvents[0]]).get("run-a")}]);
  const restored=readArchive({getItem:()=>JSON.stringify(merge(replay,"chat",[bare]))});
  assert.deepEqual(restored.chat[0].codingActivity,activity);
});
test("project editor restores a historical project without enabling execution or requiring specialists",async()=>{
  const {FakeElement}=installFakeDOM();FakeElement.prototype.showModal=function(){this.open=true;};FakeElement.prototype.close=function(){this.open=false;this.dispatch("close");};
  const root=new FakeElement("main"),button=new FakeElement("button");root.append(button);let selected=0;
  const controller=mountTeamExecution({root,button,gateway:{codeProjects:async()=>structuredClone(projects),codeProject:async()=>({...detail,coding_runs:[codingRun,partialRun,unchangedRun]})},
    conversation:()=>"existing-chat",supported:()=>true,environment:()=>environment,environments:()=>executionCatalog,models:()=>null,managed:()=>false,choosePrimary(){},chooseEnvironment(){selected++;},recentProject:()=>detail.project.project_id});
  await controller.open();await new Promise(r=>setTimeout(r,0));
  assert.equal(controller.enabled(),false);assert.equal(controller.prepare(new FormData()),null);assert.equal(button.textContent,"Code & projects");
  const dialog=root.querySelector("dialog");assert.match(text(dialog),/Primary only/);assert.match(text(dialog),/Coding runs/);
  const env=dialog.querySelectorAll("button").find(b=>b.textContent==="Choose execution environment in chat");env.dispatch("click");assert.equal(selected,1);assert.equal(controller.enabled(),false);
  await controller.open();const enabled=dialog.querySelector("input");enabled.checked=true;enabled.dispatch("change");const form=new FormData();const prepared=controller.prepare(form);
  assert.equal(prepared.value.mode,"single");assert.equal(prepared.value.project_id,detail.project.project_id);assert.equal(prepared.value.bindings,undefined);
});
