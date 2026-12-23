import assert from "node:assert/strict";
import test from "node:test";
import { readCodeProjects, readCodeProjectDetail, readTeamExecution, validateTeamRouting, bindingChoices } from "../dist/src/team-execution.js";
import { readTeamReceipt, teamReceiptsByRun, renderTeamReceipt } from "../dist/src/team-execution-receipt.js";
import { mountTeamExecution } from "../dist/src/team-execution-view.js";
import { WorkbenchApp } from "../dist/src/app.js";
import { HttpGateway } from "../dist/src/http-gateway.js";
import { EMPTY } from "../dist/src/completion-view.js";
import { merge, readArchive } from "../dist/src/transcript-archive.js";
import { installFakeDOM } from "./dom-fixture.mjs";
import { executionCatalog, installExecutionFixture } from "./execution-fixture.mjs";
import { projects, team, detail } from "./team-execution-fixture.mjs";
import { inspected } from "./code-project-state-fixture.mjs";
const environment = { protocol: "imbra.execution/1", profile: "native", revision: "native-1", approval: "manual" };
const cap = () => readCodeProjects(structuredClone(projects));
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
const text = n => [n.textContent, ...n.children.map(text)].join(" ");

test("capability and detail parsing fail closed and retain conflict receipts", () => {
  assert.deepEqual(readCodeProjectDetail(detail, "project-fixture"), detail);
  for (const raw of [null, {...projects, schema_version: "future"}, {...projects, team_execution: {...projects.team_execution, protocol: "future"}},
    {...projects, projects: [projects.projects[0], projects.projects[0]]}, {...projects, team_execution: {...projects.team_execution, default_token_budget: 5}}]) assert.throws(() => readCodeProjects(raw));
  assert.throws(() => readCodeProjectDetail(detail, "wrong-project"));
});
test("submission requires an available, current, isolated profile and bounded integer budget", () => {
  assert.deepEqual(readTeamExecution(team, cap(), environment, executionCatalog), team);
  for (const env of [{...environment, profile:"host", revision:"host-1"},{...environment, profile:"cloud", revision:"cloud-1"},{...environment,revision:"old"},{...environment,protocol:"unknown"}]) assert.throws(() => readTeamExecution(team, cap(), env, executionCatalog), /isolated/);
  for (const budget of [0, 999, 2000001, 1500.5, "60000", Infinity]) assert.throws(() => readTeamExecution({...team, token_budget:budget},cap(),environment,executionCatalog));
  assert.throws(() => readTeamExecution({...team,project_id:"removed"},cap(),environment,executionCatalog), /no longer/);
  assert.throws(() => readTeamExecution(team,null,environment,executionCatalog), /unavailable/);
});
test("different-model roles require three valid configured bindings and at least two pairs", () => {
  const a={provider:"configured-fixture-a",model:"model-a"},b={provider:"configured-fixture-b",model:"model-b"};
  const raw={...team,mode:"heterogeneous",bindings:{coder:a,tester:b,reviewer:a}};
  assert.deepEqual(readTeamExecution(raw,cap(),environment,executionCatalog),raw);
  assert.throws(()=>readTeamExecution({...raw,bindings:{coder:a,tester:a,reviewer:a}},cap(),environment,executionCatalog),/at least two/);
  assert.throws(()=>readTeamExecution({...raw,bindings:{coder:a}},cap(),environment,executionCatalog),/each role/);
  assert.throws(()=>readTeamExecution({...raw,bindings:{...raw.bindings,tester:{provider:"managed-secret",model:"model-b"}}},cap(),environment,executionCatalog));
  assert.throws(()=>readTeamExecution({...team,bindings:raw.bindings},cap(),environment,executionCatalog));
  assert.equal(bindingChoices(projects.team_execution,{models:[{origin:"managed_connection",source:{id:"configured-fixture-a"},model:"managed-only"}]}).length,2);
});
test("role menus lead with model names while preserving exact opaque provider bindings",()=>{
  const id="configured-"+"a".repeat(64),other="configured-"+"b".repeat(64);
  const c={...projects.team_execution,providers:[{provider:id,label:id,models:["clear-model"],local:false}]};
  const [row]=bindingChoices(c,null);assert.equal(row.label,"clear-model · Configured provider");assert.equal(row.provider,id);
  c.providers.push({...c.providers[0],provider:other,label:other});const rows=bindingChoices(c,null);assert.notEqual(rows[0].label,rows[1].label);assert.equal(rows[1].provider,other);
});

test("recipient, comparison, image and route intent is refused rather than silently discarded", () => {
  for (const k of ["persona","agent_id","model_targets","model_operation","route","attachments"]) {
    const form=new FormData();form.set(k,"explicit");assert.throws(()=>validateTeamRouting(form,team,false));assert.equal(form.get(k),"explicit");
  }
  const form=new FormData();form.set("model","explicit-model");validateTeamRouting(form,team,true);assert.equal(form.get("model"),"explicit-model");
  assert.throws(()=>validateTeamRouting(form,{...team,mode:"heterogeneous"},true),/configured primary/);
});

function editor(overrides={}) {
  const {FakeElement}=installFakeDOM();
  FakeElement.prototype.showModal=function(){this.open=true;};FakeElement.prototype.close=function(){this.open=false;this.dispatch("close");};
  const root=new FakeElement("main"),button=new FakeElement("button");button.isConnected=true;root.append(button);
  let conversation="chat-one",supported=true;
  const o={root,button,gateway:{codeProjects:async()=>structuredClone(projects),codeProject:async()=>structuredClone(detail),createCodeProject:async()=>({schema_version:projects.schema_version,project:{...projects.projects[0],project_id:"new-project"}})},
    conversation:()=>conversation,supported:()=>supported,environment:()=>environment,environments:()=>executionCatalog,models:()=>null,managed:()=>false,choosePrimary(){},...overrides};
  const controller=mountTeamExecution(o),dialog=root.querySelector("dialog");
  return {controller,dialog,root,button,o,conversation:v=>{conversation=v;controller.update();},supported:v=>{supported=v;},
    enable:()=>{const n=dialog.querySelector("input");n.checked=true;n.dispatch("change");},fields:()=>dialog.querySelector("fieldset"),
    form:()=>dialog.querySelector("form")};
}
test("editor is opt-in, per conversation; drafts survive close and newer edits survive acceptance",async()=>{
  const e=editor();assert.equal(e.controller.prepare(new FormData()),null);await e.controller.open();e.enable();
  const form=new FormData(),submitted=e.controller.prepare(form);assert.equal(JSON.parse(form.get("team_execution")).mode,"single");
  e.dialog.close();await e.controller.open();assert.equal(e.controller.enabled(),true);
  const budget=e.fields().querySelector("input");budget.value="75000";budget.dispatch("input");e.controller.accepted(submitted);assert.equal(e.controller.enabled(),true);
  const next=e.controller.prepare(new FormData());e.controller.accepted(next);assert.equal(e.controller.enabled(),false);
  e.enable();e.conversation("chat-two");assert.equal(e.controller.enabled(),false);e.conversation("chat-one");assert.equal(e.controller.enabled(),true);
  e.supported(false);assert.throws(()=>e.controller.prepare(new FormData()),/shared-chat/);
});
test("unknown create outcome blocks duplicate POST until a successful explicit refresh",async()=>{
  let posts=0,reads=0,failRefresh=false;
  const e=editor({gateway:{codeProjects:async()=>{reads++;if(failRefresh)throw Error("offline");return structuredClone(projects);},codeProject:async()=>detail,createCodeProject:async()=>{posts++;throw Error("lost response");}}});
  await e.controller.open();const f=e.form(),name=f.querySelector("input"),button=f.querySelector("button");name.value="Keep my title";name.dispatch("input");f.dispatch("submit");f.dispatch("submit");await tick();
  assert.equal(posts,1);assert.equal(name.value,"Keep my title");assert.equal(button.disabled,true);assert.match(text(e.dialog),/may have succeeded/);
  f.dispatch("submit");assert.equal(posts,1);failRefresh=true;await e.controller.reload();assert.equal(button.disabled,true);
  failRefresh=false;await e.controller.reload();assert.equal(button.disabled,false);assert.equal(posts,1);assert.equal(reads,3);
  f.dispatch("submit");await tick();assert.equal(posts,2);
});
test("project creation selects its exact ID without silently enabling a run, and history stays text",async()=>{
  const e=editor();await e.controller.open();const f=e.form();f.querySelector("input").value="Example";f.dispatch("submit");await tick();
  assert.equal(e.controller.enabled(),false);e.enable();assert.equal(e.controller.prepare(new FormData()).value.project_id,"new-project");
});
test("pending creation blocks the originating coding question and selects only the completed project",async()=>{
  let resolve;const e=editor({gateway:{codeProjects:async()=>structuredClone(projects),codeProject:async()=>structuredClone(detail),createCodeProject:()=>new Promise(r=>resolve=r)}});
  await e.controller.open();e.enable();const f=e.form();f.querySelector('input').value='New repository';f.dispatch('submit');e.dialog.close();
  assert.throws(()=>e.controller.prepare(new FormData()),/Creating repository/);
  e.conversation('chat-two');await e.controller.open();e.enable();assert.equal(e.controller.prepare(new FormData()).value.project_id,undefined);
  resolve({schema_version:projects.schema_version,project:{...projects.projects[0],project_id:'created-exact'}});await tick();
  assert.equal(e.controller.prepare(new FormData()).value.project_id,undefined);
  e.dialog.close();e.conversation('chat-one');assert.equal(e.controller.prepare(new FormData()).value.project_id,'created-exact');
});
test("an older runtime leaves ordinary chat available and explains missing support",async()=>{
  const e=editor({gateway:{codeProjects:async()=>{throw Error("404");}}});await e.controller.open();assert.equal(e.controller.prepare(new FormData()),null);assert.match(text(e.dialog),/updated runtime/);
});

test("application mounts one team control in the existing picker row",()=>{
  const {FakeElement}=installFakeDOM(),root=new FakeElement("main"),row=new FakeElement("div"),utilities=new FakeElement("div");
  row.className="messenger-route";utilities.id="composer-utilities";root.append(row,utilities);
  const app=Object.create(WorkbenchApp.prototype);Object.assign(app,{root,activeConversation:null,gateway:{},state:{session:{extensions:{}}}});
  app.bindTeamExecution();app.bindTeamExecution();assert.equal(row.children.length,2);assert.equal(row.children[0].id,"team-execution-pick");assert.equal(row.children[1].hidden,true);assert.equal(utilities.children.length,0);
});

test("actual submit transport carries frozen settings and exact primary; ordinary questions omit team fields",async()=>{
  const app=Object.create(WorkbenchApp.prototype),sent=[];
  Object.assign(app,{parameters:{costLimit:0},stored:{projects:[],conversations:[]},state:{session:{extensions:{},authority:{writable_scopes:["workspace:test"]}},problem:null,program:{revision:1}},
    gateway:{workspace:"team-test",submitProblem:async c=>{sent.push(c);return {command_id:c.command_id,state:"accepted"};}},teamExecution:{catalog:cap},busy(){},announce(){}});installExecutionFixture(app);
  const form=new FormData();form.set("objective","Implement the scientific parser");form.set("model","exact-primary");form.set("team_execution",JSON.stringify(team));form.set("execution_environment",JSON.stringify(environment));
  await app.submitProblem(form);assert.deepEqual(sent[0].payload.team_execution,team);assert.equal(sent[0].payload.model,"exact-primary");assert.equal(sent[0].payload.objective,form.get("objective"));
  form.set("route","cheap");await assert.rejects(app.submitProblem(form),/specific primary/);assert.equal(sent.length,1);form.delete("route");
  form.set("execution_environment", JSON.stringify({ ...environment, profile: "host", revision: "host-1" }));
  await assert.rejects(app.submitProblem(form), /isolated/);
  form.set("execution_environment", JSON.stringify(environment));
  app.state.session.extensions["imbra.app:execution_environments"].profiles[0].revision = "new-revision";
  await assert.rejects(app.submitProblem(form), /environment changed/);
  form.delete("team_execution");
  await assert.rejects(app.submitProblem(form), /environment changed/);
  assert.equal(sent.length, 1);
  form.set("execution_environment", JSON.stringify({ ...environment, revision: "new-revision" }));
  await app.submitProblem(form);assert.equal("team_execution" in sent[1].payload,false);
});
test("real composer binding refuses incompatible team routing before clearing text or files",async()=>{
  const e=editor(); const form=document.createElement("form"),input=document.createElement("textarea"),hint=document.createElement("p"),box=document.createElement("div");
  form.id="messenger-composer";input.id="messenger-input";input.maxLength=4000;hint.id="messenger-hint";box.id="completion-box";box.hidden=true;form.append(input,hint,box);e.root.append(form);
  const find=e.root.querySelector.bind(e.root);e.root.querySelector=s=>s.includes("[type=submit]")?null:find(s);
  const app=Object.create(WorkbenchApp.prototype),said=[];let sent=0;
  Object.assign(app,{root:e.root,experienceMode:"simple",completion:EMPTY,addressable:[],planPosts:[],parameters:{wallSeconds:60,confidenceTarget:0.5,requiresEvidence:false,costLimit:0},attachments:[],pendingImports:0,sending:false,connected:true,startingNew:false,chosenModel:"cheap",archive:{},conversationFilter:{},activeConversation:null,
    state:{session:{extensions:{},principal_id:"you",authority:{writable_scopes:["workspace:test"]}},program:{revision:1},problem:null},stored:{conversations:[],projects:[]},roster:()=>[],teamExecution:e.controller,gateway:{workspace:"team-composer-test"},
    showRoute(){},announce:s=>said.push(s),renderAttachments(){},renderConversations(){},renderMessenger(){},submitProblem:async()=>{sent++;return "command";}});
  installExecutionFixture(app);app.bindComposer();await e.controller.open();e.enable();e.dialog.close();input.value="Please implement the parser";form.dispatch("submit");
  assert.equal(sent,0);assert.equal(input.value,"Please implement the parser");assert.equal(e.controller.enabled(),true);assert.match(said.at(-1),/specific primary/);
  app.sending=true;app.runAccepted=true;form.dispatch("submit");assert.equal(sent,0);assert.equal(input.value,"Please implement the parser");assert.match(said.at(-1),/new question/);app.sending=false;
  app.durableChat={enabled:()=>true,send:()=>{sent++;},model:{}};form.dispatch("submit");assert.equal(sent,0);assert.equal(input.value,"Please implement the parser");assert.match(said.at(-1),/shared-chat/);
});
test("real composer Send and Enter preserve text and files while import is pending or failed",async()=>{
  let reject;const e=editor({gateway:{codeProjects:async()=>structuredClone(projects),codeProject:async()=>structuredClone(detail),inspectGitHubProject:async()=>structuredClone(inspected),importGitHubProject:()=>new Promise((_,r)=>reject=r)}});
  const form=document.createElement('form'),input=document.createElement('textarea'),hint=document.createElement('p'),box=document.createElement('div');
  form.id='messenger-composer';input.id='messenger-input';input.maxLength=4000;hint.id='messenger-hint';box.id='completion-box';box.hidden=true;form.append(input,hint,box);e.root.append(form);
  const find=e.root.querySelector.bind(e.root);e.root.querySelector=s=>s.includes('[type=submit]')?null:find(s);
  const app=Object.create(WorkbenchApp.prototype),said=[],attachments=[{path:'/fixture/trace.csv',name:'trace.csv',state:'ready'}];let sent=0;
  Object.assign(app,{root:e.root,experienceMode:'simple',completion:EMPTY,addressable:[],planPosts:[],parameters:{wallSeconds:60,confidenceTarget:0.5,requiresEvidence:false,costLimit:0},attachments,pendingImports:0,sending:false,connected:true,startingNew:false,chosenModel:null,archive:{},conversationFilter:{},activeConversation:null,
    state:{session:{extensions:{},principal_id:'you',authority:{writable_scopes:['workspace:test']}},program:{revision:1},problem:null},stored:{conversations:[],projects:[]},roster:()=>[],teamExecution:e.controller,gateway:{workspace:'team-composer-test'},
    showRoute(){},announce:s=>said.push(s),renderAttachments(){},renderConversations(){},renderMessenger(){},submitProblem:async()=>{sent++;return 'command';}});
  form.dispatchEvent=event=>form.dispatch(event.type);
  installExecutionFixture(app);app.bindComposer();await e.controller.open();
  const project=e.dialog.querySelector('section').querySelector('select');project.value='project-fixture';project.dispatch('change');
  const panel=e.dialog.querySelector('.team-github-import'),inspect=panel.querySelector('form'),repo=inspect.querySelector('input');repo.value='example/scientific-tools';repo.dispatch('input');inspect.dispatch('submit');await tick();
  panel.children.find(n=>n.tagName.toLowerCase()==='button').dispatch('click');e.enable();e.dialog.close();input.value='Implement the imported project';
  form.dispatch('submit');input.dispatch('keydown',{key:'Enter'});
  assert.equal(sent,0);assert.equal(input.value,'Implement the imported project');assert.deepEqual(app.attachments,[{path:'/fixture/trace.csv',name:'trace.csv',state:'ready'}]);assert.match(said.at(-1),/Importing repository/);assert.equal(e.controller.enabled(),true);
  reject(new Error('response lost'));await tick();input.dispatch('keydown',{key:'Enter'});
  assert.equal(sent,0);assert.equal(input.value,'Implement the imported project');assert.deepEqual(app.attachments,[{path:'/fixture/trace.csv',name:'trace.csv',state:'ready'}]);assert.match(said.at(-1),/may have succeeded/);
});
test("project HTTP creation posts once on a lost response; paths encode exact project identity",async()=>{
  globalThis.window={location:{href:"http://127.0.0.1:8910/"}};
  const calls=[];const held=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});if(init.method==="POST")throw new TypeError("network lost");return new Response(JSON.stringify(projects));};
  try{const g=new HttpGateway({baseURL:"http://127.0.0.1:8910/"});await assert.rejects(g.createCodeProject("local title"));assert.equal(calls.length,1);assert.deepEqual(JSON.parse(calls[0].init.body),{title:"local title"});await g.codeProject("name/with space");assert.match(calls[1].url,/name%2Fwith%20space$/);}finally{globalThis.fetch=held;}
});
test("recorded team settings stay tied to their run and survive bare archive replay",()=>{
  installFakeDOM();const receipt=readTeamReceipt(team);const map=teamReceiptsByRun([{event_type:"problem.submitted",subject_id:"old-run",payload:{team_execution:team}}],{...team,mode:"single",run_id:"new-run"});
  assert.equal(map.get("old-run").selection.mode,"same-model");assert.equal(map.get("new-run").selection.mode,"single");assert.equal(map.has("unrelated"),false);
  const post={postId:"post",subjectId:"old-run",occurredAt:"2026-10-23T00:00:00Z",summary:"Work",eventType:"problem.submitted",kind:"draft_problem",author:"you",teamReceipt:receipt};
  const first=merge({},"chat",[post]);const {teamReceipt,...bare}=post;const restored=readArchive({getItem:()=>JSON.stringify(merge(first,"chat",[bare]))});assert.deepEqual(restored.chat[0].teamReceipt,receipt);
  assert.match(text(renderTeamReceipt(receipt)),/60,000/);assert.match(text(renderTeamReceipt(readTeamReceipt({protocol:"future"}))),/unsupported/);
});
