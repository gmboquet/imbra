# Imbra desktop client

For the standalone Mac application, see the [unified build](../../RELEASE.md#unified-package). The Swift host in `unified/` launches and stops its own backend. It limits the web view to that local service. The packaged frontend also runs from the browser launcher.

## Gateway edition

The separate gateway edition uses Tauri to host the production web workbench. Start the [included gateway](../../gateway/README.md) with `npm run gateway -- --model MODEL` after installing dependencies. Replace `MODEL` with the name of an installed Ollama model. The default gateway is `http://127.0.0.1:8732/`. Rebuilding this
client leaves the runtime, its workspace and model settings alone.

## Build and test on macOS

Install the repository's Node.js, Rust and Xcode build tools. The npm workspace
supplies the Tauri CLI. Run these commands from the repository root.

```bash
npm ci
npm run build --workspace @imbra/web
npm test --workspace @imbra/desktop
npm run host:check --workspace @imbra/desktop
node tools/desktop.mjs build
node tools/desktop.mjs path
```

For a subsequent rebuild, `npm run rebuild:desktop` builds the web client and
runs the same bundle command. On macOS, compiler output and the app bundle
default to `~/Library/Caches/imbra-app/cargo`. Set `CARGO_TARGET_DIR` to
override that directory.

This produces an **unsigned internal build** for the current Mac architecture.
The target list in `packaging/manifest.json` describes planned distribution
targets. A public macOS build requires signing, notarization and the remaining
checks in [the release guide](../../RELEASE.md). The package policy rejects
downgrades and unsigned updates. No automatic update transport ships here.

## Production assets

After building the web client, `node tools/desktop.mjs stage` generates
`apps/desktop/dist/production/`. The native test, build and bundle commands
above run it automatically. Run it manually before invoking Cargo directly.
Tauri embeds that directory and opens `production.html`. The same client is
available at `index.html` for a web server.

Staging follows the production entry's module imports, CSS and icons, includes
each locale and copies the license and third-party notices. A missing dependency
fails the build. Demo hosts, test fixtures and stale assets stay outside the
bundle. The build also places the license and notices in the Mac app's
`Contents/Resources` folder.

## Host behavior

Closing the main window on macOS hides it. Click the Dock icon to restore the
same window and draft. Other desktop hosts minimize the window. Quit with
**Command-Q** on macOS before reopening a rebuild.

- **Files.** The system picker chooses files and working folders. Artifact reads
  use opaque handles and bounded ranges. Chat's **Add folder** can work with the
  originals or import reference material.
- **Downloads.** The renderer supplies a suggested basename and up to 256 MiB
  of bytes. A native Save dialog selects the destination and confirms overwrites.
  Cancellation writes nothing.
- **Links.** On macOS, HTTP and HTTPS links without embedded credentials can open
  in the default browser through `NSWorkspace`. The host refuses this request
  where it would require starting a separate program.
- **SmartGIS.** A separate window opens the [hosted workspace](https://zero2xlab.zero2x.org.cn/smart-gis/v1/index.html?lang=en).
  Navigation is confined to HTTPS on the default port at `zero2xlab.zero2x.org.cn`
  and `auth-cn.zero2x.org`. This window has no remote Tauri capability. Closing
  it hides the window to preserve its session.
- **Credentials.** Model and connection credentials are managed by the runtime.
  The native credential store is disabled in this build. Its bridge refuses
  operations when only an in-memory test backend is available.
- **Attention.** Imbra can request attention and update the Dock badge. OS
  notification and deep-link registration still need platform integration.

## Reviewing the boundary

`src/policy.ts` validates the shell schema, remote-navigation setting, mandatory
denials and HTTPS or local loopback gateway origins. `src/host.ts` checks the
package identity, entry, targets and release policy for the injected host
adapter. `src/bridge.ts` defines its API. These validators do not enforce every
field of `shell-manifest.json` in the native process. Review the actual Tauri
CSP, capabilities and commands in `src-tauri/` alongside the manifest whenever
changing a permission. The desktop boundary excludes a general-purpose shell,
arbitrary path access, process spawning and raw sockets.
