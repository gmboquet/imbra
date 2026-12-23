import test from 'node:test';
import assert from 'node:assert/strict';
import { computerState } from '../dist/src/computer-control.js';
const live={runId:'run-a',pause:'running',canPause:true,kind:'text',canSteer:true,waiting:0};
const e=(sequence,type,payload,run='run-a')=>({sequence,event_type:type,subject_id:run,payload,occurred_at:`time-${sequence}`});
const observed=e(1,'tool_result',{name:'agent_s__propose',output:JSON.stringify({status:'proposed',application_id:'com.apple.Safari',action:'old action'})});
test('a new observation drops the superseded action while retaining the last actual app observation',()=>{
 const next=e(2,'tool_call',{name:'agent_s__propose',input:{instruction:'Inspect a different question'}});
 const state=computerState([observed,next],[],live);
 assert.equal(state.action,'');assert.equal(state.application,'com.apple.Safari');assert.equal(state.observedAt,'time-1');assert.equal(state.status,'observing');
});
test('explicit unknown app clears a previous app identity',()=>{
 const next=e(2,'tool_result',{name:'agent_s__execute',output:JSON.stringify({status:'executed',application_id:null})});
 const state=computerState([observed,next],[],live);
 assert.equal(state.application,null);assert.equal(state.observedAt,'time-2');assert.equal(state.status,'executed');
});
test('failed and legacy results do not re-date an older app observation',()=>{
 for (const output of ['invalid',JSON.stringify({status:'executed'})]) {
  const state=computerState([observed,e(2,'tool_result',{name:'agent_s__execute',output,isError:output==='invalid'})],[],live);
  assert.equal(state.observedAt,'time-1');assert.equal(state.application,'com.apple.Safari');
 }
});
test('another run and an ended run never acquire active controls',()=>{
 assert.equal(computerState([observed],[],{...live,runId:'other'}).live,null);
 assert.equal(computerState([observed],[],null).live,null);
});
