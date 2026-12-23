import { savedTokenMayGoTo } from "../connections/hub-token.js";

export interface HubModel {
  repo: string;
  downloads: number;
  likes: number;
  updated: string | null;

  gated: boolean;
}

export interface HubFile {
  path: string;
  size: number;

  sha256: string | null;
}

export interface HubQuant {

  quant: string;

  files: HubFile[];
  size: number;
}

export interface HubListing {
  repo: string;

  revision: string;
  gated: boolean;
  quants: HubQuant[];

  projector: HubFile | null;

  preferred: string | null;
}

export const GGUF_PUBLISHERS: ReadonlyArray<{ id: string; author: string }> = [
  { id: "unsloth", author: "unsloth" },
  { id: "bartowski", author: "bartowski" },
  { id: "lmstudio-community", author: "lmstudio-community" },
];

export class HubError extends Error {
  constructor(message: string, readonly status: number = 502) {
    super(message);
  }
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const AUTHOR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function validRepo(repo: string): boolean {
  return REPO.test(repo) && !repo.includes("..");
}

export function quantOf(path: string): string | null {
  const name = (path.split("/").pop() ?? path).replace(/\.gguf$/i, "").replace(/-\d{5}-of-\d{5}$/i, "");
  const pattern = /(?:^|[-_.])((?:UD-)?(?:IQ\d_(?:XXS|XS|S|M|NL)|Q\d_K(?:_(?:XXL|XL|L|M|S))?|Q\d_\d(?:_\d_\d)?|TQ\d_\d|MXFP4(?:_MOE)?|BF16|F16|F32|FP16))(?=$|[-_.])/gi;
  let found: string | null = null;
  for (const match of name.matchAll(pattern)) found = match[1]!;
  return found === null ? null : found.toUpperCase();
}

export function splitOf(path: string): { stem: string; index: number; count: number } | null {
  const match = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i.exec(path);
  if (!match) return null;
  return { stem: match[1]!, index: Number(match[2]), count: Number(match[3]) };
}

function notAModel(path: string): "projector" | "other" | null {
  const name = (path.split("/").pop() ?? path).toLowerCase();
  if (name.startsWith("mmproj")) return "projector";
  if (name.startsWith("imatrix") || name.startsWith("mtp-") || /(^|\/)mtp\//i.test(path)) return "other";
  return null;
}

const PREFERENCE = [
  "Q4_K_M", "UD-Q4_K_M", "UD-Q4_K_XL", "Q4_K_L", "Q4_K_S", "UD-Q4_K_S", "IQ4_XS", "UD-IQ4_XS", "IQ4_NL", "Q4_0", "Q4_1",
  "Q5_K_M", "UD-Q5_K_XL", "Q5_K_S", "Q6_K", "UD-Q6_K_XL", "Q8_0", "UD-Q8_K_XL",
];

export function preferredQuant(quants: readonly HubQuant[]): string | null {
  for (const wanted of PREFERENCE) if (quants.some((q) => q.quant === wanted)) return wanted;

  const sized = [...quants].sort((a, b) => a.size - b.size);
  return (sized.find((q) => /^(UD-)?(Q[4-8]|IQ4|F16|BF16|F32)/.test(q.quant)) ?? sized[0])?.quant ?? null;
}

export function listQuants(files: readonly HubFile[]): { quants: HubQuant[]; projector: HubFile | null } {
  const byQuant = new Map<string, HubFile[]>();
  const projectors: HubFile[] = [];
  for (const file of files) {
    if (!/\.gguf$/i.test(file.path)) continue;
    const kind = notAModel(file.path);
    if (kind === "projector") { projectors.push(file); continue; }
    if (kind === "other") continue;
    const split = splitOf(file.path);

    const quant = quantOf(file.path) ?? (split ? split.stem : file.path.replace(/\.gguf$/i, "")).split("/").pop()!;
    byQuant.set(quant, [...(byQuant.get(quant) ?? []), file]);
  }
  const quants: HubQuant[] = [];
  for (const [quant, group] of byQuant) {

    const whole = group.filter((file) => splitOf(file.path) === null);
    const chosen = whole.length ? [whole.sort((a, b) => a.path.length - b.path.length)[0]!] : completeSplit(group);
    if (chosen.length === 0) continue;
    quants.push({ quant, files: chosen, size: chosen.reduce((sum, file) => sum + file.size, 0) });
  }
  quants.sort((a, b) => a.size - b.size);

  const projector = ["mmproj-f16", "mmproj-model-f16", "mmproj-bf16"]
    .map((stem) => projectors.find((file) => (file.path.split("/").pop() ?? "").toLowerCase().startsWith(stem)))
    .find(Boolean) ?? projectors.sort((a, b) => a.size - b.size)[0] ?? null;
  return { quants, projector };
}

function completeSplit(group: readonly HubFile[]): HubFile[] {
  const parts = group.map((file) => ({ file, split: splitOf(file.path)! })).filter((part) => part.split !== null);
  const count = parts[0]?.split.count ?? 0;
  const stem = parts[0]?.split.stem;
  const same = parts.filter((part) => part.split.stem === stem && part.split.count === count).sort((a, b) => a.split.index - b.split.index);
  if (count === 0 || same.length !== count || same.some((part, i) => part.split.index !== i + 1)) return [];
  return same.map((part) => part.file);
}

export function runtimeNameFor(repo: string, quant: string): string {
  return `hf.co/${repo}:${quant}`;
}

export const GATED_WITHOUT_TOKEN = "This repository is gated: accept its terms on its Hugging Face page, then save a Hugging Face token in Settings › Credentials.";

export class HuggingFaceHub {
  readonly endpoint: string;
  private readonly envToken: string | null;
  private readonly saved: (() => Promise<string | null>) | null;
  private readonly fetch: typeof fetch;

  constructor(options: {
    endpoint?: string | undefined;

    token?: string | null | undefined;

    savedToken?: (() => Promise<string | null>) | undefined;
    fetch?: typeof fetch | undefined;
  } = {}) {
    this.endpoint = (options.endpoint ?? "https://huggingface.co").replace(/\/+$/, "");
    this.envToken = options.token?.trim() || null;
    this.saved = options.savedToken ?? null;
    this.fetch = options.fetch ?? fetch;
  }

  private async token(): Promise<string | null> {
    const saved = this.saved && savedTokenMayGoTo(this.endpoint) ? await this.saved().catch(() => null) : null;
    return saved || this.envToken;
  }

  async signedIn(): Promise<boolean> {
    return (await this.token()) !== null;
  }

  async headersFor(url: string): Promise<Record<string, string>> {
    try {
      if (new URL(url).host !== new URL(this.endpoint).host) return {};
    } catch {
      return {};
    }
    const token = await this.token();
    return token ? { authorization: `Bearer ${token}` } : {};
  }

  private async json(url: string, missing = "Hugging Face has no such repository."): Promise<unknown> {
    let response: Response;
    const headers = await this.headersFor(url);
    try {
      response = await this.fetch(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new HubError(`Hugging Face could not be reached at ${this.endpoint}.`, 503);
    }
    if (response.status === 401 || response.status === 403) {
      throw new HubError(headers["authorization"] ? "Hugging Face refused the token for this repository: accept its terms on its Hugging Face page, or replace the token in Settings › Credentials." : GATED_WITHOUT_TOKEN, 403);
    }
    if (response.status === 404) throw new HubError(missing, 404);
    if (!response.ok) throw new HubError(`Hugging Face answered ${response.status}.`, 502);
    return response.json();
  }

  async search(query: string, author: string | null = null, limit = 20): Promise<HubModel[]> {
    const params = new URLSearchParams({ filter: "gguf", sort: "downloads", direction: "-1", limit: String(Math.max(1, Math.min(50, limit))) });
    const q = query.trim().slice(0, 200);
    if (q) params.set("search", q);
    if (author !== null) {
      if (!AUTHOR.test(author)) throw new HubError("That is not a Hugging Face account name.", 422);
      params.set("author", author);
    }
    for (const field of ["downloads", "likes", "lastModified", "gated"]) params.append("expand[]", field);

    const body = await this.json(`${this.endpoint}/api/models?${params}`, `${this.endpoint} did not answer a model search; is HF_ENDPOINT right?`);
    if (!Array.isArray(body)) throw new HubError("Hugging Face sent a search result this app cannot read.");
    return body.flatMap((raw): HubModel[] => {
      const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const repo = typeof row["id"] === "string" ? row["id"] : "";
      if (!validRepo(repo)) return [];
      return [{
        repo,
        downloads: typeof row["downloads"] === "number" ? row["downloads"] : 0,
        likes: typeof row["likes"] === "number" ? row["likes"] : 0,
        updated: typeof row["lastModified"] === "string" ? row["lastModified"] : null,
        gated: row["gated"] !== undefined && row["gated"] !== false,
      }];
    });
  }

  async listing(repo: string): Promise<HubListing> {
    if (!validRepo(repo)) throw new HubError("That is not a Hugging Face repository name.", 422);
    const body = await this.json(`${this.endpoint}/api/models/${repo}?blobs=true`);
    const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const revision = typeof row["sha"] === "string" && /^[0-9a-f]{40}$/.test(row["sha"]) ? row["sha"] : null;
    if (revision === null) throw new HubError("Hugging Face did not say which version of this repository it listed.");
    const siblings = Array.isArray(row["siblings"]) ? row["siblings"] : [];
    const files = siblings.flatMap((raw): HubFile[] => {
      const file = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const path = typeof file["rfilename"] === "string" ? file["rfilename"] : "";
      const lfs = file["lfs"] && typeof file["lfs"] === "object" ? (file["lfs"] as Record<string, unknown>) : {};
      const size = typeof file["size"] === "number" ? file["size"] : typeof lfs["size"] === "number" ? lfs["size"] : null;
      if (!safeRelative(path) || size === null || !Number.isSafeInteger(size) || size < 0) return [];
      const sha256 = typeof lfs["sha256"] === "string" && SHA256.test(lfs["sha256"]) ? lfs["sha256"] : null;
      return [{ path, size, sha256 }];
    });
    const { quants, projector } = listQuants(files);
    return { repo, revision, gated: row["gated"] !== undefined && row["gated"] !== false, quants, projector, preferred: preferredQuant(quants) };
  }

  fileUrl(repo: string, revision: string, path: string): string {
    return `${this.endpoint}/${repo}/resolve/${revision}/${path.split("/").map(encodeURIComponent).join("/")}`;
  }
}

export function safeRelative(path: string): boolean {
  if (path === "" || path.length > 512 || path.startsWith("/") || path.includes("\\") || /[\x00-\x1f]/.test(path)) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}
