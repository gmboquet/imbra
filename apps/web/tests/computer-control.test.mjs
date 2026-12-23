import test from 'node:test';import assert from 'node:assert/strict';
import { computerState } from '../dist/src/computer-control.js';
const live={runId:'a',pause:'running',canPause:true,kind:'text',canSteer:true,waiting:0};
const event=(sequence,event_type,payload,subject_id='a')=>({sequence,event_type,payload,subject_id,occurred_at:'2026-11-14T05:00:00Z'});
test('computer status is scoped to active run and never treats execution as verified success',()=>{
 const events=[event(1,'tool_call',{name:'agent_s__propose',input:{instruction:'Browse Zero2x'}}),event(2,'tool_result',{name:'agent_s__propose',output:JSON.stringify({status:'proposed',application_id:'com.apple.Safari',action:'pyautogui.click(5, 6)'})})];
 let s=computerState(events,[],live);assert.equal(s.status,'proposed');assert.equal(s.application,'com.apple.Safari');
 assert.equal(computerState(events,[],{...live,runId:'other'}).live,null);
 assert.equal(computerState(events,[],null).status,'idle');
 events.push(event(3,'tool_result',{name:'agent_s__execute',output:'{"status":"executed"}'}));
 assert.equal(computerState(events,[],live).status,'executed');
 events.push(event(4,'tool_result',{name:'agent_s__execute',isError:true,output:'invalid'}));assert.equal(computerState(events,[],live).status,'failed');
});
test('approval waiting and paused state retain the exact live run target',()=>{
 const s=computerState([], [{command_id:'a',action:'MCP agent_s/execute',reason:'exact action'}],{...live,pause:'paused'});
 assert.equal(s.status,'approval');assert.equal(s.live.runId,'a');assert.equal(s.live.pause,'paused');
});

import { installFakeDOM } from './dom-fixture.mjs';
installFakeDOM();
const { renderComputerControl } = await import('../dist/src/computer-control-view.js');
test('view sends pause, resume and stop to the displayed run and disables disconnected controls',async()=>{
 const host=document.createElement('div'), sent=[];
 const state={status:'proposed',application:'com.apple.Safari',action:'<script>unsafe</script>',instruction:'Inspect Zero2x',observedAt:null,live};
 renderComputerControl(host,state,true,async(type,id)=>{sent.push([type,id]);});
 const buttons=host.querySelectorAll('button');
 buttons[0].dispatch('click');await new Promise(r=>setImmediate(r));
 renderComputerControl(host,{...state,live:{...live,pause:'paused'}},true,async()=>{});
 buttons[0].dispatch('click');await new Promise(r=>setImmediate(r));
 buttons[1].dispatch('click');await new Promise(r=>setImmediate(r));
 assert.deepEqual(sent,[['run.pause','a'],['run.resume','a'],['run.stop','a']]);
 assert.equal(host.querySelector('pre').textContent,state.action);
 renderComputerControl(host,state,false,async()=>{});assert.equal(buttons[1].disabled,true);
});


test('ordinary chats leave the status bar alone and finished computer runs release their controls', () => {
 const footer=document.createElement('footer'), connection=document.createElement('p');
 footer.append(connection);
 const ordinary=computerState([event(1,'tool_call',{name:'read'})],[],live);
 const active=computerState([event(2,'tool_call',{name:'agent_s__propose',input:{instruction:'Inspect the app'}})],[],live);
 renderComputerControl(footer,ordinary,true,async()=>{});
 assert.deepEqual([...footer.children],[connection]);
 renderComputerControl(footer,active,true,async()=>{});
 const pause=footer.querySelector('button');
 assert.ok(pause); assert.ok(!footer.querySelector('details').open);
 renderComputerControl(footer,active,true,async()=>{});
 assert.equal(footer.querySelector('button'),pause);
 renderComputerControl(footer,computerState([],[],null),true,async()=>{});
 assert.deepEqual([...footer.children],[connection]);
});

test('stop dispatches once even while pause is unacknowledged', async () => {
  const footer = document.createElement('footer');
  const state = computerState([event(1, 'tool_call', { name: 'agent_s__execute' })], [], live);
  const pending = new Map();
  const sent = [];
  renderComputerControl(footer, state, true, (type, runId) => {
    sent.push([type, runId]);
    return new Promise((resolve, reject) => pending.set(type, { resolve, reject }));
  });
  const [pause, stop] = footer.querySelectorAll('button');
  pause.dispatch('click');
  assert.equal(pause.disabled, true);
  assert.equal(stop.disabled, false);
  stop.dispatch('click');
  stop.dispatch('click');
  assert.deepEqual(sent, [['run.pause', 'a'], ['run.stop', 'a']]);
  assert.equal(stop.disabled, true);
  pending.get('run.pause').reject(new Error('Pause superseded'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(footer.querySelector('.computer-control-error').textContent, '');
  assert.equal(stop.disabled, true);
  pending.get('run.stop').reject(new Error('Connection lost'));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(footer.querySelector('.computer-control-error').textContent);
  assert.equal(stop.disabled, false);
});
