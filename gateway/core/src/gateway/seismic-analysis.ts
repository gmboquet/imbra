import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const MAX_SEISMIC_BYTES = 64 * 1024 * 1024;
export type SeismicKind = "fault" | "stratum";
export interface SeismicInput {
  path: string; name: string; sha256: string; bytes: number; format: string;
  shape?: number[]; dtype?: string; minimum?: number; maximum?: number; nonzero?: number;
}
interface Task {
  id?: string; status: "submitting" | "queued" | "running" | "done" | "error" | "uncertain";
  progress?: number; error?: string; files?: Record<string, string>; shape?: number[];
  classShares?: Record<string, number>;
  arrayStats?: Record<string, unknown>;
  downloads?: Array<{ name: string; file: string; sha256: string; mediaType: string; bytes: number }>;
}
export interface SeismicRecord {
  version: 1; key: string; endpoint: string; input: SeismicInput; uploadId: string;
  createdAt: string; tasks: Partial<Record<SeismicKind, Task>>;
  parameters?: typeof params;
}
export interface SeismicHost {
  root: string; endpoint?: string; fetcher?: typeof fetch; pollMs?: number;
  approve: (summary: string, detail: string) => Promise<boolean>;
  progress: (summary: string) => Promise<void>;
  artifact: (name: string, mediaType: string, bytes: Buffer) => Promise<void>;
  signal: AbortSignal; allowRemote: boolean;
  observe?: (record: SeismicRecord) => Promise<string>;
}
const digest = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
const taskId = (id: unknown): id is string => typeof id === "string" && /^(?:st-)?[A-Za-z0-9-]{1,100}$/.test(id);
const params = { stride: 64, batch_size: 4, threshold: 0.5, min_cc_voxels: 200,
  smooth: "bilateral", smooth_sigma: 1.5, no_3d: true, use_tta: false, sample_rate_ms: 4.0 };
const artifactNames: Record<string, string> = { prob_npy: "Fault scores.npy", pred_npy: "Fault mask.npy",
  comparison_png: "Fault interpretation", stratum_pred_npy: "Stratigraphic classes.npy",
  stratum_conf_npy: "Class confidence.npy", stratum_png: "Stratigraphic interpretation" };

export function seismicFile(name: string): boolean { return /\.(npy|npz|sgy|segy|dat)$/i.test(name); }

export function seismicKinds(question: string, name: string): SeismicKind[] {
  if (/\b(?:do not|don't|without|never)\s+(?:upload|send|run|analy[sz]e)|不要(?:上传|运行|分析)/i.test(question)) return [];
  const fault = /\bfaults?\b|断层/i.test(question);
  const stratum = /stratigrap|\bstrat[au]\b|\bfacies\b|\blayers?\b|地层|相分析/i.test(question);
  if (fault || stratum) return [...(fault ? ["fault" as const] : []), ...(stratum ? ["stratum" as const] : [])];
  const seismic = /seismic|seiscode|sesicode|地震/i.test(question + " " + name) || /\.s(?:e)?gy$/i.test(name);
  return seismic && /analy[sz]|interpret|assess|what.*(?:show|see|find)|分析|解释|解译|看看/i.test(question)
    ? ["fault", "stratum"] : [];
}

export function numpyInfo(bytes: Buffer): Omit<SeismicInput, "path" | "name" | "sha256" | "bytes"> {
  if (bytes.length < 12 || !bytes.subarray(0, 6).equals(Buffer.from([147, 78, 85, 77, 80, 89]))) throw new Error("Not a NumPy NPY file.");
  const major = bytes[6];
  if (major !== 1 && major !== 2 && major !== 3) throw new Error("Unsupported NPY version.");
  const offset = major === 1 ? 10 : 12;
  const length = major === 1 ? bytes.readUInt16LE(8) : bytes.readUInt32LE(8);
  if (length > 64 * 1024 || offset + length > bytes.length) throw new Error("Invalid NPY header length.");
  const header = bytes.subarray(offset, offset + length).toString("utf8");
  const dtype = /['"]descr['"]\s*:\s*['"]([^'"]+)['"]/.exec(header)?.[1];
  const dims = /['"]shape['"]\s*:\s*\(([^)]*)\)/.exec(header)?.[1];
  const fortran = /['"]fortran_order['"]\s*:\s*(True|False)/.exec(header)?.[1];
  if (!dtype || !/^[<>=|][fiu][1248]$/.test(dtype) || !dims || !fortran) throw new Error("Use a plain numeric NPY array; object and structured arrays are unsupported.");
  if (fortran !== "False") throw new Error("Use a C-contiguous NPY volume; no axes were transposed.");
  const shape = dims.split(",").map(s => s.trim()).filter(Boolean).map(s => /^\d+$/.test(s) ? Number(s) : NaN);
  if (!shape.length || shape.length > 4 || shape.some(n => !Number.isSafeInteger(n) || n < 1)) throw new Error("Invalid NPY dimensions.");
  const size = Number(dtype.slice(2)), count = shape.reduce((a, b) => a * b, 1);
  if (!Number.isSafeInteger(count) || offset + length + count * size !== bytes.length) throw new Error("NPY dimensions do not match the file bytes.");
  const type = dtype[1], little = dtype[0] !== ">";
  if (type === "f" && ![2, 4, 8].includes(size)) throw new Error("Use float16, float32 or float64 NPY amplitudes.");
  if (type !== "f" && size === 8) throw new Error("Convert 64-bit integer amplitudes to float32 explicitly before analysis.");
  let minimum = Infinity, maximum = -Infinity, nonzero = 0;
  const half = (n: number): number => { const exponent = (n >>> 10) & 31, fraction = n & 1023;
    return (n & 32768 ? -1 : 1) * (exponent === 31 ? (fraction ? NaN : Infinity) : exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / 1024) * 2 ** (exponent - 15)); };
  const data = new DataView(bytes.buffer, bytes.byteOffset + offset + length, count * size);
  for (let i = 0; i < count; i++) {
    const at = i * size;
    const value = type === "f" ? (size === 2 ? half(data.getUint16(at, little)) : size === 4 ? data.getFloat32(at, little) : data.getFloat64(at, little))
      : type === "i" ? (size === 1 ? data.getInt8(at) : size === 2 ? data.getInt16(at, little) : data.getInt32(at, little))
      : (size === 1 ? data.getUint8(at) : size === 2 ? data.getUint16(at, little) : data.getUint32(at, little));
    if (!Number.isFinite(value)) throw new Error("The array contains NaN or infinite values. Repair them explicitly before analysis.");
    minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
    if (value !== 0) nonzero++;
  }
  return { format: "NPY", shape, dtype, minimum, maximum, nonzero };
}

export async function inspectSeismic(path: string): Promise<SeismicInput> {
  const info = await stat(path);
  if (!info.isFile()) throw new Error("Choose one seismic volume from the folder before interpretation.");
  if (info.size > MAX_SEISMIC_BYTES) throw new Error("Seismic interpretation currently accepts files up to 64 MiB. Select a smaller survey crop; the original file has not been truncated or uploaded.");
  const bytes = await readFile(path), extension = extname(path).toLowerCase();
  const base = { path, name: basename(path), bytes: bytes.length, sha256: digest(bytes) };
  if (extension === ".npy") {
    const details = numpyInfo(bytes);
    if (details.shape?.length !== 3) throw new Error("SeisCoDE needs a 3D reflection-seismic volume. This NPY array is not three-dimensional.");
    return { ...base, ...details };
  }
  if (extension === ".sgy" || extension === ".segy") {
    if (bytes.length < 3840 || !bytes.readUInt16BE(3216) || !bytes.readUInt16BE(3220)
      || ![1, 2, 3, 5, 6, 8].includes(bytes.readUInt16BE(3224))) throw new Error("The file does not have a supported SEG-Y binary header. Export a 3D float32 NPY crop with its axis metadata.");
    return { ...base, format: "SEG-Y" };
  }
  throw new Error(extension === ".npz" ? "Choose the seismic array from the NPZ archive and export it as a 3D NPY file. Multiple arrays are not selected automatically."
    : "Raw DAT needs its shape, byte order and amplitude type. Export a 3D NPY volume so these are explicit.");
}

export async function allowedSeismicPath(path: string, roots: readonly string[]): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  const target = await realpath(path).catch(() => "");
  if (!target) return false;
  for (const root of roots) {
    const resolved = await realpath(root).catch(() => "");
    if (!resolved) continue;
    const rel = relative(resolved, target);
    if (rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel) && (await stat(resolved)).isDirectory())) return true;
  }
  return false;
}

export async function seismicAttachments(attached: readonly string[], roots: readonly string[], question: string): Promise<string[]> {
  const found: string[] = []; let entries = 0;
  const visit = async (path: string, depth: number): Promise<void> => {
    if (!await allowedSeismicPath(path, roots)) throw new Error("This seismic file or folder has not been added to the workspace. Attach it first.");
    const info = await stat(path);
    if (info.isFile()) { if (seismicFile(path)) found.push(path); }
    else if (info.isDirectory()) {
      if (depth > 4) throw new Error("Choose a specific seismic subfolder or volume; this folder is too deeply nested for a chat request.");
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (++entries > 512) throw new Error("Choose a specific seismic subfolder or volume; this folder has more than 512 entries.");
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        if (entry.isDirectory() || seismicFile(entry.name)) await visit(join(path,entry.name),depth+1);
      }
    }
    if (found.length > 4) throw new Error("Choose up to four seismic volumes for one question. The remaining files are still stored.");
  };
  for (const path of [...new Set(attached)]) {
    if (seismicFile(path)) await visit(path,0);
    else if (/seismic|seiscode|sesicode|fault|stratigrap|地震|断层|地层/i.test(question + " " + basename(path)) && (await stat(path).catch(()=>null))?.isDirectory()) await visit(path,0);
  }
  return [...new Set(found)];
}

async function boundedBytes(response: Response, max: number): Promise<Buffer> {
  if (!response.ok) throw new Error(`SeisCoDE HTTP ${response.status}; no successful prediction was returned.`);
  if (Number(response.headers.get("content-length")) > max) throw new Error("SeisCoDE response exceeds the size limit.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("SeisCoDE returned no response body.");
  const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const next = await reader.read(); if (next.done) break;
    size += next.value.length; if (size > max) throw new Error("SeisCoDE response exceeds the size limit."); chunks.push(next.value);
  } } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}

export async function analyzeSeismic(input: SeismicInput, kinds: SeismicKind[], host: SeismicHost): Promise<string> {
  host = { ...host, signal: AbortSignal.any([host.signal, AbortSignal.timeout(600_000)]) };
  const endpoint = (host.endpoint ?? process.env["SEISCODE_BASE_URL"] ?? "").trim().replace(/\/$/, "");
  if (!endpoint) {
    if (kinds.length) throw Error("Set SEISCODE_BASE_URL to an approved inference service before requesting seismic interpretation.");
    return "Attached seismic volume: " + JSON.stringify(input) + ". Metadata only. No interpretation service is configured.";
  }
  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw Error("A remote SeisCoDE endpoint must use HTTPS.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Invalid configured SeisCoDE endpoint.");
  const key = digest(JSON.stringify({ input: input.sha256, endpoint, params, version: 1 }));
  const folder = join(host.root, key), recordPath = join(folder, "record.json");
  await mkdir(folder, { recursive: true });
  let record: SeismicRecord;
  try { record = JSON.parse(await readFile(recordPath, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    record = { version: 1, key, endpoint, input, uploadId: `up-${randomUUID()}`, createdAt: new Date().toISOString(), tasks: {} };
  }
  if (record.key !== key || record.input.sha256 !== input.sha256) throw new Error("Seismic cache identity mismatch.");
  const save = async () => { const temporary = recordPath + ".tmp"; await writeFile(temporary, JSON.stringify(record, null, 2)); await rename(temporary, recordPath); };
  if (!record.parameters) { record.parameters = params; await save(); }
  const requested = kinds.length ? kinds : Object.keys(record.tasks) as SeismicKind[];
  const missing = requested.filter(kind => !record.tasks[kind]);
  if (!requested.length) return `Attached seismic volume: ${JSON.stringify(input)}. No SeisCoDE interpretation has been requested. Answer metadata questions from these checked values; do not invent geological findings.`;
  if (missing.length) {
    if (!host.allowRemote) throw new Error("This request does not allow external model execution. SeisCoDE runs on the configured server; no volume was uploaded.");
    const approved = await host.approve(`Analyze ${input.name} with SeisCoDE`,
      `Send this ${Math.round(input.bytes / 1024 / 1024 * 10) / 10} MiB volume to ${url.host} for ${missing.join(" and ")} interpretation. Save the predictions and previews with this chat. Follow-up questions reuse saved results. Stopping local updates cannot cancel an already submitted server job.`);
    host.signal.throwIfAborted();
    if (!approved) throw new Error("SeisCoDE analysis was not approved. No new volume was uploaded.");
  }
  const request = async (route: string, init?: RequestInit, max = 2 * 1024 * 1024): Promise<Buffer> => {
    if (!host.allowRemote) throw new Error("This request cannot contact SeisCoDE. Only fully saved results can be used locally.");
    return boundedBytes(await (host.fetcher ?? fetch)(endpoint + "/api/" + route, {
    ...init, redirect: "error", signal: AbortSignal.any([host.signal, AbortSignal.timeout(28000)]),
  }), max); };
  const json = async (route: string, init?: RequestInit): Promise<Record<string, any>> => {
    const value = JSON.parse((await request(route, init)).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value) || value.error) throw new Error(String(value?.error ?? "Invalid SeisCoDE response."));
    return value;
  };
  if (missing.length) {
    const health = await json("health");
    if (health.status !== "ok" || !health.ckpt_exists || (missing.includes("stratum") && !health.stratum_ckpt_exists)) throw new Error("SeisCoDE is unavailable or the requested checkpoint is not ready.");
  }
  for (const kind of requested) {
    host.signal.throwIfAborted();
    let task = record.tasks[kind];
    if (!task) {
      const bytes = await readFile(input.path);
      if (digest(bytes) !== input.sha256) throw new Error("The seismic file changed after it was checked. Attach it again before running.");
      task = record.tasks[kind] = { status: "submitting" }; await save();
      await host.progress(`SeisCoDE · submitting ${kind} analysis for ${input.name}…`);
      const form = new FormData(); form.append("seismic", new Blob([new Uint8Array(bytes)]), input.name);
      form.append("params", JSON.stringify({ ...params, upload_id: record.uploadId }));
      try {
        const submitted = await json(kind === "fault" ? "upload" : "stratum/upload", { method: "POST", body: form });
        if (!taskId(submitted.task_id)) throw new Error("SeisCoDE did not return a valid task ID.");
        task.id = submitted.task_id; task.status = "queued"; await save();
      } catch (error) {
        task.status = "uncertain"; task.error = "Submission was interrupted or rejected. It is not safe to upload it again automatically; check the server with upload ID " + record.uploadId;
        await save(); throw new Error(task.error, { cause: error });
      }
    }
    if (!task.id || task.status === "uncertain" || task.status === "submitting") throw new Error(task.error ?? `Submission state is uncertain (upload ${record.uploadId}); no duplicate job was submitted.`);
    while (task.status === "queued" || task.status === "running") {
      const before = `${task.status}:${Math.floor((task.progress ?? 0) / 10)}`;
      const status = await json(`${kind === "fault" ? "task/" : "stratum/task/"}${encodeURIComponent(task.id)}`);
      if ((status.task_id && status.task_id !== task.id) || (status.upload_id && status.upload_id !== record.uploadId) || !["queued", "running", "done", "error"].includes(status.status)) throw new Error("SeisCoDE returned a conflicting task ID or invalid status.");
      task.status = status.status; task.progress = Math.max(0, Math.min(100, Number(status.progress) || 0));
      task.error = status.error_detail ?? (task.status === "error" ? status.message : undefined);
      if (task.status === "done") {
        const result = status.results;
        if (!result || !Array.isArray(result.volume_shape) || result.volume_shape.length !== 3
          || result.volume_shape.some((n: unknown) => !Number.isSafeInteger(n) || Number(n) < 1)
          || !result.files || typeof result.files !== "object") throw new Error("SeisCoDE completed without valid result arrays.");
        task.shape = result.volume_shape;
        if (input.shape && JSON.stringify(input.shape) !== JSON.stringify(task.shape)) throw new Error("Returned volume dimensions differ from the uploaded volume.");
        task.files = result.files; task.classShares = result.class_stats;
      }
      await save();
      if (before !== `${task.status}:${Math.floor((task.progress ?? 0) / 10)}`) await host.progress(`SeisCoDE · ${kind} ${task.status}${task.status === "running" ? ` · ${task.progress}%` : ""}`);
      if (task.status === "queued" || task.status === "running") await delay(host.pollMs ?? 1500, undefined, { signal: host.signal });
    }
    if (task.status === "error") throw new Error(`SeisCoDE ${kind} failed: ${task.error ?? "no details returned"}`);
    if (!task.downloads) {
      const expected = kind === "fault" ? ["prob_npy", "pred_npy", "comparison_png"] : ["stratum_pred_npy", "stratum_conf_npy", "stratum_png"];
      const downloads: NonNullable<Task["downloads"]> = [];
      for (const name of expected) {
        const path = task.files?.[name];
        const parts = typeof path === "string" ? path.split("/") : [];
        if (parts.length !== 3 || parts[0] !== task.id || !["predictions", "visualizations"].includes(parts[1]!) || !/^[A-Za-z0-9_.-]+\.(npy|png)$/.test(parts[2]!)) throw new Error("SeisCoDE result path is missing or belongs to a different task.");
        const bytes = await request("file/" + parts.map(encodeURIComponent).join("/"), undefined, MAX_SEISMIC_BYTES);
        const png = path!.endsWith(".png");
        if (png) {
          if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes.toString("ascii",12,16) !== "IHDR"
            || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20) || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 32_000_000) throw new Error("SeisCoDE preview is not a supported PNG.");
        } else {
          const array = numpyInfo(bytes);
          if (JSON.stringify(array.shape) !== JSON.stringify(task.shape)) throw new Error("Downloaded array dimensions do not match the task.");
          if (["prob_npy", "stratum_conf_npy"].includes(name) && (array.minimum! < 0 || array.maximum! > 1)) throw new Error("Model scores are outside the expected 0–1 range.");
          task.arrayStats = { ...task.arrayStats, [name]: array };
        }
        const sha256 = digest(bytes), file = sha256 + (png ? ".png" : ".npy");
        await writeFile(join(folder, file), bytes);
        downloads.push({ name: `${input.name} · ${artifactNames[name] ?? name}`, file, sha256, bytes: bytes.length, mediaType: png ? "image/png" : "application/x-npy" });
      }
      task.downloads = downloads; await save();
    }
    for (const artifact of task.downloads) {
      if (!/^[a-f0-9]{64}\.(npy|png)$/.test(artifact.file)) throw new Error("Invalid cached seismic artifact path.");
      const bytes = await readFile(join(folder, artifact.file));
      if (digest(bytes) !== artifact.sha256) throw new Error("A cached seismic artifact failed its checksum check.");
      const legacyKey = Object.keys(artifactNames).find(name => artifact.name.endsWith(" · " + name));
      await host.artifact(legacyKey ? `${input.name} · ${artifactNames[legacyKey]}` : artifact.name, artifact.mediaType, bytes);
    }
  }
  await host.artifact(`${input.name} · SeisCoDE run record`, "application/json", Buffer.from(JSON.stringify(record, null, 2)));
  const observed = await host.observe?.(record);
  return "SeisCoDE completed real inference. Saved results are attached to this message.\n" + JSON.stringify({
    input, reused: missing.length === 0, createdAt: record.createdAt, uploadId: record.uploadId, model: "SeisCoDE",
    tasks: Object.fromEntries(requested.map(kind => [kind, { taskId: record.tasks[kind]!.id, shape: record.tasks[kind]!.shape, classShares: record.tasks[kind]!.classShares, arrayStats: record.tasks[kind]!.arrayStats }])),
    limitations: ["No reference fault labels supplied for these task IDs: accuracy, Dice, precision and recall are unknown. Never borrow validation metrics from another run, even for the same input filename.", "Scores are not calibrated probabilities; class labels are unvalidated geological predictions.", "NPY axis order is preserved; physical coordinates and time/depth conversion are not inferred.", "The service does not expose checkpoint versions. Do not claim measured fault displacement, oil presence, or field validation."],
  }) + (observed ? "\n\n" + observed : "");
}
