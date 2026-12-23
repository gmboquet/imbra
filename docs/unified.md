# Imbra 0.2.1

Open the same private workbench in a macOS window or in your browser. Imbra Harness 0.1.0a8 handles verified chat, tool sessions, experiments and proof goals. The local task service handles folder permissions and named tasks. This package includes the production frontend, both services and the GeoLean module. No other repository, gateway, Mixle account or hosted model is required.

**Rechecking earlier work.** Imbra does not bundle or download SciCert. Keep the original environment for runs that used it. Replay requires the recorded checker and will stop if it is missing or incompatible. A check explicitly requiring SciCert cannot pass without a compatible installation.

## Install once

Use Python 3.11 on macOS or Linux. For the Mac window use Apple silicon and macOS 13 or later. The build is ad hoc signed for local testing. It has no Developer ID signature or notarization. Check the published archive digest, then check the extracted contents with `shasum -a 256 -c SHA256SUMS` from this directory.

Run **Install.command** or `python3.11 -IB install.py`. The installer creates a private virtual environment, installs the bundled harness wheel and obtains dependencies from the configured package index. For an offline install add `--wheelhouse /absolute/path/to/dependency-wheels`. No models or Lean toolchain are downloaded. Close the app before updating.

For the full training loop, use the local Hugging Face cache for HuggingFaceTB/SmolLM2-135M at revision `93efa2f097d58c2a74874c7e644dbc9b0cee75a2` or pass `--model-dir /path/to/snapshot` during installation. Imbra checks all eight file hashes. Install Lean 4.24.0 with Elan for proofs, or set IMBRA_LEAN to the actual compiler binary. For chat and proof drafts use a local Ollama service. For example, with that model already installed, add `--writer-model qwen3.6:27b` to the installation command.

## Open the workbench

Open **Imbra.app** or **Open in Browser.command**. On Linux use `sh "Open in Browser.command"`. Run one session per data folder. The browser launcher prints its private loopback address and runs until Ctrl-C. Closing the Mac window stops its local server. Previously started research jobs can finish in the background.

* **Chat** checks supported claims automatically. Try “Keep trying until you prove (x + y)^2 = x^2 + 2*x*y + y^2”. Expand the goal to inspect verifier feedback. The page must stay open to continue automatic attempts. A blocker, counterexample or repeated draft can stop a goal. Download the checked files from a completed reply.
* **Local tasks** asks you to approve a dedicated folder. After approval try “Write a summary of notes.txt to summary.md”. Folder grants end on disconnect or when the local server exits. On Linux start the browser launcher with `--workspace /absolute/path/to/folder` before choosing Allow. Use **Local tasks** for optional models, knowledge, tools and agents. Type `/models` to register an installed model, then choose it in **Settings**. Model selection is shared by chat, proof drafts and new tasks. Training uses its fixed snapshot. Agent S and isolated browser controls need additional local software and explicit desktop consent.
* **Research** starts a new full RSI job with synthetic data, a 0.5 score floor and nonnegative gain. Each launch offers one fresh job. A request to run an RSI experiment opens the jobs panel for review. The browser launcher also accepts `--quick`, `--seed`, `--study`, `--min-score`, `--min-gain` and `--min-win-rate`. Inspect the results, then ask in Chat “Construct a V&V certificate for my latest RSI experiment”. It verifies the original limits and measured agreement. That check does not establish statistical significance or physical validity.

See [local tasks](local-tasks.md), [training](training.md) and [computer control](computer.md) for supported commands and optional dependencies.

## Private data and optional Mixle Agent

The default data directory is `~/Imbra-Experiments/Imbra`. Set IMBRA_HOME consistently for a separate private installation. Keep the conversations, task journal, models and runs together. Use a separate working folder for task inputs. The versioned Python environment is in `~/Library/Application Support/Imbra/0.2.1/.venv` on macOS or `~/.local/share/Imbra/0.2.1/.venv` on Linux.

Mixle Agent is an optional MCP client. The installer saves a ready-to-copy example with your actual paths in `mixle-connection.json` in the data directory. It leaves Mixle configuration untouched. To connect it, merge this entry into a trusted workspace's `.mixle-agent.json`, replacing the two paths with absolute paths. Use a directory of runs whose aggregate results may be shared with the selected client. Mixle gates MCP calls and skips them in sessions marked mustStayLocal.

```json
{"mcpServers":{"imbra":{"command":"/absolute/path/to/.venv/bin/python","args":["-IB","-m","imbra.rsi.mcp","--runs","/absolute/path/to/Imbra/runs"],"timeoutMs":180000,"stopOnCancel":true}}}
```

This exposes read-only run listing, replay by digest and arithmetic checks. There is no access to Imbra chats, approvals, writing, training or desktop actions through this connection.
