import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ProjectDatasets, datasetDownstreamTasks } from "../dist/src/project-datasets.js";
import { datasetRequestDigest, datasetSubmissionBody } from "../dist/src/project-dataset-gateway.js";
import { validate } from "../../client-contracts/typescript/dist/schema-validation.js";
const schema = JSON.parse(readFileSync(new URL("fixtures/project-dataset/schema.json", import.meta.url)));
const cases = JSON.parse(readFileSync(new URL("fixtures/project-dataset/roundtrip.json", import.meta.url))).cases;
const fixture = (name, definition) => structuredClone(cases.find(item => item.name === name && (!definition || item.definition === definition)).value);
const decode = (value, definition) => { const errors = validate(value, { schemaFile:"project-dataset.schema.json", pointer:`#/$defs/${definition}`, store:{load:()=>schema} }); if (errors.length) throw new Error(errors.join("; ")); return structuredClone(value); };
const create = fixture("create", "dataset_create_request");
const tasks = [{ id:"gather", title:"Gather", dependencies:[] }, { id:"review", title:"Review", dependencies:["gather"] }, { id:"simulate", title:"Simulation", dependencies:["review"] }, { id:"unrelated", title:"Unrelated", dependencies:[] }];
const context = { endpoint:"https://synthetic.invalid/", project:"project", dirty:false, policy: { principal:"owner", account:{ account:"account", resources:{} }, can_manage:true, can_dispatch:true, extensions:{"imbra.workspace:capabilities":["project-dataset-gathering-v1"]} }, plan:{ revision:create.plan_revision, digest:create.plan_digest, plan:{tasks} } };
const memory = () => { const data = new Map(); return { data, getItem:k=>data.get(k)??null, setItem:(k,v)=>data.set(k,v), removeItem:k=>data.delete(k) }; };
const later = () => { let resolve, reject; const promise = new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject}; };
function setup(storage = memory()) {
  let id=0; const calls=[], receipts=new Map(); const state = { ackLost:false, reject:false };
  const detail=fixture("detail");
  const transport = {
    prepareDatasetRequest:(action, body)=>decode(body, `dataset_${action}_request`),
    datasetList:async()=>({schema_version:"1.0.0",project:"project",items:[detail],next:null}),
    datasetRead:async(project,collection)=>({...detail,project,collection}),
    datasetRecords:async(project,collection,kind,after=0)=>({schema_version:"1.0.0",project,collection,kind,items:[],next:null}),
    datasetEvents:async(project,collection)=>({schema_version:"1.0.0",project,collection,items:[],next:null}),
    libraryItems:async()=>({items:[],next:null}),
    datasetMutate:async(project, collection, action, body)=>{
      calls.push(structuredClone({project,collection,action,body}));
      if (!receipts.has(body.request)) {
        const accepted={schema_version:"1.0.0",project,collection,request:body.request,action,revision:2,record:{},event_sequence:1};
        receipts.set(body.request,{schema_version:"1.0.0",account:"account",project,collection,request:body.request,action,request_digest:await datasetRequestDigest("account",project,collection,action,body),request_body:datasetSubmissionBody(body),outcome:state.reject?"rejected":"accepted",accepted:state.reject?null:accepted,rejection:state.reject?{code:"fidelity_conflict",detail:"Original native data is required.",current_revision:2}:null});
      }
      if(state.ackLost){state.ackLost=false;throw new Error("Synthetic lost acknowledgement");}
      return structuredClone(receipts.get(body.request));
    },
  };
  const model=new ProjectDatasets(transport,context,()=>{},storage,()=>String(++id));
  return { model,transport,storage,state,calls,receipts };
}
const values = () => ({task:create.task,spec:structuredClone(create.spec)});

test("only tasks transitively dependent on the collection are offered as consumers",()=>{
  assert.deepEqual(datasetDownstreamTasks(context.plan,"gather").map(t=>t.id),["review","simulate"]);
  assert.deepEqual(datasetDownstreamTasks(context.plan,"simulate"),[]);
});
test("schema refusal and failed device storage send nothing",async()=>{
  const f=setup(); assert.equal(await f.model.act("create",{task:"gather",spec:{}}),false); assert.equal(f.calls.length,0); assert.equal(f.model.pending,null);
  f.storage.setItem=()=>{throw new Error("Full device storage");}; assert.equal(await f.model.act("create",values()),false); assert.equal(f.calls.length,0); assert.match(f.model.error,/Nothing was sent/);
});
test("a lost acknowledgment survives reload and recovers the original request exactly once",async()=>{
  const f=setup(); f.state.ackLost=true; assert.equal(await f.model.act("create",values()),false); const original=structuredClone(f.model.pending);
  const reloaded=new ProjectDatasets(f.transport,context,()=>{},f.storage,()=>assert.fail("no new ID during recovery"));
  assert.deepEqual(reloaded.pending,original); assert.equal(await reloaded.recover(),true); assert.equal(f.receipts.size,1); assert.deepEqual(f.calls[0],f.calls[1]); assert.equal(reloaded.pending,null);
});
test("a matching durable rejection frees the draft for an explicit new submission",async()=>{
  const f=setup(); f.state.reject=true; f.model.drafts.set("action:create",values()); assert.equal(await f.model.act("create",values()),false); assert.equal(f.model.pending,null); assert.ok(f.model.drafts.has("action:create")); assert.match(f.model.error,/ready to edit/);
  const reloaded = new ProjectDatasets(f.transport,context,()=>{},f.storage); assert.equal(reloaded.rejectedDraft.action,"create"); assert.deepEqual(reloaded.rejectedDraft.body.spec,values().spec);
  f.state.reject=false; assert.equal(await f.model.act("create",values()),true); assert.notEqual(f.calls[0].body.request,f.calls[1].body.request);
});
test("generic HTTP errors and mismatched rejection scope/digest/body remain uncertain",async()=>{
  for (const change of [r=>({...r,account:"other"}),r=>({...r,request_digest:"0".repeat(64)}),r=>({...r,request_body:{...r.request_body,task:"other"}}),()=>{throw new Error("HTTP 400 invalid response after commit");}]) {
    const f=setup(); f.state.reject=true; const mutate=f.transport.datasetMutate; f.transport.datasetMutate=async(...args)=>change(await mutate(...args));
    assert.equal(await f.model.act("create",values()),false); assert.ok(f.model.pending); assert.match(f.model.error,/not confirmed/);
  }
});
test("stale plan and reviewer authority prevent new mutations without suppressing recovery",async()=>{
  const f=setup(); await f.model.open("dataset"); f.model.detail.current_plan=false;
  assert.equal(await f.model.act("freeze",{version:"v1"}),false); assert.equal(f.calls.length,0);
  f.model.detail.current_plan=true; f.model.detail.can_review=false;
  assert.equal(await f.model.act("freeze",{version:"v1"}),false); assert.equal(f.calls.length,0);
  f.state.ackLost=true; await f.model.act("create",values()); f.model.detail.current_plan=false; assert.equal(await f.model.recover(),true);
});
test("old selections, wrong scoped pages and partial failures cannot contaminate a new collection",async()=>{
  const f=setup(), old=later(); const read=f.transport.datasetRead; f.transport.datasetRead=(project,id)=>id==="old"?old.promise:read(project,id);
  const first=f.model.open("old"); await f.model.open("new"); old.resolve({...fixture("detail"),collection:"old"}); await first; assert.equal(f.model.detail.collection,"new");
  f.transport.datasetRecords=async(project,collection,kind)=>{if(kind==="versions")throw Error("read failure");return{project,collection:kind==="contributions"?"wrong":collection,items:[],next:null};};
  await f.model.open("new"); assert.match(f.model.error,/could not be loaded|different dataset page/); assert.deepEqual(f.model.contributions,[]); assert.equal(f.model.detail.collection,"new");
});
test("an earlier list cannot release a newer detail read or replace its loading state",async()=>{
  const f=setup(), listing=later(), reading=later(); f.transport.datasetList=()=>listing.promise; f.transport.datasetRead=()=>reading.promise;
  const list=f.model.list(), open=f.model.open("dataset"); listing.resolve({project:"project",items:[],next:null}); await list; assert.equal(f.model.loading,true);
  reading.resolve(fixture("detail")); await open; assert.equal(f.model.loading,false);
});
test("pagination preserves exact cursor, offers return to first page, and does not append another collection",async()=>{
  const f=setup(); await f.model.open("dataset"); const cursors=[]; f.transport.datasetRecords=async(project,collection,kind,after)=>{cursors.push(after);return {project,collection,kind,items:[],next:after?null:50};};
  await f.model.page("contributions",50); assert.equal(f.model.after.contributions,50); await f.model.page("contributions",0); assert.equal(f.model.after.contributions,0); assert.deepEqual(cursors,[50,0]);
});
test("all captured canonical round trips pass the same client validator",()=>{
  for(const c of cases) assert.doesNotThrow(()=>decode(c.value,c.definition),c.name);
});

test("leaving the dataset fences late reads and disposed controllers cannot restart work",async()=>{
  const f=setup(), reading=later(); f.transport.datasetRead=()=>reading.promise;
  const opened=f.model.open("dataset"); f.model.close(); reading.resolve(fixture("detail")); await opened; assert.equal(f.model.detail,null);
  f.model.dispose(); let calls=0; f.transport.datasetRead=async()=>{calls++;return fixture("detail");}; f.transport.datasetList=async()=>{calls++;return {project:"project",items:[],next:null};};
  await f.model.open("dataset"); await f.model.list(); assert.equal(calls,0); assert.equal(f.model.canWrite,false); assert.equal(await f.model.act("create",values()),false);
});
test("unrelated accepted work cannot delete another collection's rejected draft",async()=>{
  const f=setup(); await f.model.open("dataset"); f.state.reject=true; assert.equal(await f.model.act("freeze",{version:"keep-my-version-draft"}),false);
  const draft=structuredClone(f.model.rejectedDraft); f.state.reject=false; assert.equal(await f.model.act("create",values()),true); assert.deepEqual(f.model.rejectedDraft,draft);
  const reloaded=new ProjectDatasets(f.transport,context,()=>{},f.storage); assert.deepEqual(reloaded.rejectedDraft,draft);
});

test("reviewing another contribution preserves the rejected review until its own correction succeeds",async()=>{
  const f=setup(); await f.model.open("dataset"); const review=fixture("review","dataset_review_request");
  f.state.reject=true; assert.equal(await f.model.act("review",review),false); const draft=structuredClone(f.model.rejectedDraft);
  f.state.reject=false; assert.equal(await f.model.act("review",{...review,contribution_id:"another-source"}),true); assert.deepEqual(f.model.rejectedDraft,draft);
  const reloaded=new ProjectDatasets(f.transport,context,()=>{},f.storage); assert.deepEqual(reloaded.rejectedDraft,draft);
  assert.equal(await f.model.act("review",{...review,disposition:"needs-work",reason:"Request original data."}),true); assert.equal(f.model.rejectedDraft,null); assert.equal(f.storage.getItem(`${f.model.key}:draft`),null);
});

test("storage exhaustion explains recovery and retains the exact pending dataset action",async()=>{
  const f=setup(); const mutate=f.transport.datasetMutate;
  f.transport.datasetMutate=async()=>{throw Object.assign(new Error("insufficient storage_bytes in project:project"),{code:"resource_exhausted"});};
  assert.equal(await f.model.act("create",values()),false); const pending=structuredClone(f.model.pending);
  assert.match(f.model.error,/insufficient storage allowance/); assert.match(f.model.error,/increase the allowance/); assert.doesNotMatch(f.model.error,/storage_bytes/);
  const reloaded=new ProjectDatasets(f.transport,context,()=>{},f.storage,()=>assert.fail("keep original identity")); assert.deepEqual(reloaded.pending,pending);
  f.transport.datasetMutate=mutate; assert.equal(await reloaded.recover(),true); assert.equal(f.calls[0].body.request,pending.body.request);
});
