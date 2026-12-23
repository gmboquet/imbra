import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const DEFAULT_BASE_URL = "https://zero2xlab.zero2x.org.cn/be-api/smart-gis/v1";
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export interface SmartGisEnvironment {
  SMARTGIS_BASE_URL?: string;
  SMARTGIS_TOKEN?: string;
  SMARTGIS_USER_ID?: string;
  SMARTGIS_TIMEOUT_MS?: string;
  SMARTGIS_TOKEN_FILE?: string;
  SMARTGIS_LOGIN_URL?: string;
  SMARTGIS_PORTAL_URL?: string;
}

export interface SmartGisConfig {
  baseURL: string;
  token: string;
  userId?: string;
  timeoutMs: number;
}

export interface SmartGisAuthStatus {
  credential_present: boolean;
  identity_present: boolean;
  identity_source: "environment" | "jwt_sub" | "missing";

  authenticated: null;
  authentication_state: "missing_credential" | "missing_identity" | "untested";
  credential_contract: "zero2x_login_session_bearer";
}

export interface SmartGisStoredCredential {
  token: string;
  user_id: string;
}

export interface SmartGisSearchInput {
  catalog?: "public" | "mine" | "team";
  keyword?: string;
  bbox?: string;
  data_type?: "all" | "vector" | "raster" | "text" | "geological_map";
  limit?: number;
  offset?: number;
}

export interface SmartGisAnalysisInput {
  instruction: string;
  tool?: string;
  session_id?: string;
  project_id?: string;
}

export interface SmartGisAnalysisResult {
  session_id: string;
  answer: string;
  status: "success" | "error";
  message_id?: string;
  progress: Array<{ tool?: string; text: string }>;

  visualizations?: unknown[];

  artifacts?: unknown[];

  mcp_context?: Record<string, unknown>;

  map_layers?: SmartGisMapLayer[];
  error?: string;
}

export interface SmartGisMapLayer {
  layerID: string;
  label: string;
  kind: "points" | "polyline" | "vector";
  callID: null;
  derivationID: string;
  crs: "EPSG:4326";
  bounds: [number, number, number, number];
  opacity: number;
  visible: true;
  validation: null;
  extent: string;
  geometry: Array<[number, number]> | null;
  rings: Array<Array<[number, number]>> | null;
}

type Fetcher = typeof fetch;

function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 10 * 60_000) {
    throw new Error("SMARTGIS_TIMEOUT_MS must be a positive integer no greater than 600000");
  }
  return parsed;
}

function normalizeBaseURL(value: string): string {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("SMARTGIS_BASE_URL must use HTTPS or a literal loopback HTTP address");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("SMARTGIS_BASE_URL cannot contain credentials, a query, or a fragment");
  }
  return url.toString().replace(/\/$/, "");
}

export function smartGisCredentialPath(env: SmartGisEnvironment): string {
  const configured = env.SMARTGIS_TOKEN_FILE?.trim();
  if (!configured) return join(homedir(), ".config", "imbra-gateway", "smartgis-session.json");
  if (!isAbsolute(configured)) throw new Error("SMARTGIS_TOKEN_FILE must be an absolute path");
  return configured;
}

export function readSmartGisStoredCredential(env: SmartGisEnvironment): SmartGisStoredCredential | undefined {
  try {
    const raw = JSON.parse(readFileSync(smartGisCredentialPath(env), "utf8")) as unknown;
    const record = object(raw);
    const token = text(record?.["token"]);
    const userId = text(record?.["user_id"]);
    if (!token || token.length > 32_768 || !userId || userId.length > 512) return undefined;
    return { token, user_id: userId };
  } catch {
    return undefined;
  }
}

export function smartGisEnvironmentWithStoredCredential(env: SmartGisEnvironment): SmartGisEnvironment {
  if (env.SMARTGIS_TOKEN?.trim()) return env;
  const stored = readSmartGisStoredCredential(env);
  return stored ? { ...env, SMARTGIS_TOKEN: stored.token, SMARTGIS_USER_ID: stored.user_id } : env;
}

export function storeSmartGisCredential(tokenValue: string, env: SmartGisEnvironment): SmartGisStoredCredential {
  const token = tokenValue.trim().replace(/^Bearer\s+/i, "").trim();
  const userId = jwtSubject(token);
  if (!token || token.length > 32_768 || !userId) throw new Error("Zero2x returned an invalid login session");
  const path = smartGisCredentialPath(env);
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ token, user_id: userId })}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
  return { token, user_id: userId };
}

export function removeSmartGisStoredCredential(env: SmartGisEnvironment): void {
  try { unlinkSync(smartGisCredentialPath(env)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function smartGisLoginURLs(env: SmartGisEnvironment): { loginURL: string; portalURL: string } {
  return {
    loginURL: normalizeBaseURL(env.SMARTGIS_LOGIN_URL?.trim() || "https://zero2xlab.zero2x.org.cn"),
    portalURL: normalizeBaseURL(env.SMARTGIS_PORTAL_URL?.trim() || "https://geogpt.zero2x.org.cn/be-api/portal-api"),
  };
}

function jwtSubject(token: string): string | undefined {
  const payload = token.split(".")[1];
  if (!payload || payload.length > 16_384) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) return undefined;
    const subject = (decoded as Record<string, unknown>)["sub"];
    return typeof subject === "string" && subject.trim() ? subject.trim().slice(0, 512) : undefined;
  } catch {
    return undefined;
  }
}

export function smartGisAuthStatusFromEnvironment(env: SmartGisEnvironment): SmartGisAuthStatus {
  const token = env.SMARTGIS_TOKEN?.trim().replace(/^Bearer\s+/i, "").trim() ?? "";
  const explicitIdentity = env.SMARTGIS_USER_ID?.trim();
  const inferredIdentity = token ? jwtSubject(token) : undefined;
  const identitySource = explicitIdentity ? "environment" : inferredIdentity ? "jwt_sub" : "missing";
  const credentialPresent = Boolean(token);
  const identityPresent = identitySource !== "missing";
  return {
    credential_present: credentialPresent,
    identity_present: identityPresent,
    identity_source: identitySource,
    authenticated: null,
    authentication_state: !credentialPresent ? "missing_credential" : !identityPresent ? "missing_identity" : "untested",
    credential_contract: "zero2x_login_session_bearer",
  };
}

export function smartGisConfigFromEnvironment(env: SmartGisEnvironment): SmartGisConfig {
  const token = env.SMARTGIS_TOKEN?.trim();
  if (!token) throw new Error("SMARTGIS_TOKEN is required in the MCP server environment");
  const normalizedToken = token.replace(/^Bearer\s+/i, "").trim();
  const userId = env.SMARTGIS_USER_ID?.trim() || jwtSubject(normalizedToken);
  return {
    baseURL: normalizeBaseURL(env.SMARTGIS_BASE_URL?.trim() || DEFAULT_BASE_URL),
    token: normalizedToken,
    ...(userId ? { userId } : {}),
    timeoutMs: positiveInteger(env.SMARTGIS_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  };
}

function boundedInt(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Expected an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function readBounded(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new Error("SmartGIS response exceeds the configured size bound");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    total += item.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("SmartGIS response exceeds the configured size bound");
    }
    chunks.push(item.value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function responseError(status: number, body: string): Error {
  let detail = "";
  try {
    const parsed = object(JSON.parse(body));
    detail = text(parsed?.["error"] ?? parsed?.["message"] ?? parsed?.["detail"]) ?? "";
  } catch {
    detail = body.trim().slice(0, 300);
  }
  return new Error(`SmartGIS request failed with HTTP ${status}${detail ? `: ${detail}` : ""}`);
}

function sseEvents(body: string): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  for (const block of body.replace(/\r\n/g, "\n").split("\n\n")) {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      const parsed = object(JSON.parse(data));
      if (parsed) events.push(parsed);
    } catch {

    }
  }
  if (events.length === 0) {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (Array.isArray(parsed)) {
        const records: Record<string, unknown>[] = [];
        for (const item of parsed) {
          const record = object(item);
          if (record) records.push(record);
        }
        return records;
      }
      const one = object(parsed);
      if (one) return [one];
    } catch {

    }
  }
  return events;
}

function eventText(event: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = text(event[key]);
    if (value) return value;
  }
  return undefined;
}

function eventDelta(event: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = event[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

function candidatesIn(event: Record<string, unknown>): Record<string, unknown>[] {
  const candidates = [event];
  for (const key of ["response", "data", "result", "payload", "message", "answer", "content"]) {
    const value = event[key];
    const parsed = typeof value === "string" ? (() => {
      try { return JSON.parse(value) as unknown; } catch { return value; }
    })() : value;
    const record = object(parsed);
    if (record && !candidates.includes(record)) candidates.push(record);
  }
  return candidates;
}

function collected(candidates: readonly Record<string, unknown>[], keys: readonly string[]): unknown[] {
  return candidates.flatMap((candidate) => keys.flatMap((key) => {
    const value = candidate[key];
    if (value === undefined || value === null) return [];
    return Array.isArray(value) ? value : [value];
  }));
}

function mergeRecords(left: Record<string, unknown> | undefined, right: Record<string, unknown>): Record<string, unknown> {
  if (!left) return { ...right };
  const merged = { ...left };
  for (const [key, value] of Object.entries(right)) {
    const existing = object(merged[key]);
    const nested = object(value);
    merged[key] = existing && nested ? mergeRecords(existing, nested) : value;
  }
  return merged;
}

type Point = [number, number];

function point(value: unknown): Point | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined;
  const lon = Number(value[0]);
  const lat = Number(value[1]);
  return Number.isFinite(lon) && Number.isFinite(lat) && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90
    ? [lon, lat]
    : undefined;
}

interface GeoParts {
  points: Point[];
  lines: Point[][];
  rings: Point[][];
  count: number;
}

function geometryParts(raw: unknown, out: GeoParts): void {
  const geometry = object(raw);
  if (!geometry) return;
  const type = text(geometry["type"]);
  const coordinates = geometry["coordinates"];
  if (type === "Point") {
    const value = point(coordinates);
    if (value) out.points.push(value);
  } else if (type === "MultiPoint" && Array.isArray(coordinates)) {
    for (const item of coordinates) {
      const value = point(item);
      if (value) out.points.push(value);
    }
  } else if (type === "LineString" && Array.isArray(coordinates)) {
    const line = coordinates.map(point);
    if (line.length > 1 && line.every((item): item is Point => item !== undefined)) out.lines.push(line);
  } else if (type === "MultiLineString" && Array.isArray(coordinates)) {
    for (const item of coordinates) geometryParts({ type: "LineString", coordinates: item }, out);
  } else if (type === "Polygon" && Array.isArray(coordinates)) {
    for (const item of coordinates) {
      if (!Array.isArray(item)) continue;
      const ring = item.map(point);
      if (ring.length > 2 && ring.every((entry): entry is Point => entry !== undefined)) out.rings.push(ring);
    }
  } else if (type === "MultiPolygon" && Array.isArray(coordinates)) {
    for (const item of coordinates) geometryParts({ type: "Polygon", coordinates: item }, out);
  } else if (type === "GeometryCollection" && Array.isArray(geometry["geometries"])) {
    for (const item of geometry["geometries"]) geometryParts(item, out);
  }
}

function geoParts(raw: unknown): GeoParts | undefined {
  let source = raw;
  if (typeof source === "string" && /^[{[]/.test(source.trim())) {
    try { source = JSON.parse(source) as unknown; } catch { return undefined; }
  }
  const record = object(source);
  if (!record) return undefined;

  if (record["crs"] !== undefined) return undefined;
  const out: GeoParts = { points: [], lines: [], rings: [], count: 0 };
  if (record["type"] === "FeatureCollection" && Array.isArray(record["features"])) {
    for (const feature of record["features"]) {
      const item = object(feature);
      if (!item) continue;
      geometryParts(item["geometry"], out);
      out.count += 1;
    }
  } else if (record["type"] === "Feature") {
    geometryParts(record["geometry"], out);
    out.count = 1;
  } else {
    geometryParts(record, out);
    out.count = 1;
  }
  const coordinateCount = out.points.length + out.lines.reduce((n, line) => n + line.length, 0) +
    out.rings.reduce((n, ring) => n + ring.length, 0);
  return coordinateCount > 0 && coordinateCount <= 200_000 ? out : undefined;
}

function boundsOf(points: readonly Point[]): [number, number, number, number] | undefined {
  if (points.length === 0) return undefined;
  let west = points[0]![0];
  let east = west;
  let south = points[0]![1];
  let north = south;
  for (const [longitude, latitude] of points.slice(1)) {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  return [south, west, north, east];
}

function safeID(value: string): string {
  return value.replace(/[^A-Za-z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "") || "result";
}

export function mapLayersFromVisualizations(visualizations: readonly unknown[]): SmartGisMapLayer[] {
  const result: SmartGisMapLayer[] = [];
  for (const [visualIndex, rawVisualization] of visualizations.entries()) {
    const visualization = object(rawVisualization);
    if (!visualization || text(visualization["kind"]) !== "map") continue;
    const payload = object(visualization["payload"] ?? visualization);
    const layers = Array.isArray(payload?.["layers"]) ? payload["layers"] : [];
    for (const [layerIndex, rawLayer] of layers.entries()) {
      const layer = object(rawLayer);
      if (!layer) continue;
      if (text(layer["kind"])?.toLowerCase() !== "geojson") continue;
      const parts = geoParts(layer["source"] ?? layer["geojson"] ?? layer["data"]);
      if (!parts) continue;
      const visualizationID = text(visualization["id"]) ?? `visualization-${visualIndex + 1}`;
      const baseID = safeID(text(layer["id"]) ?? `${visualizationID}-layer-${layerIndex + 1}`);
      const title = text(layer["title"] ?? layer["name"]) ?? `SmartGIS layer ${layerIndex + 1}`;
      const common = {
        callID: null,
        derivationID: `smartgis:${safeID(visualizationID)}`,
        crs: "EPSG:4326" as const,
        opacity: 0.85,
        visible: true as const,
        validation: null,
        extent: `${parts.count} feature${parts.count === 1 ? "" : "s"}`,
      };
      if (parts.points.length > 0) {
        const bounds = boundsOf(parts.points);
        if (bounds) result.push({ ...common, layerID: `${baseID}:points`, label: title, kind: "points", bounds, geometry: parts.points, rings: null });
      }
      for (const [lineIndex, line] of parts.lines.entries()) {
        const bounds = boundsOf(line);
        if (bounds) result.push({ ...common, layerID: `${baseID}:line-${lineIndex + 1}`, label: parts.lines.length > 1 ? `${title} · ${lineIndex + 1}` : title, kind: "polyline", bounds, geometry: line, rings: null });
      }
      if (parts.rings.length > 0) {
        const bounds = boundsOf(parts.rings.flat());
        if (bounds) result.push({ ...common, layerID: `${baseID}:polygons`, label: title, kind: "vector", bounds, geometry: null, rings: parts.rings });
      }
      if (result.length >= 200) return result.slice(0, 200);
    }
  }
  return result;
}

export function parseAnalysisStream(body: string, sessionId: string): SmartGisAnalysisResult {
  const events = sseEvents(body);
  const candidates = events.flatMap(candidatesIn);
  const answer: string[] = [];
  const progress: Array<{ tool?: string; text: string }> = [];
  let status: "success" | "error" = "success";
  let messageId: string | undefined;
  let error: string | undefined;
  let mcpContext: Record<string, unknown> | undefined;

  for (const event of events) {
    const kind = text(event["event"] ?? event["type"])?.toLowerCase();
    if (kind === "message" || kind === "message_delta") {
      const value = eventDelta(event, ["content", "delta", "message", "answer"]);
      if (value) answer.push(value);
    }
    if (kind === "progress") {
      const value = eventText(event, ["text", "message", "content"]);
      if (value && progress.length < 100) {
        const tool = text(event["tool"]);
        progress.push({ ...(tool ? { tool } : {}), text: value });
      }
    }
    if (kind === "done") {
      status = text(event["status"])?.toLowerCase() === "error" ? "error" : status;
      messageId = text(event["messageId"] ?? event["message_id"] ?? event["id"]) ?? messageId;
      const value = eventText(event, ["answer", "content", "message"]);
      if (value && answer.length === 0) answer.push(value);
    }
    if (kind === "error") {
      status = "error";
      error = eventText(event, ["error", "message", "content", "answer"]) ?? "SmartGIS analysis failed";
    }
    const context = object(event["mcp_context"] ?? event["mcpContext"]);
    if (context) mcpContext = mergeRecords(mcpContext, context);
  }
  if (events.length === 0) {
    return { session_id: sessionId, answer: "", status: "error", progress, error: "SmartGIS returned no readable events" };
  }
  const visualizations = collected(candidates, ["visualizations", "visualization_results", "visualization"]);
  const artifacts = collected(candidates, ["artifacts"]);
  const mapLayers = mapLayersFromVisualizations(visualizations);
  return {
    session_id: sessionId,
    answer: answer.join(""),
    status,
    ...(messageId ? { message_id: messageId } : {}),
    progress,
    ...(visualizations.length > 0 ? { visualizations } : {}),
    ...(artifacts.length > 0 ? { artifacts } : {}),
    ...(mcpContext ? { mcp_context: mcpContext } : {}),
    ...(mapLayers.length > 0 ? { map_layers: mapLayers } : {}),
    ...(error ? { error } : {}),
  };
}

export class SmartGisClient {
  constructor(
    readonly config: SmartGisConfig,
    private readonly fetcher: Fetcher = fetch,
  ) {}

  private url(path: string): string {
    return `${this.config.baseURL}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private headers(extra: ConstructorParameters<typeof Headers>[0] = {}): Headers {
    const headers = new Headers(extra);
    headers.set("Authorization", `Bearer ${this.config.token}`);
    if (this.config.userId) headers.set("X-SmartGIS-User-Id", this.config.userId);
    return headers;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetcher(this.url(path), {
      ...init,
      headers: this.headers(init.headers),
      redirect: "error",
      signal: init.signal ?? AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw responseError(response.status, await readBounded(response));
    return response;
  }

  private async json(path: string, init: RequestInit = {}): Promise<unknown> {
    const body = await readBounded(await this.request(path, init));
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw new Error("SmartGIS returned invalid JSON");
    }
  }

  listServices(): Promise<unknown> {
    return this.json("/api/v1/mcp_services/");
  }

  listModels(): Promise<unknown> {
    return this.json("/api/v1/chat/models/");
  }

  searchDatasets(input: SmartGisSearchInput): Promise<unknown> {
    if (input.catalog !== undefined && !["public", "mine", "team"].includes(input.catalog)) {
      throw new Error("catalog must be public, mine, or team");
    }
    if (input.data_type !== undefined && !["all", "vector", "raster", "text", "geological_map"].includes(input.data_type)) {
      throw new Error("data_type is not supported");
    }
    const params = new URLSearchParams({
      catalog: input.catalog ?? "public",
      limit: String(boundedInt(input.limit, 50, 1, 200)),
      offset: String(boundedInt(input.offset, 0, 0, 100_000)),
    });
    if (input.keyword?.trim()) params.set("keyword", input.keyword.trim());
    if (input.bbox?.trim()) params.set("bbox", input.bbox.trim());
    if (input.data_type && input.data_type !== "all") params.set("data_type", input.data_type);
    return this.json(`/api/v1/data_management/datasets/postgis_search?${params}`);
  }

  async runAnalysis(input: SmartGisAnalysisInput): Promise<SmartGisAnalysisResult> {
    const instruction = input.instruction?.trim();
    if (!instruction || instruction.length > 32_000) {
      throw new Error("instruction must contain 1 to 32000 characters");
    }
    const tool = input.tool?.trim();
    if (tool && !TOOL_NAME.test(tool)) throw new Error("tool must be a portable SmartGIS tool name");
    const sessionId = input.session_id?.trim() || randomUUID();
    if (sessionId.length > 256) throw new Error("session_id is too long");

    if (!input.session_id?.trim()) {
      await this.json("/api/v1/chat/create_chat/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, ...(input.project_id?.trim() ? { project_id: input.project_id.trim() } : {}) }),
      });
    }

    const form = new FormData();
    form.set("session_id", sessionId);
    form.set("input", tool ? `@${tool} ${instruction}` : instruction);
    const body = await readBounded(await this.request("/api/v1/chat/unified_chat_stream/", { method: "POST", body: form }));
    return parseAnalysisStream(body, sessionId);
  }
}
