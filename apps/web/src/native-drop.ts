import type { CarriedFile, FolderDrop } from "./dropped-files.js";

export type NativeInvoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;
const CHUNK_BYTES = 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Adapt OS-granted handles into the same byte upload used by browser File objects. */
export function nativeDrop(payload: unknown, invoke: NativeInvoke): { dropped: FolderDrop; release(): Promise<void> } {
  const batch = record(payload);
  if (!batch || !Array.isArray(batch.artifacts) || !Array.isArray(batch.directories) || !Array.isArray(batch.issues)) {
    throw new Error("The desktop could not deliver this drop. Select the file again.");
  }
  const handles: string[] = [];
  const files: CarriedFile[] = batch.artifacts.map((value: unknown) => {
    const artifact = record(value);
    if (!artifact || typeof artifact.handle !== "string" || !artifact.handle.startsWith("h-") ||
        typeof artifact.display_name !== "string" || !artifact.display_name || /[\\/\0]/.test(artifact.display_name) ||
        typeof artifact.size_bytes !== "number" || !Number.isSafeInteger(artifact.size_bytes) || artifact.size_bytes < 0 ||
        typeof artifact.media_type !== "string") throw new Error("The desktop returned an invalid file grant. Select the file again.");
    const handle = artifact.handle, size = artifact.size_bytes;
    handles.push(handle);
    return {
      name: artifact.display_name, type: artifact.media_type, size,
      async arrayBuffer(): Promise<ArrayBuffer> {
        if (size > MAX_UPLOAD_BYTES) throw new Error("This file exceeds the current 64 MB chat upload limit. Add its folder through Library.");
        const bytes = new Uint8Array(size);
        for (let offset = 0; offset < size;) {
          const length = Math.min(CHUNK_BYTES, size - offset);
          const part = await invoke("read_artifact_range", { options: { handle, offset, length } });
          if (!Array.isArray(part) || part.length === 0 || part.length > length ||
              !part.every((byte: unknown) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
            throw new Error("The selected file could not be read completely. Select it again.");
          }
          bytes.set(part, offset); offset += part.length;
        }
        return bytes.buffer;
      },
    };
  });
  for (const value of batch.issues) {
    const issue = record(value);
    const name = typeof issue?.name === "string" && issue.name ? issue.name : "Dropped file";
    const message = typeof issue?.message === "string" ? issue.message : "The desktop could not open this file.";
    // Go through the ordinary attachment failure state so the missing file remains visible in chat.
    files.push({ name, arrayBuffer: async () => { throw new Error(message); } });
  }
  return {
    dropped: {
      paths: batch.directories.filter((value: unknown): value is string => typeof value === "string" && value.length > 0),
      names: files.map((file) => file.name), carried: files, issues: [],
    },
    async release() {
      await Promise.allSettled(handles.map((handle) => invoke("release_artifact", { handle })));
    },
  };
}
