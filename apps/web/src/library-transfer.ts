import type { LibraryItem, LibraryJob, LibraryUpload } from "@imbra/client-contracts";
import { sha256 } from "./artifact-transfer.js";
import type { CarriedFile } from "./dropped-files.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";

const CHUNK = 1024 * 1024;
const check = (signal?: AbortSignal): void => { if (signal?.aborted) throw new DOMException("Transfer paused.", "AbortError"); };
const envelope = <T extends object>(value: T) => ({ schema_version: "1.0.0" as const, ...value, extensions: {} });
function encode(bytes: Uint8Array): string {
  let raw = "";
  for (let start = 0; start < bytes.length; start += 8192) raw += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(raw);
}

export interface LibraryTransferProgress { phase: "checking" | "uploading" | "queued"; bytes: number; total: number; upload: LibraryUpload; }

/** A reselected source must match every acknowledged chunk before its remaining bytes are sent. */
export async function uploadLibraryFile(gateway: WorkspaceGateway, batch: string, request: string, file: CarriedFile,
  { signal, progress }: { signal?: AbortSignal; progress?: (value: LibraryTransferProgress) => void } = {}): Promise<LibraryJob> {
  check(signal);
  if (!Number.isSafeInteger(file.size) || file.size! < 0 || file.size! > 2 ** 40) throw new Error("This file has no supported native byte count.");
  if (!file.slice && file.size! > CHUNK) throw new Error("This host cannot read this file in bounded chunks. Use the folder or file chooser.");
  const size = file.size!, path = (file.relativePath || file.name).normalize("NFC");
  let upload = (await gateway.libraryBeginFile(batch, envelope({ request, path, size_bytes: size,
    media_type: file.type || "application/octet-stream", expected_sha256: null }), signal)).upload;
  const bound = (value: LibraryUpload): void => {
    if (value.id !== upload.id || value.batch !== batch || value.path !== path || value.size_bytes !== size
      || value.chunk_bytes !== CHUNK || value.received_bytes > size || value.received_bytes < 0
      || (value.received_bytes !== size && value.received_bytes % CHUNK !== 0)) throw new Error("The upload receipt changed its source or byte range.");
    if (["cancelled", "cancelling"].includes(value.state)) throw new Error("This import was cancelled. Add it as a new import.");
  };
  bound(upload);
  async function read(offset: number): Promise<Uint8Array> {
    check(signal);
    const bytes = new Uint8Array(await (file.slice ? file.slice(offset, Math.min(size, offset + CHUNK)).arrayBuffer() : file.arrayBuffer()));
    check(signal);
    if (bytes.length !== Math.min(CHUNK, size - offset)) throw new Error("The selected file changed while it was being read.");
    return bytes;
  }
  let checked = 0, after = 0;
  // Even a sealed/stored retry verifies the reselected source before reusing its job.
  while (checked < upload.received_bytes) {
    const page = await gateway.libraryUploadChunks(upload.id, after, signal);
    bound(page.upload);
    if (page.upload.received_bytes !== upload.received_bytes) throw new Error("Another window changed this upload. Retry to read its saved progress.");
    for (const chunk of page.chunks) {
      if (chunk.number !== after || chunk.size !== Math.min(CHUNK, size - checked)) throw new Error("The saved upload has an invalid chunk range.");
      const bytes = await read(checked);
      if (await sha256(bytes) !== chunk.sha256) throw new Error("This file differs from the saved import. Add it as a new import to keep both versions.");
      checked += bytes.length; after++;
      progress?.({ phase: "checking", bytes: checked, total: size, upload });
    }
    if (!page.chunks.length || checked > upload.received_bytes || (page.next !== null && page.next !== after)
      || (page.next === null && checked !== upload.received_bytes)
      || (checked === upload.received_bytes && page.next !== null)) throw new Error("The saved upload is missing acknowledged chunks.");
  }
  while (upload.received_bytes < size) {
    const offset = upload.received_bytes, bytes = await read(offset), digest = await sha256(bytes);
    check(signal);
    const next = (await gateway.libraryAppend(upload.id, offset, digest, encode(bytes), signal)).upload;
    bound(next);
    if (next.received_bytes !== offset + bytes.length) throw new Error("The workspace did not acknowledge this exact upload chunk.");
    upload = next;
    progress?.({ phase: "uploading", bytes: upload.received_bytes, total: size, upload });
  }
  check(signal);
  const job = (await gateway.librarySeal(upload.id, "initial", signal)).job;
  if (job.upload !== upload.id || job.path !== path) throw new Error("The indexing job does not match this imported file.");
  progress?.({ phase: "queued", bytes: size, total: size, upload });
  return job;
}

export interface LibraryDownloadSink {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

/** Stream independently checked chunks from the server's admitted native index into a private file sink. */
export async function downloadLibraryFile(gateway: WorkspaceGateway, item: LibraryItem, sink: LibraryDownloadSink,
  { signal, progress }: { signal?: AbortSignal; progress?: (bytes: number) => void } = {}): Promise<void> {
  let total = 0;
  try {
    check(signal);
    if (item.transfer.chunk_bytes !== CHUNK || item.transfer.size_bytes !== item.source.size_bytes
      || item.transfer.chunks !== Math.ceil(item.transfer.size_bytes / CHUNK)) throw new Error("The native transfer manifest has inconsistent ranges.");
    if (item.transfer.size_bytes === 0 && await sha256(new Uint8Array()) !== item.source.content_sha256) throw new Error("The empty native file has an invalid digest.");
    for (let number = 0; number < item.transfer.chunks; number++) {
      check(signal);
      const chunk = await gateway.libraryNative(item.work, number, signal);
      check(signal);
      if (chunk.work !== item.work || chunk.number !== number || chunk.offset !== total
        || chunk.source.content_sha256 !== item.source.content_sha256 || chunk.source.size_bytes !== item.source.size_bytes
        || chunk.size_bytes !== Math.min(CHUNK, item.transfer.size_bytes - total) || chunk.content.length > 1398104) {
        throw new Error("The downloaded chunk does not belong to this native file.");
      }
      const bytes = Uint8Array.from(atob(chunk.content), char => char.charCodeAt(0));
      if (bytes.length !== chunk.size_bytes || await sha256(bytes) !== chunk.sha256) throw new Error("The downloaded chunk failed its integrity check.");
      check(signal);
      await sink.write(bytes);
      total += bytes.length;
      progress?.(total);
    }
    check(signal);
    if (total !== item.transfer.size_bytes) throw new Error("The native download is incomplete.");
    await sink.close();
  } catch (error) {
    await sink.abort(error).catch(() => undefined);
    throw error;
  }
}
