import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export interface ContractFileRecord {
  path: string;
  sha256: string;
}

export interface ContractManifest {
  schema_version: string;
  owner: { project: string; path: string };
  snapshot_sha256: string;
  files: ContractFileRecord[];
}

export function contractsRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "..", "contracts");
}

export function loadManifest(root: string = contractsRoot()): ContractManifest {
  return JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as ContractManifest;
}

function digest(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function verifyContracts(root: string = contractsRoot()): string[] {
  const manifest = loadManifest(root);
  const errors: string[] = [];
  if (createHash("sha256").update(JSON.stringify(manifest.files)).digest("hex") !== manifest.snapshot_sha256) {
    errors.push("Contract snapshot digest changed");
  }
  for (const record of manifest.files) {
    const path = join(root, record.path);
    let actual: string;
    try {
      actual = digest(path);
    } catch {
      errors.push(`missing pinned contract: ${record.path}`);
      continue;
    }
    if (actual !== record.sha256) {
      errors.push(`pinned contract digest changed: ${record.path} expected=${record.sha256} actual=${actual}`);
    }
  }
  return errors;
}
