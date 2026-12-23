# Imbra architecture

## Local workbench

The Apple silicon window and the browser use the same production web assets and the same local backend. The Swift host starts the installed Python process and limits the web view to its loopback address. The browser launcher starts the same process directly.

| Component | Responsibility |
| --- | --- |
| [App launcher](../tools/unified/launch.py) | Starts the private service, mounts the embedded chat and connects the workspace and research job host |
| [Web workbench](../apps/web/src/unified.ts) | Shares a model choice and routes messages to Chat, Research or Local tasks |
| [Python harness](../harness/src/imbra/) | Runs model and tool sessions, proof goals, validation, evidence replay and local training experiments |
| [Folder service](../tools/workspace_service.py) | Owns temporary grants, runs approved tasks and journals durable agents |
| [Read-only MCP server](../harness/MIXLE.md) | Exposes selected checks to clients such as Mixle Agent, which retain their own approval policies |

The installer places the wheel built from this repository in a private Python environment. The harness also installs independently. Its core requires only Python. The local app includes the scientific dependencies and uses a separately installed Lean compiler and local models. User data stays outside the checkout and app bundle. See the [installation guide](unified.md) for paths and settings.

## Gateway clients

The [gateway in this repository](../gateway/README.md) provides session authority, accepts commands, and returns events, artifacts and results for the separate gateway clients. These clients rely on the gateway for execution and admission into shared records.

| Component | Responsibility |
| --- | --- |
| [Web](../apps/web/README.md) | Chat, research views, local state, imports, and gateway requests |
| [Desktop](../apps/desktop/README.md) | The production web client in a native window with a limited set of host commands |
| [iOS](../apps/ios/README.md) | Native SwiftUI views, device pairing, approvals, and offline observations |
| [CLI](../apps/cli/README.md) | Executable commands, authenticated transport, checked artifact downloads and an embeddable client |

The browser entry point selects the transport. The demo uses the in-memory
`ReferenceGateway` and packaged examples. The live entry uses `HttpGateway`
and reads the gateway address from the page metadata. The Tauri desktop build
embeds this gateway entry. The packaging step follows each entry's dependencies
and keeps the reference gateway and fixtures out of the live bundle.

The local harness viewer reads a selected JSON file into memory and
displays the reported values as text. It neither executes the file nor
submits its contents to the gateway. A preview cannot establish that a
receipt exists or that a result is correct.

## Wire contracts

The [manifest](../contracts/upstream/manifest.json) identifies each pinned
schema and fixture by its SHA-256 digest. The snapshot revision hashes the
sorted list of relative paths and digests. Refreshing it does not record the
source checkout's branch, commit or local state. The [client bindings](../apps/client-contracts/README.md)
decode versioned values and preserve namespaced extensions. Builds use the
local snapshot. Run `python3 tools/sync_upstream_contracts.py` to check the
digests without requiring a platform checkout.

Commands carry a target, scope, authority, and request identity. Clients
use revision checks and idempotency keys to distinguish a retry from a new
request. Cursor-based replay lets a client recover events after a disconnect.
A workbench submission carries the selected execution profile and revision.
The client rejects a stale selection before submission.

## Storage and permissions

The web workbench keeps preferences, drafts, and conversation history
locally. A working folder lets authorized tools modify originals. A reference
import requests indexing through the gateway. The two operations have
separate controls.

The mobile client scopes device credentials and observation storage to a
gateway. Credentials use the Keychain. Private observations stay local.
Proposing an eligible project observation requires explicit confirmation
and a writable session. The gateway decides whether to accept the proposal.

See [Privacy](../PRIVACY.md) and [Security](../SECURITY.md) for the network
and storage boundaries.
