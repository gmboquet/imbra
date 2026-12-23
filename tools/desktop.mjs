#!/usr/bin/env node
// Keep regenerable desktop output outside the source checkout.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = process.platform === "darwin"
  ? join(homedir(), "Library", "Caches")
  : (process.env.XDG_CACHE_HOME || join(homedir(), ".cache"));
const target = process.env.CARGO_TARGET_DIR
  ? resolve(root, process.env.CARGO_TARGET_DIR)
  : join(cache, "imbra-app", "cargo");
const bundle = join(target, "release", "bundle", "macos", "Imbra.app");
const action = process.argv[2];

if (action === "stage") {
  const { stageProduction } = await import("../apps/desktop/packaging/stage.mjs");
  const staged = stageProduction(root);
  console.log(`Staged ${staged} production files in apps/desktop/dist/production/`);
} else if (action === "path") {
  console.log(bundle);
} else if (action === "build") {
  const result = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "host:bundle", "--workspace", "@imbra/desktop"], {
      cwd: root, stdio: "inherit", shell: process.platform === "win32",
      env: { ...process.env, CARGO_TARGET_DIR: target },
    });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
} else if (action === "open") {
  if (process.platform !== "darwin") throw new Error("open:desktop currently supports macOS.");
  if (!existsSync(bundle)) throw new Error("Build the desktop app first: npm run rebuild:desktop");
  const result = spawnSync("open", [bundle], { stdio: "inherit" });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
} else {
  console.error("Usage: node tools/desktop.mjs build|open|path|stage");
  process.exit(2);
}
