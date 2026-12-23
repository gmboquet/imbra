import assert from 'node:assert/strict';
import test from 'node:test';
import { installFakeDOM } from './dom-fixture.mjs';
import { mountWorkspaceHubs } from '../dist/src/workspace-hubs.js';

const textOf = node => [node.textContent, ...(node.children ?? []).map(textOf)].join(' ');
function fixture() {
  installFakeDOM();
  const root = document.createElement('main');
  for (const id of ['team-workers','resource-models','resource-balances','resource-actions','team-actions']) {
    const node = document.createElement('div'); node.id = id; root.append(node);
  }
  const intents = [];
  const hub = mountWorkspaceHubs(root, {
    navigate: view => intents.push(['navigate',view]), message: candidate => intents.push(['message',candidate.id]), group: () => intents.push(['group']),
  });
  const refresh = root.querySelector('#resource-actions').querySelectorAll('button')[1];
  // The status sentence sits with the balances it describes; the actions row holds only buttons.
  const status = [...root.children].find(node => node.tagName.toLowerCase() === 'p');
  return { root, hub, refresh, status, intents };
}
const policy = (principal, available) => ({principal, max_active:4, account:{ resources:{tokens:{unit:'tokens',ceiling:1000,reserved:100,spent:1000-100-available,available}}}});

test('a failed resource refresh keeps the last account values and explains that they are stale', async () => {
  const f = fixture(); assert.equal(f.refresh.disabled,true);
  f.hub.setConnection({policy:async () => {throw new Error('Connection lost.');}}, policy('researcher',600));
  const before = textOf(f.root.querySelector('#resource-balances'));
  assert.match(before,/600 tokens available/); assert.match(before,/100 reserved · 300 used/);
  f.refresh.dispatch('click'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(textOf(f.root.querySelector('#resource-balances')),before);
  assert.match(f.status.textContent,/Connection lost.*Previously loaded/); assert.equal(f.refresh.disabled,false);
});

/*
 * Found on 2026-09-29: every Resources view of a machine with no team workspace was headed "Resource
 * allowances come from a team workspace. Connect one in Settings", over nothing it could show.
 */
test('the allowance line is said only while a team workspace is connected', () => {
  const f = fixture();
  assert.equal(f.status.hidden, true, 'nothing is connected when the view opens');
  f.hub.setConnection({policy:async () => policy('researcher',600)}, policy('researcher',600));
  assert.equal(f.status.hidden, false);
  f.hub.setConnection(null, null);
  assert.equal(f.status.hidden, true, 'and it goes when the workspace does');
});

test('a late response from the previous workspace cannot overwrite the current account', async () => {
  const f = fixture(); let release;
  f.hub.setConnection({policy:() => new Promise(resolve => {release=resolve;})}, policy('old-workspace',700));
  f.refresh.dispatch('click');
  f.hub.setConnection({policy:async () => policy('new-workspace',200)},policy('new-workspace',200));
  release(policy('old-workspace',800)); await new Promise(resolve => setImmediate(resolve));
  const balance = textOf(f.root.querySelector('#resource-balances'));
  assert.match(balance,/new-workspace/); assert.match(balance,/200 tokens available/); assert.doesNotMatch(balance,/old-workspace/);
});

test('worker and model actions use the current directory and do not dispatch work merely by browsing', () => {
  const f = fixture(), worker = {id:'worker-research',displayName:'Research specialist',kind:'agent',detail:'Research worker'};
  f.hub.setInventory([worker,{id:'local-model',displayName:'Local model',kind:'model'}, {id:'cheap',displayName:'Cheap',kind:'model'}],false);
  assert.equal(f.intents.length,0);
  assert.equal(f.root.querySelector('#team-workers').querySelectorAll('article').length,1);
  assert.equal(f.root.querySelector('#resource-models').querySelectorAll('article').length,1);
  const message = f.root.querySelector('#team-workers').querySelector('button');
  f.hub.setInventory([worker,{id:'local-model',displayName:'Local model',kind:'model'}, {id:'cheap',displayName:'Cheap',kind:'model'}],true);
  assert.equal(f.root.querySelector('#team-workers').querySelector('button'),message);
  assert.equal(f.root.querySelector('#team-actions').querySelectorAll('button')[1].hidden,false);
  message.dispatch('click'); assert.deepEqual(f.intents,[['message','worker-research']]);
});

const roster = entries => ({ roles: entries, says: '4 of 8 roles filled; nothing serves speech.', path: '/models/roster.json', because: null });
const role = over => ({ role: 'image_generation', model: 'DRAW.2-small-4B', servedBy: 'mlx', path: null, revision: null, why: null, python: null, availability: 'filled', because: 'Weights present.', ...over });

test('the models tab says which part each model plays, why one is not ready, and offers a picture only where one can be made', () => {
  const f = fixture();
  f.hub.setRoster(roster([
    role({ role: 'vision', model: 'base2.5-vl-local:latest', servedBy: 'onsite' }),
    role({ why: 'The quick one.' }),
    role({ model: 'Base-Image-2512', availability: 'empty', because: 'transformer/diffusion_pytorch_model-00007-of-00009.safetensors is not there.' }),
    role({ model: 'image-generator-v1-5', availability: 'unknown', because: 'Whether its python has diffusers is being checked.' }),
    role({ role: 'speech', model: null, servedBy: 'none', availability: 'empty', because: null }),
  ]));
  const section = f.root.querySelector('.model-roster');
  assert.ok(section, 'the roster sits beside the model list');
  const shown = textOf(section);
  for (const words of ['What each model is for', '4 of 8 roles filled', 'Describing pictures', 'Making pictures', 'Transcribing recordings',
    'The quick one.', 'Ready', 'Not available', 'Not checked yet', '00007-of-00009', 'Nothing declared', 'Nothing is declared for this part']) {
    assert.ok(shown.includes(words), `${words} is not on the tab`);
  }
  assert.doesNotMatch(shown, /image_generation|document_ocr/, 'a role reaches the screen in words');
  const buttons = section.querySelectorAll('button');
  assert.equal(buttons.length, 1, 'only the ready picture model offers to make one');
  assert.equal(buttons[0].textContent, 'Make a picture');
  assert.equal(f.intents.length, 0, 'reading the tab starts nothing');
  buttons[0].dispatch('click');
  assert.deepEqual(f.intents, [['message', 'DRAW.2-small-4B']]);
});

test('an unchanged roster is not redrawn under somebody reading it, and a daemon without one says so', () => {
  const f = fixture();
  const same = roster([role({})]);
  f.hub.setRoster(same);
  const button = f.root.querySelector('.model-roster').querySelector('button');
  f.hub.setRoster(JSON.parse(JSON.stringify(same)));
  assert.equal(f.root.querySelector('.model-roster').querySelector('button'), button);
  f.hub.setRoster({ roles: [], says: 'This workspace does not report which models serve which part.', path: null, because: 'The daemon sent no roster. It may predate the roster, which is not the same as having no models.' });
  assert.match(textOf(f.root.querySelector('.model-roster')), /not the same as having no models/);
});
