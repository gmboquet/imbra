import assert from "node:assert/strict";
import test from "node:test";
import {installFakeDOM} from "./dom-fixture.mjs";
import {mountDatasetConnections} from "../dist/src/project-dataset-connections-view.js";
function dom(){const {FakeElement}=installFakeDOM();FakeElement.prototype.contains=function(node){for(let n=node;n;n=n.parentElement)if(n===this)return true;return false;};
 const set=FakeElement.prototype.setAttribute;FakeElement.prototype.setAttribute=function(key,value){set.call(this,key,value);if(key.startsWith("data-"))this.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=String(value);};
 class Input extends FakeElement{};globalThis.HTMLInputElement=Input;
 document.createElement=tag=>{const e=tag==="input"?new Input(tag):new FakeElement(tag);e.tagName=tag.toUpperCase();return e;};return document.createElement("div");}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const find=(host,label)=>host.querySelector(`[aria-label="${label}"]`);
const button=(host,label)=>host.querySelectorAll("button").find(n=>n.textContent===label);
const type=(host,label,value)=>{const field=find(host,label);assert.ok(field,label);field.value=value;field.dispatch("input");return field;};
const config={label:"Saved team",protocol:"slack",enabled:true,options:{team:"T1",app:"A1",channel:"C1",bot:"B1",users:["U1"]}};
let scope=0;
function setup(overrides={}){const host=dom(),rows=[],calls=[];const context={endpoint:"https://workspace.example",project:`project-${++scope}`,policy:{principal:"owner",account:{account:"account"},can_manage:true,can_dispatch:true,extensions:{"imbra.workspace:capabilities":["project-dataset-connections-v1"]}},plan:{},dirty:false};
 const transport={prepareDatasetConnectionSave:v=>structuredClone(v),datasetConnections:async()=>({project:context.project,connections:structuredClone(rows),can_manage:true}),saveDatasetConnection:async(project,id,body)=>{calls.push(structuredClone(body));const connection={id,revision:body.expected_revision+1,config:body.config,local_principal:"owner",credential_status:"stored",last_test:null,mode:"synthetic"};rows.splice(0,rows.length,connection);return{project,request:body.request,connection,removed:false};},removeDatasetConnection:async()=>{},testDatasetConnection:async()=>{},datasetConnectionStatus:async()=>{},...overrides};
 const controller=mountDatasetConnections(host,transport,context,()=>{});return{host,controller,transport,context,calls,rows};}
function fill(host){type(host,"Connection name","Team");type(host,"Slack team ID","T1");type(host,"Slack app ID","A1");type(host,"Slack channel ID","C1");type(host,"Slack bot ID","B1");type(host,"Allowed Slack user IDs (one per line)","U1");type(host,"Slack bot token","synthetic-private-token");type(host,"Slack signing secret","synthetic-private-signing");}
test("actual form keeps edits, credentials and caret across a failed save and same-project redraw",async()=>{
 const s=setup({saveDatasetConnection:async()=>{throw Object.assign(new Error("Invalid channel"),{status:400});}});await tick();assert.equal(s.host.querySelector("details").open,false);button(s.host,"Add collaborator").dispatch("click");assert.equal(s.host.querySelector("form").scrolledIntoView,true);assert.equal(document.activeElement,find(s.host,"Connection name"));fill(s.host);const name=find(s.host,"Connection name");name.focus();name.setSelectionRange(2,3);s.host.querySelector("form").dispatch("submit");await tick();
 assert.equal(find(s.host,"Connection name").value,"Team");assert.equal(find(s.host,"Slack bot token").value,"synthetic-private-token");assert.equal(document.activeElement,find(s.host,"Connection name"));assert.equal(document.activeElement.selectionStart,2);assert.match(s.controller.error,/Invalid channel/);assert.notEqual(s.host.querySelector("form").scrolledIntoView,true);assert.equal(s.host.querySelector("details").open,true);assert.equal(localStorage.length,0);
 const next=document.createElement("div");assert.equal(mountDatasetConnections(next,s.transport,s.context,()=>{}),s.controller);assert.equal(find(next,"Slack bot token").value,"synthetic-private-token");
});
test("actual save clears private fields, renders the exact untested revision and performs no test or send",async()=>{
 const s=setup({testDatasetConnection:async()=>assert.fail("Save must not test or dispatch")});await tick();button(s.host,"Add collaborator").dispatch("click");fill(s.host);s.host.querySelector("form").dispatch("submit");await tick();assert.equal(s.calls.length,1);assert.equal(s.calls[0].expected_revision,0);assert.equal(s.controller.rows[0].revision,1);assert.equal(s.controller.rows[0].last_test,null);assert.equal(find(s.host,"Slack bot token"),null);assert.equal(localStorage.length,0);assert.ok(button(s.host,"Test collaborator"));
});
test("changing project scope discards unsaved private form state",async()=>{
 const s=setup();await tick();button(s.host,"Add collaborator").dispatch("click");fill(s.host);const next=document.createElement("div");mountDatasetConnections(next,s.transport,{...s.context,project:"other-project"},()=>{});await tick();assert.equal(s.controller.active,false);assert.equal(s.controller.draft.token,"");assert.equal(find(next,"Slack bot token"),null);
});


test("Cancel clears draft guidance and Remove confirmation focuses Keep without deleting",async()=>{
 const s=setup({removeDatasetConnection:async()=>assert.fail("Opening confirmation cannot delete")});await tick();button(s.host,"Add collaborator").dispatch("click");fill(s.host);s.host.querySelector("form").dispatch("submit");await tick();
 button(s.host,"Edit collaborator").dispatch("click");type(s.host,"Connection name","Keep my draft");s.controller.edit();assert.match(s.controller.notice,/current changes are kept/);
 assert.equal(button(s.host,"Remove…").disabled,true);button(s.host,"Cancel edit").dispatch("click");assert.equal(s.controller.notice,"");assert.equal(s.host.querySelector("form"),null);
 button(s.host,"Remove…").dispatch("click");assert.equal(document.activeElement,button(s.host,"Keep collaborator"));assert.ok(button(s.host,"Remove collaborator"));assert.equal(s.controller.rows.length,1);
});
