/** Completed upload identities and the revision-bound staging receipt. */
export interface GroupUpload { artifact_id: string; filename: string; content_sha256: string; size_bytes: number; }
export interface StagedGroupFile extends GroupUpload { revision: number; path: string; }
export interface ArtifactGroup { schema_version: "1.0.0"; group_id: string; path: string; status: "staged"; files: StagedGroupFile[]; }
const hash = /^[a-f0-9]{64}$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export function groupFilename(value: string): string {
  const name = value.normalize("NFC"), parts = name.split("/");
  if (!name || name.length > 512 || /[\\:\u0000-\u001f\u007f]/.test(name) || parts.length > 8 || parts.some(part => !part || part.startsWith(".") || part !== part.trim() || /[. ]$/.test(part)))
    throw new Error("These files need safe relative names without hidden or traversal folders. Add their local folder through the desktop app.");
  return name;
}
export function validateGroupFiles(files: readonly GroupUpload[]): GroupUpload[] {
  if (!files.length || files.length > 32) throw new Error("A companion-file upload supports up to 32 files. Add the local folder through the desktop app for larger groups.");
  let total = 0; const names = new Set<string>();
  return files.map(file => {
    const filename = groupFilename(file.filename), folded = filename.toLocaleLowerCase("en-US");
    if ([...names].some(name => name === folded || name.startsWith(folded + "/") || folded.startsWith(name + "/")))
      throw new Error("Two files have conflicting names. Keep distinct relative folder names or add their local folder through the desktop app.");
    names.add(folded);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(file.artifact_id) || !hash.test(file.content_sha256) || !Number.isSafeInteger(file.size_bytes) || file.size_bytes < 1)
      throw new Error("Every grouped file needs a completed upload with its byte count and SHA-256.");
    total += file.size_bytes;
    if (file.size_bytes > 64 * 1024 * 1024 || total > 128 * 1024 * 1024)
      throw new Error("Companion uploads support 64 MB per file and 128 MB together. Add the local folder through the desktop app for larger data.");
    return { artifact_id: file.artifact_id, filename, content_sha256: file.content_sha256, size_bytes: file.size_bytes };
  });
}
export function readArtifactGroup(value: unknown, requested: readonly GroupUpload[]): ArtifactGroup {
  const fail = (): never => { throw new Error("The service did not confirm the uploaded group and its exact file identities."); };
  const expected = validateGroupFiles(requested);
  if (!record(value) || value.schema_version !== "1.0.0" || value.status !== "staged" || typeof value.group_id !== "string" || !hash.test(value.group_id) ||
      typeof value.path !== "string" || !value.path.startsWith("/") || !value.path.endsWith("/" + value.group_id) ||
      value.path.slice(1).split("/").some(part => !part || part === "." || part === "..") || /[\\\u0000-\u001f\u007f]/.test(value.path) ||
      !Array.isArray(value.files) || value.files.length !== expected.length) return fail();
  const path = value.path, names = new Set<string>();
  const files = value.files.map(file => {
    if (!record(file)) return fail();
    const source = expected.find(item => item.filename === file.filename);
    if (!source || names.has(source.filename) || file.artifact_id !== source.artifact_id || file.content_sha256 !== source.content_sha256 || file.size_bytes !== source.size_bytes ||
        !Number.isSafeInteger(file.revision) || (file.revision as number) < 1 || file.path !== path + "/" + source.filename) return fail();
    names.add(source.filename);
    return { ...source, revision: file.revision as number, path: file.path as string };
  });
  return { schema_version: "1.0.0", group_id: value.group_id, path, status: "staged", files };
}
