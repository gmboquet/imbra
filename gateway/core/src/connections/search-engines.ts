import type { Tool } from "../tools/types.js";
import { BROWSER_ENGINES, readSearchPage } from "../tools/web.js";
import { createWebSearchTool, engineName, SearchRefused, type SearchEngineBinding, type WebSearchHit, type WebSearchReply } from "../tools/web-search.js";
import { ConnectionError, type ConnectionCredentials, type ConnectionOperationResult, type ConnectionRecord, type ProtocolDefinition } from "./types.js";

export const SEARCH_PROTOCOLS: ProtocolDefinition[] = [
  { protocol: "wikipedia", category: "search", label: "Wikipedia (no key)", operations: ["test", "query"], credential_fields: [], option_fields: [] },
  { protocol: "searxng", category: "search", label: "SearXNG, a server you run (no key)", operations: ["test", "query"], credential_fields: [], option_fields: [] },
  { protocol: "brave-search", category: "search", label: "Brave Search API", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "tavily", category: "search", label: "Tavily", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "kagi", category: "search", label: "Kagi Search API", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "exa", category: "search", label: "Exa", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "serper", category: "search", label: "Serper (Google results)", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: [] },

  { protocol: "google-cse", category: "search", label: "Google Programmable Search (key and engine ID)", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: ["cx"] },
  { protocol: "browser", category: "search", label: "A browser on this machine (Google, DuckDuckGo or Bing; often stopped by bot checks)", operations: ["test", "query"], credential_fields: [], option_fields: [] },
];

export const SEARCH_KINDS: Record<string, { name: string; company: string | null; endpoint: string | null; hosts: readonly string[]; key: boolean }> = {
  wikipedia: { name: "Wikipedia", company: "Wikimedia Foundation", endpoint: "https://en.wikipedia.org", hosts: [], key: false },
  searxng: { name: "SearXNG", company: null, endpoint: null, hosts: [], key: false },
  "brave-search": { name: "Brave Search", company: "Brave Software", endpoint: "https://api.search.brave.com", hosts: ["api.search.brave.com"], key: true },
  tavily: { name: "Tavily", company: "Tavily", endpoint: "https://api.tavily.com", hosts: ["api.tavily.com"], key: true },
  kagi: { name: "Kagi", company: "Kagi", endpoint: "https://kagi.com", hosts: ["kagi.com"], key: true },
  exa: { name: "Exa", company: "Exa", endpoint: "https://api.exa.ai", hosts: ["api.exa.ai"], key: true },
  serper: { name: "Serper", company: "Serper, which asks Google", endpoint: "https://google.serper.dev", hosts: ["google.serper.dev"], key: true },
  "google-cse": { name: "Google Programmable Search", company: "Google", endpoint: "https://www.googleapis.com", hosts: ["www.googleapis.com", "customsearch.googleapis.com"], key: true },
  browser: { name: "Browser", company: null, endpoint: BROWSER_ENGINES["duckduckgo"]!.origin, hosts: [], key: false },
};

const invalid = (message: string): never => { throw new ConnectionError(422, "invalid_connection", message); };
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

function browserEngine(endpoint: string): string | undefined {
  return Object.entries(BROWSER_ENGINES).find(([, engine]) => engine.origin === endpoint.replace(/\/$/, ""))?.[0];
}

export function validateSearchConnection(record: Pick<ConnectionRecord, "protocol" | "endpoint" | "local" | "auth_type" | "options">): void {
  const kind = SEARCH_KINDS[record.protocol];
  if (!kind) return invalid("Choose a supported search engine.");
  let url: URL;
  try { url = new URL(record.endpoint); } catch { return invalid("The search engine's address must be an HTTP or HTTPS URL."); }
  const loopback = LOOPBACK.includes(url.hostname);
  if (record.local !== loopback) invalid("A search engine on this machine has a loopback address, and only such an engine is marked local.");
  if (kind.key && record.auth_type !== "api_key") invalid("This search engine needs its API key.");
  if (!kind.key && record.auth_type !== "none") invalid("This search engine takes no key.");
  if (kind.key && !loopback && (url.protocol !== "https:" || url.port || !kind.hosts.includes(url.hostname) || !["", "/"].includes(url.pathname))) {
    invalid(`This search engine's key is sent only to ${kind.hosts.join(" or ")} over HTTPS, or to a server on this machine.`);
  }
  if (record.protocol === "browser" && !browserEngine(record.endpoint)) {
    invalid(`A browser engine is one of ${Object.values(BROWSER_ENGINES).map((engine) => engine.origin).join(", ")}.`);
  }
  if (record.protocol === "google-cse" && !(typeof record.options["cx"] === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(record.options["cx"]))) {
    invalid("Google Programmable Search needs the search engine ID (cx) it was created with.");
  }
}

export function searchRecipient(record: Pick<ConnectionRecord, "protocol" | "endpoint" | "local">): string {
  let host: string;
  try { host = new URL(record.endpoint).host; } catch { host = record.endpoint; }
  if (record.protocol === "browser") {
    const engine = BROWSER_ENGINES[browserEngine(record.endpoint) ?? ""];
    return `${host} (${engine?.company ?? "a search engine"}), opened in a browser on this machine`;
  }

  const here = onThisMachine(record);
  if (record.protocol === "searxng") return `${host} (a SearXNG server${here ? " on this machine" : ""}, which passes it on to the engines it uses)`;
  if (here) return `${host} (a server on this machine)`;
  const company = SEARCH_KINDS[record.protocol]?.company;
  return company ? `${host} (${company})` : host;
}

const DEADLINE_MS = 15_000;
const MAX_BYTES = 2_097_152;

const USER_AGENT = "imbra-gateway/0.1 (a research workbench on this machine; web_search)";

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string => typeof value === "string" ? value : "";

function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join("[redacted]");
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

function plain(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function webAddress(value: unknown): string | null {
  const text = string(value).trim();
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function hit(title: unknown, url: unknown, snippet: unknown, published?: unknown): WebSearchHit | null {
  const address = webAddress(url);
  if (address === null) return null;
  const when = string(published).trim();
  return { title: plain(string(title)) || address, url: address, snippet: plain(string(snippet)), ...(when ? { published: when.slice(0, 64) } : {}) };
}

const hits = (rows: unknown[], read: (row: Record<string, unknown>) => WebSearchHit | null): WebSearchHit[] =>
  rows.flatMap((row) => { const found = read(object(row)); return found ? [found] : []; });

async function refusalText(response: Response, secrets: readonly string[]): Promise<string> {
  try {
    const text = (await response.text()).slice(0, 4_000);
    let said = text;
    try {

      const body = object(JSON.parse(text));
      const error = body["error"];
      said = string(body["message"]) || string(body["detail"]) || string(object(error)["message"]) || string(object(error)["detail"]) ||
        string(error) || string(object(body["detail"])["error"]) || string(object(list(error)[0])["msg"]) || string(body["title"]) || "";
    } catch {

      said = /<[a-z!]/i.test(text) ? "" : text;
    }
    return scrub(plain(said), secrets).slice(0, 200);
  } catch {
    return "";
  }
}

function refusal(status: number, keyed: boolean, said: string): string {
  const because = status === 401 || status === 403
    ? keyed ? `refused the key (HTTP ${status})` : `refused the request (HTTP ${status})`
    : status === 402 ? "said the account needs paying for (HTTP 402)"
      : status === 429 ? "said too many searches were asked, or the plan's allowance is spent (HTTP 429)"
        : status >= 500 ? `had a fault of its own (HTTP ${status})`
          : `answered HTTP ${status}`;
  return said ? `${because}: ${said}` : because;
}

async function request(
  url: string,
  init: { method: "GET" | "POST"; headers?: Record<string, string>; body?: unknown },
  keyed: boolean,
  secrets: readonly string[],
  deps: { fetch?: typeof fetch; signal?: AbortSignal },
): Promise<unknown> {
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const signal = deps.signal ? AbortSignal.any([deps.signal, deadline]) : deadline;
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(url, {
      method: init.method,
      headers: { accept: "application/json", "user-agent": USER_AGENT, ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),

      redirect: keyed ? "error" : "follow",
      signal,
    });
  } catch (error) {
    if (deps.signal?.aborted) throw new SearchRefused("the run stopped before it answered");
    if (deadline.aborted) throw new SearchRefused(`did not answer within ${DEADLINE_MS / 1000} seconds`);
    const cause = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);

    throw new SearchRefused(`could not be reached (${scrub(cause, secrets).replace(/https?:\/\/\S+/g, "the engine").slice(0, 160)})`);
  }
  if (!response.ok) throw new SearchRefused(refusal(response.status, keyed, await refusalText(response, secrets)));
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new SearchRefused("answered with more than 2 MiB, which is not a page of results");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new SearchRefused("answered with nothing");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > MAX_BYTES) { await reader.cancel().catch(() => undefined); throw new SearchRefused("answered with more than 2 MiB, which is not a page of results"); }
      chunks.push(part.value);
    }
  } catch (error) {
    if (error instanceof SearchRefused) throw error;
    throw new SearchRefused(deps.signal?.aborted ? "the run stopped before it answered" : "stopped part way through its answer");
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new SearchRefused("answered with something other than JSON search results");
  }
}

const joined = (endpoint: string, path: string) => `${endpoint.replace(/\/$/, "")}${path}`;

export async function askSearchEngine(
  record: ConnectionRecord,
  credentials: ConnectionCredentials,
  query: string,
  count: number,
  deps: { fetch?: typeof fetch; signal?: AbortSignal; readPage?: typeof readSearchPage } = {},
): Promise<WebSearchReply> {
  const key = credentials["api_key"] ?? "";
  const secrets = Object.values(credentials).filter(Boolean);
  const keyed = record.auth_type === "api_key";
  if (keyed && !key) throw new SearchRefused("has no key saved");
  const n = Math.max(1, Math.min(10, Math.floor(count)));
  const q = encodeURIComponent(query);
  const ask = (url: string, init: { method: "GET" | "POST"; headers?: Record<string, string>; body?: unknown }) => request(url, init, keyed, secrets, deps);
  let found: WebSearchHit[];
  switch (record.protocol) {
    case "wikipedia": {

      const body = object(await ask(joined(record.endpoint, `/w/rest.php/v1/search/page?q=${q}&limit=${n}`), { method: "GET" }));
      if (!Array.isArray(body["pages"])) throw new SearchRefused("answered without a list of pages");
      found = hits(list(body["pages"]), (page) => {
        const name = string(page["key"]) || string(page["title"]).replace(/ /g, "_");
        if (!name) return null;
        const description = plain(string(page["description"]));
        const excerpt = plain(string(page["excerpt"]));

        const path = encodeURIComponent(name).replace(/%(2F|3A|2C|40)/g, (code) => decodeURIComponent(code));
        return hit(page["title"], joined(record.endpoint, `/wiki/${path}`),
          description && excerpt ? `${description}. ${excerpt}` : description || excerpt);
      });
      break;
    }
    case "searxng": {
      const body = object(await ask(joined(record.endpoint, `/search?q=${q}&format=json&pageno=1`), { method: "GET" }).catch((error: unknown) => {

        if (error instanceof SearchRefused && error.reason.startsWith("refused the request (HTTP 403)")) {
          throw new SearchRefused(`${error.reason}. JSON results are probably off on this server: add json under search.formats in its settings.yml`);
        }
        throw error;
      }));
      if (!Array.isArray(body["results"])) throw new SearchRefused("answered without a list of results");
      found = hits(list(body["results"]), (row) => hit(row["title"], row["url"], row["content"], row["publishedDate"]));
      break;
    }
    case "brave-search": {
      const body = object(await ask(joined(record.endpoint, `/res/v1/web/search?q=${q}&count=${n}`), { method: "GET", headers: { "x-subscription-token": key } }));
      found = hits(list(object(body["web"])["results"]), (row) => hit(row["title"], row["url"], row["description"], row["page_age"] ?? row["age"]));
      break;
    }
    case "tavily": {
      const body = object(await ask(joined(record.endpoint, "/search"), { method: "POST", headers: { authorization: `Bearer ${key}` },
        body: { query, max_results: n, search_depth: "basic", topic: "general", include_answer: false } }));
      if (!Array.isArray(body["results"])) throw new SearchRefused("answered without a list of results");
      found = hits(list(body["results"]), (row) => hit(row["title"], row["url"], row["content"], row["published_date"]));
      break;
    }
    case "kagi": {

      const body = object(await ask(joined(record.endpoint, "/api/v1/search"), { method: "POST", headers: { authorization: `Bearer ${key}` }, body: { query, limit: n } }));
      const data = body["data"];
      const rows = Array.isArray(data) ? data.filter((row) => object(row)["t"] === 0) : list(object(data)["search"]);
      found = hits(rows, (row) => hit(row["title"], row["url"], row["snippet"], row["published"] ?? row["publishedAt"] ?? row["published_at"] ?? row["date"]));
      break;
    }
    case "exa": {
      const body = object(await ask(joined(record.endpoint, "/search"), { method: "POST", headers: { "x-api-key": key },
        body: { query, numResults: n, type: "auto", contents: { highlights: { maxCharacters: 500 } } } }));
      if (!Array.isArray(body["results"])) throw new SearchRefused("answered without a list of results");
      found = hits(list(body["results"]), (row) => hit(row["title"], row["url"],
        list(row["highlights"]).map(string).filter(Boolean).join(" … ") || string(row["summary"]) || string(row["text"]).slice(0, 500), row["publishedDate"]));
      break;
    }
    case "serper": {
      const body = object(await ask(joined(record.endpoint, "/search"), { method: "POST", headers: { "x-api-key": key }, body: { q: query, num: 10 } }));
      found = hits(list(body["organic"]), (row) => hit(row["title"], row["link"], row["snippet"], row["date"]));
      break;
    }
    case "google-cse": {
      const cx = encodeURIComponent(string(record.options["cx"]));
      const body = object(await ask(joined(record.endpoint, `/customsearch/v1?key=${encodeURIComponent(key)}&cx=${cx}&q=${q}&num=${n}`), { method: "GET" }));

      found = hits(list(body["items"]), (row) => hit(row["title"] ?? row["htmlTitle"], row["link"], row["snippet"] ?? row["htmlSnippet"]));
      break;
    }
    case "browser": {
      const engine = BROWSER_ENGINES[browserEngine(record.endpoint) ?? ""];
      if (!engine) throw new SearchRefused("is not one of the browser engines");
      const read = await (deps.readPage ?? readSearchPage)(engine.url(query), { ...(deps.signal ? { signal: deps.signal } : {}) });
      if ("failure" in read) throw new SearchRefused(read.failure);
      if (read.blocked !== null) {
        throw new SearchRefused(`${read.blocked}. The browser profile is kept between runs, so clearing the check once in a visible window can make later searches work`);
      }
      return { kind: "page", url: read.page.url, title: read.page.title, text: read.page.text };
    }
    default:
      throw new SearchRefused("is not a kind of search engine this runtime can ask");
  }

  return { kind: "hits", hits: found.slice(0, n).map((row) => ({ ...row, title: scrub(row.title, secrets), snippet: scrub(row.snippet, secrets), url: scrub(row.url, secrets) })) };
}

export function onThisMachine(record: Pick<ConnectionRecord, "endpoint" | "local">): boolean {
  if (record.local !== true) return false;
  try {
    return LOOPBACK.includes(new URL(record.endpoint).hostname);
  } catch {
    return false;
  }
}

export function webSearchToolFor(
  engines: ReadonlyArray<{ record: ConnectionRecord; credentials: ConnectionCredentials }>,
  options: { mustStayLocal?: boolean } = {},
  deps: { fetch?: typeof fetch; readPage?: typeof readSearchPage } = {},
): Tool {
  const taken = new Set<string>();
  const usable: SearchEngineBinding[] = [];
  const withheld: Array<Pick<SearchEngineBinding, "name" | "label" | "sentTo">> = [];
  for (const { record, credentials } of engines) {
    if (options.mustStayLocal && !onThisMachine(record)) {

      const name = engineName(record.label, taken);
      taken.add(name);
      withheld.push({ name, label: record.label, sentTo: searchRecipient(record) });
      continue;
    }
    usable.push(bindSearchEngine(record, credentials, taken, deps));
  }
  return createWebSearchTool(usable, withheld.length === 0 ? undefined : {
    because: "this run must stay on this machine",
    engines: withheld,
    remedy: "A search engine on this machine -- a SearXNG server at a loopback address -- can be added in Settings › Web search; a run that need not stay on this machine may use the others.",
  });
}

export function bindSearchEngine(
  record: ConnectionRecord,
  credentials: ConnectionCredentials,
  taken: Set<string>,
  deps: { fetch?: typeof fetch; readPage?: typeof readSearchPage } = {},
): SearchEngineBinding {
  const name = engineName(record.label, taken);
  taken.add(name);
  return {
    name,
    label: record.label,
    sentTo: searchRecipient(record),
    keyed: record.auth_type === "api_key",
    ask: (query, count, signal) => askSearchEngine(record, credentials, query, count, { ...deps, ...(signal ? { signal } : {}) }),
    redact: (text) => scrub(text, Object.values(credentials)),
  };
}

const TEST_QUERY = "weather";

export async function runSearchOperation(
  record: ConnectionRecord,
  credentials: ConnectionCredentials,
  operation: "test" | "query",
  input: { query?: string; limit: number },
  deps: { fetch?: typeof fetch; readPage?: typeof readSearchPage } = {},
): Promise<ConnectionOperationResult> {
  const query = operation === "test" ? TEST_QUERY : (input.query ?? "").trim();
  if (!query) throw new ConnectionError(422, "invalid_connection_query", "query must contain words to search for.");
  let reply: WebSearchReply;
  try {
    reply = await askSearchEngine(record, credentials, query, Math.min(10, input.limit), deps);
  } catch (error) {
    const reason = error instanceof SearchRefused ? error.reason : "failed in a way it did not explain";

    throw new ConnectionError(502, "search_engine_failed", `${record.label} did not answer: ${scrub(reason, Object.values(credentials))}`);
  }
  const answered = reply.kind === "page" ? "answered with a page of results" : reply.hits.length === 0 ? "answered, and found nothing" : `answered with ${reply.hits.length} result${reply.hits.length === 1 ? "" : "s"}`;
  return {
    summary: operation === "test" ? `A test search for "${TEST_QUERY}" ${answered}.` : `${record.label} ${answered}.`,
    items: operation === "test" ? [] : reply.kind === "page"
      ? [{ id: reply.url, label: reply.title || reply.url, text: reply.text.slice(0, 12_000) }]
      : reply.hits.map((row) => ({ id: row.url, label: row.title, text: row.snippet })),
  };
}
