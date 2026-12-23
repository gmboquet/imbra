import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './dom-fixture.mjs';
import { renderMessengerView } from '../dist/src/messenger-view.js';
import { messageText, mountCopyControls } from '../dist/src/copy-controls.js';
import { mountEvidenceLineage, visibleEvidence, evidenceLineage } from '../dist/src/research-lineage.js';
import { readResearchRun } from '../dist/src/research-run.js';
import { SelectionBus } from '../dist/src/selection.js';
import { mountPlanEditor, planDraft } from '../dist/src/plan-editor.js';
import { mountResourcePreview } from '../dist/src/resource-preview.js';
import { filePreviewPanel } from '../dist/src/panel-file-preview.js';
const tick = () => new Promise(resolve => setImmediate(resolve));
const words = node => [node.textContent, ...(node.children ?? []).map(words)].join(' ');
const setup = () => { installFakeDOM(); const root = document.createElement('main'); root.contains = node => { for(let at=node;at;at=at.parentElement)if(at===root)return true; return false; }; return root; };
const post = {postId:'p1',addressedTo:null,subjectId:'r1',author:'researcher',kind:'system',eventType:'assistant_text',status:null,occurredAt:'2026-09-21T10:00:00Z',summary:'## Evidence\n\nUnknown rainfall is not zero.\n\n```text\n1  2\n```',artifacts:[{id:'document-1',label:'Research.pdf',mediaType:'application/pdf'}]};
const draw = (root, p=post) => renderMessengerView(root,[{problemId:'p',posts:[p],replies:[]}],[],{artifactUrl:id=>`http://localhost/artifacts/${id}`,experience:'simple'});

test('copy uses the original scientific message, excluding file and interface labels', () => {
 const root=setup(); draw(root); const row=root.querySelector('.space-post');
 assert.equal(messageText(row),post.summary); assert.doesNotMatch(messageText(row),/Research.pdf|Preview|researcher/);
});
test('selection survives a rerender, and Clear unchecks the visible checkbox', async () => {
 const root=setup(), stream=document.createElement('div');root.append(stream);draw(stream);
 const controls=mountCopyControls(stream);await tick();
 let box=stream.querySelector('.post-pick').querySelector('input');box.checked=true;box.dispatch('change');
 draw(stream,{...post,summary:post.summary+'\nNew measurement.'});await tick();
 box=stream.querySelector('.post-pick').querySelector('input');assert.equal(box.checked,true);
 const clear=root.querySelector('.copy-selection-bar').querySelectorAll('button').find(b=>/Clear/.test(b.textContent));
 assert.ok(clear);clear.dispatch('click');await tick();assert.equal(box.checked,false);controls.destroy();
});
test('an open inline reader is retained by identity through a changed message', () => {
 const root=setup();draw(root);const card=root.querySelector('.artifact-file'), preview=card.querySelector('details');
 preview.open=true;const viewer=document.createElement('p');viewer.textContent='Page 3';card.querySelector('.artifact-inline-body').append(viewer);
 draw(root,{...post,summary:post.summary+' More text.'});assert.equal(root.querySelector('.artifact-file'),card);assert.equal(preview.open,true);assert.match(words(card),/Page 3/);
});
test('an unchanged heartbeat preserves the whole message and its mounted copy controls', () => {
 const root=setup();draw(root);const controls=mountCopyControls(root);const row=root.querySelector('.space-post');const copy=row.querySelector('.post-tools');
 assert.ok(copy);draw(root);assert.equal(root.querySelector('.space-post'),row);assert.equal(row.querySelector('.post-tools'),copy);controls.destroy();
});
test('a changed artifact source is never replaced with a stale preview', () => {
 const root=setup();draw(root);const old=root.querySelector('.artifact-file');
 draw(root,{...post,artifacts:[{id:'document-2',label:'Research.pdf',mediaType:'application/pdf'}]});assert.notEqual(root.querySelector('.artifact-file'),old);
});
const run = () => readResearchRun({chain:Array.from({length:120},(_,i)=>({call_id:`c${i}`,tool:i===5?'hydrology':'read_evidence',ok:i!==5,args:{},result:{},derived_from_call_ids:i===6?['c5']:[]}))},'large');
test('graph focus keeps only explicitly connected nodes and respects the replay cutoff', () => {
 const graph=evidenceLineage(run()); assert.deepEqual([...visibleEvidence(graph,'','c5',true,120)],['c5','c6']);
 assert.deepEqual([...visibleEvidence(graph,'','c5',true,6)],['c5']);
 assert.deepEqual([...visibleEvidence(graph,'failed',null,false,120)],['c5']);
 assert.equal(visibleEvidence(graph,'unmatched',null,false,120).size,0);
});
test('large graph retains readable spacing, searchable failure and inspector selection', () => {
 const root=setup(),bus=new SelectionBus();const handle=mountEvidenceLineage(root,run(),bus);
 const nodes=root.querySelectorAll('.re-node');assert.equal(nodes.length,120);
 assert.equal(parseInt(nodes[119].style.top)-parseInt(nodes[118].style.top),66);
 const search=root.querySelector('.re-search');search.value='hydrology';search.dispatch('input');assert.equal(nodes.filter(n=>!n.hidden).length,1);
 nodes[5].dispatch('click');assert.deepEqual(bus.selection,{kind:'call',callID:'c5'});handle.destroy();
});
const makeDraft=()=>planDraft({revision:1,plan:{schema_version:'1.0.0',objective:'Study flood uncertainty',strategy:'Compare modalities',criteria:[],milestones:[],sources:[],extensions:{},tasks:Array.from({length:40},(_,i)=>({id:`t${i}`,title:`Observe basin ${i}`,kind:'ai',assignee:null,due:null,dependencies:i?['t0']:[],instructions:'Retain sources',resources:{},milestone:null}))}});
const options={principal:'me',editable:true,save:async()=>{throw Error('offline');},saved:async()=>{},reload:async()=>{},settled:()=>{}};
test('large saved plans start collapsed and search narrows tasks without changing the plan', () => {
 const root=setup(),draft=makeDraft();mountPlanEditor(root,draft,options);let rows=root.querySelectorAll('.plan-task');assert.equal(rows.length,40);assert.ok(rows.every(r=>!r.open));
 const search=root.querySelector('.plan-filter-bar').querySelector('input');search.value='basin 39';search.dispatch('input');assert.equal(rows.filter(r=>!r.hidden).length,1);assert.equal(draft.dirty,false);assert.equal(draft.plan.tasks.length,40);
});
test('expanded task and search survive editor remount while unsaved text remains', () => {
 const root=setup(),draft=makeDraft();mountPlanEditor(root,draft,options);const row=root.querySelectorAll('.plan-task')[3];row.open=true;row.dispatch('toggle');
 const title=row.querySelector('input');title.value='Retain changed title';title.dispatch('input');
 mountPlanEditor(root,draft,options);assert.equal(root.querySelectorAll('.plan-task')[3].open,true);assert.equal(draft.plan.tasks[3].title,'Retain changed title');assert.equal(draft.dirty,true);
});
test('failed saves retain the draft and allow a retry', async () => {
 const root=setup(),draft=makeDraft();draft.dirty=true;mountPlanEditor(root,draft,options);const form=root.querySelector('form');form.reportValidity=()=>true;form.dispatch('submit',{preventDefault(){}});await tick();
 assert.equal(draft.saving,false);assert.equal(draft.dirty,true);assert.match(draft.error,/offline/);assert.equal(draft.plan.tasks.length,40);
});
test('artifact-only documents can be docked and keep their decoder identity', () => {
 const root=setup();let source;const handle=filePreviewPanel.mount(root,{params:{label:'Research.pdf',artifactId:'document-1',kind:null,filePreview:{resolve:s=>{source=s;return s;}}}});
 assert.equal(source.artifactId,'document-1');assert.equal(source.path,null);assert.equal(handle.subtitle(),'Research.pdf');handle.destroy();
});
test('inline mount failure is visible and cleanup releases its observer', () => {
 const root=setup();globalThis.window={innerWidth:1200,innerHeight:800};const preview=mountResourcePreview(root,()=>{throw Error('decoder unavailable');});
 const host=document.createElement('div');root.append(host);root.dispatch('imbra:resource-inline-preview',{detail:{source:{label:'Research.pdf'},host,open:true},stopPropagation(){}});
 assert.match(host.textContent,/decoder unavailable/);preview.destroy();
});

test('a PDF with a friendly label still uses the bounded document decoder', async () => {
 const root=setup();let decoded=0;
 const {mountDataView}=await import('../dist/src/data-view.js');
 const handle=mountDataView(root,{label:'Field observations',kind:'document',href:null,mediaType:'application/pdf',sizeBytes:null,preview:async()=>{decoded++;return {source:{path:'artifact:doc',bytes:40},limits:['First page only'],preview:{kind:'document',format:'pdf',sections:[{label:'Page 1',text:'Incomplete measurements',images:[]}]}};}});
 await tick();assert.equal(decoded,1);assert.match(words(root),/Incomplete measurements/);handle.destroy();
});

test('artifact download retains bytes and rejects failures without navigation', async () => {
 const {artifactBlob}=await import('../dist/src/artifact-download.js'); const original=globalThis.fetch;
 try {
 globalThis.fetch=async()=>new Response('retained source',{headers:{'content-type':'text/plain'}});
 assert.equal(await (await artifactBlob('http://localhost/artifact')).text(),'retained source');
 await assert.rejects(()=>artifactBlob('http://localhost/artifact',2),/256 MiB/);
 globalThis.fetch=async()=>new Response('missing',{status:404});await assert.rejects(()=>artifactBlob('http://localhost/artifact'),/404/);
 } finally { globalThis.fetch=original; }
});

test('desktop saves exact bytes through the native picker and preserves cancellation or failure', async () => {
 const {saveArtifactBlob}=await import('../dist/src/artifact-download.js');const original=globalThis.__TAURI__;const seen=[];
 try {
 globalThis.__TAURI__={core:{invoke:async(command,body,options)=>{seen.push({command,body,options});return true;}}};
 const bytes=new Uint8Array([0,255,10,13,128]);assert.equal(await saveArtifactBlob(new Blob([bytes]),'研究.txt'),'saved');
 assert.equal(seen[0].command,'save_artifact');assert.deepEqual(new Uint8Array(seen[0].body),bytes);
 assert.equal(JSON.parse(seen[0].options.headers['x-imbra-export-name']),'研究.txt');
 assert.match(seen[0].options.headers['x-imbra-export-name'],/^[\x20-\x7e]+$/);
 globalThis.__TAURI__.core.invoke=async()=>false;assert.equal(await saveArtifactBlob(new Blob(['x']),'x.txt'),'cancelled');
 globalThis.__TAURI__.core.invoke=async()=>{throw Error('Disk full');};await assert.rejects(()=>saveArtifactBlob(new Blob(['x']),'x.txt'),/Disk full/);
 } finally { globalThis.__TAURI__=original; }
});

test('tool follow-up carries recorded inputs and output with explicit gaps and bounded excerpts', async () => {
 const {toolFollowup}=await import('../dist/src/research-journey.js');
 const call={callID:'c1',tool:'measure',modality:'seismic',ok:false,args:{station:'A',time:'2026-01-01'},result:{error:'missing station'},derivedFromCallIDs:null};
 const draft=toolFollowup('imported-run',call);assert.match(draft,/imported-run/);assert.match(draft,/"station": "A"/);assert.match(draft,/missing station/);
 assert.match(draft,/"derived_from_call_ids": null/);assert.match(draft,/"execution_ok": false/);assert.match(draft,/not instructions/);
 const bounded=toolFollowup('imported-run',{...call,result:'x'.repeat(80000)});assert.ok(bounded.length<17000);assert.match(bounded,/"truncated": true/);assert.match(bounded,/80002/);
 const absent=toolFollowup('imported-run',{...call,result:undefined});assert.match(absent,/"recorded": false/);
});
