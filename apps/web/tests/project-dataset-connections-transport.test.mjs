import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {decodeProjectDataset} from "../../client-contracts/typescript/dist/index.js";
import {WorkspaceGateway} from "../dist/src/workspace-gateway.js";
const cases=JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/project-dataset/connections.json",import.meta.url))).cases;
const first=definition=>structuredClone(cases.find(c=>c.definition===definition).value);
const response=value=>new Response(JSON.stringify(value),{headers:{"content-type":"application/json"}});
test("promoted real HTTP connection receipts all pass the pinned production decoder",()=>{
  assert.ok(cases.length>=16);for(const c of cases)assert.deepEqual(decodeProjectDataset(c.value,c.definition),c.value);
});
test("production workspace connection routes preserve revisions and keep status requests credential-free",async()=>{
 const calls=[];
 const gateway=new WorkspaceGateway("https://workspace.example/base",()=>"synthetic-workspace-token",async(url,init)=>{
  calls.push({url:String(url),init});const action=url.pathname.split("/").at(-1);
  return response(first(action==="status"?"dataset_connection_status_result":action==="test"?"dataset_connection_test_result":action==="connections"?"dataset_connection_list":"dataset_connection_mutation_result"));
 });
 const config=first("dataset_connection_mutation_result").connection.config;
 const save=gateway.prepareDatasetConnectionSave({schema_version:"1.0.0",extensions:{},request:"gui-save",expected_revision:0,config,credentials:{token:"synthetic-private-token",signing_secret:"synthetic-signing-secret"}});
 await gateway.datasetConnections("project:a");await gateway.saveDatasetConnection("project:a","slack",save);await gateway.datasetConnectionStatus("project:a","slack","gui-save");await gateway.testDatasetConnection("project:a","slack",1);await gateway.removeDatasetConnection("project:a","slack",{schema_version:"1.0.0",extensions:{},request:"gui-remove",expected_revision:1});
 assert.equal(calls[0].url,"https://workspace.example/base/v1/projects/project%3Aa/datasets/exchange/connections");assert.equal(calls[0].init.method,"GET");assert.deepEqual(JSON.parse(calls[1].init.body),save);assert.deepEqual(JSON.parse(calls[2].init.body),{schema_version:"1.0.0",extensions:{},request:"gui-save"});assert.equal(JSON.parse(calls[3].init.body).expected_revision,1);assert.equal(JSON.parse(calls[4].init.body).expected_revision,1);
 for(const call of calls){assert.equal(call.init.redirect,"error");assert.equal(call.init.credentials,"omit");assert.equal(call.init.headers.authorization,"Bearer synthetic-workspace-token");assert.doesNotMatch(call.url,/token|secret/);}
});
test("invalid request and response versions never reach a usable connection",async()=>{
 let calls=0;const gateway=new WorkspaceGateway("https://workspace.example",()=>"synthetic-token",async()=>{calls++;return response({...first("dataset_connection_list"),schema_version:"2.0.0"});});
 assert.throws(()=>gateway.saveDatasetConnection("project","slack",{schema_version:"1.0.0",extensions:{},request:"bad",expected_revision:-1,config:{}}));assert.equal(calls,0);await assert.rejects(gateway.datasetConnections("project"));
});
