import type { DesktopBridge } from "./bridge.js";
import {
  validateShellManifest,
  type ShellManifest,
} from "./policy.js";

export interface DesktopPackageManifest {
  schema_version: "1.0.0";
  package_id: string;
  version: string;
  application_entry: string;
  targets: string[];
  release: {
    signed_only: true;
    notarization_required: boolean;
    allow_downgrade: false;
  };
}

export interface DesktopWindowPolicy {
  entry: string;
  remoteNavigation: false;
  gatewayOrigins: readonly string[];
}

export interface DesktopHostAdapter {
  exposeBridge(bridge: DesktopBridge): void;
  openWindow(policy: DesktopWindowPolicy): Promise<void>;
  closeWindow(): Promise<void>;
}

export class DesktopHostError extends Error {}

export function validatePackageManifest(
  manifest: DesktopPackageManifest,
  shell: ShellManifest,
): void {
  if (
    manifest.schema_version !== "1.0.0" ||
    !manifest.package_id ||
    !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(manifest.version)
  ) {
    throw new DesktopHostError("Unsupported desktop package manifest.");
  }
  if (manifest.package_id !== shell.shell_id) {
    throw new DesktopHostError("Package and shell identities differ.");
  }
  if (manifest.application_entry !== shell.content.production_entry) {
    throw new DesktopHostError("Package and shell application entries differ.");
  }
  if (
    manifest.targets.length === 0 ||
    new Set(manifest.targets).size !== manifest.targets.length ||
    manifest.release.signed_only !== true ||
    manifest.release.notarization_required !== true ||
    manifest.release.allow_downgrade !== false
  ) {
    throw new DesktopHostError("Desktop release targets or signing policy are invalid.");
  }
}

/** Start the independently packaged client through a narrow injected OS adapter. */
export async function startDesktopHost({
  adapter,
  bridge,
  shell,
  packageManifest,
}: {
  adapter: DesktopHostAdapter;
  bridge: DesktopBridge;
  shell: ShellManifest;
  packageManifest: DesktopPackageManifest;
}): Promise<() => Promise<void>> {
  validateShellManifest(shell);
  validatePackageManifest(packageManifest, shell);
  adapter.exposeBridge(bridge);
  await adapter.openWindow({
    entry: shell.content.production_entry,
    remoteNavigation: false,
    gatewayOrigins: [...shell.content.allowed_gateway_origins],
  });
  let closed = false;
  return async () => {
    if (closed) return;
    closed = true;
    await adapter.closeWindow();
  };
}
