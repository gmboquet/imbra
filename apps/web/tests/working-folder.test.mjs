import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkbenchApp } from '../dist/src/app.js';
import { executionCatalog } from './execution-fixture.mjs';
import { executionRequest, requestFromForm } from '../dist/src/execution-environment.js';

function appFixture() {
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { activeConversation: 'a', stored: { projects: [], conversations: [{ id: 'a' }, { id: 'b' }] }, unsavedPolicy: {},
    state: { session: { extensions: { 'imbra.app:execution_environments': { ...executionCatalog, working_directory: true, live_approval: true } } } },
    preferences: { load: () => ({ defaultExecutionProfile: '' }) }, approvalMode: 'manual',
    persistConversations() {}, showExecutionEnvironment() {}, showApprovalMode() {}, announce() {} });
  return app;
}

test('working folder and environment survive follow-ups and restore per chat without changing approvals', () => {
  const app = appFixture(); app.useWorkingFolder('/tmp/project with spaces');
  assert.equal(app.approvalMode, 'manual');
  const first = app.questionExecutionRequest();
  app.restoreExecutionEnvironment();
  assert.deepEqual(app.questionExecutionRequest(), first);
  assert.equal(first.working_directory, '/tmp/project with spaces');
  app.activeConversation = 'b'; app.restoreExecutionEnvironment();
  assert.equal(app.questionExecutionRequest().profile, 'native');
  assert.equal(app.chatWorkingFolder(), null);
  app.activeConversation = 'a'; app.restoreExecutionEnvironment();
  assert.equal(app.questionExecutionRequest().profile, 'host');
  app.questionExecutionProfile = 'native';
  assert.throws(() => app.questionExecutionRequest(), /working folder/);
});

test('older runtimes and isolated profiles cannot silently discard a folder', () => {
  assert.throws(() => executionRequest(executionCatalog, '', 'host', 'auto', '/tmp/project'), /does not support/);
  assert.throws(() => executionRequest({ ...executionCatalog, working_directory: true }, '', 'native', 'auto', '/tmp/project'), /Computer access/);
  const request = executionRequest({ ...executionCatalog, working_directory: true }, '', 'host', 'auto', '/tmp/project');
  assert.deepEqual(requestFromForm(JSON.stringify(request), { ...executionCatalog, working_directory: true }, '', 'manual'), request);
  assert.throws(() => requestFromForm(JSON.stringify(request), executionCatalog, '', 'manual'), /does not support/);
  assert.throws(() => requestFromForm(JSON.stringify({ ...request, working_directory: 7 }), executionCatalog, '', 'manual'), /Invalid working folder/);
});

test('a permission choice sends a live command before saving and keeps the prior choice on failure', async () => {
  const app = appFixture(), sent = [];
  app.root = { querySelector: () => null }; app.state.execution = { run_id: 'run-a', status: 'running' };
  app.conversationThatSent = () => ({ id: 'a' });
  app.runCommand = async (kind, payload) => { assert.equal(app.approvalMode, 'manual'); sent.push({ kind, payload }); };
  await app.changeApprovalMode('auto');
  assert.deepEqual(sent, [{ kind: 'run.approval', payload: { run_id: 'run-a', approval: 'auto' } }]);
  assert.equal(app.approvalMode, 'auto');
  app.runCommand = async () => { throw Error('disconnected'); };
  await app.changeApprovalMode('manual'); assert.equal(app.approvalMode, 'auto');
  app.activeConversation = 'b'; await app.changeApprovalMode('manual');
  assert.equal(sent.length, 1, 'another chat cannot change the running chat');
});


test('research checkpoints survive transcript archiving for retrospective review', async () => {
  const { projectInteraction } = await import('../dist/src/interaction-model.js');
  const { postsFrom } = await import('../dist/src/space-model.js');
  const { merge, readArchive } = await import('../dist/src/transcript-archive.js');
  const entry = projectInteraction({ event_id: 'checkpoint', event_type: 'goal.progress', subject_id: 'run-research', stream_id: 'stream', sequence: 1,
    occurred_at: '2026-11-12T00:00:00Z', payload: { summary: 'Still working', status: 'active', checkpoint: 'Lag estimate is sensitive to the missing gauge.', next_action: 'Test the alternative time alignment.' }, artifacts: [], extensions: {} });
  const posts = postsFrom([entry], () => ({ problemId: 'run-research', parentProblemId: null }));
  const restored = readArchive({ getItem: () => JSON.stringify(merge({}, 'research', posts)) });
  assert.equal(restored.research[0].researchCheckpoint, 'Lag estimate is sensitive to the missing gauge.');
  assert.equal(restored.research[0].researchNextAction, 'Test the alternative time alignment.');
});


test('background redraws bind persistent stop and pause controls only once', async () => {
  const { installFakeDOM } = await import('./dom-fixture.mjs'); installFakeDOM();
  const root = document.createElement('div');
  const stop = document.createElement('button'); stop.id = 'messenger-stop';
  const pause = document.createElement('button'); pause.id = 'messenger-pause';
  root.append(stop, pause);
  const app = appFixture(); app.root = root; app.liveRunHere = () => ({ runId: 'test-run' });
  app.stopRequested = null; app.renderRunControls = () => {};
  const commands = []; let pauses = 0;
  app.runCommand = async (kind, payload) => { commands.push({ kind, payload }); };
  app.togglePause = () => { pauses++; };
  for (let i = 0; i < 200; i++) app.bindAdminCommands();
  stop.dispatch('click'); pause.dispatch('click');
  assert.deepEqual(commands, [{ kind: 'run.stop', payload: { run_id: 'test-run' } }]);
  assert.equal(pauses, 1);
});


test('reference folder opens its indexed material instead of an unknown-file preview', async () => {
  const { installFakeDOM } = await import('./dom-fixture.mjs'); installFakeDOM();
  const { renderAttachments } = await import('../dist/src/attachments.js');
  const app = appFixture(), calls = [], search = document.createElement('input');
  app.root = { querySelector: () => search };
  app.openFacts = () => calls.push('facts');
  app.renderKnowledge = () => {};
  app.searchStore = async path => calls.push(path);
  app.openReferenceFolder('/tmp/Reference notes');
  assert.equal(search.value, '/tmp/Reference notes');
  assert.equal(app.claimQuery, '/tmp/Reference notes');
  assert.deepEqual(calls, ['facts', '/tmp/Reference notes']);
  const row = document.createElement('ul'); let opened;
  renderAttachments(row, [{ path: '/tmp/Reference notes', name: 'Reference notes', directory: true, state: 'ready' }], item => { opened = item; });
  const button = row.querySelector('.attachment-preview');
  assert.equal(button.getAttribute('aria-label'), 'View indexed material in Reference notes');
  button.dispatch('click'); assert.equal(opened.directory, true);
});


async function compactComposer() {
  const { installFakeDOM } = await import('./dom-fixture.mjs'); installFakeDOM();
  const { mountCompactComposer } = await import('../dist/src/compact-composer.js');
  const listeners = {};
  document.addEventListener = (type, handler, capture) => {
    const group = listeners[type] ??= []; if (capture) group.unshift(handler); else group.push(handler);
  };
  const root = document.createElement('div'), form = document.createElement('form'), toolbar = document.createElement('div');
  form.id = 'messenger-composer'; toolbar.className = 'composer-toolbar';
  const route = document.createElement('div'); route.className = 'messenger-route';
  const utilities = document.createElement('div'); utilities.id = 'composer-utilities';
  const tools = document.createElement('div'); tools.id = 'workspace-tools'; utilities.append(tools);
  const controls = ['route-pick', 'question-execution', 'approval-pick', 'knowledge-pick', 'team-execution-pick'].map(id => {
    const control = document.createElement('button'); control.id = id; route.append(control); return control;
  });
  const approvalPanel = document.createElement('ul'); approvalPanel.id = 'approval-options'; approvalPanel.hidden = true;
  // Keep the real permission picker, so live commands and keyboard handlers are still exercised.
  const app = appFixture(); app.root = root;
  const action = document.createElement('button'); action.textContent = 'Add files'; action.closest = selector => selector === 'button' ? action : null; tools.append(action);
  toolbar.append(utilities, route); form.append(toolbar, approvalPanel); root.append(form);
  app.bindApprovalPicker();
  mountCompactComposer(root); mountCompactComposer(root);
  return { root, form, route, controls, tools, action, approvalPanel,
    add: root.querySelector('#composer-add-trigger'), options: root.querySelector('#composer-options-trigger'),
    addPanel: root.querySelector('#composer-add-menu-panel'), optionsPanel: root.querySelector('#composer-options-menu-panel'),
    fire: (type, target, details = {}) => {
      let stopped = false;
      for (const handler of listeners[type] ?? []) {
        handler({ target, preventDefault() {}, ...details, stopPropagation() { stopped = true; } });
        if (stopped) break;
      }
      return stopped;
    } };
}

test('compact composer keeps live permissions visible and preserves existing controls inside the form', async () => {
  const { root, form, route, controls, tools, add, options } = await compactComposer();
  assert.equal(root.querySelectorAll('#composer-options-menu').length, 1);
  for (const button of [add, controls[2], options]) {
    assert.equal(button.tagName, 'button');
    assert.equal(button.classList.contains('composer-menu-trigger'), true);
  }
  assert.equal(add.type, 'button'); assert.equal(options.type, 'button');
  assert.equal(controls[2].parentElement, route, 'permissions remain directly reachable');
  for (const control of controls) assert.equal(form.querySelector('#' + control.id), control, 'do not clone controls or lose handlers');
  assert.equal(root.querySelector('#composer-add-menu').querySelector('#workspace-tools'), tools);
});


test('composer menus are mutually exclusive without changing the selected permissions', async () => {
  const { add, options, addPanel, optionsPanel, controls, approvalPanel } = await compactComposer();
  add.dispatch('click'); assert.equal(addPanel.hidden, false);
  options.dispatch('click'); assert.equal(addPanel.hidden, true); assert.equal(optionsPanel.hidden, false);
  controls[2].dispatch('click'); assert.equal(optionsPanel.hidden, true); assert.equal(approvalPanel.hidden, false);
  add.dispatch('click'); assert.equal(approvalPanel.hidden, true); assert.equal(controls[2].getAttribute('aria-expanded'), 'false');
  assert.equal(add.getAttribute('aria-expanded'), 'true');
  add.dispatch('click'); assert.equal(addPanel.hidden, true); assert.equal(add.getAttribute('aria-expanded'), 'false');
});

test('composer menus dismiss after an action, an outside click, or Escape and return keyboard focus', async () => {
  const { root, add, options, addPanel, optionsPanel, action, fire } = await compactComposer();
  add.dispatch('click'); addPanel.dispatch('click', { target: action }); assert.equal(addPanel.hidden, true);
  options.dispatch('click'); fire('click', document.createElement('textarea')); assert.equal(optionsPanel.hidden, true);
  options.dispatch('click');
  const stopped = fire('keydown', document.createElement('textarea'), { key: 'Escape' });
  assert.equal(optionsPanel.hidden, true); assert.equal(options.focused, true);
  assert.equal(stopped, true, 'closing a menu must not trigger the global Escape-to-stop shortcut');
});


test('Escape dismisses permissions before any composer stop shortcut even when focus stayed outside', async () => {
  const { controls, approvalPanel, fire } = await compactComposer();
  controls[2].dispatch('click');
  assert.equal(approvalPanel.hidden, false);
  assert.equal(fire('keydown', document.createElement('textarea'), { key: 'Escape' }), true);
  assert.equal(approvalPanel.hidden, true); assert.equal(controls[2].getAttribute('aria-expanded'), 'false');
  assert.equal(controls[2].focused, true);
});
