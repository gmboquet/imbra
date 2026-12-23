import { ConnectionError, type ConnectionRecord, type ProtocolDefinition } from "./types.js";

export const HUB_PROTOCOLS: ProtocolDefinition[] = [
  { protocol: "huggingface", category: "hub", label: "Hugging Face (a token for gated repositories)", operations: [], credential_fields: ["api_key"], option_fields: [] },
];

export const HUB_CONNECTION_ID = "huggingface";
export const HUB_ENDPOINT = "https://huggingface.co";
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export function savedTokenMayGoTo(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.username || url.password) return false;
  if (LOOPBACK.includes(url.hostname)) return url.protocol === "http:" || url.protocol === "https:";
  return url.protocol === "https:" && url.hostname === "huggingface.co" && url.port === "";
}

export function validateHubConnection(record: Pick<ConnectionRecord, "protocol" | "endpoint" | "local" | "auth_type">): void {
  const invalid = (message: string): never => { throw new ConnectionError(422, "invalid_connection", message); };
  if (record.protocol !== "huggingface") invalid("Choose a supported model hub.");
  if (record.auth_type !== "api_key") invalid("A Hugging Face connection holds a token.");
  if (!savedTokenMayGoTo(record.endpoint)) invalid("A Hugging Face token is sent only to https://huggingface.co, or to a server on this machine.");
  let loopback = false;
  try { loopback = LOOPBACK.includes(new URL(record.endpoint).hostname); } catch {   }
  if (record.local !== loopback) invalid("Only a Hub on this machine is marked local.");
}

export function checkHubToken(value: unknown): string {
  const token = typeof value === "string" ? value.trim() : "";
  if (token.length < 8 || token.length > 512 || !/^[\x21-\x7e]+$/.test(token)) {
    throw new ConnectionError(422, "invalid_token", "That is not a Hugging Face token. Copy one from huggingface.co/settings/tokens; it starts with hf_.");
  }
  return token;
}
