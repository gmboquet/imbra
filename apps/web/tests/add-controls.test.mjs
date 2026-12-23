import assert from "node:assert/strict";
import test from "node:test";
import {installFakeDOM} from "./dom-fixture.mjs";
import {HttpGateway} from "../dist/src/http-gateway.js";
import {mountResourceInventory,resourceSave,readResource} from "../dist/src/resource-inventory.js";
import {mountItemRelationships,readRelationshipPage} from "../dist/src/item-relationships.js";
const tick=()=>new Promise(r=>setImmediate(r));
const elements=node=>[node,...(node.children??[]).flatMap(elements)];
const shown=node=>elements(node).map(n=>n.textContent??"").join(" ");
const button=(host,label)=>elements(host).find(n=>n.tagName.toLowerCase()==="button"&&(n.textContent===label||n.getAttribute?.("aria-label")===label));
const input=(host,label)=>host.querySelector(`[aria-label="${label}"]`);
const resource={updatedAt:"2026-09-14T01:00:00.000Z",resourceId:"resource-fixed",label:"GPU server",kind:"server",state:"available",capacity:null,unit:null,deviceId:null,notes:null};
function host(){installFakeDOM();return document.createElement("section");}
test("resource capacities preserve unknown and zero distinctly, with required units and a stable explicit identity",()=>{
 assert.equal(resourceSave(resource).capacity,null);assert.equal(resourceSave({...resource,capacity:0,unit:"GPU hours"}).capacity,0);
 for(const bad of [{capacity:-1,unit:"hours"},{capacity:Infinity,unit:"hours"},{capacity:1,unit:null},{resourceId:"device:one"}])assert.throws(()=>resourceSave({...resource,...bad}));
 assert.throws(()=>readResource({...resource,capacity:undefined}));
});
test("resource inventory form retains all entered fields after a save error and retries its stable ID",async()=>{
 const root=host(),calls=[];let fail=true;const view=mountResourceInventory(root,{resources:async()=>({resources:[]}),saveResource:async v=>{calls.push(structuredClone(v));if(fail)throw new Error("HTTP 403 write access required");return v;},removeResource:async()=>{}},()=>{},()=>{});await tick();button(root,"Add resource").dispatch("click");input(root,"Resource name").value="GPU server";input(root,"Capacity (optional)").value="0";input(root,"Capacity unit").value="hours";input(root,"Resource notes").value="Keep these notes";root.querySelector("form").dispatch("submit");await tick();assert.equal(input(root,"Resource notes").value,"Keep these notes");assert.match(shown(root),/403/);assert.equal(calls[0].capacity,0);fail=false;root.querySelector("form").dispatch("submit");await tick();assert.equal(calls[1].resourceId,calls[0].resourceId);assert.equal(root.querySelector("form"),null);assert.match(shown(root),/Resource inventory saved/);view.destroy();
});
test("paired devices open pairing management and never offer inventory edit or delete",async()=>{
 const root=host();let opened=0;mountResourceInventory(root,{resources:async()=>({resources:[{...resource,resourceId:"device:pair",deviceId:"pair"}]}),saveResource:async()=>assert.fail(),removeResource:async()=>assert.fail()},()=>{},()=>opened++);await tick();assert.equal(button(root,"Edit resource"),undefined);assert.equal(button(root,"Remove…"),undefined);button(root,"Manage paired device").dispatch("click");assert.equal(opened,1);
});
const receipt={linkId:"opaque-link",fromId:"source",toId:"target",kind:"about",confidence:"suggested",assertedBy:"user",assertedAt:"2026-09-14T01:00:00Z",because:null};
const page=links=>({schema_version:"1.0.0",total:2,showing:2,items:[{id:"source",label:"Source",kind:"claim",links},{id:"target",label:"Target",kind:"claim",links:[]}]});
test("only complete asserted-link projection enables withdrawal; legacy edge IDs are never guessed",()=>{
 const legacy={kind:"about",targetId:"target",confidence:"suggested",linkId:"not-enough"};assert.equal(readRelationshipPage(page([legacy])).items[0].links[0].linkId,undefined);
 const exact={...legacy,linkId:"opaque-unchanged",origin:"asserted",assertedBy:"user",assertedAt:receipt.assertedAt,because:null};assert.equal(readRelationshipPage(page([exact])).items[0].links[0].linkId,"opaque-unchanged");
});
test("relationship editor uses known targets and requires an explicit human confirmation",async()=>{
 const root=host(),saved=[];let fail=true;const view=mountItemRelationships(root,{id:"source",label:"Source"},{relationshipItems:async()=>readRelationshipPage(page([])),addRelationship:async(from,body)=>{saved.push({from,body});if(fail)throw new Error("HTTP 400 rejected");return{...receipt,...body,fromId:from,toId:body.to};},retractRelationship:async()=>assert.fail()});button(root,"Refresh relationships").dispatch("click");await tick();button(root,"Add relationship").dispatch("click");assert.equal(input(root,"Relationship target").children.some(n=>n.value==="source"),false);input(root,"Relationship target").value="target";input(root,"Relationship reason (optional)").value="Observed association";input(root,"Relationship confidence").value="confirmed";input(root,"Relationship confidence").dispatch("change");root.querySelector("form").dispatch("submit");assert.equal(saved.length,0);assert.match(shown(root),/Confirm the relationship/);
 const confirm=elements(root).find(n=>n.type==="checkbox");confirm.checked=true;root.querySelector("form").dispatch("submit");await tick();assert.equal(input(root,"Relationship reason (optional)").value,"Observed association");assert.equal(saved.length,1);assert.equal(saved[0].body.confidence,"confirmed");assert.equal("asserted_by" in saved[0].body,false);fail=false;root.querySelector("form").dispatch("submit");await tick();assert.equal(saved.length,2);view.destroy();
});
test("withdrawal sends the opaque asserted-link ID even when displayed target is resolved differently",async()=>{
 const root=host(),calls=[];const edge={kind:"about",targetId:"person:target",confidence:"suggested",origin:"asserted",linkId:"opaque-original",assertedBy:"user",assertedAt:receipt.assertedAt,because:null};mountItemRelationships(root,{id:"source",label:"Source"},{relationshipItems:async()=>readRelationshipPage(page([edge])),addRelationship:async()=>assert.fail(),retractRelationship:async id=>{calls.push(id);return{...receipt,linkId:id,retractedAt:receipt.assertedAt};}});button(root,"Refresh relationships").dispatch("click");await tick();button(root,"Withdraw relationship").dispatch("click");assert.equal(calls.length,0);button(root,"Confirm withdrawal").dispatch("click");await tick();assert.deepEqual(calls,["opaque-original"]);assert.match(shown(root),/history is retained/);
});

test("production inventory and relationship writes preserve exact IDs and omit client attribution",async()=>{
 globalThis.window={location:{href:"http://127.0.0.1:8099/local.html"}};const calls=[];globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});let body;
 if(String(url).includes("/v1/items/"))body={schema_version:"1.0.0",link:receipt};else if(String(url).includes("/v1/links/"))body={schema_version:"1.0.0",link:{...receipt,retractedAt:receipt.assertedAt}};else if(init?.method==="DELETE")body={schema_version:"1.0.0",dropped:resource.resourceId};else body={schema_version:"1.0.0",resource};return new Response(JSON.stringify(body),{status:200});};
 const gateway=new HttpGateway({baseURL:"http://127.0.0.1:8732/"});await gateway.saveResource(resource);assert.deepEqual(JSON.parse(calls[0].init.body),{resource_id:resource.resourceId,label:resource.label,kind:resource.kind,state:resource.state,capacity:null,unit:null,device_id:null,notes:null});await gateway.removeResource(resource.resourceId);assert.equal(calls[1].init.method,"DELETE");await gateway.addRelationship("source",{to:"target",kind:"about",confidence:"suggested"});assert.deepEqual(JSON.parse(calls[2].init.body),{to:"target",kind:"about",confidence:"suggested"});await gateway.retractRelationship("opaque-link");assert.ok(calls[3].url.endsWith("/v1/links/opaque-link"));const prior=calls.length;await assert.rejects(gateway.addRelationship("source",{to:"source",kind:"about",confidence:"suggested"}));await assert.rejects(gateway.removeResource("device:paired"));assert.equal(calls.length,prior);
});

test("resource Add/Edit switching cannot discard changed form values",async()=>{
 const root=host();mountResourceInventory(root,{resources:async()=>({resources:[resource]}),saveResource:async v=>v,removeResource:async()=>{}},()=>{},()=>{});await tick();button(root,"Add resource").dispatch("click");const form=root.querySelector("form");input(root,"Resource name").value="Keep draft";button(root,"Edit resource").dispatch("click");assert.equal(root.querySelector("form"),form);assert.equal(input(root,"Resource name").value,"Keep draft");assert.match(shown(root),/current changes are kept/);button(root,"Cancel edit").dispatch("click");button(root,"Edit resource").dispatch("click");assert.equal(input(root,"Resource name").value,resource.label);
});


test("resource conflict retains the opened version and fields until explicit cancel and reopen",async()=>{
 const root=host(),calls=[];let current={...resource};
 const view=mountResourceInventory(root,{resources:async()=>({resources:[{...current}]}),saveResource:async input=>{calls.push({...input});if(input.expectedUpdatedAt!==current.updatedAt)throw new Error("stale_resource: This entry changed");return{...input,updatedAt:"2026-09-14T01:00:02.000Z"};},removeResource:async()=>{}},()=>{},()=>{});
 await tick();button(root,"Edit resource").dispatch("click");input(root,"Resource notes").value="Keep mine";current={...current,updatedAt:"2026-09-14T01:00:01.000Z",notes:"Latest saved notes"};await view.refresh();
 root.querySelector("form").dispatch("submit");await tick();assert.equal(calls[0].expectedUpdatedAt,resource.updatedAt);assert.equal(input(root,"Resource notes").value,"Keep mine");assert.match(shown(root),/stale_resource/);
 await view.refresh();root.querySelector("form").dispatch("submit");await tick();assert.equal(calls[1].expectedUpdatedAt,resource.updatedAt);
 button(root,"Cancel edit").dispatch("click");await view.refresh();button(root,"Edit resource").dispatch("click");assert.equal(input(root,"Resource notes").value,current.notes);root.querySelector("form").dispatch("submit");await tick();assert.equal(calls[2].expectedUpdatedAt,current.updatedAt);view.destroy();
});
test("resource removal captures the selected version across a later list refresh",async()=>{
 const root=host(),removed=[];let current={...resource};
 const view=mountResourceInventory(root,{resources:async()=>({resources:[{...current}]}),saveResource:async()=>assert.fail(),removeResource:async(id,version)=>{removed.push({id,version});throw new Error("stale_resource: Refresh inventory");}},()=>{},()=>{});
 await tick();button(root,"Remove…").dispatch("click");current={...current,updatedAt:"2026-09-14T01:00:01.000Z"};await view.refresh();button(root,"Remove resource").dispatch("click");await tick();assert.deepEqual(removed,[{id:resource.resourceId,version:resource.updatedAt}]);assert.match(shown(root),/stale_resource/);assert.ok(button(root,"Keep resource"));view.destroy();
});
test("production People/resource transport sends exact edit tokens and rejects malformed tokens before fetching",async()=>{
 globalThis.window={location:{href:"http://127.0.0.1:8099/local.html"}};const calls=[],revision="a".repeat(64),person={personId:"person/a",revision,displayName:"Researcher"};
 globalThis.fetch=async(url,init)=>{calls.push({url:new URL(url),init});const body=String(url).includes("/v1/people")?{person}:init?.method==="DELETE"?{schema_version:"1.0.0",dropped:resource.resourceId}:{schema_version:"1.0.0",resource};return new Response(JSON.stringify(body),{status:200});};
 const gateway=new HttpGateway({baseURL:"http://127.0.0.1:8732/"});await gateway.addPerson({personId:person.personId,expectedRevision:revision,displayName:person.displayName});assert.equal(JSON.parse(calls[0].init.body).expected_revision,revision);
 await gateway.forgetPerson(person.personId,revision);assert.equal(calls[1].url.searchParams.get("expected_revision"),revision);
 await gateway.saveResource({...resource,expectedUpdatedAt:resource.updatedAt});assert.equal(JSON.parse(calls[2].init.body).expected_updated_at,resource.updatedAt);
 await gateway.removeResource(resource.resourceId,resource.updatedAt);assert.equal(calls[3].url.searchParams.get("expected_updated_at"),resource.updatedAt);
 for(const bad of ["", "broken"]){await assert.rejects(gateway.addPerson({personId:person.personId,displayName:person.displayName,expectedRevision:bad}));await assert.rejects(gateway.forgetPerson(person.personId,bad));await assert.rejects(gateway.saveResource({...resource,expectedUpdatedAt:bad}));await assert.rejects(gateway.removeResource(resource.resourceId,bad));}assert.equal(calls.length,4);
});
