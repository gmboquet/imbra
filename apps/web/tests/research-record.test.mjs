import test from "node:test";
import assert from "node:assert/strict";
import { parseResearchRecord } from "../dist/src/research-record.js";
import { velocityFitPoints } from "../dist/src/computation-fit-view.js";
import { derivationsIn } from "../dist/src/derivation.js";
import { researchRunFromCalls } from "../dist/src/research-run.js";
import { readToolCall } from "../dist/src/tool-call.js";
import { layersOf } from "../dist/src/map-layers.js";

test("an imported record preserves model metadata, absent verdicts and call identity",()=>{
  const record=parseResearchRecord(JSON.stringify({run_id:"geolens-a",model:"GeoLens-VL",objective:"An imported question",chain:[{call_id:"a",tool:"compute",args:{},result:{value:1}}]}),"run.json");
  assert.equal(record.model,"GeoLens-VL");assert.equal(record.run.runID,"geolens-a");assert.equal(record.run.verdictPassed,null);
  assert.equal(record.objective,"An imported question");assert.equal(record.run.calls[0].callID,"a");
});
test("malformed, empty and ambiguous records fail before replacing a live view",()=>{
  for(const value of [null,[],{}, {chain:[]},{chain:[{tool:""}]},{chain:[{call_id:"x",tool:"a"},{call_id:"x",tool:"b"}]}])assert.throws(()=>parseResearchRecord(JSON.stringify(value),"record.json"));
});
test("fit plots use recorded arguments, retain residual signs, and omit refused fits",()=>{
  const run=researchRunFromCalls([readToolCall({call_id:"fit",tool:"apparent_velocity",args:{distances_km:[4,8,12],onset_times_s:[1,2.1,2.9]},result:{velocity_km_s:4,r2:.99,n:3}})],"fit");
  const item=derivationsIn(run.calls)[0];
  const points=velocityFitPoints(item);assert.ok(points);
  assert.deepEqual(points.map(point=>[point.distance,point.time]),[[4,1],[8,2.1],[12,2.9]]);
  assert.ok(points[1].residual>0);assert.ok(points[2].residual<0);
  assert.equal(velocityFitPoints({...item,ok:false}),null);
  assert.equal(velocityFitPoints({...item,check:{...item.check,recomputed:null}}),null);
});
test("imported diagnostic fields retain missing pixels, explicit provenance and projected area",()=>{
  const {run}=parseResearchRecord(JSON.stringify({chain:[{call_id:"audit",tool:"terrain_screening_audit"}],rasters:[{id:"proxy",label:"Height proxy",units:"m (proxy)",v:[[null,2],[3,4]],bounds:[3400000,400000,3401000,401000],crs:"EPSG:32647",from_call_ids:["audit"]}]}),"record.json");
  const field=run.renderables[0];assert.equal(field.grid.values[0][0],null);assert.deepEqual(field.fromCallIDs,["audit"]);
  const layers=layersOf(run);assert.equal(layers.length,1);assert.equal(layers[0].extent,"1.0 km²");assert.equal(layers[0].kind,"raster");assert.equal(layers[0].validation,null);
});
test("independent review reasons survive import beside the model's claim text",()=>{
  const {run}=parseResearchRecord(JSON.stringify({reviewer:"GeoLens-VL + independent audit",chain:[{call_id:"a",tool:"audit"}],reasoning:{verdict_passed:false,claims:[{text:"Rounded count was called exact",supported:false,reason:"Direct array count differs",supporting_call_ids:["a"]}]}}),"record.json");
  assert.equal(run.claims[0].reason,"Direct array count differs");assert.equal(run.verdictPassed,false);
});


test("imported investigation retains literal public updates and rejects broken evidence links",()=>{
  const investigation={version:1,read_only:true,run_id:"literal",question:"Question",status:"incomplete",steps:[{id:"update-1",kind:"model_update",title:"GeoLens update",public_text:"Observed result; next operation",receipt:"lead-1.json"}],assets:[]};
  const raw={chain:[{call_id:"a",tool:"read_text"}],investigation};
  const opened=parseResearchRecord(JSON.stringify(raw),"record.json");
  assert.equal(opened.investigation.steps[0].publicText,"Observed result; next operation");
  assert.equal(opened.investigation.steps[0].executionOK,null);assert.equal(opened.run.verdictPassed,null);
  assert.throws(()=>parseResearchRecord(JSON.stringify({...raw,investigation:{...investigation,version:2}}),"record.json"),/Unsupported/);
  assert.throws(()=>parseResearchRecord(JSON.stringify({...raw,investigation:{...investigation,steps:[{...investigation.steps[0],artifact_ids:["missing"]}]}}),"record.json"),/missing/);
});
