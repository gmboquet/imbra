# Imbra web client

The web workbench has two entry points. The sample site opens a recorded
research example. For the live client and its [included gateway](../../gateway/README.md), run `npm ci` and `npm run start:gateway -- --model MODEL` at the repository root. Use an installed Ollama model name. Open [the local workbench](http://127.0.0.1:8732/).

## Run locally

Use Node.js 22.13 or later and Python 3.11 or later. From the repository
root, build both web packages.

```sh
npm ci
npm run package:web
```

Run either server below in a terminal. To view both sites at once, use
separate terminals and keep the ports distinct so browser storage stays
separate.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
```

```sh
python3 -m http.server 5731 --bind 127.0.0.1 --directory apps/desktop/dist/production
```

- [Sample workbench](http://127.0.0.1:8000/) opens the bundled research
  record. The chat composer is read-only.
- [Live workbench](http://localhost:5731/) expects a compatible gateway
  at `http://127.0.0.1:8732/`. The gateway must allow the client origin.

The browser on loopback supports **Settings → Connections → Local gateway port**.
Choose the port of your own Imbra gateway, then **Save and reconnect**.
The selection applies to this tab. Each address has its own chat history.
The browser uses the default gateway token only at the default address.
Use **Command+Shift+P** on a Mac or **Ctrl+Shift+P** elsewhere for commands.
In **Appearance and layout** choose how Enter sends a message. When using
the modifier shortcut, Enter inserts a new line.

The [local experiment host](../../docs/rsi.md) adds jobs and can share a
saved report. A text-only host can set the `imbra-local-text` meta value to
its model name. The workbench then presents chat, research and personal
settings. The host must independently enforce its restrictions.

## Security and models

Choose **Settings → Security and models** to set defaults. An individual
chat can override them. Select **Use the default** in the chat to follow
future changes again. Default changes leave a running request alone.

| Try in Chat | What you can review |
| --- | --- |
| `/permissions auto` or “Stop asking me for permission every time” | Automatically approve eligible actions |
| `/permissions manual` or “Ask me before every action” | Restore individual prompts |
| `/model` or “Use only local models” | Choose a model or limit routing to the local machine |
| `/sandbox` or “Switch to the native sandbox” | Choose an available environment for the next message |
| `/folder` | Pick or remove a folder for this chat |

Review the proposed choice and scope before pressing **Apply change**.
On gateways with live permission changes, an automatic approval can release
eligible waiting actions immediately. Privileged actions and external tool
servers still require review. Changing modes cannot recall an action in
progress. For a read-only local text gateway, approval mode controls sharing
excerpts from a folder you picked. The model cannot edit the folder.

A compatible local text gateway at `http://127.0.0.1:8732/` can advertise
installed models, read-only excerpts and approval suggestions through
`GET /health`. Suggestions use only the typed request, with a manual fallback
if the model cannot interpret it. Settings are scoped separately from a
full gateway. Local experiments keep their own job confirmations.

When the host advertises local operations, open
[Local tasks](../../docs/local-tasks.md) or send `/workspace`. Approving a
working folder allows local tasks to read and change original files without
per-step prompts. This permission is independent of read-only chat excerpts.
Desktop control needs its own confirmation.

## Inspect a result

In **Research**, use **Chat** and **Question** to select the recorded
answer and evidence for a particular question. **Open chat** returns to
that conversation. A missing input or failed tool call may explain a gap
in the record. Check the recorded status before relying on an answer.

Choose **Open… → Harness summary…** to preview an Imbra Harness v1 JSON
export of up to 8 MiB. **Back to live run** closes the preview. A local
summary can be opened after the interface loads even if the gateway is
unavailable. The reported digest and receipt references are unverified.

## Work with files

Choose **Add → Add folder → Add reference material** to index documents for
questions. On desktop, **Work in a folder** selects a working directory
for tools that can read and modify original files. It requires a compatible
runtime and keeps the conversation's approval setting. Removing the folder
from the chat leaves the files on disk.

Change the execution environment under **Options**. If a saved profile
changes or disappears, review the available choices before resending the
draft. A change in approval mode cannot undo an action already performed.

## Build details

TypeScript lives in `src/` and the reference gateway in `mocks/`.
`index.html` supplies the shared markup. The build generates the host
documents and vendors the contracts, translations, fixtures, and 3D
module. Use `node tools/local-host.mjs --check-assets` after a build to
verify resource freshness. See the [release guide](../../RELEASE.md) for
the archive layout and the [architecture guide](../../docs/architecture.md)
for the gateway boundary.
