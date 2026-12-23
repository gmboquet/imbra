import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { mountResearchJourney } from "../dist/src/research-journey.js";
import { researchRunFromCalls } from "../dist/src/research-run.js";
import { SelectionBus } from "../dist/src/selection.js";
import { WorkbenchApp } from "../dist/src/app.js";

const call = {callID:"source-1",sequence:1,tool:"read",args:{},result:null,ok:true,startedAtSeconds:null,durationSeconds:null,phases:null,modality:null,derivedFromCallIDs:null,replay:null};
const run = () => researchRunFromCalls([call], "investigation-1");
function environment() {
  installFakeDOM();
  globalThis.window={localStorage:globalThis.localStorage,addEventListener(){},removeEventListener(){}};
}
function mount(record, workspace="research-a", extra={}) {
  const root=document.createElement("div"), bus=new SelectionBus();
  const bodies=new Map();
  const panels=["calls","questions","branches","project","seismic","geo-scene"].map(type=>({type,name:type,mount(body){bodies.set(type,body);body.append(document.createElement("input"));return {};}}));
  const view=mountResearchJourney(root,{run:record,problem:null,bus,panels,sharedParams:{workspace,...extra}});
  return {root,bus,view,bodies};
}

test("view and collapsed panels survive reopening without carrying a view into another run or workspace",()=>{
  environment();
  let current=mount(run());
  current.view.showPanel("calls","source-1");
  current.root.querySelector(".rw-navigation-toggle").dispatch("click");
  current.root.querySelector(".rw-context-toggle").dispatch("click");
  current.view.destroy();
  current=mount(run());
  assert.equal(current.root.querySelector(".rw-view-title").textContent,"calls");
  assert.equal(current.root.classList.contains("rw-navigation-closed"),true);
  assert.equal(current.root.classList.contains("rw-context-open"),true);
  current.view.destroy();
  current=mount(researchRunFromCalls([],"investigation-2"));
  assert.equal(current.root.querySelector(".rw-view-title").textContent,"Overview");
  current.view.destroy();
  current=mount(run(),"research-b");
  assert.equal(current.root.querySelector(".rw-view-title").textContent,"Overview");
  assert.equal(current.root.classList.contains("rw-context-open"),false);
  current.view.destroy();
});

test("closing context preserves selection and returning to a viewer preserves its unsaved input",()=>{
  environment();const current=mount(run());
  current.view.showPanel("calls","source-1");
  const sourceBody=current.bodies.get("calls");sourceBody.querySelector("input").value="working note";
  current.root.querySelector(".rw-context-toggle").dispatch("click");
  current.root.querySelector(".rw-context-close").dispatch("click");
  assert.deepEqual(current.bus.selection,{kind:"call",callID:"source-1"});
  assert.equal(document.activeElement,current.root.querySelector(".rw-context-toggle"));
  current.root.querySelector('[data-stage="overview"]').dispatch("click");
  current.view.showPanel("calls","source-1");
  assert.equal(current.bodies.get("calls"),sourceBody);
  assert.equal(sourceBody.querySelector("input").value,"working note");
  current.view.destroy();
});

test("questions and alternatives remain reachable before a run; unavailable capabilities are not offered",()=>{
  environment();const current=mount(null,"research-a",{questions:{list:async()=>[]},branches:{list:async()=>[]}});
  current.root.querySelector('[data-panel="questions"]').dispatch("click");
  assert.ok(current.bodies.has("questions"));
  current.root.querySelector('[data-panel="branches"]').dispatch("click");
  assert.ok(current.bodies.has("branches"));
  current.view.destroy();
  const unavailable=mount(null,"research-b");
  assert.equal(unavailable.root.querySelector('[data-panel="questions"]'),null);
  assert.equal(unavailable.root.querySelector('[data-panel="branches"]'),null);
  unavailable.view.destroy();
});

test("opening a spatial result selects the spatial group and keeps the exact call selection",()=>{
  environment();const current=mount(run());
  current.view.showPanel("geo-scene","source-1");
  assert.equal(current.root.querySelector('[data-stage="map"]').getAttribute("aria-pressed"),"true");
  assert.ok(current.bodies.has("geo-scene"));
  assert.deepEqual(current.bus.selection,{kind:"call",callID:"source-1"});
  current.view.destroy();
});

test("corrupt navigation preferences do not block the investigation",()=>{
  environment();localStorage.setItem("imbra.app:research-navigation:research-a","{invalid");
  const current=mount(run());assert.ok(current.root.querySelector('[data-stage="overview"]'));
  current.view.showPanel("calls","source-1");assert.ok(current.bodies.has("calls"));current.view.destroy();
});

test("project shortcuts reach the real editor; project gets the research canvas and files retain chat context",()=>{
  const app=Object.create(WorkbenchApp.prototype), revealed=[];
  app.revealPanel=(...args)=>revealed.push(args);
  app.showView("projects");assert.deepEqual(revealed,[["project",{conversationId:null,projectID:null}]]);
  app.activeConversation="conversation-1";app.showView("projects");
  assert.deepEqual(revealed[1],["project",{conversationId:"conversation-1",projectID:null}]);
  for(const mode of ["simple","expert"]){
    const views=[],panels=[];
    const host=Object.create(WorkbenchApp.prototype);
    Object.assign(host,{experienceMode:mode,showWorkbench(){},showView:name=>views.push(name),root:{querySelector:()=>null},workbench:{reveal:(...args)=>panels.push(args)}});
    host.revealPanel("project",{projectID:"project-1"});
    assert.deepEqual(views,["research"]);assert.deepEqual(panels,[["project",{projectID:"project-1"},{maximise:true}]]);
    views.length=0;host.revealPanel("file-preview",{source:"existing"});assert.deepEqual(views,["messenger"]);
  }
});


test("a narrow workspace starts with its evidence unobscured and respects an explicit navigator choice",()=>{
  environment();window.matchMedia=()=>({matches:true});
  let current=mount(run());
  assert.equal(current.root.classList.contains("rw-navigation-closed"),true);
  current.root.querySelector(".rw-navigation-toggle").dispatch("click");
  current.view.destroy();current=mount(run());
  assert.equal(current.root.classList.contains("rw-navigation-closed"),false);
  current.view.destroy();
});

test("long recorded plans remain available without flooding the overview",()=>{
  environment();const record=run();
  record.plan=Array.from({length:116},(_,i)=>({ordinal:i+1,text:`Recorded step ${i+1}`,state:"not_run",reason:"not executed",callIDs:[]}));
  const current=mount(record), plan=current.root.querySelector(".rw-recorded-plan");
  assert.equal(plan.open,false);assert.equal(plan.querySelectorAll(".rw-plan-step").length,116);
  plan.open=true;plan.dispatch("toggle");
  current.view.showPanel("calls");current.root.querySelector('[data-stage="overview"]').dispatch("click");
  assert.equal(current.root.querySelector(".rw-recorded-plan").open,true);current.view.destroy();
});

test("beside the chat the card's verdict row is marked redundant; on the Research tab it is the only one",()=>{
  environment();
  const root=document.createElement("div"), column=document.createElement("div"), workspace=document.createElement("div"), host=document.createElement("div");
  column.id="workbench-column";workspace.id="research-workspace";host.id="research-workbench";
  column.append(host);root.append(column,workspace);
  const app=Object.create(WorkbenchApp.prototype);
  Object.assign(app,{root,workspaceLayout:null,researchRecordLoader:undefined});
  // The transcript beside it already asks for the verdict under every reply, so the card's row is hidden by the stylesheet.
  app.placeResearch("messenger");
  assert.equal(host.dataset.besideChat,"true");
  assert.equal(host.parentElement,column);
  // Alone on the Research tab, the card's row is the only one on screen and stays.
  app.placeResearch("research");
  assert.equal(host.dataset.besideChat,undefined);
  assert.equal(host.parentElement,workspace);
  app.placeResearch("messenger");
  assert.equal(host.dataset.besideChat,"true");
});

test("the card's verdict row is its own class, not the inspector's verdict chip",()=>{
  environment();
  const root=document.createElement("div"), bus=new SelectionBus();
  const reply={runId:"investigation-1",model:"local",because:null,text:"Here is a phone.",picture:null,ended:null,verdict:null};
  const view=mountResearchJourney(root,{run:run(),problem:null,bus,panels:[],sharedParams:{workspace:"research-a"},reply,judgeReply:()=>undefined});
  const row=root.querySelector(".rw-reply-verdict");
  assert.ok(row,"the verdict row is on the reply card");
  assert.equal(row.classList.contains("rw-verdict"),false,"rw-verdict is the inspector's bordered chip; the row must not inherit it");
  const buttons=row.querySelectorAll(".rw-reply-verdict-button");
  assert.equal(buttons.length,2);
  assert.ok(buttons.every(b=>b.classList.contains("rw-button")&&!b.classList.contains("rw-verdict")));
  assert.ok(row.querySelector(".rw-reply-verdict-state"));
  view.destroy();
});
