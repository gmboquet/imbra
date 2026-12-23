import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {publicationBranch,publicationInput,publicationBlock,readPublication,readPublicationEnvelope,readPublications,newPublicationDraft} from '../dist/src/github-publication.js';
import {mountGitHubPublication} from '../dist/src/github-publication-view.js';
import {readGitHubStatus} from '../dist/src/code-project-state.js';
import {HttpGateway} from '../dist/src/http-gateway.js';
import {installFakeDOM} from './dom-fixture.mjs';
import {review,connection,status,envelope,published} from './github-publication-fixture.mjs';
const tick=async()=>{for(let i=0;i<4;i++)await new Promise(r=>setTimeout(r,0));};
const text=n=>[n.textContent,...n.children.map(text)].join(' ');
const buttons=n=>n.querySelectorAll('button');
const button=(n,name)=>buttons(n).find(b=>b.textContent===name);
const clone=v=>structuredClone(v);
function editor(overrides={},state=newPublicationDraft(),project='project-one') {
  installFakeDOM();const root=document.createElement('div'),calls=[],rows=[];
  const gateway={githubPublications:async()=>({schema_version:'imbra.code-projects/1',publications:clone(rows)}),
    prepareGitHubPublication:async(id,input)=>{calls.push(['prepare',id,input]);const r={...review(),...input};rows.push(r);return envelope(r);},
    publishGitHubPublication:async(id,rid)=>{calls.push(['publish',id,rid]);const r=published(rows.find(r=>r.id===rid));rows.splice(0,rows.length,r);return envelope(r);},...overrides};
  const view=mountGitHubPublication(root,project,connection,gateway,state);
  const fill=()=>{const controls=[...root.querySelectorAll('input'),...root.querySelectorAll('textarea')];for(const [i,v] of ['research/trace-reader','Add trace reader validation','Test malformed seismic trace headers.\nKeep the existing reader behavior.'].entries()){controls[i].value=v;controls[i].dispatch('input');}};
  return{root,state,calls,rows,gateway,view,fill,form:()=>root.querySelector('form'),prepare:()=>button(root,'Review exact changes'),publish:()=>button(root,'Publish draft PR'),retry:()=>button(root,'Reconcile and retry this publication'),refresh:()=>button(root,'Refresh publication records')};
}
test('runtime route-shaped fixtures decode without inventing publication success',async()=>{
  const fixture=JSON.parse(await readFile(new URL('./fixtures/github-publication.json',import.meta.url),'utf8'));
  assert.equal(readPublicationEnvelope(fixture.prepare,connection).state,'prepared');
  assert.equal(readPublications(fixture.uncertain,connection)[0].state,'uncertain');
  assert.equal(readPublicationEnvelope(fixture.publish,connection).pullRequest.number,1);
});
test('publication input and receipts reject default branches, redirected PR links, mismatched identities and malformed evidence',()=>{
  for(const branch of ['main','../bad','a..b','a.lock','a//b','/bad','a/.hidden','a/branch.'])assert.throws(()=>publicationInput({branch,title:'Title',body:''},connection));
  assert.equal(publicationBranch('research/trace-reader'),'research/trace-reader');
  for(const mutate of [r=>r.repository='another/repo',r=>r.base='other',r=>r.expectedBranch='broken',r=>r.patch='x'.repeat(200001),r=>r.truncated=true,r=>r.pullRequest.url='https://github.com.evil.test/fixture/preview/pull/7',r=>r.pullRequest.head='c'.repeat(40),r=>delete r.pullRequest,r=>r.paths=[17]]){
    const r=published(review());mutate(r);assert.throws(()=>readPublication(r,connection));
  }
  const r=review();assert.throws(()=>readPublications({schema_version:'imbra.code-projects/1',publications:[r,r]},connection));
});
test('publication gates require full exact changes, writable unchanged base and nonexpired unstarted reviews',()=>{
  const r=review();assert.equal(publicationBlock(status(),r),null);
  for(const mutate of [s=>s.remoteChanged=true,s=>s.remote.canPush=false,s=>s.remote.archived=true,s=>s.remote.defaultBranch='other',s=>s.comparison.truncated=true,s=>s.comparison.paths=[],s=>s.comparison.patch='',s=>s.comparison.head='c'.repeat(40),s=>s.comparison.patch+='different']){const s=status();mutate(s);assert.ok(publicationBlock(s,r));}
  r.createdAt='2020-01-01T00:00:00Z';assert.ok(publicationBlock(status(),r));
  assert.equal(publicationBlock(status(),{...r,state:'uncertain'},true),null);
});
test('historical published status does not assert that the current head was published',()=>{
  const s=status();s.publication='published';s.publications=[published(review())];s.comparison.head='c'.repeat(40);
  const parsed=readGitHubStatus(s,connection);assert.equal(parsed.publication,'published');assert.equal(parsed.comparison.head,'c'.repeat(40));
  assert.throws(()=>readGitHubStatus({...s,publications:undefined},connection));
});
test('prepare shows exact review and only explicit publish sends that same review once',async()=>{
  let resolve;const e=editor({publishGitHubPublication:async(id,rid)=>{e.calls.push(['publish',id,rid]);return new Promise(r=>resolve=r);}});await tick();e.fill();assert.equal(e.prepare().disabled,true);
  e.view.updateStatus(status());e.form().dispatch('submit');await tick();assert.equal(e.calls.length,1);assert.equal(e.publish().disabled,false);
  assert.match(text(e.root),/Complete patch to publish/);assert.match(text(e.root),/Expected remote base commit/);assert.match(text(e.root),/Test malformed seismic trace headers/);
  const click=e.publish();click.dispatch('click');click.dispatch('click');assert.equal(e.calls.filter(c=>c[0]==='publish').length,1);
  resolve(envelope(published(e.state.review)));await tick();assert.match(text(e.root),/does not establish that the current local head is published/);
  assert.equal(e.publish(),undefined);assert.equal(e.root.querySelector('a').href,'https://github.com/fixture/preview/pull/7');
});
test('lost response keeps draft and review identity, blocks new prepare and reconciles the same publication',async()=>{
  let n=0;const e=editor({publishGitHubPublication:async(id,rid)=>{e.calls.push(['publish',id,rid]);if(++n===1)throw Error('response lost');return envelope(published(e.state.review));}});
  await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');await tick();const id=e.state.review.id;
  e.publish().dispatch('click');await tick();assert.match(text(e.root),/may have succeeded/);assert.equal(e.prepare().disabled,true);assert.equal(e.retry().disabled,false);
  assert.match(text(e.root),/Publication outcome uncertain/);assert.equal(e.state.input.title,'Add trace reader validation');e.retry().dispatch('click');await tick();
  assert.deepEqual(e.calls.filter(c=>c[0]==='publish').map(c=>c[2]),[id,id]);assert.equal(e.calls.filter(c=>c[0]==='prepare').length,1);
});
test('uncertain receipts survive fresh mounts and can be reconciled after 24 hours',async()=>{
  const r={...review(),createdAt:'2020-01-01T00:00:00Z',state:'uncertain'};
  const e=editor({githubPublications:async()=>({schema_version:'imbra.code-projects/1',publications:[r]})});await tick();e.view.updateStatus(status());
  button(e.root,'Inspect this review').dispatch('click');assert.equal(e.retry().disabled,false);assert.equal(e.prepare().disabled,true);assert.match(text(e.root),/same review ID/);
});
test('reconciliation can recover the original receipt after local and remote revisions advance',async()=>{
  const r={...review(),createdAt:'2020-01-01T00:00:00Z',state:'uncertain'};
  const e=editor({githubPublications:async()=>({schema_version:'imbra.code-projects/1',publications:[r]}),
    publishGitHubPublication:async(id,rid)=>{e.calls.push(['publish',id,rid]);return envelope(published(r));}});
  await tick();button(e.root,'Inspect this review').dispatch('click');
  assert.equal(e.retry().disabled,false); // Reconciliation can work even when live status is unavailable.
  const moved=status();moved.remoteChanged=true;moved.remote.commit='c'.repeat(40);moved.comparison.head='d'.repeat(40);moved.comparison.patch='new work';
  e.view.updateStatus(moved);assert.equal(e.retry().disabled,false);assert.equal(e.prepare().disabled,true);
  e.retry().dispatch('click');await tick();
  assert.deepEqual(e.calls,[['publish','project-one',r.id]]);
  assert.equal(e.state.review.head,r.head);assert.notEqual(e.state.review.head,moved.comparison.head);
  assert.match(text(e.root),/does not establish that the current local head is published/);
});
test('refresh cannot discard a locally uncertain publication when the server omits its record',async()=>{
  const e=editor({publishGitHubPublication:async()=>{throw Error('response lost');}});
  await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');await tick();
  const id=e.state.review.id;e.publish().dispatch('click');await tick();e.rows.splice(0);
  e.refresh().dispatch('click');await tick();
  assert.equal(e.state.review.id,id);assert.equal(e.state.uncertain.has(id),true);
  assert.equal(e.prepare().disabled,true);assert.equal(e.retry().disabled,false);
});
test('late prepare results survive project switching without replacing another project draft',async()=>{
  let resolve;const e=editor({prepareGitHubPublication:()=>new Promise(r=>resolve=r)});await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');e.view.dispose();
  const other=editor({},newPublicationDraft(),'project-two');await tick();other.fill();resolve(envelope(review()));await tick();
  assert.equal(other.state.review,null);assert.equal(e.state.review.id,review().id);
  const returned=editor({githubPublications:async()=>({schema_version:'imbra.code-projects/1',publications:[e.state.review]})},e.state);await tick();assert.equal(returned.state.input.branch,'research/trace-reader');assert.match(text(returned.root),/Exact publication review/);
});
test('late publish completion updates the originating store after its view closes',async()=>{
  let resolve;const e=editor({publishGitHubPublication:()=>new Promise(r=>resolve=r)});await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');await tick();e.publish().dispatch('click');e.view.dispose();
  const returned=editor({},e.state);returned.view.updateStatus(status());assert.equal(returned.publish().disabled,true);resolve(envelope(published(e.state.review)));await tick();
  assert.match(text(returned.root),/Publication receipt recorded/);assert.equal(returned.state.pending,null);
});
test('unknown prepare cannot be cleared just by reopening and preserves the form draft',async()=>{
  const e=editor({prepareGitHubPublication:async()=>{throw Error('offline');}});await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');await tick();assert.equal(e.state.prepareUnknown,true);e.view.dispose();
  const reopened=editor({},e.state);await tick();reopened.view.updateStatus(status());assert.equal(reopened.prepare().disabled,true);assert.equal(reopened.state.input.body,e.state.input.body);
  reopened.refresh().dispatch('click');await tick();assert.equal(reopened.state.prepareUnknown,false);assert.equal(reopened.prepare().disabled,false);
});
test('editing a draft invalidates the displayed review and changed diff disables publication',async()=>{
  const e=editor();await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');await tick();
  e.view.updateStatus({...status(),comparison:{...status().comparison,patch:'changed'}});assert.equal(e.publish().disabled,true);
  const title=e.root.querySelectorAll('input')[1];title.value='New title';title.dispatch('input');assert.equal(e.publish(),undefined);assert.equal(e.state.input.title,'New title');assert.equal(e.state.records.length,1);
});
test('malformed success or changed review content remains uncertain with the original immutable review',async()=>{
  const e=editor({publishGitHubPublication:async()=>envelope({...published(e.state.review),body:'changed after review'})});await tick();e.fill();e.view.updateStatus(status());e.form().dispatch('submit');await tick();const original=e.state.review.body;e.publish().dispatch('click');await tick();
  assert.equal(e.state.review.body,original);assert.equal(e.state.uncertain.size,1);assert.equal(e.root.querySelector('a'),null);
});
test('an unavailable publication extension fails closed without discarding the draft',async()=>{
  const state=newPublicationDraft();state.input.title='Keep this title';const e=editor({githubPublications:async()=>{throw Error('unsupported');}},state);await tick();e.view.updateStatus(status());assert.equal(e.prepare().disabled,true);assert.equal(e.state.input.title,'Keep this title');assert.match(text(e.root),/Publication records are unavailable/);assert.doesNotMatch(text(e.root),/Loading publication records/);
});
test('publication transport sends encoded identities and never retries a lost POST automatically',async()=>{
  globalThis.window={location:{href:'http://127.0.0.1:8910/'}};const old=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,init)=>{calls.push([String(url),init]);if(String(url).endsWith('/publish'))throw Error('lost');return new Response('{}');};
  try{const g=new HttpGateway({baseURL:'http://127.0.0.1:8910/'});await g.githubPublications('a/b');await g.prepareGitHubPublication('a/b',{branch:'feature',title:'Title',body:'Body'});await assert.rejects(g.publishGitHubPublication('a/b',review().id));assert.equal(calls.length,3);assert.match(calls[0][0],/a%2Fb\/github\/publications$/);assert.deepEqual(JSON.parse(calls[2][1].body),{review_id:review().id});}
  finally{globalThis.fetch=old;}
});
