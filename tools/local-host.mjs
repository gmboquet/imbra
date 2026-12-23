#!/usr/bin/env node
/**
 * Generate `apps/web/local.html` and `apps/web/production.html` from `index.html`.
 *
 * The local host document is index.html's markup with three mechanical changes: a gateway address, an
 * import map, and the real `main.js` in place of the demo script. It was previously a hand-kept copy,
 * and it drifted the moment index.html grew a tab — a local run then exercised a shell two panels
 * behind the one under test, which is worse than having no local host at all, because it looks like
 * the real thing.
 *
 * Generating it means the drift cannot happen again. Run with `--check` to fail when a committed file
 * no longer matches what index.html would produce.
 *
 * `production.html` is the same document under a different name: it is what the desktop shell loads, and
 * it points at the same loopback daemon. `demo.html` is the third: the same markup and map with the
 * in-memory reference gateway and synthetic research examples.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const web = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "web");
const source = join(web, "index.html");

/**
 * Default local daemon address.
 *
 * Loopback, because a host document must not reach off the machine, and 8732 because that is the port
 * the daemon actually binds. The desktop shell manifest names the same origin; if it drifts from this,
 * the webview's CSP refuses the connection this document is pointed at.
 */
const GATEWAY = "http://127.0.0.1:8732/";

const HEAD_NOTE = `<meta name="imbra-gateway" content="${GATEWAY}">`;

/**
 * Where the contracts bundle is vendored into the web root.
 *
 * The map used to name `/apps/client-contracts/...`, an absolute path out of the repository root. That
 * resolves when a dev server happens to serve the whole checkout and fails everywhere else — including
 * inside the desktop shell, whose webview root is `apps/web`, so the shipped app loaded a page whose
 * very first import could not resolve.
 *
 * A packaged application cannot reach outside its own root at all, so the fix is not a cleverer path: it
 * is for `apps/web` to contain what it needs. Copied rather than symlinked, because a bundle has to
 * survive being archived.
 */
const VENDOR_DIRECTORY = "dist/vendor/client-contracts";
const CONTRACTS_DIST = join(web, "..", "client-contracts", "typescript", "dist");

/**
 * Where the interface text is vendored, for the same reason as the contracts: the words live in
 * `apps/localization` so they can be changed and checked without touching a view, and a page served
 * from `apps/web` — or packaged by the desktop shell — can only load what sits inside its own root.
 */
const LOCALIZATION_DIRECTORY = "dist/vendor/localization";
const LOCALIZATION_DIST = join(web, "..", "localization", "dist");

/**
 * Where the reference fixtures are vendored into the web root.
 *
 * Same argument as the contracts above, and the same fix. `demo.ts` used to fetch
 * `../reference-fixtures/...`, a path out of `apps/web` — which resolves only when a server happens
 * to be rooted at the whole checkout, and fails under a dev server rooted at the web directory, inside
 * the desktop shell, and inside any bundle. So the demo host could not actually be served, and the
 * fixtures it exists to show could not be looked at by anyone.
 */
const FIXTURES_DIRECTORY = "dist/vendor/reference-fixtures";
const FIXTURES_SOURCE = join(web, "..", "reference-fixtures");

// Both 3D panels load this module by a relative URL. Keep the matching license beside it and
// resolve the dependency only for asset builds and checks so --check still works before npm ci.
const THREE_DIRECTORY = join(web, "dist/vendor/three");
function threeFiles() {
  const module = fileURLToPath(import.meta.resolve("three"));
  return new Map([
    ["three.module.js", module],
    ["LICENSE", join(dirname(module), "..", "LICENSE")],
  ]);
}

const IMPORT_MAP = `    <!--
      http-gateway.ts imports @imbra/client-contracts as a bare specifier, which Node resolves via
      node_modules but a browser cannot resolve at all without a map. This is a hosting concern, not a
      change to what http-gateway.ts does. The target is relative to this document and inside the web
      root, so it resolves under a dev server, under the desktop shell, and inside a bundle.
    -->
    <script type="importmap">
      { "imports": {
        "@imbra/client-contracts": "./${VENDOR_DIRECTORY}/index.js",
        "@imbra/localization": "./${LOCALIZATION_DIRECTORY}/index.js",
        "@imbra/localization/messages/": "./${LOCALIZATION_DIRECTORY}/messages/"
      } }
    </script>`;

const TITLE = "<title>Imbra scientific workbench</title>";
const STYLESHEET = '<link rel="stylesheet" href="./styles.css">';
const DEMO_SCRIPT = '<script type="module" src="./dist/src/boot.js" data-imbra-entry="demo"></script>';

/**
 * Preserve the source import map, or add it for an older host template.
 *
 * `event-replay.ts` and `event-stream.ts` import `@imbra/client-contracts` as a bare specifier. Node
 * resolves that through the workspace; a browser requires the same vendored map on every host.
 */
function hosted(html, title) {
  let out = html;
  if (!out.includes(TITLE)) throw new Error(`index.html no longer contains ${TITLE}`);
  out = out.replace(TITLE, `${HEAD_NOTE}\n    <title>${title}</title>`);
  if (!out.includes(STYLESHEET)) throw new Error("index.html no longer links styles.css");
  return out.includes('type="importmap"') ? out : out.replace(STYLESHEET, `${STYLESHEET}\n${IMPORT_MAP}`);
}

function generate(html) {
  const out = hosted(html, "Imbra scientific workbench (local gateway)").replace(
    `<meta name="imbra-gateway" content="${GATEWAY}">`,
    `<meta name="imbra-gateway" content="${GATEWAY}">\n    <meta name="imbra-workspace-session" content="/__imbra/workspace/">`);
  if (!out.includes(DEMO_SCRIPT)) throw new Error("index.html no longer loads the demo script");
  // The whole point of the local host: the real gateway rather than the in-memory demo.
  return out.replace(DEMO_SCRIPT, '<script type="module" src="./dist/src/boot.js" data-imbra-entry="production"></script>');
}

/**
 * The demo host: the same markup, the same import map, and the in-memory reference gateway.
 *
 * Demo assets contain only generated and hand-authored examples.
 */
function generateDemo(html) {
  return hosted(html, "Imbra scientific workbench (reference fixtures)");
}

/** Refresh a vendored directory so it cannot lag what it was copied from. */
function vendor(directory, from) {
  const target = join(web, directory);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(from, target, { recursive: true });
  return target;
}

function assetDigest(directory) {
  const hash = createHash("sha256");
  function walk(relative = "") {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = join(relative, entry.name);
      hash.update(JSON.stringify([name, entry.isDirectory() ? "directory" : "file"]));
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) hash.update(createHash("sha256").update(readFileSync(join(directory, name))).digest());
      else throw new Error(`Unsupported browser asset: ${name}`);
    }
  }
  walk(); return hash.digest("hex");
}

const html = readFileSync(source, "utf8");
// local.html and production.html are the same bytes under two names. The desktop shell loads the
// second and a developer loads the first; they talk to the same daemon, and keeping two spellings of
// one document would reintroduce exactly the drift this generator exists to prevent. demo.html is the
// third host: same markup, same map, the reference fixtures instead of a gateway.
const written = new Map([
  ["local.html", generate(html)],
  ["production.html", generate(html)],
  ["demo.html", generateDemo(html)],
]);
if (process.argv.includes("--check") || process.argv.includes("--check-assets")) {
  for (const [name, expected] of written) {
    const target = join(web, name);
    if (!existsSync(target) || readFileSync(target, "utf8") !== expected) {
      console.error(`${target} is stale: index.html has changed. Run \`node tools/local-host.mjs\`.`);
      process.exit(1);
    }
  }
  if (process.argv.includes("--check-assets")) {
    for (const [directory, source] of [[VENDOR_DIRECTORY, CONTRACTS_DIST], [LOCALIZATION_DIRECTORY, LOCALIZATION_DIST], [FIXTURES_DIRECTORY, FIXTURES_SOURCE]]) {
      const target = join(web, directory);
      if (!existsSync(target) || !existsSync(source) || assetDigest(target) !== assetDigest(source)) {
        console.error(`${target} is stale: rebuild the web application to refresh its browser assets.`);
        process.exit(1);
      }
    }
    const files = threeFiles();
    if (!existsSync(THREE_DIRECTORY) || readdirSync(THREE_DIRECTORY).length !== files.size ||
        [...files].some(([name, source]) => {
          const file = join(THREE_DIRECTORY, name);
          return !existsSync(file) || !readFileSync(file).equals(readFileSync(source));
        })) {
      console.error("Three.js or its license is stale. Rebuild the web application.");
      process.exit(1);
    }
    console.log("OK: served browser contracts, text, fixtures and Three.js match their sources");
  }
  console.log(`OK: ${[...written.keys()].join(", ")} match index.html`);
} else {
  console.log(`vendored contracts into ${vendor(VENDOR_DIRECTORY, CONTRACTS_DIST)}`);
  console.log(`vendored interface text into ${vendor(LOCALIZATION_DIRECTORY, LOCALIZATION_DIST)}`);
  console.log(`vendored fixtures into ${vendor(FIXTURES_DIRECTORY, FIXTURES_SOURCE)}`);
  const files = threeFiles();
  rmSync(THREE_DIRECTORY, { recursive: true, force: true });
  mkdirSync(THREE_DIRECTORY, { recursive: true });
  for (const [name, source] of files) cpSync(source, join(THREE_DIRECTORY, name));
  console.log(`vendored Three.js and its license into ${THREE_DIRECTORY}`);
  for (const [name, expected] of written) {
    writeFileSync(join(web, name), expected);
    console.log(`wrote ${join(web, name)}`);
  }
}
