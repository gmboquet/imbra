# Imbra

Imbra is a local scientific workbench and a Python agent harness. Ask a question in Chat, inspect a checked proof or certificate, and run a training experiment with held-out evaluation. The Mac and browser packages share one backend, model selection, conversations and job history.

## Use the app

Extract the **Imbra 0.2.1** Mac or local browser archive. Run `Install.command` with Python 3.11 available, then open `Imbra.app` or `Open in Browser.command`. Use one launcher per data directory. See the [installation guide](docs/unified.md) for local models, Lean, folder approvals and the optional [Mixle Agent connection](harness/MIXLE.md).

To build the browser package from this checkout on macOS or Linux, install Node.js 22.13 or newer and Python 3.11, then run

```sh
python3.11 -m venv .venv-build
. .venv-build/bin/activate
python -m pip install -r requirements-build.txt
npm ci
npm run package:app
```

For the Apple silicon window, run `npm run package:app -- --mac` on a Mac with the Swift toolchain. The [build guide](RELEASE.md) covers both layouts and the clean installation checks. Find the app ZIP under `dist/0.2.1/` and the standalone Python packages under `harness/dist/0.1.0a8/`. The build uses the checked-out [harness](harness/) and the included GeoLean module. No sibling checkout or external gateway is required.

## Install just the Python harness

Use Python 3.11 or later. From the repository root, run

```sh
python3 -m venv .venv-harness
. .venv-harness/bin/activate
python -m pip install ./harness
imbra-harness demo
imbra-conformance
```

The core harness uses the Python standard library. It can be installed from the `harness/` directory alone, its wheel or its source distribution. See [standalone usage](harness/README.md) for tools, providers, execution limits and replay. For optional scientific verification and training on Python 3.11, install the RSI extra. See the [research guide](harness/RSI.md) for Lean setup and replay requirements.

```sh
python -m pip install './harness[rsi]'
```

Read the [RSI guide](harness/RSI.md) for the research CLI and the local model and compiler prerequisites. The [architecture guide](docs/architecture.md) describes how the runtime connects to the clients.

## Try the sample workbench

Use Node.js 22.13 or later, npm, and Python 3.11 or later. From the
repository root on `main`, run the following commands.

```sh
npm ci
npm run package:web
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
```

Open [the local demo](http://127.0.0.1:8000/). The demo uses synthetic terrain, sensor readings,
well logs and a simulated review. It works without a gateway. Sending new messages requires a live
connection. Press Ctrl-C in the terminal to stop the server.

## Run the included gateway

The web workbench, Tauri desktop app, CLI and iOS client can share one [Imbra gateway](gateway/README.md). Use Node.js 22.13 or later, Python 3.11 or later and a running Ollama installation. Replace `MODEL` with an installed chat model.

```sh
npm ci
npm run start:gateway -- --model MODEL
```

Open [the workbench](http://127.0.0.1:8732/). The default workspace is `~/Imbra-Experiments/Gateway`. The [device setup](gateway/README.md#connect-a-phone-or-a-remote-terminal) adds a separate HTTPS port for paired phones while the other clients continue on loopback.

Build the [standalone gateway ZIP](RELEASE.md#gateway-distribution) with `npm run package:gateway`. Run `node gateway/start.mjs --web --model MODEL` in the extracted folder. The unified launcher continues to start its own Python backend for verified chat and RSI experiments.

## Local tasks

In the unified app, open **Local tasks** from the sidebar or send
`/workspace`. Approve a working folder once for file changes, experimental
runs and named agents. See the [task commands](docs/local-tasks.md),
[training guide](docs/training.md) and [Agent S controls](docs/computer.md).

## Open a local harness summary

Use the summary viewer for a record from a separate harness installation. To create an example, run
`imbra-harness demo --json > run.json`. Choose **Research → Open… →
Harness summary…** and select `run.json`. The preview includes the recorded
answer, status, model, and receipt count. Verification and replay require
the original harness store.

## RSI experiments

Choose **Research → Open… → RSI experiments…** to compare local experiment
summaries, including controls, failures, repairs and study limitations. The
[RSI guide](docs/rsi.md) covers collection, training exports and local job
controls. Its synthetic CPU example runs without a model account or gateway.

## Clients

| Client | What it provides |
| --- | --- |
| [Web](apps/web/README.md) | Sample research, the live workbench, and local record imports |
| [macOS](apps/desktop/README.md) | The live workbench with native file and folder pickers |
| [iPhone and iPad](apps/ios/README.md) | Gateway pairing, results, approvals, and offline field observations |
| [Command-line client](apps/cli/README.md) | An executable terminal client and a library for embedding it |

The [build guide](RELEASE.md) covers the unified package and the standalone gateway distribution.

Read [Privacy](PRIVACY.md) before connecting a workspace or sharing data.
See [Security](SECURITY.md) for vulnerability reporting,
[Contributing](CONTRIBUTING.md) for development setup, and the
[Changelog](CHANGELOG.md) for release details.

Imbra App is distributed under the [MIT license](LICENSE).
[Third-party notices](THIRD-PARTY-NOTICES.md) cover bundled dependencies.
