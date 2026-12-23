import test from 'node:test';
import assert from 'node:assert/strict';
import {readResearchRun} from '../dist/src/research-run.js';
import {evidenceLineage} from '../dist/src/research-lineage.js';

test('an evidence graph never invents dataflow from consecutive calls',()=>{
 const run=readResearchRun({chain:[{call_id:'call-26',tool:'load',ok:true,args:{},result:{}},{call_id:'call-35',tool:'compute',ok:true,args:{},result:{}}]},'subset');
 const graph=evidenceLineage(run);
 assert.deepEqual(graph.nodes.map(n=>n.at),[1,2]);assert.equal(graph.links.length,0);
});
test('declared sources are linked; supplemental imagery is unlinked',()=>{
 const run=readResearchRun({chain:[{call_id:'c1',tool:'load',ok:true,args:{},result:{}},{call_id:'c2',tool:'compute',ok:true,args:{},result:{},derived_from_call_ids:['c1','absent']}],images:[{imageID:'new',url:'./new.png',label:'new image',source:'external'}]},'run');
 const graph=evidenceLineage(run);
 assert.deepEqual(graph.links,[{from:'c1',to:'c2',kind:'dataflow'}]);
 const image=graph.nodes.find(n=>n.id==='image:new');assert.equal(image.state,'supplement');assert.equal(image.at,2);
});
