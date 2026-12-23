# Changelog

## Unreleased

- Include the workbench gateway, local knowledge engine, production web client and executable CLI in one standalone archive.
- Support a paired HTTPS listener alongside the local desktop session. Add project-scoped iOS observation delivery with persistent receipts.
- Run chat verification and research studies with the bundled harness and an external Lean toolchain. Keep SciCert optional for existing receipts.

## 0.2.1

- Use neutral model labels and examples in all three interface languages.
- Exclude unrelated sample content.

## 0.2.0

- Build the app and standalone Python distributions from a single checkout.
- Bundle the local harness and production workbench together for Mac and browser use.
- Share model selection, verified chat, approved folder tasks, research jobs and evidence in one local session.
- Add optional read-only MCP access to scientific checks from Mixle Agent.

## 0.1.0

First source release of Imbra App.

- Inspect a question in **Research** and return to its conversation in
  **Chat**. Review calculations, tool activity, evidence, and missing inputs.
- Choose an execution environment per conversation and review approvals.
  The client checks the selected environment and its revision before sending.
- Explore synthetic data in a static demo or connect the separate live web
  client to an Imbra gateway.
- Open a local Imbra Harness JSON summary in the browser or desktop app.
  The preview identifies unverified receipt references and preserves the
  current session.
- Compare RSI experiments locally, collect decision records and export reviewed
  labels. Launch configured local jobs and resume from a checked checkpoint.
- Use the macOS file picker to add reference material or select a working
  folder for a conversation.
- Pair an iPhone or iPad with an HTTPS gateway. Capture observations offline,
  keep private drafts on the device, and confirm a project destination
  before proposing an observation.
- Use the web workbench in English, Simplified Chinese, or Traditional Chinese.

The [build guide](RELEASE.md) covers packaging, checksums, and the limits
of unsigned macOS and iOS builds.
