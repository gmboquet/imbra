# Imbra command-line client

Use the CLI to submit a question, follow events, inspect an answer and decide
individual approval requests on an Imbra v1 gateway. The gateway runs the
models and controls workspace access. The CLI never starts the gateway.

## Local use

Run the following from the repository root with Node.js 22.13 or later.
Choose a dedicated workspace for the gateway. Replace `MODEL` with the name
of an installed local model.

```sh
npm ci
npm run build -w @imbra/client-contracts -w @imbra/cli
npm run gateway -- --workspace /absolute/path/to/workspace --port 8732 --model MODEL
```

In a second terminal, inspect the session. The examples below assume that
the session lists `workspace:workspace` in `authority.writable_scopes`.
Replace this value with the exact scope returned for your workspace.

```sh
node apps/cli/bin/imbra.mjs --help
node apps/cli/bin/imbra.mjs whoami --json
node apps/cli/bin/imbra.mjs submit --scope workspace:workspace --problem question-1 --local --objective 'What is 17 + 25?'
node apps/cli/bin/imbra.mjs status --json
node apps/cli/bin/imbra.mjs result --json
```

The installed workspace also exposes `node_modules/.bin/imbra`. Set
`IMBRA_GATEWAY` to change the default origin, `http://127.0.0.1:8732`.
Loopback HTTP is anonymous and accepts only `127.0.0.1`, `[::1]` or
`localhost`. The client pins HTTP `localhost` to `127.0.0.1`.

Submission returns a receipt. The gateway assigns the actual problem and run
IDs in the `problem.submitted` event. Follow later events with
`status --cursor CURSOR` using the previous page's `next_cursor`.
Use `result --problem ID` to require a specific current problem. The
`--local` flag requests local-only execution on the gateway machine. It
requires an available local model. Without the flag the configured gateway
policy applies.

Use the result's `output.artifact_id` and `output.content_sha256` to fetch
and check the answer. A digest mismatch prevents display.

```sh
node apps/cli/bin/imbra.mjs artifact --id ARTIFACT_ID --sha256 DIGEST
node apps/cli/bin/imbra.mjs approvals
node apps/cli/bin/imbra.mjs approve --scope workspace:workspace --id APPROVAL_ID --state denied
node apps/cli/bin/imbra.mjs cancel --scope workspace:workspace --target RUN_ID
```

Only use `--state approved` after reviewing the pending request. Decisions
from a pipeline require `--explicit-headless-approval`. Submit and cancel
also accept `--revision N` for an expected gateway revision.

The CLI limits each successful response to 8 MiB. It displays UTF-8 text and
JSON artifacts and reports metadata for binary artifacts. Human output can
be shortened. `--json` fails if the serialized document exceeds 128,000
characters. Exit codes are 0 for success, 1 for gateway or validation errors
and 64 for usage errors. The result command additionally returns 2 for a
partial result and 3 for any other unsatisfied status, including a pending
answer.

## Pairing and HTTPS

Use a trusted HTTPS gateway origin for a network connection. The CLI rejects
redirects, embedded URL credentials, origin paths and disabled TLS certificate
verification. Use a trusted certificate or configure a CA with
`NODE_EXTRA_CA_CERTS`.

Create a short-lived code from a terminal on the gateway machine.

```sh
node apps/cli/bin/imbra.mjs pairing-offer
```

A paired device can read the workbench and decide explicit approvals. For a
mobile client that needs to send field observations, create the offer with
`pairing-offer --allow-observations` instead. Confirm the returned
`observation_scope` matches the intended workspace. This grant permits
observation proposals for that workspace and leaves general writes disabled.

To pair another CLI, enter the code privately on the connecting machine.
This Bash example captures the token without displaying it. Set both
variables only for the intended gateway. Clear the token before switching
origins. Credentials are never saved to disk by the CLI.

```bash
export IMBRA_GATEWAY=https://gateway.example.test:8732
read -r -s -p 'Pairing code ' code
IMBRA_GATEWAY_TOKEN=$(printf '%s' "$code" | node apps/cli/bin/imbra.mjs pair --label 'Research terminal')
unset code
export IMBRA_GATEWAY_TOKEN
node apps/cli/bin/imbra.mjs whoami
unset IMBRA_GATEWAY_TOKEN IMBRA_GATEWAY
```

The `pair` command requires piped input and captured output. Keep shell tracing
off. Clearing the variable removes the credential from this shell. Revoke lost
credentials at the gateway.

## Testing

Run `npm test -w @imbra/cli` after building the workspace. To check a live
gateway, start it on a separate loopback port with a fresh disposable
workspace and an available local model. This test submits one arithmetic
question, checks the event and result, then compares the answer bytes with
the reported SHA-256 digest.

```sh
IMBRA_GATEWAY=http://127.0.0.1:18732 npm run test:live -w @imbra/cli
```
