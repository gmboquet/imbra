import { createHash } from "node:crypto";
import type { Provider } from "../types.js";

function scrub<T>(value: T, secret: string): T {
  if (!secret) return value;
  if (typeof value === "string") return value.split(secret).join("[redacted]") as T;
  if (Array.isArray(value)) return value.map(item => scrub(item, secret)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, secret)])) as T;
  return value;
}

export function safeProviderIdentity(id: string, _secrets: string | readonly string[] = ""): string {
  return `configured-${createHash("sha256").update(id).digest("hex")}`;
}

function sayableEndpoint(endpoint: string | undefined): string | null {
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

const UNREACHED = /connection error|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up/i;

export function credentialSafeProvider(inner: Provider, secret = "", options: { endpoint?: string } = {}): Provider {
  return { id: safeProviderIdentity(inner.id, secret), defaultModel: inner.defaultModel, async *stream(request) {
    const iterator = inner.stream(request);
    const pending = { text: "", reasoning: "" };
    const take = (kind: "text" | "reasoning", text: string): string => {
      const clean = scrub(pending[kind] + text, secret);

      let held = 0;
      for (let length = Math.min(secret.length - 1, clean.length); length > 0; length--) {
        if (clean.endsWith(secret.slice(0, length))) { held = length; break; }
      }
      pending[kind] = held ? clean.slice(-held) : "";
      return held ? clean.slice(0, -held) : clean;
    };
    try {
      while (true) {
        const item = await iterator.next();
        if (item.done) {
          for (const kind of ["text", "reasoning"] as const) if (pending[kind]) yield { type: kind, text: pending[kind] };
          return scrub(item.value, secret);
        }
        if (secret && (item.value.type === "text" || item.value.type === "reasoning")) {
          const text = take(item.value.type, item.value.text);
          if (text) yield { ...item.value, text };
        } else yield scrub(item.value, secret);
      }
    } catch (error) {

      const reason = scrub(error instanceof Error ? error.message : String(error), secret).replace(/\s+/g, " ").trim().slice(0, 300);

      const at = sayableEndpoint(options.endpoint);

      const source = error as { status?: unknown; code?: unknown; headers?: { get?(name: string): string | null } } | null;
      const retryAfter = source?.headers?.get?.("retry-after");
      const metadata = {
        ...(typeof source?.status === "number" && Number.isInteger(source.status) ? { status: source.status } : {}),
        ...(typeof source?.code === "string" ? { code: scrub(source.code, secret).slice(0, 100) } : {}),
        ...(retryAfter && /^(?:\d+(?:\.\d+)?|[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT)$/.test(retryAfter) ? { headers: new Headers({ "retry-after": retryAfter }) } : {}),
      };
      if (at !== null && UNREACHED.test(reason)) {
        throw Object.assign(new Error(`Configured model request failed: nothing answered at ${at}. Its server may not be running; start it, or choose another model.` +
          (reason ? ` The endpoint said: ${reason}` : "")), metadata);
      }
      throw Object.assign(new Error(
        "Configured model request failed. Check the connection endpoint, credential and model support." +
          (reason ? ` The endpoint said: ${reason}` : ""),
      ), metadata);
    }
    finally { await iterator.return?.({ content: [], stopReason: "end" }).catch(() => undefined); }
  } };
}
