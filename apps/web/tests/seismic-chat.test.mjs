import assert from "node:assert/strict";
import test from "node:test";
import {conversationFiles} from "../dist/src/conversation-files.js";
import {projectInteraction} from "../dist/src/interaction-model.js";
import {postsFrom} from "../dist/src/space-model.js";
import {onlyOnce,worthShowing} from "../dist/src/messenger-view.js";
import {readStored,writeStored} from "../dist/src/conversation-store.js";
const entry=(kind,text,id="e1")=>projectInteraction({event_id:id,sequence:1,subject_revision:1,occurred_at:"2026-09-09T00:00:00Z",event_type:kind,subject_id:"run-1",payload:{text},artifacts:[]});
test("completed replies replace rolling stream tails and retain text beyond 4k",()=>{
 const answer="Beginning. "+"scientific evidence ".repeat(600)+" End.";
 const posts=postsFrom([entry("assistant_text","a tail fragment"),entry("assistant.completed",answer,"e2")],()=>({problemId:"p1",parentProblemId:null}));
 assert.equal(posts.length,1);assert.equal(posts[0].summary,answer);assert.equal(posts[0].author,"assistant");assert.equal(worthShowing(posts[0]),true);
});
test("seismic progress collapses to the newest update and completed results remain",()=>{
 const post=(type,id)=>({eventType:type,postId:id,subjectId:"run-1",problemId:"p1",summary:"SeisCoDE progress"});
 assert.deepEqual(onlyOnce([post("seismic.progress","1"),post("seismic.progress","2")]).map(p=>p.postId),["2"]);
 assert.deepEqual(onlyOnce([post("seismic.progress","1"),post("seismic.result","2")]).map(p=>p.postId),["2"]);
});
test("conversation files survive reload without leaking into another chat",()=>{
 const data=new Map(),storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
 const base={title:"Survey",participants:[],projectIds:[],updatedAt:"now",unread:0,waiting:0};
 writeStored(storage,{conversations:[{...base,id:"a",attachmentPaths:["/survey.npy"]},{...base,id:"b"}],projects:[]});
 const saved=readStored(storage);assert.deepEqual(conversationFiles(saved.conversations[0].attachmentPaths),["/survey.npy"]);assert.deepEqual(conversationFiles(saved.conversations[1].attachmentPaths),[]);
 assert.deepEqual(conversationFiles(["/survey.npy",null,"bad",12],["/survey.npy","/second.npy"]),["/survey.npy","/second.npy"]);
});
test("artifact labels retain their source association",()=>{
 const e=entry("seismic.result","done");e.artifacts=[{artifact_id:"data",media_type:"application/x-npy"}];e.artifactLabels={data:"Survey fault mask.npy"};
 assert.equal(postsFrom([e],()=>({problemId:"p1",parentProblemId:null}))[0].artifacts[0].label,"Survey fault mask.npy");
});
