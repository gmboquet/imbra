import test from 'node:test';import assert from 'node:assert/strict';
import {readVolumes} from '../dist/src/seismic-volume-data.js';
import {readResearchRun} from '../dist/src/research-run.js';
const valid={volumeID:'test',label:'test',shape:[2,3,4],arrays:{amplitude:{url:'./artifacts/a.bin',sha256:'a'.repeat(64),bytes:96,dtype:'float32'}}};
test('seismic metadata preserves dimensions and rejects malformed or external arrays',()=>{
 assert.deepEqual(readVolumes({volumes:[valid]})[0].shape,[2,3,4]);
 for(const override of [{bytes:95},{url:'https://outside.test/a.bin'},{url:'./../secret'},{sha256:'bad'},{dtype:'uint8'}])assert.equal(readVolumes({volumes:[{...valid,arrays:{amplitude:{...valid.arrays.amplitude,...override}}}]}).length,0);
 assert.equal(readVolumes({volumes:[{...valid,shape:[2048,2048,2048]}]}).length,0);
});
test('native importer retains measured-depth tops without fabricating log curves or depth ties',()=>{
 const run=readResearchRun({volumes:[valid],wells:[{name:'W1',tops:[{name:'A',md:1932},{name:'bad',md:null}],topsNote:'MD; no TWT tie'}]});
 assert.equal(run.absences.seismic,undefined);assert.equal(run.volumes.length,1);assert.deepEqual(run.wells[0].tops,[{name:'A',md:1932}]);assert.deepEqual(run.wells[0].curves,[]);
});
test('measured amplitudes are scaled to the volume, not painted as their sign',async()=>{
 const {amplitudeScale,amplitudeGrey}=await import('../dist/src/seismic-volume-data.js');
 // Penobscot-like AGC samples: thousands, not ±0.5. The old fixed gain painted 99.97% of these black or white.
 let seed=7;const rand=()=>((seed=(seed*16807)%2147483647)/2147483647-.5);
 const volume=Float32Array.from({length:128**3},()=>rand()*3200);
 const scale=amplitudeScale(volume),saturated=Array.from(volume).filter(a=>{const g=amplitudeGrey(a,scale);return g===0||g===255;}).length/volume.length;
 const old=Array.from(volume).filter(a=>{const q=Math.max(0,Math.min(255,128+a*230));return q===0||q===255;}).length/volume.length;
 assert.ok(old>.99,`the fixed gain saturates real amplitudes (${old})`);
 assert.ok(saturated<.03,`scaled to its 99th percentile, at most a few percent reach black or white (${saturated})`);
 assert.equal(amplitudeGrey(0,scale),128);assert.equal(amplitudeGrey(scale,scale),255);assert.equal(amplitudeGrey(-scale*4,scale),0);
 assert.equal(amplitudeScale(new Float32Array(10)),1,'an all-zero volume is mid-grey, not a division by zero');
 assert.equal(amplitudeScale(Float32Array.from([NaN,0,0,2])),2,'non-finite values are ignored');
});
