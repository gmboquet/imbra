import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * The connection line is a status region, so setting it is saying it.
 *
 * It was set on every read of the workbench, so "Connected to this machine." was announced again three
 * times in thirty-one seconds with nothing having changed.
 */

test("the connection line is written when what it says changes, and not otherwise", () => {
  const root = new FakeElement("main");
  const line = new FakeElement("p");
  line.id = "connection-state";
  root.append(line);
  let text = "";
  let writes = 0;
  Object.defineProperty(line, "textContent", { get: () => text, set: (value) => { writes += 1; text = value; } });
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { root, gateway: { where: "http://127.0.0.1:8732", sessionComplaint: null }, disconnectedBecause: null });

  app.showConnectionLine(true);
  app.showConnectionLine(true);
  app.showConnectionLine(true);
  assert.equal(text, "Connected");
  assert.equal(line.title, "Connected to http://127.0.0.1:8732. Durable chat health has not been checked.");
  assert.equal(writes, 1, "the same sentence was set, and so announced, on every read");

  app.showConnectionLine(false);
  app.showConnectionLine(false);
  assert.equal(writes, 2);
  assert.equal(text, "Chat offline");
  assert.match(line.title, /Not connected/);
  assert.match(line.getAttribute("aria-label"), /Your drafts are kept.*Connection details/);

  app.state = { session: { extensions: { "imbra.app:operational_health": {
    schema_version: "1.0.0", history: { state: "degraded", code: "event_history_corrupt" }, submission: { state: "blocked" },
  } } } };
  app.showConnectionLine(true); app.showConnectionLine(true);
  assert.equal(writes, 3); assert.equal(text, "Check connection");
  assert.match(line.title, /Connected.*chat submission is blocked/);
  assert.doesNotMatch(line.title, /Chat history and submission are ready/);
  app.state.session.extensions["imbra.app:operational_health"] = {
    schema_version: "1.0.0", history: { state: "ready" }, submission: { state: "ready" },
  };
  app.showConnectionLine(true); app.showConnectionLine(true);
  // All well: a word on the line and the sentence as its tooltip, rather than a line of diagnostics
  // under every screen saying that nothing is wrong.
  assert.equal(writes, 4); assert.equal(text, "Connected");
  assert.equal(line.dataset.state, "ready");
  assert.match(line.title, /Chat history and submission are ready/);
});


test("Settings says no more than the status line when all is well, and gives recovery only for a degraded service",()=>{
 const root=new FakeElement("main"),panel=new FakeElement("section"),heading=new FakeElement("h2"),line=new FakeElement("p");
 panel.id="panel-admin";panel.append(heading);line.id="connection-state";root.append(panel,line);
 const app=Object.create(WorkbenchApp.prototype);
 const health={schema_version:"1.0.0",history:{state:"ready",message:"Event history passed integrity and write-access checks.",recovery_action:"none"},submission:{state:"ready"}};
 Object.assign(app,{root,gateway:{where:"127.0.0.1:8732",sessionComplaint:null},disconnectedBecause:null,state:{session:{extensions:{"imbra.app:operational_health":health}}}});
 app.showConnectionLine(true);
 assert.equal(root.querySelector("#connection-health-advice").textContent,"","nothing to act on is not said");
 assert.equal(root.querySelector("#connection-health-advice").hidden,true);
 assert.match(root.querySelector("#connection-health-summary").textContent,/History: ready; submission: ready/);
 health.history={state:"degraded",message:"Event history out of sequence in \/Users\/private\/events.jsonl",recovery_action:"repair_history"};health.submission={state:"blocked"};
 app.showConnectionLine(true);
 assert.match(root.querySelector("#connection-health-advice").textContent,/needs attention/);
 assert.doesNotMatch(root.querySelector("#connection-health-advice").textContent,/Users|private/);
 assert.match(root.querySelector("#connection-health-summary").textContent,/History: degraded; submission: blocked/);
 app.state.session.extensions={};app.gateway.where="";app.showConnectionLine(true);
 // In the reader's words, not the daemon's spelling of the state.
 assert.match(root.querySelector("#connection-health-summary").textContent,/this workspace \(address not reported\).*History: not checked; submission: not checked/);
 assert.match(root.querySelector("#connection-health-advice").textContent,/not been published|has not published|was not reported/);
 assert.doesNotMatch(root.querySelector("#connection-health-advice").textContent,/needs attention/);
});


test("successful refresh clears only its resolved transport warning and preserves other errors and failed submission details",async()=>{
 const {GatewayError}=await import('../dist/src/gateway.js');
 const root=new FakeElement("main"),status=new FakeElement("p"),line=new FakeElement("p");
 status.id="application-status";line.id="connection-state";root.append(status,line);
 let failure=new GatewayError("The Imbra gateway could not be reached.",{code:"network_error"});
 const failedSubmission={state:"failed",run_id:null,message:"Prior submission was rejected"};
 const state={session:{extensions:{"imbra.app:submission":failedSubmission}}};
 const gateway={where:"127.0.0.1:8732",sessionComplaint:null,getWorkbench:async()=>{if(failure)throw failure;return state;},people:async()=>({people:[]}),work:async()=>({tasks:[],projects:[]}),resources:async()=>({resources:[]})};
 const app=Object.create(WorkbenchApp.prototype);
 Object.assign(app,{root,gateway,state,people:[],tasks:[],projects:[],resources:[],hasLoaded:true,statusTimer:null,reconnectTimer:null,reconnectDelay:0,render(){},renderMessenger(){},renderConversations(){},applyApprovalMode:async()=>{},scheduleReconnect(){}});
 await app.refresh(true);assert.match(status.textContent,/could not be reached/);assert.equal(status.dataset.noticeKind,"workbench-connection");
 failure=null;await app.refresh(true);assert.equal(status.textContent,"");assert.equal(status.classList.contains("error"),false);
 assert.equal(app.state.session.extensions["imbra.app:submission"],failedSubmission);
 app.announce("A scientific file could not be decoded.",true);await app.refresh(true);
 assert.equal(status.textContent,"A scientific file could not be decoded.");assert.equal(status.classList.contains("error"),true);
 failure=new GatewayError("The gateway did not answer in time.",{code:"timeout"});await app.refresh(true);
 app.announce("A newer unrelated error must remain.",true);failure=null;await app.refresh(true);
 assert.equal(status.textContent,"A newer unrelated error must remain.");
});


test("read-only import hides only the live research notice and restores its latest state", async () => {
  const { mountResearchRecordLoader } = await import("../dist/src/research-record-view.js");
  const root = new FakeElement("main"), research = new FakeElement("section"), activity = new FakeElement("section");
  const space = new FakeElement("div"), host = new FakeElement("div"), header = new FakeElement("div");
  research.id = "panel-research"; activity.id = "panel-activity"; space.id = "research-workspace"; host.id = "research-workbench";
  header.className = "workspace-pane-header"; space.append(host); research.append(header, space); root.append(research, activity);
  const app = Object.create(WorkbenchApp.prototype);
  const submission = {state:"failed", run_id:null, message:"First live rejection"};
  Object.assign(app, {root, state:{session:{extensions:{"imbra.app:submission":submission}}}});
  const messages=[];
  const loader=mountResearchRecordLoader(research,"record-notice-test",()=>{},text=>messages.push(text), imported=>app.renderSubmissionNotices(imported));
  app.researchRecordLoader=loader; app.renderSubmissionNotices();
  const notice=research.querySelector(".submission-notice"); assert.equal(notice.hidden,false);
  const input=research.querySelector('[aria-label="Open research run record"]');
  const raw=JSON.stringify({chain:[{call_id:"a",tool:"read_text"}], investigation:{version:1,read_only:true,run_id:"r",question:"Recorded question",status:"Recorded limitation",steps:[{id:"s",kind:"model_update",title:"Recorded update",public_text:"Recorded warning"}],assets:[]}});
  input.files=[{size:raw.length,name:"record.json",text:async()=>raw}]; input.dispatch("change");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(loader.hasRecord(),true); assert.equal(notice.hidden,true);
  assert.equal(activity.querySelector(".submission-notice").hidden,false);
  assert.equal(app.state.session.extensions["imbra.app:submission"],submission);
  submission.message="New live rejection while replay is open"; app.renderSubmissionNotices();
  assert.equal(notice.hidden,true); assert.match(notice.textContent,/New live rejection/);
  input.files=[{size:2,name:"broken.json",text:async()=>"{}"}]; input.dispatch("change");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(loader.hasRecord(),true); assert.equal(notice.hidden,true); assert.ok(messages.length>=2);
  const back=research.querySelectorAll("button").find(button=>button.textContent==="Back to live run"); back.dispatch("click");
  assert.equal(loader.hasRecord(),false); assert.equal(notice.hidden,false); assert.match(notice.textContent,/New live rejection/);
  loader.destroy();
});

test("a local research start page keeps imported records independent of the live workspace", async () => {
  const { mountResearchRecordLoader } = await import("../dist/src/research-record-view.js");
  const panel = new FakeElement("section"), body = new FakeElement("div"), live = new FakeElement("div");
  const header = new FakeElement("div");
  header.className = "workspace-pane-header";
  body.id = "research-workspace";
  live.id = "research-workbench";
  body.append(live);
  panel.append(header, body);
  const page = mountResearchRecordLoader(panel, "isolated", () => assert.fail("no requests"), () => {});
  page.setRun(false);
  assert.equal(page.showingHome(), true);
  assert.equal(live.hidden, true);
  assert.equal(panel.querySelectorAll(".study-action").length, 4);
  page.showWorkspace();
  assert.equal(live.hidden, false);
  page.setRun(true);
  panel.querySelectorAll("button").find(button => button.textContent === "All research").dispatch("click");
  assert.equal(page.showingHome(), true);
  assert.equal(page.hasRecord(), false);
  panel.querySelectorAll("button").find(button => button.textContent === "Back to live run").dispatch("click");
  assert.equal(live.hidden, false);
  page.destroy();
  assert.equal(panel.querySelector(".research-home"), null);
});
