# Privacy in Imbra App

Imbra App includes a static demonstration, a web client, a desktop client and
an iOS app. What leaves your device depends on the client, the gateway and
the services you choose. These builds include no analytics or advertising SDK.

## Unified local workbench

The local launcher starts its own loopback service. Chat, task records, model receipts, experiment results and checkpoints persist under `~/Imbra-Experiments/Imbra` by default. An approved folder stays connected to this session until disconnect or exit. A local model may receive content from those files for tasks you request. A separately authorized vision session may send the selected window image to your local model. The optional Mixle Agent connection exposes aggregate run information to that client. Check the client's model and sharing settings before configuring it.

## Browser and desktop

The sample site loads example research from its own web root. A server hosting
the site can log requests for pages and assets. The browser and desktop
workbench keep preferences, drafts and conversation history locally. A shared
browser profile can expose those records to other people using that profile.

Opening an Imbra Harness JSON summary reads the selected file in memory.
The preview does not upload the file, execute its contents or check receipts
against a store. Closing the preview returns to the workbench.

The included gateway stores workbench state under `.imbra-gateway/` in your chosen workspace. The default workspace is `~/Imbra-Experiments/Gateway`. Treat both this directory and `~/.config/imbra-gateway/` as private. Other processes on your computer can access the loopback API. Use a trusted computer. The optional device listener requires HTTPS and pairing. A paired device can review the current result and decide eligible approvals. A separate project grant allows field proposals to be stored for review.

The gateway clients use the same session. The default web and desktop address is
`http://127.0.0.1:8732/`. The gateway can receive questions, context,
attachments, file paths, approval decisions, service credentials and
recordings. It may retain workspace records and send data to configured model
providers or tools. Review the operator's retention, backup and deletion
settings. Clearing browser data does not erase gateway or provider records.

A local text session can ask the local model for an approval suggestion.
The suggestion request contains the settings instruction. The app requires
your confirmation before applying the suggestion. A read-only folder in
this mode stays attached to the chat until removal or reload. The app can
send up to 2,400 characters from up to three small TXT, Markdown, CSV or
TSV files per message to the local gateway. Name a particular file in the
question to narrow the selection. Otherwise the first eligible files in
name order are used. The initial setting asks before sharing. With automatic
approval, sending a question also shares those excerpts. File names cannot
reliably identify sensitive content. Choose folders carefully. Answers can
quote excerpts and are part of your chat history.

**Local tasks** uses a separate working folder. A grant covers all chats in
that tab and survives page reloads. Tasks can read, create and edit files
and run local experiments without a prompt for each step. The launcher can
keep running tasks after the tab closes. Disconnect to revoke the grant.
Stopping the launcher also ends folder access.

The host keeps a private task journal with requests, results, file excerpts
and agent checkpoints. Reconnecting the folder restores its task history.
The journal and chat storage remain on this machine after disconnecting.
Deleting browser data does not remove these records. The working folder
contains the outputs, indexes, model artifacts, tools and experiment traces.
A synced folder can copy them to other devices.

Agent S requires a separate approval for each desktop task. It can see
the selected application window and affect files outside the working
folder. The local model processes window images. They are not saved in
the task history. See [computer control](docs/computer.md) for scope and
limits.

When you select a reference folder, the gateway may index its contents.
A working folder lets authorized tools operate on the original files.
The approval mode determines which actions need separate confirmation.
You can add existing meeting recordings to the Library for processing.
External services such as SmartGIS have
their own account, cookie and data policies.

Provider credentials entered in the interface go to the configured runtime.
The desktop host's separate credential storage bridge is disabled in this
build. The web client can read a gateway access token from session storage.
Use a trusted client origin and a private browser profile.

## iPhone and iPad

Pairing sends a code and device label to your HTTPS gateway. The app keeps
the paired credential in the device Keychain. Forgetting the gateway removes
its credential locally. Revoke the device at the gateway to end its access
there as well.

Field observations are stored on the device by gateway. Private drafts stay
local. Proposing an eligible project observation requires confirmation and
can send notes and manually entered coordinates. Forgetting a gateway leaves
its saved observations on the device. See [the mobile guide](apps/ios/README.md)
for storage and migration details.

For sensitive reports, follow [the security policy](SECURITY.md). Keep private
data and credentials out of public issues.

## Local RSI experiments

The RSI report viewer parses the selected JSON file in memory. Opening a
report does not submit it to the gateway. Reports can still contain private
identifiers, group labels and findings. Store them outside the web and source
directories. The collector also keeps prompts, tool results, costs and evidence
on disk. Restrict access to the job configuration, records and training files.
Remove credentials and review permissions before capture or export.

The optional job host exposes job names, state and launch controls on loopback.
It serves the chosen production ZIP. It does not serve your working directory,
logs or training files. Configured programs run with your account's privileges
and can read files or contact other services. Review each command, its code and
its destinations before adding it. Stop the host after use. A running job may
continue until its own process exits.
