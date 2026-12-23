import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { permitsRequest } from '@imbra/gateway-core';
import { acceptObservations } from '../server/dist/observations.js';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const route = '/v1/data/observation-proposals';
const offer = '/v1/devices/pairing-offers';
const scope = 'workspace:field';
const sample = {
  observation_id: 'sample-1', captured_at: '2025-01-01T12:34:56Z', quantity: 'synthetic depth',
  value: 4.25, unit: 'm', notes: '', consent: 'project_only', attachment_ids: [], sync_state: 'pending',
  extensions: { 'imbra.field:instrument': 'synthetic' },
};
const batch = (...records) => ({
  schema_version: '1.0.0', client_request_id: 'ios-one', scope, observations: records,
  idempotency_key: 'observation.propose:' + records.map(item => item.observation_id).sort().join(':'),
});

async function project(t, stop) {
  const dir = await mkdtemp(join(tmpdir(), 'imbra-field-'));
  t.after(async () => {
    // The daemon writes its final queue on shutdown. Let it finish before removing the workspace.
    try { await stop?.(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const workspace = join(dir, 'field');
  await mkdir(workspace, { mode: 0o700 });
  return { dir, workspace, inbox: join(workspace, '.imbra-gateway', 'observations') };
}

test('proposals require current project consent, write access and a private inbox', async t => {
  const { dir, workspace, inbox } = await project(t);
  const session = {
    principal_id: 'user:field', expires_at: new Date(Date.now() + 60_000).toISOString(),
    authority: { writable_scopes: [scope], allowed_effects: ['write'] }, extensions: {},
  };
  const submit = (body, overrides = {}) => acceptObservations(workspace, body, { ...session, ...overrides });
  for (const bad of [
    { latitude: 100, longitude: 20 }, { longitude: 2 }, { captured_at: '2025-02-30T00:00:00Z' },
    { consent: 'private_draft' }, { consent: 'reviewed_sharing' }, { sync_state: 'accepted' },
    { extensions: { 'imbra.field:project_scope': 'workspace:other' } }, { observation_id: '../bad' },
    { expected_revision: -1 }, { attachment_ids: ['../bad'] }, { value: '1' }, { verified: true },
  ]) {
    await assert.rejects(submit(batch(sample, { ...sample, observation_id: 'sample-2', ...bad })), { status: 400 });
  }
  await assert.rejects(submit(batch(sample, sample)), { status: 400 });
  await assert.rejects(submit({ ...batch(sample), idempotency_key: 'mismatch' }), { status: 400 });
  await assert.rejects(submit({ ...batch(sample), scope: 'workspace:other' }), { status: 403 });
  await assert.rejects(submit(batch(sample), { expires_at: 'invalid' }), { status: 403 });
  await assert.rejects(submit(batch(sample), { authority: { writable_scopes: [scope], allowed_effects: ['read'] } }), { status: 403 });
  await assert.rejects(stat(inbox), { code: 'ENOENT' });
  await mkdir(join(workspace, '.imbra-gateway'), { mode: 0o700 });
  const outside = join(dir, 'outside');
  await mkdir(outside, { mode: 0o700 });
  await symlink(outside, inbox, 'dir');
  await assert.rejects(submit(batch(sample)), { status: 503 });
  assert.deepEqual(await readdir(outside), []);
});

test('paired capabilities are limited to known endpoints and matching approvals', () => {
  const device = { authority: { allowed_effects: ['read'], approvals: ['approval-1'] } };
  for (const method of ['GET', 'HEAD']) {
    for (const path of ['/v1/workbench', '/v1/events', '/v1/artifacts/sample%2D1']) {
      assert.equal(permitsRequest(device, method, path).ok, true);
    }
    for (const path of ['/v1/events/stream', '/v1/devices', '/v1/artifacts/%2e%2e', '/v1/artifacts/a%2Fb', '/v1/tools']) {
      assert.equal(permitsRequest(device, method, path).ok, false);
    }
  }
  assert.equal(permitsRequest(device, 'POST', '/v1/approvals/approval-1/decisions').ok, true);
  assert.equal(permitsRequest(device, 'POST', '/v1/approvals/approval-2/decisions').ok, false);
  device.authority.allowed_effects.push('write');
  assert.equal(permitsRequest(device, 'POST', '/v1/commands').ok, false);
  assert.equal(permitsRequest(device, 'POST', route).ok, false);
});

async function gateway(t, tls = true) {
  let server;
  const { dir, workspace, inbox } = await project(t, stop);
  const cert = join(dir, 'loopback.pem');
  const key = join(dir, 'loopback.key');
  const der = join(dir, 'loopback.der');
  const config = join(dir, 'request.cnf');
  const env = { PATH: process.env.PATH, HOME: dir, OLLAMA_HOST: 'http://127.0.0.1:1' };
  await writeFile(config, [
    '[req]', 'prompt=no', 'distinguished_name=dn', 'x509_extensions=server',
    '[dn]', 'CN=127.0.0.1', '[server]', 'subjectAltName=IP:127.0.0.1',
    'extendedKeyUsage=serverAuth', 'keyUsage=digitalSignature,keyEncipherment',
  ].join('\n'));
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-keyout', key, '-out', cert, '-config', config], { env });
  await run('openssl', ['x509', '-in', cert, '-outform', 'DER', '-out', der], { env });
  const ca = await readFile(cert);
  let url, local;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const stopped = once(server, 'exit');
    server.kill('SIGTERM');
    const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
    try { await stopped; } finally { clearTimeout(timer); }
  }
  async function start() {
    await stop();
    const args = ['gateway/start.mjs', '--workspace', workspace, '--port', '0'];
    if (tls === 'dual') args.push('--device-host', '127.0.0.1', '--device-port', '0');
    if (tls) args.push('--tls-cert', cert, '--tls-key', key);
    server = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let error = '';
    server.stderr.on('data', data => { error += data; });
    const lines = createInterface({ input: server.stdout });
    const timer = setTimeout(() => server.kill('SIGKILL'), 20_000);
    try {
      for await (const line of lines) {
        const found = line.match(/https?:\/\/127\.0\.0\.1:[1-9]\d*/);
        if (found && tls === 'dual' && found[0].startsWith('http:')) { local = found[0]; continue; }
        if (found) { url = found[0]; return; }
      }
      throw Error('The temporary gateway failed to start. ' + error);
    } finally { clearTimeout(timer); }
  }
  await start();
  async function call(path, body, token, expected = 200, method = body === undefined ? 'GET' : 'POST') {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const req = request(url + path, { ca, method, headers, agent: false, signal: AbortSignal.timeout(15_000) });
    const received = once(req, 'response');
    req.end(JSON.stringify(body));
    const [response] = await received;
    let text = '';
    for await (const chunk of response) text += chunk;
    assert.equal(response.statusCode, expected, method + ' ' + path);
    return method === 'HEAD' ? undefined : JSON.parse(text);
  }
  return { call, start, inbox, dir, der, url, local, cert };
}

test('HTTPS device grants, immutable receipts, restart, lost replies and revocation', async t => {
  const { call, start, inbox } = await gateway(t);
  const plain = await call(offer, {});
  const reader = await call('/v1/devices', { code: plain.code, label: 'Reader', allow_observations: true });
  const read = await call('/v1/workbench', undefined, reader.token);
  assert.deepEqual(Object.keys(read).sort(), ['approvals', 'execution', 'problem', 'result', 'schema_version', 'session']);
  assert.deepEqual(Object.keys(read.execution).sort(), ['run_id', 'status']);
  assert.ok(Object.keys(read.session.extensions).every(key => key === 'imbra.app:protocol_required'));
  assert.equal(read.session.principal_id, reader.device_id);
  assert.deepEqual(read.problem.extensions, {});
  assert.deepEqual(read.session.authority.writable_scopes, []);
  assert.deepEqual(read.problem.authority.writable_scopes, []);
  const local = await call('/v1/workbench');
  assert.deepEqual(local.session.authority.writable_scopes, [scope]);
  assert.ok(local.knowledge);
  assert.ok(Array.isArray((await call('/v1/events?pageSize=1', undefined, reader.token)).events));
  await call('/v1/workbench', undefined, reader.token, 200, 'HEAD');
  await call('/v1/artifacts/unrelated', undefined, reader.token, 404);
  await call('/v1/approvals/missing/decisions', {}, reader.token, 409);
  for (const path of ['/health', '/v1/devices', '/v1/events/stream', '/v1/web-search', '/v1/connections']) {
    await call(path, undefined, reader.token, 403);
    await call(path, undefined, reader.token, 403, 'HEAD');
  }
  await call(route, batch(sample), reader.token, 403);
  await call(offer, { allow_observations: true }, reader.token, 403);
  const grant = await call(offer, { allow_observations: true });
  assert.equal(grant.observation_scope, scope);
  const device = await call('/v1/devices', { code: grant.code, label: 'Field' });
  const { session } = await call('/v1/workbench', undefined, device.token);
  assert.equal(session.extensions['imbra.app:observation_scope'], scope);
  assert.equal(session.authority.allowed_effects.includes('write'), false);
  await call('/v1/commands', {}, device.token, 403);
  await call(route, { ...batch(sample), scope: 'workspace:other' }, device.token, 403);
  await call(route, { ...batch(sample), padding: 'x'.repeat(1_048_576) }, device.token, 413);
  const send = body => call(route, body, device.token);
  const expected = [{ observation_id: sample.observation_id, revision: 1, state: 'accepted' }];
  const simultaneous = await Promise.all([send(batch(sample)), send(batch(sample))]);
  assert.deepEqual(simultaneous, [expected, expected]);
  await start();
  assert.deepEqual(await send({ ...batch(sample), client_request_id: 'ios-retry' }), expected);
  assert.equal((await send(batch({ ...sample, value: 8, expected_revision: 1 })))[0].state, 'conflicted');
  const names = await readdir(inbox);
  assert.equal(names.length, 1);
  const file = join(inbox, names[0]);
  const record = JSON.parse(await readFile(file, 'utf8'));
  assert.equal((await stat(file)).mode & 0o077, 0);
  assert.equal(record.device_id, device.device_id);
  assert.equal(record.observation.value, sample.value);
  assert.equal(record.state, 'pending_review');
  assert.equal(JSON.stringify(record).includes(device.token), false);
  await call('/v1/devices/' + device.device_id, undefined, undefined, 200, 'DELETE');
  await call(route, batch(sample), device.token, 401);
});

test('the real Swift client pairs and syncs project records over HTTPS', {
  skip: process.env.IMBRA_TEST_IOS !== '1',
}, async t => {
  const { call, inbox, url, dir, der } = await gateway(t);
  const loopback = await gateway(t, false);
  const { code } = await call(offer, { allow_observations: true });
  await run('swift', ['test', '--package-path', 'apps/ios', '--scratch-path', join(dir, 'swift'),
    '--filter', 'MobileIntegrationTests'], {
    cwd: root, timeout: 180_000,
    env: {
      PATH: process.env.PATH, HOME: dir, IMBRA_MOBILE_TEST_HTTP: loopback.url,
      IMBRA_MOBILE_TEST_URL: url, IMBRA_MOBILE_TEST_DER: der, IMBRA_MOBILE_TEST_CODE: code,
    },
  });
  const files = await readdir(inbox);
  assert.equal(files.length, 1);
  const saved = JSON.parse(await readFile(join(inbox, files[0]), 'utf8'));
  assert.equal(saved.observation.notes, 'project_only');
  assert.equal(saved.observation.value, 4.25);
  assert.equal(saved.state, 'pending_review');
});

test('device listener shares the local session but never inherits host permissions', async t => {
  const { call, local } = await gateway(t, 'dual');
  await call('/v1/workbench', undefined, undefined, 401);
  await call(offer, {}, undefined, 401);
  const reply = await fetch(local + offer, { method: 'POST', body: '{}' });
  assert.equal(reply.status, 200);
  const { code } = await reply.json();
  const device = await call('/v1/devices', { code, label: 'Remote reader' });
  const snapshot = await call('/v1/workbench', undefined, device.token);
  assert.deepEqual(snapshot.session.authority.writable_scopes, []);
  assert.equal(snapshot.problem.problem_id, (await (await fetch(local + '/v1/workbench')).json()).problem.problem_id);
  await call('/v1/commands', {}, device.token, 403);
});
