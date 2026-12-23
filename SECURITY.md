# Security policy

## Reporting a vulnerability

Contact the maintainer privately through the distribution channel that
provided your build. If private vulnerability reporting is enabled on the
repository, use **Report a vulnerability**. Include the version, platform,
steps to reproduce and expected behavior. Redact tokens and private data.
Only test systems and data you are authorized to use.

## Release scope

This source release pairs Imbra 0.2.1 with Imbra Harness 0.1.0a8. Both are pre-1.0 software. Fixes go into the current release.

## Local workbench

The native Mac window and browser launcher start a private loopback server on a dynamically selected port. The Python service checks requests, owns folder grants and records local evidence. The frontend displays those results. Treat model replies and imported reports as untrusted input. A verified check covers only the stated claim and recorded inputs.

- Approve a dedicated folder containing only material that the chosen local model may read or modify. Disconnect to revoke the session grant. Keep app state, credentials, original evidence and unrelated files elsewhere.
- Desktop control requires separate consent. Review the requested app and task before allowing a session. An optional Agent S installation and operating system permissions are required.
- Protect the private run directory and model settings. The optional Mixle Agent connection exposes selected aggregate results to its client. Configure it only in a trusted workspace.
- The [standalone harness](harness/README.md) runs host-provided tools with the privileges of the host. Review tools, provider destinations and the data sent to them. Use an isolated execution environment when running untrusted code.

## Gateway clients and imports

- Separate web and Tauri clients can connect to a gateway on port 8732. The Tauri shell restricts workbench connections to the app origin and configured loopback ports. SmartGIS has separate HTTPS navigation rules. Check the gateway, allowed origins and credentials before connecting.
- A paired iOS device sends its bearer token only to the configured HTTPS
  gateway. Anonymous simulator access can use loopback HTTP.
- Provider credentials entered in the client are managed through the
  runtime. The desktop native credential store refuses writes and deletions
  in this build. No credential read command is exposed to the webview.
- The artifact picker returns opaque handles for ranged reads. Working
  folders and reference imports can also convey paths to the gateway.
  Working-folder access can change originals. Confirm permissions and
  the selected execution environment before submitting a task.
- A local harness summary is untrusted input. The viewer limits input size,
  parses the envelope, and presents text without granting execution or
  treating the reported receipt identifiers as verified.

## Dependencies

The browser and desktop client bundle the locked Three.js module for 3D
views. The desktop Rust dependencies are pinned in
`apps/desktop/src-tauri/Cargo.lock`. See [the notices](THIRD-PARTY-NOTICES.md)
for versions and licenses.

## Tauri shell policy

`apps/desktop/shell-manifest.json` denies `arbitrary_filesystem`, `camera`, `clipboard_read`,
`location`, `process_spawn`, `raw_socket`, `shell` and `webview_credentials`.

The host validates the manifest version, origin rule, remote-navigation denial and five restricted capabilities in `policy.ts`. The bridge and update descriptions are documentation. The local Swift host has a separate navigation policy in `apps/desktop/unified/Imbra.swift`.

## Distribution limits

The unified Mac build is ad hoc signed for local testing. It has no Developer ID signature or notarization. The gateway shell's release policy requires both for distribution. There is no automatic updater. Preserve your previous installation and data when evaluating a new build.
