# Imbra for iPhone and iPad

Open `App/Imbra.xcodeproj` and choose the shared **Imbra** scheme. The app
targets iOS 17 and later. Build with Xcode 26 or later for the layered app
icon. The Swift package in this directory contains the client views, network
transport, Keychain pairing and offline storage. The application entry point
is `App/Imbra/ImbraApp.swift`.

## Connect

From the Imbra checkout or extracted ZIP, follow the [device setup](../../gateway/README.md#connect-a-phone-or-a-remote-terminal) to run the local web workbench and a second, paired-only TLS listener. Use the local CLI for pairing codes and the TLS address on the phone.

1. Use a trusted Imbra gateway with a valid HTTPS certificate and pairing
   enabled. Enter its origin, for example `https://gateway.example.com:8732`.
   Paths, credentials, query strings, fragments and redirects are refused.
2. Ask the gateway operator for a six-digit pairing code. Enter it with a
   device label. The gateway determines the session's permissions.
3. Open **Connection** to refresh the workbench or forget this gateway.
   Forgetting removes the device's saved credential. Revoke the device at
   the gateway to invalidate the credential on the server.

On the gateway computer, follow the [CLI pairing instructions](../cli/README.md#pairing-and-https).
The default code permits reading the current workbench, paged activity,
linked evidence and making decisions about pending approvals. To let a
phone send field observations with a single HTTPS listener, run the following against the local HTTPS
listener. Its trusted certificate must cover the loopback address in use.

```sh
IMBRA_GATEWAY=https://localhost:8732 node apps/cli/bin/imbra.mjs pairing-offer --allow-observations
```

Confirm that `observation_scope` names the intended project before sharing
the code. A paired phone cannot submit commands or change gateway settings.
Pair again with a new offer to change access, then revoke the old device.

For simulator development, `http://127.0.0.1:8732` reaches a local daemon
that permits anonymous loopback access. A physical phone's loopback address
refers to the phone itself. HTTP has no pairing or bearer credential support.

The client needs a compatible gateway. It calls `POST /v1/devices` for
pairing and `GET /v1/workbench` for the session, problem, result and approval
inbox. An answer may require `GET /v1/artifacts/{id}`. Submission, approval
decisions and observation proposals require the corresponding gateway
routes at `/v1/commands`, `/v1/approvals/{id}/decisions` and
`/v1/data/observation-proposals`. The app does not host those services.

## Data on the device

The gateway origin is saved in app preferences. The device credential is
kept in the Keychain with `WhenUnlockedThisDeviceOnly` protection. The app
scopes credentials and observations by scheme, host and effective port.
Users of earlier development builds must pair again. Existing unscoped
files remain untouched and are not automatically imported.

Field capture saves observations atomically under Application Support with
complete file protection on iOS. Private drafts and records awaiting review
stay local. Only pending or conflicted **Project only** observations can be
proposed. Reconnect, refresh the workbench and confirm the destination in
**Capture**. Proposals include notes and any manually entered coordinates.
The device binds observations to the granted project at capture or, for
offline entries, before the first send. A retry cannot redirect that entry
to another project. Expired
sessions and expired approvals require a refresh before further actions.
Refreshing preserves unsent changes to the problem draft. Forgetting a
gateway preserves its observations for reconnection.

**Delivered for review** means the gateway stored a proposal in
`.imbra-gateway/observations` within the workspace. The proposal remains
pending scientific review and does not add a claim to the knowledge store.
If delivery is interrupted, retry the same records. A changed reading
with a previously delivered ID is flagged as conflicted and the original
is preserved.

The bundled `PrivacyInfo.xcprivacy` declares no tracking and the app's
[UserDefaults access](https://developer.apple.com/documentation/technotes/tn3183-adding-required-reason-api-entries-to-your-privacy-manifest).
Review actual gateway retention and data use before finalizing store
privacy disclosures.

## Release checks

Run from the repository root on macOS. A test host with an available
Keychain is required for the complete mobile suite.

```sh
swift test --package-path apps/client-contracts/swift
swift test --package-path apps/ios
npm run build:gateway
IMBRA_TEST_IOS=1 node --test gateway/tests/mobile.test.mjs
xcodebuild -project apps/ios/App/Imbra.xcodeproj -scheme Imbra \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$TMPDIR/ImbraDerivedData" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

The mobile integration runner requires OpenSSL and installed workspace
dependencies. It creates temporary HTTP and HTTPS gateways, pairs the Swift
client with a short-lived code and tests offline capture, relaunch, scoped
delivery, lost receipts and revocation. Its certificate trust is confined
to the test session. The Swift integration cases skip outside that runner.
On a host without Keychain access, run `swift test --package-path apps/ios
--skip DeviceTokenTests` and the integration runner. Run the omitted
Keychain tests before distribution.

The unsigned device build checks compilation and resources. Installation,
TestFlight and App Store distribution still require a signed archive.
Select the intended Apple development team in Xcode, verify
`app.imbra.mobile` and its Keychain access group, and choose a new build
number for each upload. Test a signed install against a staging gateway
before distribution. Verify pairing across restart, revocation, offline
capture, proposal consent, approval decisions and reconnection after network
loss. Check VoiceOver, Dynamic Type, iPad layout and both orientations.
