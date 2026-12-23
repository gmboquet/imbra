import { createHash, createHmac, randomUUID } from "node:crypto";
import { ConnectionError } from "./types.js";
import type { ConnectionCredentials, ConnectionItem, ConnectionOperationResult, ConnectionRecord, ProtocolDefinition } from "./types.js";

export const COMPUTE_PROTOCOLS: ProtocolDefinition[] = [
  { protocol: "aws-ec2", category: "compute", label: "AWS EC2", operations: ["test", "list"], credential_fields: ["access_key_id", "secret_access_key"], optional_credential_fields: ["session_token"], option_fields: ["region"] },
  { protocol: "aliyun-ecs", category: "compute", label: "Alibaba Cloud ECS", operations: ["test", "list"], credential_fields: ["access_key_id", "access_key_secret"], optional_credential_fields: ["security_token"], option_fields: ["region"] },
  { protocol: "vast", category: "compute", label: "Vast.ai", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "azure-compute", category: "compute", label: "Microsoft Azure", operations: ["test", "list"], credential_fields: ["access_token"], option_fields: ["subscription_id"] },
  { protocol: "gcp-compute", category: "compute", label: "Google Cloud Compute", operations: ["test", "list"], credential_fields: ["access_token"], option_fields: ["project_id"] },
  { protocol: "digitalocean", category: "compute", label: "DigitalOcean", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "compute-http", category: "compute", label: "Custom compute inventory", operations: ["test", "list"], credential_fields: [], optional_credential_fields: ["api_key"], option_fields: [] },
];

const MAX_BYTES = 1_048_576;
const MAX_ITEMS = 100;
const DEADLINE_MS = 10_000;
const invalid = (message: string) => new ConnectionError(400, "invalid_compute_connection", message);
const malformed = () => new ConnectionError(502, "invalid_compute_response", "The compute service returned an invalid inventory response.");
const record = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw malformed();
  return value as Record<string, unknown>;
};
const array = (value: unknown): unknown[] => { if (!Array.isArray(value)) throw malformed(); return value; };
const optionalRecord = (value: unknown): Record<string, unknown> => value === undefined || value === null ? {} : record(value);

function option(connection: ConnectionRecord, name: string, pattern: RegExp): string {
  const value = connection.options[name];
  if (typeof value !== "string" || !pattern.test(value)) throw invalid(`Enter a valid ${name.replaceAll("_", " ")}.`);
  return value;
}

export function validateComputeConnection(connection: ConnectionRecord): void {
  const definition = COMPUTE_PROTOCOLS.find((item) => item.protocol === connection.protocol);
  if (connection.category !== "compute" || !definition) throw invalid("Choose a supported compute connection type.");
  if (Object.keys(connection.options).some((key) => !definition.option_fields.includes(key))) throw invalid("The compute connection includes unsupported options.");
  let url: URL;
  try { url = new URL(connection.endpoint); } catch { throw invalid("Enter a valid compute endpoint URL."); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const ip = url.hostname.split(".").map(Number);
  const privateLan = (ip.length === 4 && ip.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (ip[0] === 10 || (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) || (ip[0] === 192 && ip[1] === 168))) || /^\[f[cd][0-9a-f]{2}:/i.test(url.hostname);
  const customHttp = connection.protocol === "compute-http" && url.protocol === "http:" &&
    ((connection.local && loopback) || (!connection.local && privateLan && connection.allow_insecure_http === true));
  if (url.username || url.password || url.search || url.hash || connection.endpoint.length > 2048 ||
      (url.protocol !== "https:" && !customHttp)) {
    throw invalid("Use HTTPS, local loopback HTTP, or explicitly consented private LAN HTTP for custom compute.");
  }
  if (connection.protocol === "compute-http") {
    if (connection.auth_type !== "none" && connection.auth_type !== "api_key") throw invalid("Custom compute supports no authentication or an API key.");
    return;
  }
  if (connection.local || url.port) throw invalid("Cloud compute requires a remote HTTPS endpoint using its standard port.");
  const signed = connection.protocol === "aws-ec2" || connection.protocol === "aliyun-ecs";
  if (connection.auth_type !== (signed ? "access_key" : "api_key")) throw invalid("Choose the authentication method required by this compute provider.");
  let hosts: string[] = [];
  let basePath = "/";
  switch (connection.protocol) {
    case "aws-ec2": {
      const region = option(connection, "region", /^[a-z]{2}(?:-[a-z]+)+-\d+$/);
      hosts = [`ec2.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}`];
      if (region === "us-east-1") hosts.push("ec2.amazonaws.com");
      break;
    }
    case "aliyun-ecs": {
      const region = option(connection, "region", /^[a-z]{2}(?:-[a-z0-9]+)+$/);
      hosts = ["ecs.aliyuncs.com", `ecs.${region}.aliyuncs.com`];
      break;
    }
    case "vast": hosts = ["console.vast.ai"]; basePath = "/api/v1"; break;
    case "azure-compute":
      option(connection, "subscription_id", /^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/);
      hosts = ["management.azure.com"]; break;
    case "gcp-compute":
      option(connection, "project_id", /^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|\d{6,20})$/);
      hosts = ["compute.googleapis.com"]; basePath = "/compute/v1"; break;
    case "digitalocean": hosts = ["api.digitalocean.com"]; basePath = "/v2"; break;
  }
  if (!hosts.includes(url.hostname) || url.pathname.replace(/\/$/, "") !== basePath.replace(/\/$/, "")) {
    throw invalid("Use this provider's compute API endpoint for the selected region or account.");
  }
}

function checkCredentials(connection: ConnectionRecord, credentials: ConnectionCredentials): void {
  const definition = COMPUTE_PROTOCOLS.find((item) => item.protocol === connection.protocol)!;
  const required = connection.protocol === "compute-http" && connection.auth_type === "api_key" ? ["api_key"] : definition.credential_fields;
  for (const key of required) if (!credentials[key]?.trim()) throw new ConnectionError(400, "compute_credentials_missing", "Add the credentials required by this compute connection.");
  const accepted = [...definition.credential_fields, ...(definition.optional_credential_fields ?? [])];
  for (const [key, value] of Object.entries(credentials)) {
    if (!accepted.includes(key) || typeof value !== "string" || value.length > 8192 || /[\x00-\x20\x7f]/.test(value)) {
      throw invalid("The compute credentials contain an unsupported field or invalid characters.");
    }
  }
}

function clean(value: unknown, credentials: ConnectionCredentials, maximum = 512): string | number | boolean | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  let text = value;
  for (const secret of Object.values(credentials)) if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, maximum);
}

function item(id: unknown, label: unknown, metadata: Record<string, unknown>, credentials: ConnectionCredentials): ConnectionItem {
  if ((typeof id !== "string" && typeof id !== "number") || String(id).length === 0 || String(id).length > 2048) throw malformed();
  const safeId = String(clean(String(id), credentials, 2048));
  const safeMetadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    const safe = clean(value, credentials);
    if (safe !== undefined) safeMetadata[key] = safe;
  }
  return { id: safeId, label: String(clean(label, credentials, 256) || safeId), metadata: safeMetadata };
}

async function readBody(response: Response, signal: AbortSignal): Promise<string> {
  const length = response.headers.get("content-length");
  if (length && Number(length) > MAX_BYTES) { void response.body?.cancel().catch(() => {}); throw new ConnectionError(502, "compute_response_too_large", "The compute inventory exceeds the response size limit."); }
  if (!response.body) throw malformed();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_BYTES) { void reader.cancel().catch(() => {}); throw new ConnectionError(502, "compute_response_too_large", "The compute inventory exceeds the response size limit."); }
      chunks.push(next.value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } finally { signal.removeEventListener("abort", abort); reader.releaseLock(); }
}

async function request(fetcher: typeof fetch, url: URL, init: RequestInit, signal: AbortSignal): Promise<string> {
  const response = await fetcher(url, { ...init, redirect: "error", signal, credentials: "omit" });
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {});
    const status = response.status;
    if (status === 401 || status === 403) throw new ConnectionError(502, "compute_access_denied", "The compute service rejected the credentials or inventory permission.");
    if (status === 429) throw new ConnectionError(502, "compute_rate_limited", "The compute service is rate limiting requests. Try again later.");
    throw new ConnectionError(502, "compute_request_failed", "The compute inventory request failed.");
  }
  return readBody(response, signal);
}

const json = (text: string): Record<string, unknown> => { try { return record(JSON.parse(text)); } catch { throw malformed(); } };
const encode = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const query = (fields: Record<string, string>): string => Object.keys(fields).sort().map((key) => `${encode(key)}=${encode(fields[key]!)}`).join("&");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const hmac = (key: string | Buffer, text: string): Buffer => createHmac("sha256", key).update(text).digest();

function awsRequest(url: URL, region: string, credentials: ConnectionCredentials, limit: number): RequestInit {
  const body = query({ Action: "DescribeInstances", Version: "2016-11-15", MaxResults: String(Math.max(5, limit)) });
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded; charset=utf-8", host: url.host, "x-amz-date": date };
  if (credentials.session_token) headers["x-amz-security-token"] = credentials.session_token;
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonical = ["POST", "/", "", names.map((name) => `${name}:${headers[name]}\n`).join(""), signedHeaders, sha256(body)].join("\n");
  const scope = `${day}/${region}/ec2/aws4_request`;
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${credentials.secret_access_key}`, day), region), "ec2"), "aws4_request");
  const signature = hmac(signingKey, ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n")).toString("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.access_key_id}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { method: "POST", headers, body };
}

function aliyunRequest(region: string, credentials: ConnectionCredentials, limit: number): RequestInit {
  const fields: Record<string, string> = { Action: "DescribeInstances", Version: "2014-05-26", RegionId: region, PageNumber: "1", PageSize: String(limit), Format: "JSON", AccessKeyId: credentials.access_key_id!, SignatureMethod: "HMAC-SHA1", SignatureVersion: "1.0", SignatureNonce: randomUUID(), Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") };
  if (credentials.security_token) fields.SecurityToken = credentials.security_token;
  const signature = createHmac("sha1", `${credentials.access_key_secret}&`).update(`POST&%2F&${encode(query(fields))}`).digest("base64");
  return { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, body: query({ ...fields, Signature: signature }) };
}

interface XmlNode { name: string; text: string; children: XmlNode[] }

function parseXml(text: string): XmlNode {
  const root: XmlNode = { name: "", text: "", children: [] };
  const stack = [root];
  let nodes = 0;
  const source = text.replace(/^\s*<\?xml\s[^?]*\?>/, "");
  for (const token of source.matchAll(/<[^>]*>|[^<]+|</g)) {
    const part = token[0];
    const parent = stack.at(-1)!;
    if (part.startsWith("<")) {
      const close = /^<\/([A-Za-z_][\w:.-]*)\s*>$/.exec(part);
      if (close) {
        if (stack.length <= 1 || parent.name !== close[1]) throw malformed();
        stack.pop(); continue;
      }
      const open = /^<([A-Za-z_][\w:.-]*)(?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*\s*(\/?)>$/.exec(part);
      if (!open || stack.length > 40 || ++nodes > 30_000) throw malformed();
      const node = { name: open[1]!, text: "", children: [] };
      parent.children.push(node);
      if (!open[2]) stack.push(node);
    } else {
      if (/&(?!(?:#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);)/.test(part)) throw malformed();
      parent.text += part.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_all, entity: string) => {
        if (!entity.startsWith("#")) return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[entity]!;
        const point = parseInt(entity.slice(entity.startsWith("#x") ? 2 : 1), entity.startsWith("#x") ? 16 : 10);
        if (point > 0x10ffff || point === 0 || (point >= 0xd800 && point <= 0xdfff)) throw malformed();
        return String.fromCodePoint(point);
      });
    }
  }
  if (stack.length !== 1 || root.children.length !== 1 || root.text.trim()) throw malformed();
  return root.children[0]!;
}
const localName = (node: XmlNode): string => node.name.split(":").at(-1)!;
const children = (node: XmlNode, name: string): XmlNode[] => node.children.filter((child) => localName(child) === name);
const child = (node: XmlNode, name: string): XmlNode | undefined => children(node, name)[0];
const xmlText = (node: XmlNode | undefined, name: string): string | undefined => node && child(node, name)?.text.trim();

function awsInventory(text: string, credentials: ConnectionCredentials): { items: ConnectionItem[]; truncated: boolean } {
  const root = parseXml(text);
  if (localName(root) !== "DescribeInstancesResponse") throw malformed();
  const reservations = child(root, "reservationSet");
  if (!reservations) throw malformed();
  const items: ConnectionItem[] = [];
  for (const reservation of children(reservations, "item")) {
    const instances = child(reservation, "instancesSet");
    if (!instances) throw malformed();
    for (const instance of children(instances, "item")) {
      const tags = child(instance, "tagSet");
      const nameTag = tags && children(tags, "item").find((tag) => xmlText(tag, "key") === "Name");
      items.push(item(xmlText(instance, "instanceId"), nameTag && xmlText(nameTag, "value"), { status: xmlText(child(instance, "instanceState"), "name"), machine_type: xmlText(instance, "instanceType"), zone: xmlText(child(instance, "placement"), "availabilityZone") }, credentials));
    }
  }
  return { items, truncated: Boolean(xmlText(root, "nextToken")) };
}

export async function runComputeOperation(connection: ConnectionRecord, credentials: ConnectionCredentials, operation: "test" | "list", input: Record<string, unknown>, deps: { fetch?: typeof fetch } = {}): Promise<ConnectionOperationResult> {
  validateComputeConnection(connection);
  checkCredentials(connection, credentials);
  if (operation !== "test" && operation !== "list") throw new ConnectionError(400, "unsupported_compute_operation", "Compute connections support testing and listing existing resources.");
  if (Object.keys(input).some((key) => key !== "limit") || (input.limit !== undefined && (!Number.isInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > MAX_ITEMS))) throw invalid("Inventory limit must be an integer from 1 to 100.");
  const limit = Number(input.limit ?? MAX_ITEMS);
  const url = new URL(connection.endpoint);
  const fetcher = deps.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
  const signal = controller.signal;
  let items: ConnectionItem[] = [];
  let truncated = false;
  let partial = false;
  const getJson = async (target: URL): Promise<Record<string, unknown>> => {
    const token = credentials.access_token || credentials.api_key;
    const headers: Record<string, string> = { accept: "application/json" };
    if (token && connection.auth_type !== "none") headers.authorization = `Bearer ${token}`;
    const data = json(await request(fetcher, target, { method: "GET", headers }, signal));
    if (data.error || data.success === false) throw new ConnectionError(502, "compute_request_failed", "The compute service could not return the requested inventory.");
    return data;
  };
  try {
    switch (connection.protocol) {
      case "aws-ec2": {
        const result = awsInventory(await request(fetcher, url, awsRequest(url, String(connection.options.region), credentials, limit), signal), credentials);
        items = result.items; truncated = result.truncated; break;
      }
      case "aliyun-ecs": {
        const data = json(await request(fetcher, url, aliyunRequest(String(connection.options.region), credentials, limit), signal));
        if (data.Code) throw new ConnectionError(502, "compute_request_failed", "The compute service rejected the inventory request. Check the credentials, region, and inventory permission.");
        items = array(record(data.Instances).Instance).map((value) => {
          const row = record(value);
          return item(row.InstanceId, row.InstanceName, { status: row.Status, machine_type: row.InstanceType, zone: row.ZoneId, region: row.RegionId, cpu_count: row.Cpu, memory_mib: row.Memory }, credentials);
        });
        truncated = typeof data.TotalCount === "number" && data.TotalCount > items.length; break;
      }
      case "vast": {
        url.pathname = "/api/v1/instances";
        url.searchParams.set("select_cols", JSON.stringify(["id", "label", "actual_status", "gpu_name", "num_gpus", "cpu_cores", "geolocation"]));
        const seen = new Set<string>();
        for (let page = 0; page < 4 && items.length < limit; page++) {
          url.searchParams.set("limit", String(Math.min(25, limit - items.length)));
          const data = await getJson(url);
          const rows = array(data.instances);
          items.push(...rows.map((value) => { const row = record(value); return item(row.id, row.label, { status: row.actual_status, gpu: row.gpu_name, gpu_count: row.num_gpus, cpu_count: row.cpu_cores, region: row.geolocation }, credentials); }));
          const cursor = data.next_token;
          if (cursor !== undefined && cursor !== null && typeof cursor !== "string") throw malformed();
          truncated = Boolean(cursor) || (typeof data.total_instances === "number" && data.total_instances > items.length);
          if (!cursor) break;
          if (String(cursor).length > 4096 || seen.has(String(cursor)) || rows.length === 0) throw malformed();
          seen.add(String(cursor)); url.searchParams.set("after_token", String(cursor));
        }
        break;
      }
      case "azure-compute": {
        url.pathname = `/subscriptions/${connection.options.subscription_id}/providers/Microsoft.Compute/virtualMachines`;
        url.searchParams.set("api-version", "2025-04-01");
        const data = await getJson(url);
        items = array(data.value).map((value) => { const row = record(value); const properties = optionalRecord(row.properties); return item(row.id, row.name, { region: row.location, machine_type: optionalRecord(properties.hardwareProfile).vmSize, status: properties.provisioningState }, credentials); });
        truncated = Boolean(data.nextLink); break;
      }
      case "gcp-compute": {
        url.pathname = `/compute/v1/projects/${connection.options.project_id}/aggregated/instances`;
        url.searchParams.set("maxResults", String(limit)); url.searchParams.set("returnPartialSuccess", "true");
        const data = await getJson(url);
        if (data.kind !== "compute#instanceAggregatedList") throw malformed();
        for (const [zone, value] of Object.entries(optionalRecord(data.items))) {
          const group = record(value);
          const warning = optionalRecord(group.warning);
          if (warning.code && warning.code !== "NO_RESULTS_ON_PAGE") partial = true;
          if (group.instances !== undefined) items.push(...array(group.instances).map((value) => { const row = record(value); return item(row.id ?? row.selfLink, row.name, { status: row.status, zone, machine_type: row.machineType }, credentials); }));
        }
        const warning = optionalRecord(data.warning);
        partial ||= Boolean(warning.code && warning.code !== "NO_RESULTS_ON_PAGE");
        truncated = Boolean(data.nextPageToken); break;
      }
      case "digitalocean": {
        url.pathname = "/v2/droplets"; url.searchParams.set("per_page", String(limit));
        const data = await getJson(url);
        items = array(data.droplets).map((value) => { const row = record(value); return item(row.id, row.name, { status: row.status, region: optionalRecord(row.region).slug, machine_type: row.size_slug, cpu_count: row.vcpus, memory_mib: row.memory }, credentials); });
        truncated = Boolean(optionalRecord(optionalRecord(data.links).pages).next); break;
      }
      case "compute-http": {
        const data = await getJson(url);
        items = array(data.items).map((value) => { const row = record(value); const meta = optionalRecord(row.metadata); return item(row.id, row.label, Object.fromEntries(["status", "region", "zone", "machine_type", "gpu", "gpu_count", "cpu_count", "memory_mib", "provider"].map((key) => [key, meta[key]])), credentials); });
        truncated = data.truncated === true; break;
      }
    }
    truncated ||= items.length > limit;
    items = items.slice(0, limit);
    const count = items.length;
    const scope = partial ? " Some locations could not be listed." : "";
    const pageNote = truncated ? " More resources are available beyond this bounded result." : "";
    return { summary: `${operation === "test" ? "Inventory access verified" : "Inventory retrieved"}: ${count} resource${count === 1 ? "" : "s"}.${scope}${pageNote}`, items, truncated: truncated || partial };
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    if (signal.aborted) throw new ConnectionError(504, "compute_request_timeout", "The compute inventory request timed out. Try again.");
    throw new ConnectionError(502, "compute_connection_failed", "Could not read the compute inventory. Check the endpoint, credentials, and network connection.");
  } finally { clearTimeout(timer); }
}
