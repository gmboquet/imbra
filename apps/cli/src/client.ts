import { decodeArtifactRef, decodeAuthority, decodeClientSession, decodeEventPage } from "@imbra/client-contracts";
import type {
  ApprovalDecision,
  ApprovalRequest,
  ClientSession,
  CommandEnvelope,
  EventPage,
  JsonValue,
  Result,
} from "@imbra/client-contracts";

export interface CommandReceipt {
  command_id: string;
  state: string;
  revision: number;
}

export interface ArtifactContent {
  artifact_id: string;
  media_type: string;
  size_bytes: number;
  content_sha256: string;
  text: string | null;
}

export interface CLIClient {
  session(): Promise<ClientSession>;
  command(command: CommandEnvelope): Promise<CommandReceipt>;
  events(cursor: string | null): Promise<EventPage>;
  approvals(): Promise<ApprovalRequest[]>;
  approval(decision: ApprovalDecision): Promise<JsonValue>;
  result(problemID?: string): Promise<Result>;
  artifact(artifactID: string, digest?: string): Promise<ArtifactContent>;
}

export class CLIClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 0, code = "client_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function gatewayOrigin(input: string): URL {
  if (!/^https?:\/\/[^\s\\/%@?#]+\/?$/i.test(input)) {
    throw new CLIClientError("Enter only the gateway origin, without credentials or a path.");
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new CLIClientError("Invalid gateway origin.");
  }
  if (url.port === "0") throw new CLIClientError("Invalid gateway port.");
  if (url.protocol === "http:") {
    if (!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(input)) {
      throw new CLIClientError("CLI gateway requires HTTPS outside loopback.");
    }
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  }
  return url;
}

const identifier = (id: string) => {
  if (!id.trim() || id === "." || id === ".." || /[\\/\x00-\x1f\x7f]/.test(id)) {
    throw new CLIClientError("Invalid gateway identifier.");
  }
  return encodeURIComponent(id);
};

async function readBounded(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) throw new CLIClientError("Gateway response had no body.");
  const chunks = [];
  let size = 0;
  const check = async (length: number) => {
    if (length > limit) {
      await reader.cancel();
      throw new CLIClientError(`Gateway response exceeds ${limit} bytes.`);
    }
  };
  await check(Number(response.headers.get("content-length")));
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    await check(size);
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

const validToken = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9._~+/=-]{1,4096}$/.test(value);

const object = (input: unknown): Record<string, unknown> => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new CLIClientError("Invalid gateway document.");
  }
  return input as Record<string, unknown>;
};

export class HttpCLIClient implements CLIClient {
  private readonly baseURL: URL;
  private readonly token: () => Promise<string | null>;
  private readonly timeoutMilliseconds: number;

  constructor({
    baseURL,
    token = async () => null,
    timeoutMilliseconds = 30_000,
  }: {
    baseURL: string;
    token?: () => Promise<string | null>;
    timeoutMilliseconds?: number;
  }) {
    this.baseURL = gatewayOrigin(baseURL);
    if (!Number.isSafeInteger(timeoutMilliseconds) || timeoutMilliseconds <= 0 || timeoutMilliseconds > 2_147_483_647) {
      throw new CLIClientError("CLI timeout must be a positive 32-bit integer.");
    }
    this.token = token;
    this.timeoutMilliseconds = timeoutMilliseconds;
  }

  private get loopback(): boolean {
    return ["localhost", "127.0.0.1", "[::1]"].includes(this.baseURL.hostname);
  }

  private async request(path: string, body?: unknown, pairing = false, artifact = false) {
    const headers = new Headers({ Accept: artifact ? "*/*" : "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (!pairing && this.baseURL.protocol === "https:") {
      const token = await this.token();
      if (token !== null && !validToken(token)) throw new CLIClientError("Invalid gateway token.");
      if (token) headers.set("Authorization", `Bearer ${token}`);
      else if (!this.loopback) throw new CLIClientError("Set IMBRA_GATEWAY_TOKEN for this HTTPS gateway.", 401);
    }
    try {
      const response = await fetch(new URL(path, this.baseURL), {
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMilliseconds),
      });
      const bytes = await readBounded(response, response.ok ? 8 * 1024 * 1024 : 64 * 1024);
      if (!response.ok) {
        // A gateway error may echo request values, including a pairing code or token.
        let code = "http_error";
        try {
          const detail = JSON.parse(new TextDecoder().decode(bytes));
          if (/^[a-z][a-z0-9_]{0,63}$/.test(detail?.code) && typeof detail?.code === "string") code = detail.code;
        } catch { /* Non-JSON error page. */ }
        throw new CLIClientError(`Gateway returned HTTP ${response.status} (${code}).`, response.status, code);
      }
      return { bytes, mediaType: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() };
    } catch (error) {
      if (error instanceof CLIClientError) throw error;
      throw new CLIClientError("Gateway request failed. Check the origin, TLS and server availability.", 0, "network_error");
    }
  }

  private async json(path: string, body?: unknown, pairing = false) {
    const { bytes, mediaType } = await this.request(path, body, pairing);
    if (mediaType !== "application/json") throw new CLIClientError("Expected JSON from the gateway.");
    try {
      return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch {
      throw new CLIClientError("Invalid gateway JSON.");
    }
  }

  async pairingOffer(allowObservations = false) {
    if (!this.loopback) throw new CLIClientError("Create a pairing offer on the gateway machine.");
    const { code, expires_at, observation_scope } = await this.json(
      "/v1/devices/pairing-offers", allowObservations ? { allow_observations: true } : {},
    );
    if (typeof code !== "string" || !/^[0-9]{6}$/.test(code) ||
        typeof expires_at !== "string" || !Number.isFinite(Date.parse(expires_at))) {
      throw new CLIClientError("Invalid pairing offer.");
    }
    if (allowObservations) {
      if (typeof observation_scope !== "string" || !observation_scope.trim()) {
        throw new CLIClientError("Gateway did not confirm the requested observation scope.");
      }
      return { code, expires_at, observation_scope };
    }
    if (observation_scope != null) throw new CLIClientError("Unexpected observation grant.");
    return { code, expires_at };
  }

  async pair(code: string, label: string) {
    if (this.baseURL.protocol !== "https:") throw new CLIClientError("Pairing requires HTTPS.");
    if (!/^[0-9]{6}$/.test(code) || !label.trim() || label.length > 128) {
      throw new CLIClientError("Use a six-digit pairing code and a label of at most 128 characters.");
    }
    const { token } = await this.json("/v1/devices", { code, label }, true);
    if (!validToken(token)) throw new CLIClientError("Invalid device credential.");
    return token;
  }

  async session(): Promise<ClientSession> {
    return decodeClientSession((await this.json("/v1/workbench")).session);
  }

  async command(command: CommandEnvelope): Promise<CommandReceipt> {
    const { command_id, state, revision } = await this.json("/v1/commands", command);
    if (command_id !== command.command_id || typeof state !== "string" || !state ||
        typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      throw new CLIClientError("Invalid command receipt.");
    }
    return { command_id, state, revision };
  }

  async events(cursor: string | null): Promise<EventPage> {
    return decodeEventPage(await this.json(`/v1/events${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`));
  }

  async approvals(): Promise<ApprovalRequest[]> {
    const { approvals } = await this.json("/v1/workbench");
    if (!Array.isArray(approvals)) throw new CLIClientError("Invalid approval queue.");
    return approvals.map(item => ({
      ...item,
      requested_authority: decodeAuthority(item.requested_authority),
    }));
  }

  async approval(decision: ApprovalDecision): Promise<JsonValue> {
    const receipt = await this.json(`/v1/approvals/${identifier(decision.approval_id)}/decisions`, decision);
    if (receipt.approval_id !== decision.approval_id || receipt.decision_id !== decision.decision_id ||
        receipt.state !== decision.state) {
      throw new CLIClientError("Gateway did not confirm the requested approval decision.");
    }
    return receipt as JsonValue;
  }

  async result(problemID?: string): Promise<Result> {
    const result = object((await this.json("/v1/workbench")).result);
    if (typeof result.problem_id !== "string" || !result.problem_id || result.schema_version !== "1.0.0" ||
        typeof result.status !== "string" || !Array.isArray(result.evidence) ||
        !Array.isArray(result.limitations) || !Array.isArray(result.unresolved)) {
      throw new CLIClientError("Invalid workbench result.");
    }
    if (problemID !== undefined && result.problem_id !== problemID) {
      throw new CLIClientError("This workspace is holding a different problem.", 404, "result_not_here");
    }
    if (result.output !== null) decodeArtifactRef(result.output);
    result.evidence.forEach(decodeArtifactRef);
    return result as unknown as Result;
  }

  async artifact(artifactID: string, digest?: string): Promise<ArtifactContent> {
    const { bytes, mediaType } = await this.request(`/v1/artifacts/${identifier(artifactID)}`, undefined, false, true);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sha256 = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
    if (digest && digest !== sha256) throw new CLIClientError("Artifact SHA-256 mismatch.");
    let text = null;
    if (mediaType?.startsWith("text/") || mediaType === "application/json") {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new CLIClientError("Artifact text is not valid UTF-8.");
      }
    }
    return {
      artifact_id: artifactID,
      media_type: mediaType || "application/octet-stream",
      size_bytes: bytes.length,
      content_sha256: sha256,
      text,
    };
  }
}
