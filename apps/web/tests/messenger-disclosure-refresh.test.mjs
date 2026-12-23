import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { renderMessengerView } from "../dist/src/messenger-view.js";
function fixture() {
  const {FakeElement}=installFakeDOM();
  // Native <details>.open reflects its attribute; model that behavior rather than a disconnected bag property.
  Object.defineProperty(FakeElement.prototype,"open",{configurable:true,get(){return this.getAttribute("open")!==null;},set(value){if(value)this.setAttribute("open","");else this.removeAttribute("open");}});
  const root=new FakeElement("div");
  const post=(id,run="run-a")=>({postId:id,subjectId:run,author:"you",addressedTo:null,summary:"Question "+id,kind:"message",eventType:"problem.submitted",status:null,occurredAt:"2026-09-13T00:00:00Z",manifest:"What the model was given\nUser message and selected instructions.",contextReceipt:{type:"snapshot",payload:{included:[],total_tokens:10}},configurationReceipt:{runId:run,agent:null,skills:[{id:"skill",name:"review",revision:1}]}});
  const render=posts=>renderMessengerView(root,[{problemId:"problem",posts,replies:[]}],[],{me:"you",experience:"simple"});
  const details=(id,key)=>{const row=root.querySelectorAll("li").find(n=>n.dataset.postId===id);return row?.querySelectorAll("details").find(n=>n.dataset.disclosureKey===key);};
  return {root,post,render,details};
}
test("passive transcript refresh keeps open context and nested material/size disclosures on the same DOM nodes",()=>{
  const f=fixture(), posts=[f.post("a"),f.post("b")];f.render(posts);
  const held=["context","context-materials","context-size"].map(key=>f.details("b",key));held.forEach(d=>{assert.ok(d);d.open=true;});
  for(let i=0;i<4;i++){f.render(posts);for(const [index,key] of ["context","context-materials","context-size"].entries()){assert.equal(f.details("b",key),held[index]);assert.equal(f.details("b",key).open,true);}}
  assert.equal(f.details("a","context").open,false);
});
test("new content keeps each message's expansion state and honors an explicit close",()=>{
  const f=fixture(), a=f.post("a"),b=f.post("b");f.render([a,b]);f.details("b","context").open=true;f.details("b","context-materials").open=true;
  f.render([{...a,summary:"Updated question"},b,f.post("c","run-c")]);assert.equal(f.details("b","context").open,true);assert.equal(f.details("c","context").open,false);
  f.details("b","context-materials").open=false;f.render([a,{...b,manifest:"Updated material receipt"}]);assert.equal(f.details("b","context").open,true);assert.equal(f.details("b","context-materials").open,false);
});
test("a different message or run never inherits another disclosure's open state",()=>{
  const f=fixture();f.render([f.post("a")]);f.details("a","context").open=true;
  f.render([f.post("b")]);assert.equal(f.details("b","context").open,false);
  f.details("b","context").open=true;f.render([f.post("b","different-run")]);assert.equal(f.details("b","context").open,false);
});


test("research activity keeps the user's expanded evidence open while progress changes", () => {
  const f = fixture(), run = "run-a";
  const work = [{ id: "a", tool: "bash", detail: "check", output: "saved evidence", outcome: "ok", occurredAt: "now" }];
  const render = () => renderMessengerView(f.root, [{ problemId: "problem", posts: [f.post("a")], replies: [] }], [],
    { me: "you", experience: "simple", liveRun: run, activity: new Map([[run, work]]) });
  const disclosure = key => f.root.querySelectorAll("details").find(d => d.dataset.disclosureKey === key);
  render(); disclosure("activity").open = true; disclosure("activity").dispatch("toggle"); disclosure("tool-result:a").open = true;
  work.push({ id: "b", tool: "read", detail: "metrics.json", output: "", outcome: "running", occurredAt: "later" });
  render(); assert.equal(disclosure("activity").open, true); assert.equal(disclosure("tool-result:a").open, true);
  disclosure("activity").open = false; render(); assert.equal(disclosure("activity").open, false);
});
