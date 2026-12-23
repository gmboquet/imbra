# Preparing an Imbra Harness release

The standalone project owns the `imbra-harness` distribution and the `imbra-harness` and `imbra-conformance` commands. Its language, interpreter, coordination, provider, gateway, and authority modules derive from the MIT-licensed Imbra public source. The standalone package retains the original copyright and protocol v1 data. This tree is sufficient to build both distributions.

## Build locally

Use Python 3.11 or later on macOS or Linux. Run these commands from `harness/` in the Imbra repository or from the root of the standalone harness source distribution. For a new release, update the version in `src/imbra/__init__.py`, the wheel examples, the kit builder’s default output path and the changelog.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e '.[dev]'
python -m ruff check src tests examples tools
python -m pytest
python tools/release.py --out-dir dist/0.1.0a8
```

The release script builds an sdist from a fresh copy, builds a wheel from that sdist, and runs strict metadata checks. It strips build-machine ownership and extended metadata from the source archive before verifying its contents and publishing checksums. It compares the actual archives with the source files, tests the wheel in a new environment with package indexes disabled, then runs the suite against the unpacked wheel. The core checks include the CLI, recorded replay, the worker example, and the protocol kit. The test suite uses synthetic streams and local sockets. No hosted model or credential is required.

Only a successful build copies the wheel, source archive and SHA256SUMS to the output directory. Use a new directory for each candidate. Check the archive digests from that directory with `shasum -a 256 -c SHA256SUMS` on macOS or `sha256sum -c SHA256SUMS` on Linux.

## Assemble the optional RSI kit

The optional kit uses the production web archive and Research host from Imbra App 0.2.1. The standalone harness build above needs no app files. With the verified harness release in `harness/dist/0.1.0a8/`, run the following from `harness/` using Node.js 22.13 or newer and npm. Skip the first line if you already built the matching web release.

```sh
(cd .. && npm ci && npm run package:web)
python tools/package_rsi.py
```

The builder checks the harness and web archives against their respective release checksums. It pins the six host and report modules and app notices by SHA-256, then generates the synthetic catalog from the verified harness wheel. It writes `Imbra-RSI-0.1.0a8.zip` alongside the wheel, with an internal file manifest and an entry in the outer `SHA256SUMS`. It excludes user data, local configuration and model weights.

To assemble from the standalone harness source distribution, pass `--app-root /path/to/staged-app` to the same command. Stage only these files from the trusted Imbra release, preserving paths.

- `package.json`, `LICENSE` and `THIRD-PARTY-NOTICES.md`
- `tools/rsi.py`, `tools/rsi_capture.py`, `tools/rsi_history.py`, `tools/rsi_host.py`, `tools/rsi_jobs.py` and `tools/rsi_tables.py`
- `dist/0.2.1/Imbra-0.2.1-web.zip` and `dist/0.2.1/SHA256SUMS-web`

Use `--dist DIR` for a different verified harness release directory. No separate repository or additional app source archive is required.

Follow [the installation guide](RSI.md) in a new environment outside the source checkout. Check the full run and verified export, a blocked high threshold and a changed prediction file. Compare the published report with the one read by the browser. The model and Lean compiler are separate prerequisites.

## Before publication

- Inspect the exact archives and record the tested Python versions and operating systems. CI is configured for Linux and macOS. Local success covers the local interpreter and OS only.
- To claim compatibility with a particular provider, run the documented CLI example against an authorized test endpoint and check usage, tool calls and error handling. Record the server and model version separately. The offline checks cover the wire format.
- Verify distribution name ownership, version availability and intended destination before uploading. Keep registry credentials out of this tree. The release script and CI have no publishing step.

## Scope of the alpha

The CLI is a single-user runner. It supports the streaming Chat Completions format. The Messages and MCP adapters require host-provided transports. The application gateway is an in-memory reference. Automatic model updates, production remote-worker enrollment, a process sandbox and desktop control are outside this distribution. Feedback, tool grants, budget enforcement for custom executors, and access to stored results remain host responsibilities.

A recorded run is an integrity-checked summary. It does not reproduce model inference. Checkpoint recovery in the lower-level session API requires the same trusted context projection and compatible model. Untrusted checkpoints must be authenticated by the host before use.
