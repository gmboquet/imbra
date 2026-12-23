export type DeepLinkRoute = "problem" | "program" | "run" | "approval" | "artifact";

export interface SelectedArtifact {
  handle: string;
  display_name: string;
  media_type: string;
  size_bytes: number;
  content_sha256: string | null;
}

export interface NotificationIntent {
  notification_id: string;
  title: string;
  body: string;
  route: DeepLinkRoute;
  subject_id: string;
}

/**
 * Narrow OS integration available to the web surface.
 *
 * There is intentionally no execute, shell, arbitrary path, cookie, raw
 * credential, or unrestricted navigation operation.
 */
export interface DesktopBridge {
  /** Optional native export; a visible Save dialog selects the destination. */
  saveArtifact?(options: { suggested_name: string; bytes: ArrayBuffer }): Promise<boolean>;
  selectArtifacts(options: {
    media_types: string[];
    maximum_count: number;
  }): Promise<SelectedArtifact[]>;
  readArtifactRange(options: {
    handle: string;
    offset: number;
    length: number;
  }): Promise<ArrayBuffer>;
  storeCredential(options: {
    account: string;
    secret: string;
  }): Promise<void>;
  deleteCredential(account: string): Promise<void>;
  /**
   * Optional: open an http(s) page, with no credentials in its address, in the person's default browser.
   * Never this window: the workbench is not navigated away, and nothing is fetched by the host.
   */
  openInBrowser?(url: string): Promise<void>;
  notify(intent: NotificationIntent): Promise<void>;
  registerDeepLink(handler: (route: DeepLinkRoute, subjectID: string) => void): () => void;
}

export class DesktopBoundaryError extends Error {}

export function requireDesktopBridge(value: unknown): DesktopBridge {
  if (typeof value !== "object" || value === null) {
    throw new DesktopBoundaryError("Desktop bridge is unavailable.");
  }
  const bridge = value as Partial<DesktopBridge>;
  const required: (keyof DesktopBridge)[] = [
    "selectArtifacts",
    "readArtifactRange",
    "storeCredential",
    "deleteCredential",
    "notify",
    "registerDeepLink",
  ];
  for (const operation of required) {
    if (typeof bridge[operation] !== "function") {
      throw new DesktopBoundaryError(`Desktop bridge is missing ${operation}.`);
    }
  }
  return bridge as DesktopBridge;
}
