import type { ClientSession } from "@imbra/client-contracts";
import type { ClientGateway } from "./gateway.js";

export interface CredentialProvider {
  accessToken(): Promise<string | null>;
  clear(): Promise<void>;
}

export class SessionError extends Error {}

/** Authenticated client-session lifecycle without provider credentials. */
export class SessionManager {
  private readonly gateway: ClientGateway;
  private readonly credentials: CredentialProvider;
  private current: ClientSession | null = null;

  constructor(gateway: ClientGateway, credentials: CredentialProvider) {
    this.gateway = gateway;
    this.credentials = credentials;
  }

  async establish(): Promise<ClientSession> {
    const token = await this.credentials.accessToken();
    if (!token) throw new SessionError("No application access token is available.");
    const document = await this.gateway.getWorkbench();
    this.admit(document.session);
    return structuredClone(this.current!);
  }

  admit(session: ClientSession, now = Date.now()): void {
    const expiry = Date.parse(session.expires_at);
    if (!Number.isFinite(expiry) || expiry <= now) {
      throw new SessionError("The Imbra session is expired.");
    }
    if (!session.session_id || !session.principal_id) {
      throw new SessionError("The Imbra session identity is incomplete.");
    }
    this.current = structuredClone(session);
  }

  requireActive(now = Date.now()): ClientSession {
    if (!this.current) throw new SessionError("No Imbra session is established.");
    if (Date.parse(this.current.expires_at) <= now) {
      this.current = null;
      throw new SessionError("The Imbra session expired.");
    }
    return structuredClone(this.current);
  }

  async logout(): Promise<void> {
    this.current = null;
    await this.credentials.clear();
  }
}
