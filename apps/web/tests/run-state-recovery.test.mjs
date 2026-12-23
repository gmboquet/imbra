import assert from 'node:assert/strict';
import test from 'node:test';
import {installFakeDOM} from './dom-fixture.mjs';
const {FakeElement}=installFakeDOM();
const {WorkbenchApp}=await import('../dist/src/app.js');
const {mountWorkbench}=await import('../dist/src/workbench-view.js');
globalThis.window??={};
window.addEventListener??=()=>{};window.removeEventListener??=()=>{};
Object.defineProperty(FakeElement.prototype,'options',{get(){return this.children.filter(x=>x.tagName==='option');},configurable:true});
const words=n=>n?[n.textContent,...(n.children??[]).map(words)].join(' '):'';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('pending and running results never claim an answer was completed or that evidence is absent',()=>{
  for(const status of ['pending','running','completed','failed']){
    const root=document.createElement('main');
    for(const id of ['result-status','limitations','evidence-list']){const el=document.createElement('div');el.id=id;root.append(el);}
    const app=Object.create(WorkbenchApp.prototype);
    Object.assign(app,{root,state:{execution:{status,run_id:'run-real',work:[]},problem:{problem_id:'problem-real'},result:{status:'insufficient',output:null,evidence:[],limitations:[],unresolved:[]}}});
    app.renderResult();
    const text=words(root);
    assert.doesNotMatch(text,/answered directly|Nothing was recorded as a limitation|produced no evidence artifacts/);
    if(status==='pending'||status==='running'){
      assert.equal(root.querySelector('#result-status').textContent,'awaiting result');
      assert.match(text,/still in progress/);assert.match(text,/recorded yet/);
    }else assert.match(text,/No verification was recorded/);
  }
});

test('the case refreshes during one run, preserves identical controls, and ignores replies after destruction',async()=>{
  const root=document.createElement('div');root.getBoundingClientRect=()=>({width:800,height:600,x:0,y:0,top:0,left:0});
  let calls=0,resolve;
  const options={run:null,problem:null,program:null,principals:[],addressable:[],workspace:'case-refresh-test',caseOf:()=>{calls++;return new Promise(done=>{resolve=done;});}};
  const workbench=mountWorkbench(root,options);
  const state=execution=>({case:{caseID:'case-one',question:'This run?',execution},scope:{kind:'mixed',run_id:'run-one',workspace_id:'workspace-one'}});
  resolve(state('running'));await tick();
  assert.match(words(root),/RUNNING/);
  const old=root.querySelector('.case-bar');
  workbench.updateRun(null,null);workbench.updateRun(null,null);assert.equal(calls,2,'overlapping refreshes are bounded');
  resolve(state('running'));await tick();assert.equal(root.querySelector('.case-bar'),old);
  workbench.updateRun(null,null);resolve(state('completed'));await tick();
  assert.match(words(root),/COMPLETED/);assert.doesNotMatch(words(root.querySelector('.case-bar')),/RUNNING/);
  workbench.updateRun(null,null);workbench.destroy();resolve(state('failed'));await tick();
  assert.equal(root.children.length,0,'late response did not recreate destroyed UI');
});


test('Context disclosure names its target and keeps its expansion state across navigation',async()=>{
 const {mountResearchJourney}=await import('../dist/src/research-journey.js');
 const {SelectionBus}=await import('../dist/src/selection.js');
 const {readResearchRun}=await import('../dist/src/research-run.js');
 const {readFileSync}=await import('node:fs');
 // A run with data to show: the context rail and the stage tabs belong to a run with evidence to arrange.
 const run=readResearchRun(JSON.parse(readFileSync(new URL('../../reference-fixtures/well-logs.reference.json',import.meta.url),'utf8')),'wells');
 const root=document.createElement('div');
 const view=mountResearchJourney(root,{run,problem:null,bus:new SelectionBus(),panels:[],sharedParams:{}});
 let toggle=root.querySelector('.rw-context-toggle');
 assert.equal(toggle.getAttribute('aria-controls'),root.querySelector('.rw-inspector').id);
 assert.equal(toggle.getAttribute('aria-expanded'),'false');
 toggle.dispatch('click');assert.equal(toggle.getAttribute('aria-expanded'),'true');
 root.querySelector('[data-stage="data"]').dispatch('click');toggle=root.querySelector('.rw-context-toggle');
 assert.equal(toggle.getAttribute('aria-expanded'),'true');toggle.dispatch('click');
 assert.equal(toggle.getAttribute('aria-expanded'),'false');view.destroy();
});
