#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { lstatSync, mkdirSync, realpathSync, readFileSync } from 'node:fs';

const { values } = parseArgs({ options: {
  workspace: { type: 'string' }, model: { type: 'string' },
  'device-host': { type: 'string' }, 'device-port': { type: 'string' },
  host: { type: 'string' }, port: { type: 'string' },
  'tls-cert': { type: 'string' }, 'tls-key': { type: 'string' },
  web: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
} });

if (values.help) {
  console.log(`Start the Imbra gateway

node gateway/start.mjs [--workspace DIRECTORY] [--model OLLAMA_MODEL] [--web]
                       [--host ADDRESS] [--port PORT] [--tls-cert FILE --tls-key FILE]

Defaults to ~/Imbra-Experiments/Gateway and 127.0.0.1:8732.
Use a trusted workspace. --web serves the packaged client to local browsers.
Use --device-host ADDRESS --device-port PORT for a second, paired-only TLS listener.
Network access requires TLS and device pairing. Keep keys outside the workspace.`);
  process.exit(0);
}

async function start() {
  process.umask(0o077);
  const env = process.env;
  const host = values.host ?? env.IMBRA_GATEWAY_HOST ?? '127.0.0.1';
  const port = values.port ?? env.IMBRA_GATEWAY_PORT ?? '8732';
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw Error('Invalid port');
  const cert = values['tls-cert'] ?? env.IMBRA_GATEWAY_TLS_CERT;
  const key = values['tls-key'] ?? env.IMBRA_GATEWAY_TLS_KEY;
  if (!!cert !== !!key) throw Error('Supply both --tls-cert and --tls-key');
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !cert) {
    throw Error('Network listeners require --tls-cert and --tls-key');
  }
  if (values['device-port'] !== undefined || values['device-host'] !== undefined) {
    const devices = values['device-port'] ?? '';
    if (!cert || !key || !values['device-host'] || !/^\d{1,5}$/.test(devices) || Number(devices) > 65535) {
      throw Error('Supply --device-host, --device-port, --tls-cert and --tls-key together');
    }
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw Error('The primary listener must stay on loopback');
    env.IMBRA_GATEWAY_DEVICE_HOST = values['device-host'];
    env.IMBRA_GATEWAY_DEVICE_PORT = devices;
  } else {
    delete env.IMBRA_GATEWAY_DEVICE_PORT;
    delete env.IMBRA_GATEWAY_DEVICE_HOST;
  }
  if (cert && key) {
    env.IMBRA_GATEWAY_TLS_CERT = resolve(cert);
    env.IMBRA_GATEWAY_TLS_KEY = resolve(key);
  }
  if (values.web) {
    readFileSync(new URL('../apps/desktop/dist/production/index.html', import.meta.url));
    env.IMBRA_GATEWAY_WEB = '1';
  }
  const { workspaceHere } = await import('./core/dist/config.js');
  const explicit = values.workspace ?? env.IMBRA_GATEWAY_WORKSPACE ?? env.IMBRA_GATEWAY_HOME;
  const directory = explicit ?? workspaceHere().root;
  if (!directory.trim()) throw Error('Supply a workspace directory');
  mkdirSync(directory, {recursive: true});
  const workspace = realpathSync(directory);
  const store = join(workspace, '.imbra-gateway');
  const info = lstatSync(store, {throwIfNoEntry: false});
  if (info && !info.isDirectory()) throw Error('The gateway store must be a real directory');
  mkdirSync(store, {recursive: true});
  Object.assign(env, {
    ...(explicit === undefined ? {} : { IMBRA_GATEWAY_HOME: workspace }),
    IMBRA_GATEWAY_HOST: host, IMBRA_GATEWAY_PORT: port,
    IMBRA_GATEWAY_SELF_TRAINING: env.IMBRA_GATEWAY_SELF_TRAINING ?? 'off',
    IMBRA_GATEWAY_ROUTING_TRIALS: env.IMBRA_GATEWAY_ROUTING_TRIALS ?? 'off',
  });
  if (values.model) {
    env.OLLAMA_MODEL = values.model;
    env.IMBRA_GATEWAY_PROVIDER = 'ollama';
    env.IMBRA_GATEWAY_DEFAULT_MODEL = values.model;
  }
  if (env.IMBRA_GATEWAY_TRAINER_PYTHON && !env.IMBRA_GATEWAY_TRAINER) {
    env.IMBRA_GATEWAY_TRAINER = fileURLToPath(new URL('./tools/trainer/mlx_lora.py', import.meta.url));
  }
  process.chdir(workspace);
  const { startGateway } = await import('./server/dist/daemon.js');
  await startGateway();
}

start().catch(error => {
  console.error('Imbra gateway failed to start:', error.message);
  process.exit(1);
});
