/** A local host may offer a same-origin session without exposing its workspace bearer. */
export function localWorkspaceSessionURL(metadata: string | undefined, pageURL: string): string | null {
  if (metadata !== "/__imbra/workspace/") return null;
  const page = new URL(pageURL);
  if (page.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(page.hostname)) return null;
  return new URL(metadata, page).toString();
}

// An anti-CSRF request marker, not a platform credential. The host supplies its own bearer.
export const LOCAL_WORKSPACE_SESSION = "local-workspace-session";
