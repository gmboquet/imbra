import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { previewResource, type ResourcePreview } from "./resource-preview.js";
import type { FormatAdapter, RunOptions } from "./format-adapters.js";

const MAX_FILES = 32, MAX_FILE_BYTES = 64 * 1024 * 1024, MAX_GROUP_BYTES = 128 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const digest = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export class ArtifactGroupError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); this.name = "ArtifactGroupError"; }
}
const fail = (status: number, code: string, message: string): never => { throw new ArtifactGroupError(status, code, message); };
interface UploadFile { artifact_id: string; filename: string; content_sha256: string; size_bytes: number }
export interface GroupFile extends UploadFile { revision: number }
export interface ArtifactGroupReceipt {
  schema_version: "1.0.0"; group_id: string; path: string; status: "staged";
  files: Array<GroupFile & { path: string }>;
}
interface Manifest { version: 1; files: GroupFile[] }
interface ArtifactIdentity { artifact_id: string; content_sha256: string; size_bytes: number | null; revision: number }
interface Dependencies {
  directory: string;
  getRef(id: string): ArtifactIdentity;
  readContent(id: string): Promise<Uint8Array>;
}
function filename(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 512 || /[\\:\u0000-\u001f\u007f]/.test(value) || isAbsolute(value))
    return fail(422, "invalid_artifact_group", "Choose safe relative filenames for the uploaded group.");
  const name = value.normalize("NFC"), parts = name.split("/");
  if (parts.length > 8 || parts.some(part => !part || part.startsWith(".") || part !== part.trim() || /[. ]$/.test(part)))
    return fail(422, "invalid_artifact_group", "Uploaded filenames cannot contain hidden, empty, or traversal components.");
  return name;
}
function filesFrom(value: unknown, manifest = false): Array<UploadFile | GroupFile> {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_FILES)
    return fail(422, "invalid_artifact_group", "Choose between 1 and 32 completed uploads.");
  let total = 0;
  const names = new Set<string>();
  const files = value.map(item => {
    const fields = ["artifact_id", "filename", "content_sha256", "size_bytes", ...(manifest ? ["revision"] : [])];
    if (!object(item) || Object.keys(item).some(key => !fields.includes(key)) ||
      typeof item.artifact_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(item.artifact_id) ||
      typeof item.content_sha256 !== "string" || !HASH.test(item.content_sha256) ||
      typeof item.size_bytes !== "number" || !Number.isSafeInteger(item.size_bytes) || item.size_bytes < 1)
      return fail(422, "invalid_artifact_group", "Each file needs a completed artifact ID, filename, SHA-256 and positive byte count.");
    const name = filename(item.filename), folded = name.toLocaleLowerCase("en-US");
    if (names.has(folded)) return fail(422, "invalid_artifact_group", "Each uploaded filename must be unique within the group.");
    names.add(folded);
    total += item.size_bytes;
    if (item.size_bytes > MAX_FILE_BYTES || total > MAX_GROUP_BYTES) return fail(413, "artifact_group_too_large", "A group supports up to 64 MiB per file and 128 MiB in total.");
    const file: UploadFile = { artifact_id: item.artifact_id, filename: name, content_sha256: item.content_sha256, size_bytes: item.size_bytes };
    if (!manifest) return file;
    if (!Number.isSafeInteger(item.revision) || (item.revision as number) < 1) return fail(422, "invalid_artifact_group", "The group contains an invalid artifact revision.");
    return { ...file, revision: item.revision as number };
  });
  for (const name of names) for (const other of names) if (name !== other && other.startsWith(name + "/"))
    return fail(422, "invalid_artifact_group", "A filename cannot also be another file's directory.");
  return files.sort((a, b) => a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0);
}

async function directories(path: string, create: boolean): Promise<void> {
  const parents: string[] = [];
  for (let current = resolve(path); current !== dirname(current); current = dirname(current)) parents.unshift(current);
  for (const parent of parents) {
    let info = await lstat(parent).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (!info && create) { await mkdir(parent, { mode: 0o700 }); info = await lstat(parent); }
    if (!info?.isDirectory() || info.isSymbolicLink()) fail(403, "artifact_group_forbidden", "Uploaded group storage is unavailable or unsafe.");
  }
}
async function verifiedFile(path: string, expectedSize: number, expectedHash?: string): Promise<Buffer> {
  await directories(dirname(path), false);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => fail(404, "artifact_group_unavailable", "An uploaded group file is unavailable."));
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size !== expectedSize) return fail(422, "artifact_group_changed", "An uploaded group file no longer matches its recorded size or identity.");
    const bytes = Buffer.alloc(expectedSize);
    let offset = 0;
    while (offset < expectedSize) {
      const { bytesRead } = await handle.read(bytes, offset, expectedSize - offset, offset);
      if (!bytesRead) return fail(422, "artifact_group_changed", "An uploaded group file was truncated while reading.");
      offset += bytesRead;
    }
    const after = await handle.stat(), current = await lstat(path);
    if (bytes.length !== expectedSize || (expectedHash && digest(bytes) !== expectedHash) || current.isSymbolicLink() || current.ino !== before.ino || current.dev !== before.dev ||
      after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1 || await realpath(path) !== path)
      return fail(422, "artifact_group_changed", "An uploaded group file no longer matches its recorded content.");
    return bytes;
  } finally { await handle.close(); }
}

export class ArtifactGroups {
  readonly directory: string;
  constructor(private readonly deps: Dependencies) { this.directory = resolve(deps.directory); }
  private receipt(groupId: string, manifest: Manifest): ArtifactGroupReceipt {
    const path = join(this.directory, groupId);
    return { schema_version: "1.0.0", group_id: groupId, path, status: "staged", files: manifest.files.map(file => ({ ...file, path: join(path, file.filename) })) };
  }
  private current(file: UploadFile): GroupFile {
    const ref = this.deps.getRef(file.artifact_id);
    if (ref.artifact_id !== file.artifact_id || ref.content_sha256 !== file.content_sha256 || ref.size_bytes !== file.size_bytes || !Number.isSafeInteger(ref.revision) || ref.revision < 1)
      return fail(409, "artifact_group_stale", "An upload changed or is incomplete. Upload it again before grouping.");
    return { ...file, revision: ref.revision };
  }
  private assertCurrent(files: GroupFile[]): void {
    for (const file of files) if (this.current(file).revision !== file.revision)
      fail(409, "artifact_group_stale", "An upload changed while its group was being prepared. Try again.");
  }

  async locate(artifactId: string): Promise<{ path: string; filename: string } | undefined> {
    const held = this.located.get(artifactId);
    if (held) return held;
    let groups: string[] = [];
    try { groups = (await readdir(this.directory)).filter(name => !name.startsWith(".")); } catch { return undefined; }
    for (const groupId of groups) {
      let manifest: Manifest;
      try { manifest = JSON.parse(await readFile(join(this.directory, groupId, ".manifest.json"), "utf8")) as Manifest; } catch { continue; }
      for (const file of manifest.files ?? []) {
        this.located.set(file.artifact_id, { path: join(this.directory, groupId, file.filename), filename: file.filename });
      }
      const now = this.located.get(artifactId);
      if (now) return now;
    }
    return undefined;
  }
  private readonly located = new Map<string, { path: string; filename: string }>();

  async stage(input: unknown): Promise<ArtifactGroupReceipt> {
    if (!object(input) || Object.keys(input).some(key => key !== "files")) return fail(422, "invalid_artifact_group", "Send only the completed files to group.");
    const files = filesFrom(input.files).map(file => this.current(file));
    const manifest: Manifest = { version: 1, files }, serialized = JSON.stringify(manifest), groupId = digest(serialized);
    await directories(this.directory, true); await chmod(this.directory, 0o700);
    const target = join(this.directory, groupId), temporary = await mkdtemp(join(this.directory, ".staging-"));
    try {
      for (const file of files) {
        const bytes = await this.deps.readContent(file.artifact_id);
        if (bytes.byteLength !== file.size_bytes || digest(bytes) !== file.content_sha256) fail(422, "artifact_group_changed", "Uploaded bytes do not match their recorded content.");
        const path = join(temporary, file.filename); await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      }
      await writeFile(join(temporary, ".manifest.json"), serialized, { flag: "wx", mode: 0o600 });
      this.assertCurrent(files);
      try { await rename(temporary, target); }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await this.readGroup(groupId);
      }
      return this.receipt(groupId, manifest);
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  private async readGroup(groupId: string): Promise<{ manifest: Manifest; contents: Buffer[] }> {
    if (!HASH.test(groupId)) return fail(422, "invalid_artifact_group", "Choose a recorded upload group.");
    const root = join(this.directory, groupId), path = join(root, ".manifest.json");
    await directories(root, false);
    const info = await lstat(path).catch(() => fail(404, "artifact_group_unavailable", "The uploaded group is unavailable."));
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) return fail(422, "artifact_group_changed", "The uploaded group manifest is invalid.");
    const raw = await verifiedFile(path, info.size, groupId);
    let value: unknown; try { value = JSON.parse(raw.toString("utf8")); } catch { return fail(422, "artifact_group_changed", "The uploaded group manifest is invalid."); }
    if (!object(value) || value.version !== 1 || Object.keys(value).some(key => !["version", "files"].includes(key))) return fail(422, "artifact_group_changed", "The uploaded group manifest is invalid.");
    const files = filesFrom(value.files, true) as GroupFile[];
    const manifest: Manifest = { version: 1, files };
    if (digest(JSON.stringify(manifest)) !== groupId) return fail(422, "artifact_group_changed", "The uploaded group manifest no longer matches its recorded identity.");
    const contents: Buffer[] = [];
    for (const file of files) contents.push(await verifiedFile(join(root, file.filename), file.size_bytes, file.content_sha256));
    return { manifest, contents };
  }
  async preview(
    path: string,
    band?: number,

    adapters?: { list: readonly FormatAdapter[]; run: RunOptions },
  ): Promise<ResourcePreview | undefined> {
    const absolute = resolve(path), within = relative(this.directory, absolute);
    if (within === ".." || within.startsWith(".." + sep) || isAbsolute(within)) return undefined;
    const [groupId, ...parts] = within.split(sep), name = parts.join("/");
    if (!groupId || !name) return fail(422, "invalid_artifact_group", "Choose a file from the uploaded group.");
    const { manifest, contents } = await this.readGroup(groupId);
    if (!manifest.files.some(file => file.filename === name)) return fail(403, "artifact_group_forbidden", "The file is not a member of this uploaded group.");

    const temporary = await realpath(await mkdtemp(join(tmpdir(), "imbra-group-preview-")));
    try {
      for (const [index, file] of manifest.files.entries()) {
        const destination = join(temporary, file.filename); await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
        await writeFile(destination, contents[index]!, { flag: "wx", mode: 0o600 });
      }

      const member = contents[manifest.files.findIndex(file => file.filename === name)]!;
      const identity = createHash("sha256").update(member).digest("hex");
      const result = await previewResource({ cwd: temporary, path: join(temporary, name), ...(band === undefined ? {} : { band }),
        ...(adapters ? { adapters: { list: adapters.list, run: { ...adapters.run, identity } } } : {}) });
      return { ...result, source: { ...result.source, path: absolute } };
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
}
