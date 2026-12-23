import assert from 'node:assert/strict';
import test from 'node:test';
import { githubRepositoryInput, readGitHubInspection, readGitHubConnection, readGitHubStatus, readProjectCoordination, recoveryGroup } from '../dist/src/code-project-state.js';
import { renderProjectRecovery, renderProjectState } from '../dist/src/code-project-state-view.js';
import { mountTeamExecution } from '../dist/src/team-execution-view.js';
import { readCodeProjectDetail } from '../dist/src/team-execution.js';
import { HttpGateway } from '../dist/src/http-gateway.js';
import { GatewayError } from '../dist/src/gateway.js';
import { installFakeDOM } from './dom-fixture.mjs';
import { executionCatalog } from './execution-fixture.mjs';
import { projects, detail } from './team-execution-fixture.mjs';
import { inspected, connection, githubStatus, coordination, extendedDetail, imported } from './code-project-state-fixture.mjs';
const tick = async () => { for (let i=0;i<5;i++) await new Promise(r=>setTimeout(r,0)); };
const text = n => [n.textContent,...n.children.map(text)].join(' ');
const clone = v => structuredClone(v);

test('GitHub input accepts only repository identities and credential-free canonical hosts',()=>{
  for (const s of ['example/scientific-tools','https://github.com/example/scientific-tools.git/']) assert.equal(githubRepositoryInput(s),'example/scientific-tools');
  for (const s of ['https://token@github.com/example/repo','https://github.com.evil.test/example/repo','example/repo?token=secret','https://github.com/example/repo/tree/main','file:///repo','example/..']) assert.throws(()=>githubRepositoryInput(s));
});
test('GitHub receipts pin identities and reject inconsistent remote comparisons',()=>{
  assert.deepEqual(readGitHubInspection(inspected),inspected.github);
  assert.deepEqual(readGitHubConnection(connection),connection);
  assert.equal(readGitHubStatus(githubStatus,connection).remoteChanged,true);
  for (const value of [{...githubStatus,remoteChanged:false},{...githubStatus,publication:'published'}, {...githubStatus,schema:'future'},
    {...githubStatus,connection:{...connection,commit:'d'.repeat(40)}}, {...githubStatus,remote:{...githubStatus.remote,repository:'elsewhere/repo',url:'https://github.com/elsewhere/repo'}}]) assert.throws(()=>readGitHubStatus(value,connection));
  assert.throws(()=>readGitHubInspection({...inspected,github:{...inspected.github,url:'javascript:alert(1)'}}));
});
test('recovered failures retain their original result and require a recorded passing replacement',()=>{
  const state=readProjectCoordination(coordination), original=state.outcomes[0];
  assert.equal(original.ok,false);assert.equal(original.check.passed,false);assert.equal(original.recoveredBy,'reader-retry');
  assert.equal(recoveryGroup(original,state.outcomes),'recovered');
  assert.equal(recoveryGroup(original,state.outcomes.filter(o=>o.id!=='reader-retry')),'unresolved');
  assert.equal(recoveryGroup(undefined,state.outcomes),'unresolved');
  for(const mutate of [v=>v.tasks.push(v.tasks[0]),v=>v.outcomes[0].recoveredBy='missing',v=>v.outcomes[1].check.command='',v=>v.candidates[0].paths=[17],v=>v.schema='future']) {
    const raw=clone(coordination);mutate(raw);assert.throws(()=>readProjectCoordination(raw));
  }
});
test('project detail preserves optional evidence and malformed extras do not hide Git history',()=>{
  assert.deepEqual(readCodeProjectDetail(extendedDetail,'project-fixture'),extendedDetail);
  installFakeDOM();
  const root=document.createElement('div');
  renderProjectState(root,readCodeProjectDetail({...detail,github:{schema:'future'},coordination:{schema:'future'}},'project-fixture'),{});
  assert.match(text(root),/invalid or unsupported/);
  assert.equal(readCodeProjectDetail(detail,'project-fixture').history,detail.history);
});
test('revised checks retain their explanation and incomplete success evidence stays unresolved',()=>{
  installFakeDOM();const raw=clone(coordination);
  raw.tasks[1].checkRevision='The previous verifier expected the wrong fixture length.';
  assert.equal(readProjectCoordination(raw).tasks[1].checkRevision,raw.tasks[1].checkRevision);
  assert.match(text(renderProjectRecovery(raw)),/Reason for revising the check/);
  raw.outcomes[1].check.passed=false;
  const state=readProjectCoordination(raw);
  assert.equal(recoveryGroup(state.outcomes[0],state.outcomes),'unresolved');
  assert.equal(recoveryGroup(state.outcomes[1],state.outcomes),'unresolved');
  const displayed=text(renderProjectRecovery(raw));
  assert.match(displayed,/Recovered attempts · 0/);assert.match(displayed,/Completed attempts · 0/);
  assert.match(displayed,/Outcome needs verification/);
  delete raw.tasks[1].check;assert.throws(()=>readProjectCoordination(raw));
});
test('recovery presentation distinguishes missing files, failed checks, model claims and held candidates',()=>{
  installFakeDOM();const root=renderProjectRecovery(coordination),s=text(root);
  assert.match(s,/Needs attention · 2/);assert.match(s,/Recovered attempts · 1/);assert.match(s,/Completed attempts · 1/);
  assert.match(s,/Original attempt Not successful/);assert.match(s,/Recovered by reader-retry/);
  assert.match(s,/Recorded check failed/);assert.match(s,/Missing · tests\/test_parser.py/);
  assert.match(s,/Model-authored summary/);assert.match(s,/Private worker changes/);assert.match(s,/No outcome recorded/);
  assert.doesNotMatch(text(renderProjectRecovery(undefined)),/No persisted team attempts/);
});
test('optional verifier output survives long commands and partial failures without granting acceptance',()=>{
  installFakeDOM();const raw=clone(coordination),partial=raw.outcomes.find(o=>o.status==='partial');
  partial.check.command='python3 -c '+('long-command '.repeat(1000));
  partial.check.output='AssertionError: malformed trace header\n<script>untrusted output</script>';
  const state=readProjectCoordination(raw),outcome=state.outcomes.find(o=>o.id===partial.id);
  assert.equal(outcome.check.output,partial.check.output);assert.equal(recoveryGroup(outcome,state.outcomes),'unresolved');
  const root=renderProjectRecovery(raw);assert.match(text(root),/Recorded verifier output/);assert.match(text(root),/AssertionError: malformed trace header/);
  assert.equal(root.querySelector('script'),null);assert.match(text(root),/Needs attention · 2/);
  partial.check.output='';assert.match(text(renderProjectRecovery(raw)),/The verifier returned no text/);
  delete partial.check.output;assert.equal(readProjectCoordination(raw).outcomes.find(o=>o.id===partial.id).check.output,undefined);
  for(const output of [17,'x'.repeat(20001)]){partial.check.output=output;assert.throws(()=>readProjectCoordination(raw));}
});
test('optional verifier revisions retain exact commands and reasons with explicit bounds',()=>{
  const raw=clone(coordination),originalTasks=clone(raw.tasks),check=raw.outcomes[1].check;
  check.revision={originalCommand:'x'.repeat(20000),reason:'r'.repeat(500)};
  const parsed=readProjectCoordination(raw);
  assert.deepEqual(parsed.outcomes[1].check.revision,check.revision);assert.deepEqual(parsed.tasks,originalTasks);
  assert.notEqual(parsed.outcomes[1].check.revision,check.revision);
  for(const revision of [null,[],false,'future',{reason:'Why'},{originalCommand:'cmd'},{originalCommand:17,reason:'Why'},{originalCommand:'cmd',reason:17},
    {originalCommand:' ',reason:'Why'},{originalCommand:'cmd',reason:'\n '},{originalCommand:'x'.repeat(20001),reason:'Why'},{originalCommand:'cmd',reason:'r'.repeat(501)}]){
    check.revision=revision;assert.throws(()=>readProjectCoordination(raw));
  }
  delete check.revision;assert.equal(readProjectCoordination(raw).outcomes[1].check.revision,undefined);
});
test('read-only verifier corrections do not turn partial or failed work into accepted work',()=>{
  installFakeDOM();
  for(const status of ['partial','failed']){
    const raw=clone(coordination),o=raw.outcomes[2];o.status=status;o.ok=false;o.check.passed=true;
    o.check.revision={originalCommand:'python3 original_check.py',reason:'<script>claim of sufficient coverage</script>'};
    const parsed=readProjectCoordination(raw);assert.equal(recoveryGroup(parsed.outcomes[2],parsed.outcomes),'unresolved');
    const root=renderProjectRecovery(raw),shown=text(root);
    assert.match(shown,/Needs attention · 2/);assert.match(shown,/Command that ran/);assert.match(shown,/Original verifier command/);
    assert.match(shown,/python3 original_check.py/);assert.match(shown,/Reason for the correction/);assert.match(shown,/do not establish that the work meets the requirements/);
    assert.equal(root.querySelector('script'),null);assert.equal(root.querySelector('input'),null);assert.equal(root.querySelector('button'),null);
    const revision=root.querySelectorAll('details').find(n=>n.children[0]?.textContent==='Verifier correction');
    assert.notEqual(revision.open,true);assert.equal(revision.querySelector('pre').tabIndex,0);
  }
  const complete=readProjectCoordination(coordination);
  assert.equal(recoveryGroup(complete.outcomes[1],complete.outcomes),'completed');
  assert.equal(complete.tasks[1].check,'python3 -m unittest');
  assert.equal(complete.outcomes[1].check.command,'python3 -m unittest tests.test_empty_input');
});
test('malformed correction metadata fails safely without hiding the GitHub publication section',async()=>{
  installFakeDOM();const raw=clone(extendedDetail);raw.coordination.outcomes[1].check.revision={version:'future'};
  const root=document.createElement('div');renderProjectState(root,raw,{githubPublications:async()=>({schema_version:'imbra.code-projects/1',publications:[]})});
  await tick();assert.match(text(root),/invalid or unsupported/);assert.match(text(root),/Publish to GitHub/);assert.match(text(root),/GitHub connection/);
});

function editor(gatewayOverrides={}) {
  const {FakeElement}=installFakeDOM();FakeElement.prototype.showModal=function(){this.open=true;};FakeElement.prototype.close=function(){this.open=false;this.dispatch('close');};
  const root=new FakeElement('main'),button=new FakeElement('button');root.append(button);button.isConnected=true;
  let current='first';const records=clone(projects),calls=[];
  const gateway={codeProjects:async()=>clone(records),codeProject:async id=>({...clone(extendedDetail),project:records.projects.find(p=>p.project_id===id)}),
    inspectGitHubProject:async repo=>{calls.push(['inspect',repo]);return clone(inspected);},importGitHubProject:async(repo,commit)=>{calls.push(['import',repo,commit]);records.projects.push(imported.project);return clone(imported);},
    codeProjectGitHub:async()=>clone(githubStatus),createCodeProject:async()=>{throw Error('unexpected create');},...gatewayOverrides};
  const controller=mountTeamExecution({root,button,gateway,conversation:()=>current,supported:()=>true,environment:()=>({protocol:'imbra.execution/1',profile:'native',revision:'native-1',approval:'manual'}),environments:()=>executionCatalog,models:()=>null,managed:()=>false,choosePrimary(){}});
  const dialog=root.querySelector('dialog'),panel=dialog.querySelector('.team-github-import'),form=panel.querySelector('form'),input=form.querySelector('input');
  const importButton=()=>panel.children.find(n=>n.tagName.toLowerCase()==='button');
  const setRepo=(repo='example/scientific-tools')=>{input.value=repo;input.dispatch('input');};
  return {root,controller,dialog,panel,form,input,importButton,setRepo,calls,records,current:v=>{current=v;controller.update();}};
}
const enableCoding=e=>{const n=e.dialog.querySelector('input');n.checked=true;n.dispatch('change');};
const projectSelect=e=>e.dialog.querySelector('section').querySelector('select');
const chooseProject=(e,id='project-fixture')=>{const n=projectSelect(e);n.value=id;n.dispatch('change');};
async function beginImport(e){e.setRepo();e.form.dispatch('submit');await tick();e.importButton().dispatch('click');}
test('pending import blocks coded Send against an old project after enabling and closing the editor',async()=>{
  let resolve;const e=editor({importGitHubProject:()=>new Promise(r=>resolve=r)});await e.controller.open();chooseProject(e);
  await beginImport(e);enableCoding(e);e.dialog.close();
  const form=new FormData();form.set('objective','Implement the reader');
  assert.throws(()=>e.controller.prepare(form),/Importing repository/);
  assert.equal(form.has('team_execution'),false);assert.equal(form.get('objective'),'Implement the reader');
  assert.equal(projectSelect(e).value,'project-fixture');assert.equal(projectSelect(e).disabled,true);
  assert.match(text(e.root.querySelector('.team-project-notice')),/Importing repository/);
  await e.controller.open();assert.throws(()=>e.controller.prepare(new FormData()),/Importing repository/);
  e.records.projects.push(imported.project);resolve(imported);await tick();
  assert.equal(projectSelect(e).disabled,false);assert.equal(e.controller.prepare(new FormData()).value.project_id,'imported-fixture');
  assert.match(text(e.root.querySelector('.team-project-notice')),/example\/scientific-tools/);
});
test('pending and failed imports affect only their originating chat and preserve its previous selection',async()=>{
  let reject;const e=editor({importGitHubProject:()=>new Promise((_,r)=>reject=r)});await e.controller.open();chooseProject(e);enableCoding(e);await beginImport(e);
  e.dialog.close();e.current('second');await e.controller.open();chooseProject(e);enableCoding(e);
  assert.equal(e.controller.prepare(new FormData()).value.project_id,'project-fixture');
  reject(new GatewayError('GitHub fetch failed.',{status:422,code:'invalid_code_project'}));await tick();
  assert.equal(e.controller.prepare(new FormData()).value.project_id,'project-fixture');
  assert.doesNotMatch(text(e.root.querySelector('.team-project-notice')),/fetch failed/);
  assert.equal(e.panel.children.find(n=>n.attributes?.get('role')==='status').hidden,true);
  e.dialog.close();e.current('first');await e.controller.open();
  assert.equal(projectSelect(e).value,'project-fixture');assert.match(text(e.root.querySelector('.team-project-notice')),/GitHub fetch failed/);
  assert.equal(e.panel.children.find(n=>n.attributes?.get('role')==='status').hidden,false);
  assert.throws(()=>e.controller.prepare(new FormData()),/confirm the repository/);
  e.dialog.querySelector('.team-keep-project').dispatch('click');
  assert.equal(e.controller.prepare(new FormData()).value.project_id,'project-fixture');
});
test('known import failure stays blocked through reopen and refresh until deliberate repository selection',async()=>{
  const e=editor({importGitHubProject:async()=>{throw new GatewayError('Fetch failed.',{status:422});}});await e.controller.open();chooseProject(e);enableCoding(e);await beginImport(e);await tick();
  e.dialog.close();await e.controller.open();await e.controller.reload();
  assert.throws(()=>e.controller.prepare(new FormData()),/Fetch failed/);
  chooseProject(e,'');assert.equal(e.controller.prepare(new FormData()).value.project_id,undefined);
});
test('lost import response blocks coded Send until successful refresh AND explicit selection confirmation',async()=>{
  let posts=0,failRefresh=false;
  const e=editor({codeProjects:async()=>{if(failRefresh)throw Error('offline');return clone(projects);},importGitHubProject:async()=>{posts++;throw Error('response lost');}});
  await e.controller.open();chooseProject(e);enableCoding(e);await beginImport(e);await tick();
  assert.throws(()=>e.controller.prepare(new FormData()),/may have succeeded/);
  assert.equal(projectSelect(e).disabled,true);assert.equal(e.dialog.querySelector('.team-keep-project').hidden,true);
  e.dialog.close();await e.controller.open();assert.throws(()=>e.controller.prepare(new FormData()),/may have succeeded/);
  failRefresh=true;await e.controller.reload();assert.throws(()=>e.controller.prepare(new FormData()),/may have succeeded/);
  failRefresh=false;await e.controller.reload();assert.throws(()=>e.controller.prepare(new FormData()),/Repository list refreshed/);
  e.dialog.querySelector('.team-keep-project').dispatch('click');assert.equal(e.controller.prepare(new FormData()).value.project_id,'project-fixture');assert.equal(posts,1);
});
test('inspect then pinned import selects the exact new project without enabling execution',async()=>{
  const e=editor();await e.controller.open();assert.equal(e.importButton().hidden,true);e.setRepo();e.form.dispatch('submit');await tick();
  assert.match(text(e.panel),/Private/);assert.match(text(e.panel),new RegExp('a'.repeat(40)));assert.equal(e.importButton().disabled,false);
  e.importButton().dispatch('click');e.importButton().dispatch('click');await tick();
  assert.deepEqual(e.calls,[['inspect','example/scientific-tools'],['import','example/scientific-tools','a'.repeat(40)]]);
  assert.equal(e.controller.enabled(),false);const enabled=e.dialog.querySelector('input');enabled.checked=true;enabled.dispatch('change');
  assert.equal(e.controller.prepare(new FormData()).value.project_id,'imported-fixture');
});
test('editing the repository invalidates inspection, including late responses',async()=>{
  let resolve;const e=editor({inspectGitHubProject:()=>new Promise(r=>resolve=r)});await e.controller.open();e.setRepo();e.form.dispatch('submit');e.setRepo('other/repo');resolve(inspected);await tick();
  assert.equal(e.importButton().hidden,true);assert.doesNotMatch(text(e.panel),new RegExp('a'.repeat(40)));
});
test('unknown import blocks duplicate create/import until explicit successful list refresh',async()=>{
  let posts=0,reads=0,failRefresh=false;
  const e=editor({codeProjects:async()=>{reads++;if(failRefresh)throw Error('offline');return clone(projects);},importGitHubProject:async()=>{posts++;throw new TypeError('response lost');}});
  await e.controller.open();e.setRepo();e.form.dispatch('submit');await tick();e.importButton().dispatch('click');await tick();
  assert.equal(posts,1);assert.match(text(e.panel),/may have succeeded/);assert.equal(e.form.querySelector('button').disabled,true);
  e.dialog.close();await e.controller.open();assert.equal(e.form.querySelector('button').disabled,true,'reopening is not explicit reconciliation');
  failRefresh=true;await e.controller.reload();assert.equal(e.form.querySelector('button').disabled,true);
  failRefresh=false;await e.controller.reload();assert.equal(e.form.querySelector('button').disabled,false);assert.equal(e.importButton().hidden,true);assert.equal(posts,1);
  assert.equal(reads,4);
});
test('known import rejection requires fresh inspection and retains the input',async()=>{
  const e=editor({importGitHubProject:async()=>{throw new GatewayError('Branch moved.',{status:422,code:'invalid_code_project'});}});
  await e.controller.open();e.setRepo();e.form.dispatch('submit');await tick();e.importButton().dispatch('click');await tick();
  assert.match(text(e.panel),/Branch moved/);assert.equal(e.input.value,'example/scientific-tools');assert.equal(e.importButton().hidden,true);assert.equal(e.form.querySelector('button').disabled,false);
});
test('an import completed after navigation belongs to its originating chat',async()=>{
  let resolve;const e=editor({importGitHubProject:()=>new Promise(r=>resolve=r)});await e.controller.open();e.setRepo();e.form.dispatch('submit');await tick();e.importButton().dispatch('click');
  e.dialog.close();e.current('second');await e.controller.open();e.records.projects.push(imported.project);resolve(imported);await tick();
  const enable=()=>{const n=e.dialog.querySelector('input');n.checked=true;n.dispatch('change');};enable();assert.equal(e.controller.prepare(new FormData()).value.project_id,undefined);
  e.dialog.close();e.current('first');await e.controller.open();enable();assert.equal(e.controller.prepare(new FormData()).value.project_id,'imported-fixture');
});
test('late GitHub status is ignored after changing projects',async()=>{
  installFakeDOM();const root=document.createElement('div');let resolve;
  const dispose=renderProjectState(root,extendedDetail,{codeProjectGitHub:()=>new Promise(r=>resolve=r)});
  root.querySelector('button').dispatch('click');dispose();resolve(githubStatus);await tick();assert.doesNotMatch(text(root),/remote branch has changed/);
});
test('GitHub status shows remote movement, accepted-local diff and patch truncation',async()=>{
  installFakeDOM();const root=document.createElement('div');renderProjectState(root,extendedDetail,{codeProjectGitHub:async()=>({...clone(githubStatus),comparison:{...githubStatus.comparison,truncated:true}})});
  root.querySelector('button').dispatch('click');await tick();assert.match(text(root),/remote branch has changed/);assert.match(text(root),/Local changes · 2 paths/);assert.match(text(root),/Patch preview is truncated/);
});
test('transport sends the pinned import exactly once and encodes project identities',async()=>{
  globalThis.window={location:{href:'http://127.0.0.1:8910/'}};const calls=[],previous=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});if(String(url).endsWith('/import'))throw new TypeError('lost response');return new Response(JSON.stringify(inspected));};
  try {const g=new HttpGateway({baseURL:'http://127.0.0.1:8910/'});await g.inspectGitHubProject('example/repo');await assert.rejects(g.importGitHubProject('example/repo','a'.repeat(40)));await g.codeProjectGitHub('a/b');
    assert.equal(calls.length,3);assert.deepEqual(JSON.parse(calls[1].init.body),{repository:'example/repo',expected_commit:'a'.repeat(40)});assert.match(calls[2].url,/a%2Fb\/github$/);
  } finally {globalThis.fetch=previous;}
});
