import { WorkbenchApp } from "../dist/src/app.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readModelTargets,validateModelTargets,readModelResponses,comparisonPosts,groupModelResponses,bindComparisonPosts,comparisonCandidates } from '../dist/src/model-comparison.js';
import { merge,readArchive } from '../dist/src/transcript-archive.js';
import { mountComparisonPicker,renderModelResponses } from '../dist/src/model-comparison-view.js';
import { installFakeDOM } from './dom-fixture.mjs';
const catalog={schema_version:'1.0.0',models:['Alpha','Beta','Gamma','Delta','Epsilon'].map(model=>({label:model,local:true,available_actions:[{operation:'chat',selection:{model}}]})),sources:[]};
const response=(name,index,status='queued')=>({run_id:`run-${name}`,target_index:index,model:name,label:name,provider:'local',model_connection:null,status,error:null,output:null});
const group=(status='queued')=>({schema_version:'1.0.0',parent_run_id:'run-parent',problem_id:'problem-one',command_id:'command-one',execution_order:'sequential',status,targets:[response('Alpha',0),response('Beta',1)]});
const event=(value,sequence)=>({event_type:'model_group.updated',event_id:`event-${sequence}`,stream_id:'stream',sequence,subject_id:value.parent_run_id,causation_id:value.command_id,occurred_at:`2026-09-14T00:00:0${sequence}Z`,payload:value});
const text=n=>(n.textContent??'')+(n.children??[]).map(text).join(' ');
const button=(n,label)=>n.querySelectorAll('button').find(b=>b.textContent===label);
test('comparison binds two to four unique current text targets and rejects image or stale revisions',()=>{
 assert.equal(validateModelTargets([{model:'Alpha'},{model:'Beta'}],catalog).length,2);
 for(const targets of [[],[{model:'Alpha'}],Array(5).fill({model:'Alpha'}),[{model:'Alpha'},{model:'Alpha'}],[{model:'Alpha'},{model:'image'}],[{model:'Alpha'},{model_connection_id:'removed',model_connection_revision:1}]]) assert.throws(()=>validateModelTargets(targets,catalog));
 assert.throws(()=>readModelTargets([{model:'Alpha',route:'cheap'},{model:'Beta'}]));
});
test('comparison picker preserves selected order, bounds selection, and Cancel does not apply',()=>{
 installFakeDOM();const root=document.createElement('div'),applied=[];let closed=0;
 const picker=mountComparisonPicker(root,{catalog:()=>catalog,selected:()=>[],apply:v=>applied.push(v),close:()=>closed++});picker.open();
 let inputs=root.querySelectorAll('input');assert.equal(button(root,'Use selected models').disabled,true);
 for(const index of [1,0,2,3]){inputs[index].checked=true;inputs[index].dispatch('change');}
 assert.equal(inputs[4].disabled,true);button(root,'Use selected models').dispatch('click');assert.deepEqual(applied[0],[{model:'Beta'},{model:'Alpha'},{model:'Gamma'},{model:'Delta'}]);assert.equal(closed,1);
 picker.open();inputs=root.querySelectorAll('input');inputs[0].checked=true;inputs[0].dispatch('change');button(root,'Cancel').dispatch('click');assert.equal(applied.length,1);
});
test('latest group snapshot survives archive reload and independent answers retain their run identity',()=>{
 const started=group('running');started.targets[0].status='running';const partial=group('partial');partial.targets[0].status='completed';partial.targets[0].output={artifact_id:'a'.repeat(64),media_type:'text/plain'};partial.targets[1].status='failed';partial.targets[1].error={code:'offline',message:'Beta is offline'};
 const before=comparisonPosts([event(started,1)]);const after=comparisonPosts([event(partial,2)]);let archive=merge({},'chat',before);archive=merge(archive,'chat',after);
 const restored=readArchive({getItem:()=>JSON.stringify(archive)}).chat;assert.equal(restored[0].modelResponses.status,'partial');
 const answer={...restored[0],modelResponses:undefined,postId:'reply-a',eventType:'assistant_text',summary:'Alpha answer',subjectId:'run-Alpha',problemId:'run-Alpha'};
 const displayed=groupModelResponses([...restored,answer]);assert.equal(displayed.length,1);assert.deepEqual(displayed[0].modelAnswers['run-Alpha'],['Alpha answer']);assert.equal(displayed[0].modelResponses.targets[1].error.message,'Beta is offline');
 assert.equal(comparisonPosts([{...event(partial,2),causation_id:'another-command'}]).length,0);
 const malformed=group();malformed.targets[1].run_id='run-Alpha';assert.equal(readModelResponses(malformed),null);
});
test('response cards show independent labels, queued cancellation and saved outputs without inventing success',()=>{
 installFakeDOM();const g=group('running');g.targets[0].status='completed';g.targets[0].output={artifact_id:'output-a',media_type:'text/plain'};
 const rendered=renderModelResponses(g,{'run-Alpha':['One answer']},(n,t)=>n.textContent=t,id=>`http://localhost/artifacts/${id}`);
 assert.match(text(rendered),/Alpha/);assert.match(text(rendered),/Beta/);assert.match(text(rendered),/Queued/);assert.match(text(rendered),/One answer/);
 assert.equal(button(rendered,'Stop all').dataset.stopModelRun,'run-parent');assert.equal(button(rendered,'Skip').dataset.stopModelRun,'run-Beta');assert.equal(button(rendered,'Stop'),undefined);
 assert.equal(rendered.querySelector('a').href,'http://localhost/artifacts/output-a');
});

test("stale polling and archive replay cannot resurrect completed model responses",()=>{
  const finished=group("completed");finished.revision=9;finished.created_at="2026-09-14T00:00:00Z";finished.targets.forEach(t=>t.status="completed");finished.targets[0].output={artifact_id:"output",media_type:"text/plain"};
  const stale=group("running");stale.revision=2;stale.created_at=finished.created_at;stale.targets[0].status="running";
  const posts=comparisonPosts([event(finished,99)],stale);assert.equal(posts[0].modelResponses.status,"completed");assert.equal(posts[0].modelResponses.targets[0].output.artifact_id,"output");
  const archive=merge(merge({},"chat",posts),"chat",comparisonPosts([event(stale,2)],stale));assert.equal(archive.chat[0].modelResponses.status,"completed");
  delete finished.revision;delete stale.revision;assert.equal(comparisonPosts([event(finished,99)],stale)[0].status,"completed");
});
test("snapshot-only reload recovers exact command ownership and newer interrupted snapshots",()=>{
  const snapshot=group("running");snapshot.revision=4;snapshot.created_at="2026-09-14T00:00:00Z";snapshot.targets[0].status="running";
  const recovered=comparisonPosts([],snapshot);assert.equal(recovered.length,1);assert.equal(recovered[0].occurredAt,snapshot.created_at);
  const stored={conversations:[{id:"mine",commandIds:["command-one"],problemIds:[]},{id:"other",commandIds:["command-other"],problemIds:[]}],projects:[]};
  const bound=bindComparisonPosts(stored,recovered);assert.deepEqual(bound.conversations[0].problemIds,["run-parent","run-Alpha","run-Beta"]);assert.deepEqual(bound.conversations[1].problemIds,[]);
  const ambiguous={...stored,conversations:[...stored.conversations,{id:"duplicate",commandIds:["command-one"],problemIds:[]}]};assert.equal(bindComparisonPosts(ambiguous,recovered),ambiguous);
  const restarted=structuredClone(snapshot);restarted.revision=5;restarted.status="stopped";restarted.targets.forEach(t=>{t.status="stopped";t.error={code:"interrupted",message:"Gateway restarted"};});
  assert.equal(comparisonPosts([event(snapshot,4)],restarted)[0].status,"stopped");
});

test("identical answers from different model runs survive archival",()=>{
 const base={postId:"one",author:"assistant",kind:"result",eventType:"assistant_text",summary:"Same answer",occurredAt:"2026-09-14T00:00:00Z",subjectId:"run-Alpha",problemId:"run-Alpha",parentProblemId:null,addressedTo:null,status:null};
 const archive=merge({},"chat",[base,{...base,postId:"two",subjectId:"run-Beta",problemId:"run-Beta"}]);assert.equal(archive.chat.length,2);
});

test("comparison checkbox Enter cannot implicitly send chat; Space and action-button Enter retain defaults",t=>{
 const {FakeElement}=installFakeDOM();const previousInput=globalThis.HTMLInputElement;globalThis.HTMLInputElement=FakeElement;t.after(()=>{if(previousInput===undefined)delete globalThis.HTMLInputElement;else globalThis.HTMLInputElement=previousInput;});const root=document.createElement("form");const picker=mountComparisonPicker(root,{catalog:()=>catalog,selected:()=>[],apply(){},close(){}});picker.open();
 const panel=root.querySelector("section"),input=root.querySelector("input");let prevented=0;
 panel.dispatch("keydown",{key:"Enter",target:input,preventDefault(){prevented++;}});assert.equal(prevented,1);assert.equal(Boolean(input.checked),false);
 panel.dispatch("keydown",{key:" ",target:input,preventDefault(){prevented++;}});assert.equal(prevented,1,"Space retains native checkbox toggle");
 panel.dispatch("keydown",{key:"Enter",target:button(root,"Use selected models"),preventDefault(){prevented++;}});assert.equal(prevented,1,"Apply keeps its native button action");
 panel.dispatch("keydown",{key:"Enter",target:button(root,"Cancel"),preventDefault(){prevented++;}});assert.equal(prevented,1,"Cancel keeps its native button action");
});
test("actual route menu marks only comparison selected when targets are active",()=>{
 installFakeDOM();document.addEventListener=()=>{};const root=document.createElement("main"),form=document.createElement("form"),pick=document.createElement("button"),list=document.createElement("ul");form.id="messenger-composer";pick.id="route-pick";list.id="route-options";list.hidden=true;form.append(pick,list);root.append(form);
 const app=Object.create(WorkbenchApp.prototype);Object.assign(app,{root,modelCatalog:catalog,chosenModel:"cheap",activeConversation:"chat",stored:{conversations:[{id:"chat",modelTargets:[{model:"Alpha"},{model:"Beta"}]}]},routeCandidates:()=>[{name:"cheap",where:"chosen-for-you",capabilities:[]},{name:"Alpha",where:"local",capabilities:[]}]});app.bindRoutePicker();pick.dispatch("click");
 const options=list.querySelectorAll(".route-option"),selected=options.filter(o=>o.getAttribute("aria-selected")==="true");assert.equal(selected.length,1);assert.equal(selected[0].dataset.model,"__compare__");
 list.hidden=true;app.stored.conversations[0].modelTargets=[];pick.dispatch("click");const single=list.querySelectorAll(".route-option").filter(o=>o.getAttribute("aria-selected")==="true");assert.equal(single.length,1);assert.equal(single[0].dataset.model,"cheap");
});

/*
 * Found on the sandbox daemon, 2026-09-28: at the standard chat detail the comparison post was dropped
 * as a runtime note, so each model's answer stood alone with its own verdict row, under the group's
 * own "All selected models finished."
 */
test("at the standard chat detail the answers are grouped under the comparison, with no line announcing they finished", async () => {
 installFakeDOM();
 const { renderMessengerView } = await import('../dist/src/messenger-view.js');
 const done = group('completed'); done.targets.forEach((target) => { target.status = 'completed'; });
 const [comparison] = comparisonPosts([event(done, 3)]);
 const post = (over) => ({ postId: over.postId, author: 'assistant', addressedTo: null, kind: 'utterance', status: null, occurredAt: '2026-09-14T00:00:04Z', parentProblemId: null, ...over });
 const posts = [
  post({ postId: 'ask', author: 'you', kind: 'draft_problem', eventType: 'problem.submitted', summary: 'Capital of France?', subjectId: 'run-parent', problemId: 'run-parent' }),
  comparison,
  post({ postId: 'a1', eventType: 'assistant_text', summary: 'Paris', subjectId: 'run-Alpha', problemId: 'run-Alpha' }),
  post({ postId: 'b1', eventType: 'assistant_text', summary: 'Paris, France', subjectId: 'run-Beta', problemId: 'run-Beta' }),
  post({ postId: 'end', author: 'Imbra', kind: 'result', eventType: 'run.finished', summary: 'All selected models finished.', subjectId: 'run-parent', problemId: 'run-parent' }),
 ];
 const root = document.createElement('div');
 renderMessengerView(root, [{ problemId: 'run-parent', posts, replies: [] }], [], { detail: 'standard', experience: 'simple' });
 const said = text(root);
 assert.match(said, /Alpha/); assert.match(said, /Beta/); assert.match(said, /Paris, France/);
 assert.doesNotMatch(said, /All selected models finished/);
 assert.doesNotMatch(said, /completed|Runs one model at a time/i, "a finished comparison is its answers");
});

/*
 * Found on 2026-09-29: a comparison's answers were folded into one card with nothing to press, so the
 * one message that asks several models the same question gave the router no verdict on any of them.
 */
test("each answer of a comparison is asked about on its own, and one already judged says so", async () => {
 installFakeDOM();
 const { renderMessengerView } = await import('../dist/src/messenger-view.js');
 const done = group('completed'); done.targets.forEach((target) => { target.status = 'completed'; });
 const [comparison] = comparisonPosts([event(done, 3)]);
 const post = (over) => ({ postId: over.postId, author: 'assistant', addressedTo: null, kind: 'utterance', status: null, occurredAt: '2026-09-14T00:00:04Z', parentProblemId: null, ...over });
 const posts = [
  post({ postId: 'ask', author: 'you', kind: 'draft_problem', eventType: 'problem.submitted', summary: 'Capital of France?', subjectId: 'run-parent', problemId: 'run-parent' }),
  comparison,
  post({ postId: 'a1', eventType: 'assistant_text', summary: 'Paris', subjectId: 'run-Alpha', problemId: 'run-Alpha' }),
  post({ postId: 'b1', eventType: 'assistant_text', summary: 'Lyon', subjectId: 'run-Beta', problemId: 'run-Beta' }),
  post({ postId: 'v1', author: 'Imbra', kind: 'result', eventType: 'feedback.verdict', summary: 'You said this did not answer.', subjectId: 'run-Beta', problemId: 'run-Beta' }),
  post({ postId: 'end', author: 'Imbra', kind: 'result', eventType: 'run.finished', summary: 'All selected models finished.', subjectId: 'run-parent', problemId: 'run-parent' }),
 ];
 const judged = [];
 const root = document.createElement('div');
 renderMessengerView(root, [{ problemId: 'run-parent', posts, replies: [] }], [], { detail: 'standard', experience: 'simple', judgeReply: (runId, delivered) => { judged.push([runId, delivered]); return true; } });
 const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
 const rows = every(root).filter((node) => (node.className ?? '').split(' ').includes('space-post-verdict'));
 assert.deepEqual(rows.map((row) => row.dataset.subjectId), ['run-Alpha', 'run-Beta'], 'one row under each answer, and none under the group');
 const pressed = (row) => every(row).filter((node) => String(node.tagName).toLowerCase() === 'button' && node.getAttribute('aria-pressed') === 'true').map((node) => node.textContent);
 assert.deepEqual(pressed(rows[0]), []);
 assert.deepEqual(pressed(rows[1]), ['Not what I asked'], 'the verdict on record is shown');
 every(rows[0]).find((node) => String(node.tagName).toLowerCase() === 'button' && node.textContent === 'Answered').dispatch('click');
 assert.deepEqual(judged, [['run-Alpha', true]]);
});

/*
 * Found on 2026-09-29: the composer's picker listed base2.5-coder:1.5b twice, once for a connection saved
 * for the local runtime and once for the runtime's own listing of it, which Resources draws as one row.
 */
test('a model reached two ways is offered once, by its saved connection, and a target naming the other way still counts',()=>{
 const managed={catalog_id:'m1',label:'base2.5-coder:1.5b',model:'base2.5-coder:1.5b',origin:'managed_connection',local:true,readiness:{state:'unknown'},
  available_actions:[{operation:'chat',selection:{model_connection_id:'connection-1',model_connection_revision:1}}],editable_connection:{connection_id:'connection-1',revision:1},related_catalog_ids:['m2']};
 const runtime={catalog_id:'m2',label:'base2.5-coder:1.5b',model:'base2.5-coder:1.5b',origin:'local_runtime',local:true,readiness:{state:'available'},
  available_actions:[{operation:'chat',selection:{model:'base2.5-coder:1.5b'}}],editable_connection:null,related_catalog_ids:['m1']};
 const other={catalog_id:'m3',label:'compact2:360m',model:'compact2:360m',origin:'local_runtime',local:true,readiness:{state:'available'},
  available_actions:[{operation:'chat',selection:{model:'compact2:360m'}}],editable_connection:null,related_catalog_ids:[]};
 const both={schema_version:'1.0.0',models:[managed,runtime,other],sources:[]};
 const offered=comparisonCandidates(both);
 assert.deepEqual(offered.map(row=>row.label),['base2.5-coder:1.5b','compact2:360m']);
 assert.deepEqual(offered[0].selection,{model_connection_id:'connection-1',model_connection_revision:1});
 assert.equal(validateModelTargets([{model:'base2.5-coder:1.5b'},{model:'compact2:360m'}],both).length,2);
});

/*
 * Found on 2026-09-29: the answers of two models were drawn above the question that asked for them. The
 * group is created a millisecond before the daemon records the question.
 */
test('a comparison is placed after the question that asked for it',()=>{
 const created='2026-09-28T21:57:11.401Z', asked='2026-09-28T21:57:11.402Z', first='2026-09-28T21:57:11.411Z';
 const value={...group('running'),created_at:created};
 const submitted={event_type:'problem.submitted',event_id:'event-q',stream_id:'stream',sequence:1,subject_id:value.parent_run_id,causation_id:value.command_id,occurred_at:asked,payload:{objective:'q'}};
 const updated={...event(value,2),occurred_at:first};
 assert.equal(comparisonPosts([submitted,updated])[0].occurredAt,first,'placed at its first event, which follows the question');
 assert.ok(comparisonPosts([submitted],value)[0].occurredAt>asked,'and with only a snapshot, just after the question');
});

// Found on 2026-09-29: an answer that failed said so on its card and again as a reply of its own after it.
test("a failed answer's error is said on its card, not again after it",()=>{
 const partial=group('partial');partial.targets[0].status='completed';partial.targets[1].status='failed';partial.targets[1].error={code:'model_response_failed',message:'Model returned an empty response.'};
 const [card]=comparisonPosts([event(partial,2)]);
 const post=(subjectId,eventType,summary)=>({...card,modelResponses:undefined,postId:`${subjectId}-${eventType}`,eventType,summary,subjectId,problemId:subjectId});
 const shown=groupModelResponses([card,post('run-Alpha','assistant_text','Alpha answer'),post('run-Beta','error','Model returned an empty response.')]);
 assert.deepEqual(shown.map(p=>p.eventType),['model_group.updated'],'the card alone, carrying the failure');
 assert.equal(shown[0].modelResponses.targets[1].error.message,'Model returned an empty response.');
 // An error the card has not recorded is still shown, since it would otherwise be said nowhere.
 const running=group('running');running.targets[1].status='running';
 const [live]=comparisonPosts([event(running,3)]);
 assert.deepEqual(groupModelResponses([live,post('run-Beta','error','Connection reset.')]).map(p=>p.eventType),['model_group.updated','error']);
});
// Found on 2026-10-01: an "answer" that was a tool call written as JSON carried no word that no tool ran,
// and another model's "Sent without tools" followed both cards as a message of its own.
test('what each compared run said besides its answer is on its own card, not after the comparison',()=>{
 installFakeDOM();const g=group('completed');g.targets[0].status='completed';g.targets[1].status='completed';
 const [card]=comparisonPosts([event(g,1)]);
 const said=(run,eventType,summary,extra={})=>({...card,modelResponses:undefined,postId:`${run}-${eventType}`,eventType,summary,subjectId:run,problemId:run,...extra});
 const posts=[card,
  said('run-Alpha','session.toolless',"Sent without tools: Alpha's window of 8,192 tokens is filled by the tools' own descriptions."),
  said('run-Alpha','assistant_text','Not mentioned.'),
  said('run-Beta','assistant_text','{"name": "earth_embedding"}'),
  said('run-Beta','run.finished','run.finished',{limitations:['The model described a call to earth_embedding instead of making one, so no tool ran.']})];
 // The transcript filters a satisfied run's bare end out first; its limitations are read from every post.
 const shown=groupModelResponses(posts.filter(p=>p.eventType!=='run.finished'),posts);
 assert.equal(shown.length,1,'nothing of either run follows the comparison');
 assert.deepEqual(shown[0].modelNotes['run-Alpha'],["Sent without tools: Alpha's window of 8,192 tokens is filled by the tools' own descriptions."]);
 assert.deepEqual(shown[0].modelNotes['run-Beta'],['The model described a call to earth_embedding instead of making one, so no tool ran.']);
 const rendered=renderModelResponses(shown[0].modelResponses,shown[0].modelAnswers,(n,t)=>n.textContent=t,null,undefined,shown[0].modelNotes);
 const cards=rendered.querySelectorAll('article');
 assert.match(text(cards[0]),/Sent without tools/);assert.doesNotMatch(text(cards[1]),/Sent without tools/);
 assert.match(text(cards[1]),/so no tool ran/);
});
// Found on 2026-10-01: a new chat opened from a comparison said "2 models · in turn" until something was typed,
// over a message that went to one model.
test("opening another conversation redraws the line under the box with that conversation's choices",()=>{
 installFakeDOM();document.addEventListener=()=>{};const root=document.createElement("main"),form=document.createElement("form"),pick=document.createElement("button"),list=document.createElement("ul");form.id="messenger-composer";pick.id="route-pick";list.id="route-options";list.hidden=true;form.append(pick,list);root.append(form);
 const app=Object.create(WorkbenchApp.prototype);
 Object.assign(app,{root,modelCatalog:catalog,chosenModel:null,activeConversation:"chat",unsavedPolicy:{},pending:null,conversationFilter:{},
  stored:{conversations:[{id:"chat",title:"Compared",participants:[],projectIds:[],updatedAt:"2026-10-01T00:00:00Z",unread:0,waiting:0,modelTargets:[{model:"Alpha"},{model:"Beta"}]}],projects:[]},
  preferences:{load:()=>({defaultModel:"cheap",defaultApprovalMode:"manual"})},gateway:{workspace:`route-line-${Math.random()}`},
  routeCandidates:()=>[{name:"cheap",where:"chosen-for-you",capabilities:[]}],
  renderConversations(){},renderMessenger(){},announce(){},loadPlanPosts(){},renderPlanBanner(){}});
 app.showRoute();
 assert.match(pick.textContent,/2 models/);
 app.openConversation(null);
 assert.doesNotMatch(pick.textContent,/2 models/,"the new chat's line is its own");
});
