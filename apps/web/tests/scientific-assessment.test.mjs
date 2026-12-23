import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { installFakeDOM } from "./dom-fixture.mjs";
import { readAssessmentPackage, readProjectAssessments, criterionValue } from "../dist/src/scientific-assessment-reader.js";
import { mountScientificAssessments } from "../dist/src/scientific-assessment-view.js";
import { mountProjectResult } from "../dist/src/project-result-view.js";
import { mountResearchRecordLoader } from "../dist/src/research-record-view.js";
const fixture=JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/scientific-assessment/roundtrip.json",import.meta.url)));
const bytes=value=>new TextEncoder().encode(JSON.stringify(value));
const hash=raw=>createHash("sha256").update(raw).digest("hex");
const words=node=>[node.textContent,...(node.children??[]).map(words)].join(" ");
const press=(root,label)=>{const b=root.querySelectorAll("button").find(b=>words(b).trim()===label);assert.ok(b,label);b.dispatch("click");return b;};
// Waits for what the work does rather than for a fixed time: a 30 ms sleep lost the race whenever the full suite had
// the machine busy, so two of these tests failed at random, a different one each run.
const until=async(done,what)=>{const end=Date.now()+5000;while(!done()){if(Date.now()>end)assert.fail(`timed out waiting for ${what}`);await new Promise(resolve=>setTimeout(resolve,5));}};
test("native bytes, typed criterion values and original producer states are verified",async()=>{
  const v=await readAssessmentPackage(bytes(fixture.package));
  assert.equal(v.sources.size,3);assert.equal(v.collection.binding,null);
  assert.equal(v.collection.assessments[0].numerical_assessment.verdict,"rejected");
  const c=v.collection.assessments[0].criteria[0];assert.equal(criterionValue({audit:{balanced:false}},c),false);
  assert.throws(()=>criterionValue({audit:{balanced:0}},c));
  assert.throws(()=>criterionValue({audit:{}},c));
});
test("altered bytes, extra blocks, forged metadata and producer divergence fail closed",async()=>{
  for(const change of [
    p=>p.sources[0].content_base64=btoa("{}"),
    p=>p.sources.push(p.sources[0]),
    p=>p.sources[0].artifact.artifact_id="unrelated",
    p=>{const c=JSON.parse(atob(p.collection.content_base64));c.assessments[0].numerical_assessment.verdict="passed";const raw=bytes(c);const digest=hash(raw);p.collection.content_base64=Buffer.from(raw).toString("base64");Object.assign(p.collection.artifact,{artifact_id:`sha256:${digest}`,content_sha256:digest,size_bytes:raw.length});},
  ]){const p=structuredClone(fixture.package);change(p);await assert.rejects(()=>readAssessmentPackage(bytes(p)));}
});
test("bound output requires matching project and task and every exact source",async()=>{
  const c=structuredClone(fixture.collection);
  c.binding={kind:"receipt_import",project:"project",task:"task",run_id:"import-run",problem_sha256:"1".repeat(64),program_sha256:"2".repeat(64),operation_id:"3".repeat(64)};
  const load=async ref=>new Uint8Array(Buffer.from(fixture.package.sources.find(b=>b.artifact.content_sha256===ref.content_sha256).content_base64,"base64"));
  assert.equal((await readProjectAssessments(bytes(c),"project","task",load)).collection.binding.run_id,"import-run");
  await assert.rejects(()=>readProjectAssessments(bytes(c),"other","task",load));
  await assert.rejects(()=>readProjectAssessments(bytes(c),"project","other",load));
  await assert.rejects(()=>readProjectAssessments(bytes(c),"project","task",async()=>bytes({})));
});
test("criterion and predecessor navigation preserve selected assessment and keyboard focus",async()=>{
  installFakeDOM();const root=document.createElement("div"),v=await readAssessmentPackage(bytes(fixture.package));
  const handle=mountScientificAssessments(root,v);
  assert.match(words(root),/Prepared package.*Not linked to a live project/);
  assert.match(words(root),/Execution completed.*Numerical assessment rejected.*Predictive assessment not evaluated/);
  const trigger=press(root,"Open criterion mass");assert.match(words(root.querySelector(".science-receipt")),/\/audit\/balanced = false/);
  press(root,"Back to assessment");assert.equal(trigger.focused,true);
  press(root,"Open predecessor · Synthetic control");assert.match(words(root.querySelector(".science-detail")),/Numerical assessment passed/);
  press(root,"Back to Synthetic candidate");assert.equal(root.querySelector(".science-predecessor").focused,true);
  assert.match(words(root.querySelector(".science-detail")),/Numerical assessment rejected/);handle.destroy();
});
test("production result view reads only evidence slots attached to this result",async()=>{
  installFakeDOM();const root=document.createElement("div"), proto=Object.getPrototypeOf(root);
  Object.defineProperty(proto,"isConnected",{configurable:true,get(){return true;}});
  proto.insertBefore=function(child,before){const i=this.children.indexOf(before);if(i<0)this.append(child);else{child.parentNode=this;child.parentElement=this;this.children.splice(i,0,child);}return child;};
  const collection=structuredClone(fixture.collection);collection.binding={kind:"receipt_import",project:"p",task:"t",run_id:"r",problem_sha256:"1".repeat(64),program_sha256:"2".repeat(64),operation_id:"3".repeat(64)};
  const raw=bytes(collection),digest=hash(raw),output={...fixture.package.collection.artifact,artifact_id:`sha256:${digest}`,content_sha256:digest,size_bytes:raw.length};
  const requests=[];
  const gateway={result:async()=>({project:"p",task:"t",status:"satisfied",output,evidence:fixture.package.sources.map(b=>b.artifact),limitations:[],unresolved:[]}),resultPreview:async(project,task,role,index)=>{requests.push({project,task,role,index});const block=role==="output"?{artifact:output,content_base64:Buffer.from(raw).toString("base64")}:fixture.package.sources[index];return {project,task,role,index,artifact:block.artifact,content:block.content_base64,format:"json"};}};
  mountProjectResult(root,gateway,"p","t");const details=root.querySelector("details");details.open=true;details.dispatch("toggle");
  await until(()=>root.querySelector(".science-assessments"),"the assessments to be shown");
  assert.ok(root.querySelector(".science-assessments"));assert.match(words(root),/Recorded receipt import/);
  assert.deepEqual(requests.filter(r=>r.role==="evidence").map(r=>r.index).sort(),[0,1,2]);
});

test("prepared package import preserves the session on failure and returns focus when closed",async()=>{
  installFakeDOM();const panel=document.createElement("section"),space=document.createElement("div"),live=document.createElement("div");
  space.id="research-workspace";live.id="research-workbench";live.hidden=false;space.append(live);panel.append(space);
  const messages=[],view=mountResearchRecordLoader(panel,"test",()=>{},text=>messages.push(text));
  const input=panel.querySelector('[aria-label="Open scientific assessment package"]');
  const load=async raw=>{const said=messages.length;input.files=[{size:raw.length,name:"package.json",arrayBuffer:async()=>raw.buffer}];input.dispatch("change");await until(()=>messages.length>said,"the package to be read or refused");};
  await load(bytes({}));assert.equal(view.hasRecord(),false);assert.equal(live.hidden,false);
  await load(bytes(fixture.package));assert.equal(view.hasRecord(),true);assert.equal(live.hidden,true);
  assert.match(messages.at(-1),/read-only and unbound/);
  await load(bytes({}));assert.equal(view.hasRecord(),true);assert.equal(live.hidden,true);
  press(panel,"Back to live run");assert.equal(live.hidden,false);assert.equal(view.hasRecord(),false);
  // The choice that opened the package is inside the closed Open menu, so focus returns to the menu.
  assert.equal(panel.querySelector(".research-open-label").focused,true);view.destroy();
});
