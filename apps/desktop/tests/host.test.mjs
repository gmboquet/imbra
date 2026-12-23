import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  startDesktopHost,
  validatePackageManifest,
} from "../dist/host.js";
import { validateShellManifest } from "../dist/policy.js";

const shell = JSON.parse(await readFile(
  new URL("../shell-manifest.json", import.meta.url),
  "utf8",
));
const packageManifest = JSON.parse(await readFile(
  new URL("../packaging/manifest.json", import.meta.url),
  "utf8",
));

/** The real manifest with only its gateway origins swapped, so these cases test the shipped policy. */
const manifestWithOrigins = (origins) => ({
  ...shell,
  content: { ...shell.content, allowed_gateway_origins: origins },
});

test("desktop host exposes only the narrow bridge and closes once", async () => {
  const operations = [];
  const adapter = {
    exposeBridge: () => operations.push("bridge"),
    openWindow: async (policy) => operations.push(["open", policy]),
    closeWindow: async () => operations.push("close"),
  };
  const bridge = Object.fromEntries([
    "selectArtifacts",
    "readArtifactRange",
    "storeCredential",
    "deleteCredential",
    "notify",
    "registerDeepLink",
  ].map((name) => [name, async () => {}]));
  const close = await startDesktopHost({ adapter, bridge, shell, packageManifest });
  await close();
  await close();
  assert.equal(operations[0], "bridge");
  assert.equal(operations[1][1].remoteNavigation, false);
  assert.deepEqual(operations.filter((value) => value === "close"), ["close"]);
});

test("desktop package entry must match the validated shell", () => {
  assert.throws(
    () => validatePackageManifest({ ...packageManifest, application_entry: "remote.html" }, shell),
    /entries differ/,
  );
});


// The daemon runs on this machine and nobody issues a certificate for 127.0.0.1. Demanding HTTPS of a
// loopback gateway did not make a local install safer; it made one impossible.
test("a loopback gateway is allowed over plain HTTP", () => {
  for (const origin of ["http://127.0.0.1:8733", "http://localhost:8733", "http://[::1]:8733"]) {
    assert.doesNotThrow(() => validateShellManifest(manifestWithOrigins([origin])), origin);
  }
});

test("plaintext anywhere else is still refused, and the message says why", () => {
  for (const origin of ["http://gateway.example.com", "http://127.0.0.1.evil.test", "http://10.0.0.5"]) {
    assert.throws(
      () => validateShellManifest(manifestWithOrigins([origin])),
      /loopback/,
      `${origin} must not pass`,
    );
  }
});

// Resolving a name here would move the check somewhere an attacker can influence.
test("only literal loopback addresses and the reserved name count as local", () => {
  assert.throws(() => validateShellManifest(manifestWithOrigins(["http://localhost.attacker.test"])), /loopback/);
});

test("HTTPS anywhere is still allowed", () => {
  assert.doesNotThrow(() => validateShellManifest(manifestWithOrigins(["https://gateway.example.com"])));
});

test("the native host uses only the two hosted SmartGIS origins", async () => {
  const config = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const allowed = ["https://zero2xlab.zero2x.org.cn", "https://auth-cn.zero2x.org"];
  assert.deepEqual(shell.content_security_policy["frame-src"], allowed);
  const csp = Object.entries(shell.content_security_policy)
    .map(([key, values]) => [key, ...values].join(" ")).join("; ");
  assert.equal(config.app.security.csp, csp);
  assert.equal(config.build.frontendDist, "../dist/production");
  assert.equal(config.app.windows[0].url, "production.html");
  assert.equal(config.identifier, shell.shell_id);
});

test("package validation rejects an alternate identity or weakened release policy", () => {
  assert.throws(() => validatePackageManifest({ ...packageManifest, package_id: "example.invalid" }, shell));
  for (const override of [{signed_only: false}, {notarization_required: false}, {allow_downgrade: true}]) {
    assert.throws(() => validatePackageManifest({
      ...packageManifest, release: { ...packageManifest.release, ...override },
    }, shell));
  }
});
