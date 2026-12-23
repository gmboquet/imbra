import test from 'node:test';
import assert from 'node:assert/strict';
import { readModelCatalog, catalogPurpose, catalogRows, readModelSelection } from '../dist/src/model-catalog.js';
import { mountModelCatalog, readableTimes } from '../dist/src/model-catalog-view.js';
import { installFakeDOM } from './dom-fixture.mjs';
const entry = (overrides={}) => ({ catalog_id:'runtime/text',label:'Local text',model:'local-text',origin:'local_runtime',source:{kind:'local_runtime',id:'local-text',revision:null,path:null},protocol:'ollama',local:true,roles:['text'],capabilities:{input_modalities:['text'],output_modalities:['text'],tools:true,embeddings:false,context_window:null,basis:'runtime_reported'},readiness:{state:'available',basis:'runtime',summary:'Can answer text messages'},available_actions:[{operation:'chat',selection:{model:'local-text'}}],editable_connection:null,related_catalog_ids:[],...overrides });
const imageEntry = () => entry({catalog_id:'roster/picture',label:'Picture model',model:'picture',origin:'model_roster',roles:['image_generation'],available_actions:[{operation:'image_generation',selection:{model:'picture',model_operation:'image_generation'}}]});
const catalog = models => ({schema_version:'1.0.0',models,sources:[{kind:'local_runtime',state:'ok',count:models.length,summary:'Observed inventory'}]});
const text = n => (n.textContent??'')+(n.children??[]).map(text).join(' ');
const button = (n,label) => n.querySelectorAll('button').find(b=>b.textContent===label);
const settle = async()=>{for(let n=0;n<10;n++) await Promise.resolve();};
test('directory retains existing text, image and unbound specialist identities without inventing actions',()=>{
 const map=entry({catalog_id:'specialist/map',label:'Map reader',origin:'registered_artifact',roles:['map_digitization'],available_actions:[],readiness:{state:'unknown',basis:'registration',summary:'Registered specialist; no chat integration'}});
 const parsed=readModelCatalog(catalog([entry(),imageEntry(),map]));assert.equal(parsed.models.length,3);assert.deepEqual(parsed.models[1].available_actions[0].selection,{model:'picture',model_operation:'image_generation'});assert.equal(catalogPurpose(parsed.models[2]),'research');assert.equal(parsed.models[2].available_actions.length,0);
});
test('directory rejects mixed or malformed selections instead of falling through to another model',()=>{
 assert.throws(()=>readModelSelection({model:'one',model_connection_id:'two',model_connection_revision:1}));
 assert.throws(()=>readModelCatalog(catalog([entry({available_actions:[{operation:'chat',selection:{model_connection_id:'x',model_connection_revision:0}}]})])));
 assert.throws(()=>readModelCatalog(catalog([imageEntry(),imageEntry()])));
 const image=imageEntry();delete image.available_actions[0].selection.model_operation;assert.throws(()=>readModelCatalog(catalog([image])));
});
test('directory searches visible models and only dispatches server-owned actions; failed refresh retains the listing',async()=>{
 installFakeDOM();const root=document.createElement('section');let fail=false;const used=[];
 const map=entry({catalog_id:'map',label:'Map reader',roles:['map_digitization'],available_actions:[],readiness:{state:'unavailable',basis:'registration',summary:'Standalone specialist; no Imbra invocation'}});
 const view=mountModelCatalog(root,{list:async()=>{if(fail)throw new Error('Offline');return readModelCatalog(catalog([entry(),imageEntry(),map]));},add(){},manage(){},changed(){},use:(m,a)=>used.push([m.catalog_id,a]),chatAvailable:()=>true});await settle();
 assert.match(text(root),/Map reader/);assert.match(text(root),/Picture model/);assert.equal(root.querySelectorAll('button').filter(b=>b.textContent==='Use in chat').length,1);
 button(root,'Generate image').dispatch('click');assert.deepEqual(used,[['roster/picture',{operation:'image_generation',selection:{model:'picture',model_operation:'image_generation'}}]]);
 const search=root.querySelector('input');search.value='Map reader';search.dispatch('input');assert.match(text(root),/Standalone specialist/);assert.equal(button(root,'Use in chat'),undefined);
 fail=true;await view.refresh();assert.match(text(root),/Showing the last loaded directory/);assert.match(text(root),/Map reader/);
});

/*
 * Found live on 2026-09-25: Resources listed base3.6:27b twice — "Status unknown" from the configuration
 * beside "Available" from the local runtime — and three more models twice. Records that run the same
 * thing, or that the runtime relates, are one model to the person choosing one.
 */
test('records that select the same model, or that the runtime relates, are one row with the best-known readiness',async()=>{
 const configured=entry({catalog_id:'config/base',label:'base3.6:27b',model:'base3.6:27b',origin:'configured_provider',readiness:{state:'unknown',basis:'configuration',summary:'Not verified'},available_actions:[{operation:'chat',selection:{model:'base3.6:27b'}}]});
 const runtime=entry({catalog_id:'runtime/base',label:'base3.6:27b',model:'base3.6:27b',available_actions:[{operation:'chat',selection:{model:'base3.6:27b'}}]});
 const listed=entry({catalog_id:'runtime/vl',label:'vl',model:'vl',available_actions:[{operation:'chat',selection:{model:'vl'}}],related_catalog_ids:['roster/vl']});
 const role=entry({catalog_id:'roster/vl',label:'vl',model:'vl',origin:'model_roster',available_actions:[],related_catalog_ids:['runtime/vl']});
 const rows=catalogRows(readModelCatalog(catalog([configured,runtime,listed,role,imageEntry()])).models);
 assert.equal(rows.length,3);
 const localGroup=rows.find(r=>r.model.model==='base3.6:27b');
 assert.equal(localGroup.model.readiness.state,'available');assert.deepEqual(localGroup.members.map(m=>m.catalog_id).sort(),['config/base','runtime/base']);
 assert.equal(localGroup.model.available_actions.length,1,'one action, not one per record');
 installFakeDOM();const root=document.createElement('section');
 mountModelCatalog(root,{list:async()=>readModelCatalog(catalog([configured,runtime,listed,role,imageEntry()])),add(){},manage(){},changed(){},use(){},chatAvailable:()=>true});await settle();
 assert.equal(root.querySelectorAll('button').filter(b=>b.textContent==='Use in chat').length,2);
 assert.doesNotMatch(text(root),/Status unknown/);assert.match(text(root),/Text chat · 2/);
 // A specialist relates to its components as well; those are parts of it, not other sightings of it.
 const spec=(id,model,related)=>entry({catalog_id:id,label:model,model,origin:'registered_artifact',roles:['map_digitization'],available_actions:[],related_catalog_ids:related});
 assert.equal(catalogRows(readModelCatalog(catalog([spec('map','Map reader',['sam','dino']),spec('sam','sam2.1',['map']),spec('dino','dinov3',['map'])])).models).length,3);
});

/*
 * Found on 2026-09-29: a model saved as a connection to the local runtime, which also listed it, was one
 * row once the daemon related the two, with "Use in chat" twice, one per record.
 */
test('a model reached two ways offers one way to use it, the saved connection\'s, and can still be managed',async()=>{
 const saved=entry({catalog_id:'saved/coder',label:'coder',model:'coder',origin:'managed_connection',readiness:{state:'unknown',basis:'configuration',summary:'Configured'},editable_connection:{connection_id:'connection-1',revision:2},available_actions:[{operation:'chat',selection:{model_connection_id:'connection-1',model_connection_revision:2}}],related_catalog_ids:['runtime/coder']});
 const runtime=entry({catalog_id:'runtime/coder',label:'coder',model:'coder',available_actions:[{operation:'chat',selection:{model:'coder'}}],related_catalog_ids:['saved/coder']});
 const rows=catalogRows(readModelCatalog(catalog([saved,runtime])).models);
 assert.equal(rows.length,1);assert.equal(rows[0].model.readiness.state,'available');
 assert.deepEqual(rows[0].model.available_actions,[{operation:'chat',selection:{model_connection_id:'connection-1',model_connection_revision:2}}]);
 installFakeDOM();const root=document.createElement('section');const used=[];
 mountModelCatalog(root,{list:async()=>readModelCatalog(catalog([saved,runtime])),add(){},manage(){},changed(){},use:(m,a)=>used.push(a.selection),chatAvailable:()=>true});await settle();
 assert.equal(root.querySelectorAll('button').filter(b=>b.textContent==='Use in chat').length,1);
 assert.ok(button(root,'Manage'));
 button(root,'Use in chat').dispatch('click');assert.deepEqual(used,[{model_connection_id:'connection-1',model_connection_revision:2}]);
});

/*
 * Resources listed 28 models at about 100px each, every group open, each row with its own "Model
 * details" disclosure: 3,000 pixels and about forty tab stops before Tool servers. A row is one line
 * now, only Text chat starts open, and the choice of open groups is kept.
 */
const groups = root => root.querySelectorAll('details').filter(d => d.className === 'model-directory-group');
const group = (root, purpose) => groups(root).find(g => g.dataset.purpose === purpose);
const words = n => (n.textContent ?? '') + ' ' + (n.children ?? []).map(words).join(' ');
test('only Text chat starts open, and the groups somebody opens or closes stay that way', async () => {
 installFakeDOM();
 const mount = () => { const root = document.createElement('section'); mountModelCatalog(root, { list: async () => readModelCatalog(catalog([entry(), imageEntry()])), add(){}, manage(){}, changed(){}, use(){}, chatAvailable: () => true }); return root; };
 const first = mount(); await settle();
 assert.equal(group(first, 'chat').open, true);
 assert.equal(group(first, 'images').open, false, 'Image generation starts closed');
 assert.match(words(group(first, 'images')), /Image generation · 1/, 'a closed group still says what it holds');
 group(first, 'images').open = true; group(first, 'images').dispatch('toggle');
 group(first, 'chat').open = false; group(first, 'chat').dispatch('toggle');
 const again = mount(); await settle();
 assert.equal(group(again, 'images').open, true, 'an opened group is open on the next visit');
 assert.equal(group(again, 'chat').open, false, 'and a closed one closed');
 // Searching opens what it found, without changing what is remembered.
 const search = again.querySelector('input'); search.value = 'Local'; search.dispatch('input');
 assert.equal(group(again, 'chat').open, true);
 group(again, 'chat').dispatch('toggle');
 search.value = ''; search.dispatch('input');
 assert.equal(group(again, 'chat').open, false);
});

test('storage that throws leaves the directory drawn with Text chat open', async () => {
 installFakeDOM();
 globalThis.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
 const root = document.createElement('section');
 mountModelCatalog(root, { list: async () => readModelCatalog(catalog([entry(), imageEntry()])), add(){}, manage(){}, changed(){}, use(){}, chatAvailable: () => true }); await settle();
 assert.equal(group(root, 'chat').open, true);
 group(root, 'images').open = true;
 assert.doesNotThrow(() => group(root, 'images').dispatch('toggle'));
});

test('a row is one line whose name opens its details, and no raw value reaches the screen', async () => {
 installFakeDOM();
 const root = document.createElement('section');
 const odd = entry({ readiness: { state: 'available', basis: 'weights_and_runtime', summary: 'Can answer text messages' } });
 mountModelCatalog(root, { list: async () => readModelCatalog(catalog([odd])), add(){}, manage(){}, changed(){}, use(){}, chatAvailable: () => true }); await settle();
 const row = root.querySelectorAll('article')[0];
 assert.equal(root.querySelectorAll('summary').filter(s => s.textContent === 'Model details').length, 0, 'no per-row disclosure');
 const name = row.querySelectorAll('button').find(b => b.textContent === 'Local text');
 const details = row.querySelector('.model-directory-details');
 assert.equal(details.hidden, true, 'details are closed until asked for');
 assert.equal(name.getAttribute('aria-expanded'), 'false');
 name.dispatch('click');
 assert.equal(details.hidden, false);
 assert.equal(name.getAttribute('aria-expanded'), 'true');
 assert.match(words(details), /Listed by Local runtime/);
 assert.match(words(details), /Capabilities: as the runtime reports them/);
 assert.doesNotMatch(words(root), /weights_and_runtime|runtime_reported|weights and runtime|runtime reported/);
 assert.match(words(root), /Observed inventory/);
 assert.doesNotMatch(words(root), / ok: /, 'a source state is said in words');
});

test('models a provider lists that did not answer a check are folded under the ones that did', async () => {
 installFakeDOM();
 const silent = (model) => entry({ catalog_id: `configured/${model}`, label: model, model, origin: 'configured_provider', local: false,
   readiness: { state: 'unavailable', basis: 'check', summary: 'did not answer a check: answered 404' }, available_actions: [] });
 const root = document.createElement('section');
 mountModelCatalog(root, { list: async () => readModelCatalog(catalog([entry(), silent('Chat-K2.6_w4a8'), silent('Base3.6-27B')])), add(){}, manage(){}, changed(){}, use(){}, chatAvailable: () => true });
 await settle();
 const chat = group(root, 'chat');
 assert.match(words(chat), /Text chat · 1/, 'the heading counts what can be used');
 const folded = chat.querySelector('.model-directory-silent');
 assert.ok(folded, 'the silent ones are folded');
 assert.ok(!folded.open, "and closed");
 assert.match(words(folded), /2 listed models did not answer a check/);
 assert.match(words(folded), /Chat-K2\.6_w4a8/);
});

/*
 * Found on 2026-09-30: "Did not answer a check at 2026-09-29T18:08:40.441Z" -- UTC, to the millisecond, for a
 * check a minute old. The moment is said as the reader's clock says it; the rest of the words are kept.
 */
test('a readiness summary says its moments in local time and keeps its words', () => {
  const said = readableTimes('Did not answer a check at 2026-09-29T18:08:40.441Z: Connection refused. It stays selectable.');
  assert.doesNotMatch(said, /2026-09-29T18/);
  assert.match(said, /^Did not answer a check at .+: Connection refused\. It stays selectable\.$/);
  assert.equal(said.includes(new Date('2026-09-29T18:08:40.441Z').toLocaleString()), true);
  assert.equal(readableTimes('Configured connection, not verified.'), 'Configured connection, not verified.');
  assert.equal(readableTimes('model v2026-09-29'), 'model v2026-09-29', 'a date that is not a moment is left alone');
});
