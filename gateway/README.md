# Imbra gateway

One gateway serves the production browser, the Tauri desktop app, the iPhone and iPad app, and the terminal client. It owns the workbench session, command receipts, event history, evidence and approvals. Use one process per workspace.

## Run the standalone ZIP

Extract the gateway ZIP into an empty directory. Open a terminal in the extracted folder containing `gateway/` and `apps/`. Install Node.js 22.13 or later. Use the name of a locally installed Ollama chat model in place of `MODEL`. The model runtime and weights are separate. For Zstandard-compressed TIFF previews, use a Node.js build with native Zstandard support.

```sh
node gateway/start.mjs --web --model MODEL --workspace "$HOME/Imbra-Experiments/Gateway"
```

Open [the local workbench](http://127.0.0.1:8732/). Start the Tauri app on the same computer or open a second terminal in the extracted directory and run

```sh
node apps/cli/bin/imbra.mjs whoami --json
node apps/cli/bin/imbra.mjs status --json
node apps/cli/bin/imbra.mjs --help
```

The ZIP contains compiled modules, dependencies, browser assets and checksums. No npm install or source checkout is needed. Use Ctrl-C to stop. Restart with the same directory to reopen the workspace.

## Build from source

From the repository root, use Node.js 22.13 or later, npm and Python 3.11 or later.

```sh
npm ci
npm run start:gateway -- --model MODEL
```

Use `npm run gateway -- --workspace DIRECTORY` for the server alone. Build the distribution with `npm run package:gateway`. The gateway ZIP and its SHA-256 checksum appear under `dist/<version>/`. The signed native apps and model weights are separate.

## Local access and data

- The default address is `http://127.0.0.1:8732`. Local processes have operator access. Use a trusted, single-user computer. Never expose this port through a proxy or tunnel.
- Choose a trusted workspace. The default is `~/Imbra-Experiments/Gateway`. Its `.imbra-gateway/` directory holds private data including records, evidence, device grants and settings. Keep credentials and private keys outside the workspace. Workspace configuration can launch local programs.
- The browser session uses the same origin as the gateway. The Tauri origins and loopback web client on port 5731 are also allowed. To use another trusted web host, set `IMBRA_GATEWAY_WEB_ORIGIN` to its exact origin. Browser access grants the host operator privileges.
- The normal local provider uses Ollama on port 11434. Without `--model`, routing can select among discoverable models. A named model takes precedence for automatic requests. An explicit per-message selection still wins. Use Settings to configure other providers. Shell provider keys are ignored unless `IMBRA_GATEWAY_ENV_PROVIDERS=1`. The gateway does not load a workspace environment file.
- Review approvals before allowing tool actions. Automatic approval affects subsequent eligible actions. Local tools run with your account permissions. A workspace is not an operating system sandbox.
- Background self-training, model trials and paid model probes start disabled. Explicit settings are `IMBRA_GATEWAY_SELF_TRAINING=on`, `IMBRA_GATEWAY_ROUTING_TRIALS` and `IMBRA_GATEWAY_PROBE_MODELS=1`. Previously enabled routines can resume on startup.
- The scientific knowledge engine uses Python 3.11 or later with the standard library. Set `IMBRA_GATEWAY_PYTHON` if `python3` is unavailable. Optional previews may need NumPy, Matplotlib and format-specific decoders. Fine-tuning needs an MLX environment and local weights. Set `IMBRA_GATEWAY_TRAINER_PYTHON` to the interpreter that has mlx-lm installed.

Optional seismic interpretation requires an explicitly configured `SEISCODE_BASE_URL` pointing to an approved HTTPS service or loopback test service. Metadata inspection and local knowledge review work without it.

## Connect a phone or a remote terminal

Keep desktop and browser access on loopback. Add a paired-only TLS listener using the host's LAN address, a port reachable from the device, and a certificate trusted by that device. Replace the example address and paths. The certificate must match the name or IP used by the phone.

```sh
node gateway/start.mjs --web --model MODEL --device-host 192.0.2.10 --device-port 8743 \
  --tls-cert /path/to/fullchain.pem --tls-key /path/to/private.key
```

In a second local terminal, issue a short-lived, single-use pairing code.

```sh
node apps/cli/bin/imbra.mjs pairing-offer
```

Enter the HTTPS origin and code in the phone's Connection screen. A paired reader can view the active problem, its result, linked evidence and selected events, and decide authorized pending approvals. It cannot administer the gateway or submit commands. To also grant proposal delivery for this project, create the code with `pairing-offer --allow-observations`. Confirm the returned scope before sharing the code. Accepted proposals are stored under `.imbra-gateway/observations/` for review. Receipt confirms delivery only.

To revoke a lost device on the default local listener, find its ID with `curl http://127.0.0.1:8732/v1/devices` and run `curl -X DELETE http://127.0.0.1:8732/v1/devices/DEVICE_ID`. Forgetting a connection on the phone removes the local token only. To use a single HTTPS listener instead, supply `--host`, `--port`, `--tls-cert` and `--tls-key` without the device options.

## Harness integration

The separately installable Python harness and the unified Mac and browser launcher continue to run independently. The launcher handles verified chat, proof goals and RSI jobs. To expose selected run checks to the gateway, copy the generated `mcpServers.imbra` entry from the launcher's private `mixle-connection.json` into the trusted workspace's `.imbra-gateway.json`, preserving other server entries. Review the interpreter and runs directory first. Restart the gateway. This read-only connection is optional. A local-only command blocks external tool servers.

## Checks from a source checkout

```sh
npm run build
npm run test:gateway
IMBRA_TEST_IOS=1 node --test gateway/tests/mobile.test.mjs
```

The last command requires macOS and Xcode. The automated gateway suite uses isolated workspaces and a local test provider. To exercise a real model on a disposable workspace, start the gateway with `--port 18732 --model MODEL --workspace DIRECTORY` and run

```sh
IMBRA_GATEWAY=http://127.0.0.1:18732 npm run test:live -w @imbra/cli
```
