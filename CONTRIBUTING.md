# Contributing to Imbra

The `main` branch contains the clients and the Python harness. Read the
[architecture overview](docs/architecture.md) and the README in the
component you are changing.

## Build and test

Use Node.js 22.13 or later, npm, and Python 3.11 or later. Run the commands
from the repository root. Building first prepares the shared client bindings
and translation resources used by the other workspaces.

```sh
npm ci
npm run build
npm run check:types
npm run check:localization
python3 tools/validate.py
```

Run the tests for the behavior you changed. For example, to check the
sample gateway and the local summary viewer, run the following command.

```sh
node --test apps/web/tests/reference-gateway.test.mjs apps/web/tests/harness-summary.test.mjs
```

The [build guide](RELEASE.md) lists the full test commands and native
toolchain requirements. Some tests start temporary loopback servers.

For the standalone harness, work in `harness/` with a Python virtual environment. Run `python -m pip install -e '.[dev]'` and `python -m pytest`. Follow [the release checks](harness/RELEASE.md) to test an installed wheel independently of the checkout. When a change crosses the app and harness boundary, run the [clean installation checks](RELEASE.md#clean-installation-checks).

## Source conventions

- Edit TypeScript in the web, desktop, and command-line workspaces. Edit
  Swift for the mobile app. Keep generated files under `dist/` out of Git.
- Put interface text in [localization resources](apps/localization/README.md).
  Update all supported locales and preserve message arguments.
- Keep submitted actions within the gateway's advertised permissions.
  Include a failure case that exercises a real refusal or unavailable service.
- Keep sample data separate from production transports. Use synthetic or
  appropriately licensed and de-identified examples in tests.
- For a wire change, update the schema snapshot, manifest, TypeScript and
  Swift bindings, and compatibility tests together. Verify the snapshot
  with `python3 tools/sync_upstream_contracts.py`.

## Sending a change

Describe the user-visible behavior, how you tested it, and any limits of
that testing. Include a [changelog](CHANGELOG.md) entry for changes users
will see. Exclude credentials, private workspace records, signing material,
and local build products. Report vulnerabilities privately using the
[security policy](SECURITY.md).
