import assert from "node:assert/strict";
import test from "node:test";
import {navigationKey,readNavigation,writeNavigation} from "../dist/src/workspace-navigation.js";
const memory=()=>{const values=new Map();return{values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};};
test("navigation persists only public route fields inside the exact workspace/account/principal scope",()=>{
 const s=memory(),key=navigationKey("project",["https://workspace.example/","account-a","owner"]);writeNavigation(s,key,{view:"projects",project:"project-a",tab:"datasets",collection:"collection-a",token:"must-not-store",credentials:{token:"must-not-store"}});assert.doesNotMatch([...s.values.values()].join(""),/token|credentials|must-not-store/);assert.deepEqual(readNavigation(s,key),{view:"projects",project:"project-a",tab:"datasets",collection:"collection-a"});assert.deepEqual(readNavigation(s,navigationKey("project",["https://workspace.example/","account-b","owner"])),{});
});
test("invalid or unavailable navigation storage cannot block starting the app",()=>{
 const s=memory();s.setItem("bad",'not JSON');assert.deepEqual(readNavigation(s,"bad"),{});writeNavigation(s,"invalid",{view:"injected-view",tab:"execute",project:"a\ncontrol"});assert.deepEqual(readNavigation(s,"invalid"),{});assert.doesNotThrow(()=>writeNavigation({getItem(){throw Error();},setItem(){throw Error();}},"key",{view:"projects"}));
});
