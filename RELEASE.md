# Building Imbra 0.2.1

This repository contains the workbench, native clients and the independently installable Python harness. The local build uses a single checkout. Publishing, signing with a distribution identity and uploading to app stores are separate operations.

## Unified package

Use Python 3.11, Node.js 22.13 or newer and npm. In a fresh checkout, run

```sh
python3.11 -m venv .venv-build
. .venv-build/bin/activate
python -m pip install -r requirements-build.txt
npm ci
npm run package:app
(cd dist/0.2.1 && shasum -a 256 -c Imbra-0.2.1-local.sha256)
(cd harness/dist/0.1.0a8 && shasum -a 256 -c SHA256SUMS)
```

Add `-- --mac` to the npm packaging command on macOS with the Swift toolchain to produce `Imbra-0.2.1-macOS-arm64.zip`. The Mac ZIP includes both launchers. It uses an ad hoc signature for local builds. Public distribution requires Developer ID signing and notarization.

The builder stages the harness from `harness/src`, builds a source distribution, builds its wheel, then checks the payload of both against the source. The same wheel is copied into the app and into `harness/dist/0.1.0a8/`. The builder checks the production frontend and packages the local services. It excludes model weights, user data and credentials. Run the [standalone release checks](harness/RELEASE.md) in an empty output directory for the full wheel test suite. After the app build, `python -IB harness/tools/package_rsi.py` also builds the optional Research kit once in that distribution directory.

## Clean installation checks

Extract a release archive and run its installer from a new user profile. Use the matching extracted directory in the commands below. The first check needs no model or Lean.

```sh
unzip -q dist/0.2.1/Imbra-0.2.1-local.zip -d .venv-build/release
package="$PWD/.venv-build/release/Imbra-0.2.1-local"
(cd "$package" && shasum -a 256 -c SHA256SUMS)
python -IB "$package/install.py"
python -IB tools/smoke_unified.py "$package"
```

The installer obtains third-party Python dependencies from the configured package index. Use `--wheelhouse /absolute/path/to/wheels` for offline installation. See [local setup](docs/unified.md) for the model and compiler requirements.

The optional live browser check requires Playwright with Chromium, a running local Ollama model, Lean 4.24.0 and the pinned SmolLM2-135M snapshot. Install Playwright separately and set `IMBRA_PLAYWRIGHT_MODULE` to its `index.mjs` if it is outside the module search path. Set `IMBRA_BROWSER_EXECUTABLE` for a nonstandard Chromium path. Use a new destination in a private parent directory. Replace `your-local-model` with an installed tag from `ollama list`.

```sh
export IMBRA_WRITER_MODEL=your-local-model
export IMBRA_MODEL_DIR=/absolute/path/to/SmolLM2-135M/snapshot
node tools/check_live.mjs "$package" "$HOME/Imbra-Experiments/clean-install"
```

This check creates a new profile, starts a full synthetic training job with seed 47200, switches models, verifies a conversion and proof, and writes and indexes a file inside a dedicated test folder. It verifies the 80-row receipt and requests a downloadable certificate. Keep the output directory for replay. The test uses local computation and can take several minutes.

## Web packages

Use Node.js 22.13 or later, npm, and Python 3.11 or later. Run the
following commands from the repository root.

```sh
npm ci
npm run package:web
(cd dist/0.2.1 && shasum -a 256 -c SHA256SUMS-web)
```

On systems with GNU coreutils, `sha256sum -c SHA256SUMS-web` also checks
the archives from inside `dist/0.2.1/`.

| Archive in `dist/0.2.1/` | Generated web root | Connection |
| --- | --- | --- |
| `Imbra-0.2.1-demo.zip` | `site/` | Bundled synthetic data |
| `Imbra-0.2.1-web.zip` | `apps/desktop/dist/production/` | Imbra gateway for live work |

The research example and well logs are generated from formulas and fictional
identifiers. The packaging command checks both files against their generators.
To rebuild them, run `python3 tools/generate_research.py` and
`python3 tools/generate_well_logs.py`. The remaining workbench and protocol
examples use illustrative identifiers and placeholder values.

The build replaces the generated web roots. Keep deployment settings and
private data outside them. Extract each ZIP to its own empty directory and
serve that directory over HTTP on loopback or HTTPS on a trusted host.
Serve the demo and live workbench on separate origins. Avoid serving the
repository root.

The live client uses `http://127.0.0.1:8732/` on the client machine by
default. Allow the exact browser origin at the gateway. A supporting
loopback host can also provide a same-origin workspace session. Keep
credentials out of the web files. See [web setup](apps/web/README.md)
for local preview commands.

## Gateway distribution

Run `npm ci` and `npm run package:gateway` with Node.js 22.13 or later and Python 3.11 or later. This builds the production web client, server, CLI, runtime dependencies, local scientific tools and notices. Verify the archive and run the isolated startup check from the repository root.

```sh
(cd dist/0.2.1 && shasum -a 256 -c Imbra-0.2.1-gateway.sha256)
IMBRA_TEST_GATEWAY_ZIP=dist/0.2.1/Imbra-0.2.1-gateway.zip python3 -IB tests/test_package_gateway.py -v
```

Extract the ZIP and follow [gateway setup](gateway/README.md). It requires a Node runtime. No checkout or npm installation is needed at runtime. Model weights, optional scientific packages and native client binaries are distributed separately.

## Source checks

After `npm ci`, build the workspaces before type checking and running the
JavaScript tests. Some tests require local socket access.

```sh
python3 tools/validate.py
python3 tools/sync_upstream_contracts.py
python3 tools/check_versions.py
npm run build
npm run check:types
npm run test:gateway
npm run check:localization
node --test apps/web/tests/*.test.mjs
node --test apps/cli/tests/*.test.mjs apps/desktop/tests/*.test.mjs apps/client-contracts/typescript/tests/*.test.mjs
node tools/local-host.mjs --check-assets
node tools/site-bundle.mjs --check
```

The [command-line workspace](apps/cli/README.md) supplies `node apps/cli/bin/imbra.mjs` and exports `runCLI` for a
host that supplies authentication, a gateway client, and terminal I/O.
The workspace build creates the module at `apps/cli/dist/src/cli.js`.

## Apple builds

Apple binaries are separate from the source and web packages. Unsigned
builds are for internal evaluation.

### macOS gateway client

Use a Mac with Rust and the Xcode build tools. After installing the npm
dependencies, run the desktop build and native checks.

```sh
npm run rebuild:desktop
node tools/desktop.mjs path
npm run host:check --workspace @imbra/desktop
python3 tools/third_party_notices.py --check
```

The local build targets the current Mac architecture. The packaging policy
requires signing and notarization for distribution. See
[the desktop guide](apps/desktop/README.md) for the native permissions,
output location, and launch commands.

### iPhone and iPad

Use Xcode 26 or later for the app icon and an available Keychain for the
complete mobile test suite.

```sh
swift test --package-path apps/client-contracts/swift
swift test --package-path apps/ios
xcodebuild -project apps/ios/App/Imbra.xcodeproj -scheme Imbra \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$TMPDIR/ImbraDerivedData" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

This command compiles an unsigned device application for iOS 17 or later.
Installation and store distribution require signing and provisioning.
The [mobile guide](apps/ios/README.md) covers HTTPS pairing, permissions,
and field observation storage.
