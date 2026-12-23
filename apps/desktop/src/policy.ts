export interface ShellManifest {
  schema_version: "1.0.0";
  shell_id: string;
  content: {
    production_entry: string;
    remote_navigation: false;
    allowed_gateway_origins: string[];
  };
  denied_capabilities: string[];
}

const mandatoryDenials = new Set([
  "arbitrary_filesystem",
  "process_spawn",
  "raw_socket",
  "shell",
  "webview_credentials",
]);

export function validateShellManifest(manifest: ShellManifest): void {
  if (manifest.schema_version !== "1.0.0") {
    throw new Error("Unsupported desktop shell manifest.");
  }
  if (manifest.content.remote_navigation !== false) {
    throw new Error("Desktop shell cannot enable remote navigation.");
  }
  const denied = new Set(manifest.denied_capabilities);
  for (const capability of mandatoryDenials) {
    if (!denied.has(capability)) {
      throw new Error(`Desktop shell must deny ${capability}.`);
    }
  }
  for (const origin of manifest.content.allowed_gateway_origins) {
    const value = new URL(origin);
    if (value.protocol === "https:") continue;
    // Loopback over plain HTTP is the one exception, and it is the ordinary case for this product: the
    // daemon runs on the user's own machine and the traffic never reaches a network, so there is nothing
    // between the two ends to intercept. Web platforms already treat loopback as a secure context for
    // exactly this reason. Requiring HTTPS here did not make a local install safer — it made it
    // impossible, since nobody issues a certificate for 127.0.0.1.
    if (value.protocol === "http:" && isLoopbackHost(value.hostname)) continue;
    throw new Error(
      `Desktop gateway origins must use HTTPS, or plain HTTP only on loopback. "${origin}" is neither, ` +
        `and a plaintext gateway on a network can be read and rewritten by anything between here and it.`,
    );
  }
}

/**
 * Whether a host is unambiguously this machine.
 *
 * Literal addresses and the reserved `localhost` name only. Anything else — a hostname that happens to
 * resolve to a loopback address today, or one an attacker controls the resolution of — is a network
 * address wearing a local-looking name, and resolving it here would move the check to a place the
 * attacker can influence.
 */
function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}
