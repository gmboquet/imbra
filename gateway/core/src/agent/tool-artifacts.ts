import { createHash } from "node:crypto";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Tool, ToolResult } from "../tools/types.js";

export interface ToolArtifact {

  id: string;

  tool: string;

  basis: "observed" | "claimed";
  bytes: number;

  callDigest: string;

  isError: boolean;
  createdAt: string;
}

export interface ToolArtifactSink {
  put(record: Omit<ToolArtifact, "id" | "bytes" | "createdAt">, content: string): Promise<ToolArtifact>;
  get(id: string): Promise<string | undefined>;
}

export const hashArtifact = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

export function basisOfTool(tool: Pick<Tool, "deterministic"> | undefined): ToolArtifact["basis"] {
  return tool?.deterministic === true ? "observed" : "claimed";
}

export function createFileArtifactSink(root: string): ToolArtifactSink {
  const pathFor = (id: string): string => join(root, id.slice(0, 2), id);
  return {
    async put(record, content): Promise<ToolArtifact> {
      const id = hashArtifact(content);
      const artifact: ToolArtifact = {
        ...record,
        id,
        bytes: Buffer.byteLength(content, "utf8"),
        createdAt: new Date().toISOString(),
      };
      const path = pathFor(id);
      await mkdir(dirname(path), { recursive: true });

      await writeFile(path, content, { encoding: "utf8", flag: "w" });
      return artifact;
    },
    async get(id): Promise<string | undefined> {
      try {
        return await readFile(pathFor(id), "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
  };
}

export interface BinaryArtifactSink {
  put(record: Omit<ToolArtifact, "id" | "bytes" | "createdAt">, content: Buffer): Promise<ToolArtifact>;
  get(id: string, maxBytes?: number): Promise<Buffer | undefined>;
}

export function createFileBinaryArtifactSink(root: string): BinaryArtifactSink {
  const pathFor = (id: string): string => join(root, id.slice(0, 2), id);
  return {
    async put(record, content): Promise<ToolArtifact> {
      const id = hashArtifact(content);
      const artifact: ToolArtifact = { ...record, id, bytes: content.byteLength, createdAt: new Date().toISOString() };
      const path = pathFor(id);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, { flag: "w" });
      return artifact;
    },
    async get(id, maxBytes): Promise<Buffer | undefined> {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid artifact digest");
      if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) throw new Error("Invalid artifact read limit");
      try {
        if (maxBytes !== undefined) {
          const file = await open(pathFor(id), "r");
          try {
            if ((await file.stat()).size > maxBytes) return undefined;
            const bytes = Buffer.alloc(maxBytes + 1);
            let length = 0;
            while (length < bytes.length) {
              const got = await file.read(bytes, length, bytes.length - length, length);
              if (got.bytesRead === 0) break;
              length += got.bytesRead;
            }
            return length > maxBytes ? undefined : bytes.subarray(0, length);
          } finally { await file.close(); }
        }
        return await readFile(pathFor(id));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
  };
}

export const ARTIFACT_MIN_BYTES = 512;

export function worthKeeping(content: string): boolean {
  return Buffer.byteLength(content, "utf8") >= ARTIFACT_MIN_BYTES;
}

export function createArtifactReadTool(sink: Pick<ToolArtifactSink, "get">): Tool {
  return {
    name: "read_artifact",
    deterministic: true,
    description:
      "Read tool output that was kept as an artifact, by the id given where it was withheld. Use this " +
      "when a result says output was truncated or removed and you need the part you did not get.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Artifact id (a 64-character hex content hash)." },
        offset: { type: "number", description: "Character offset to start from (default 0)." },
        limit: { type: "number", description: "How many characters to return (default 20000)." },
      },
      required: ["id"],
    },
    async run(input): Promise<ToolResult> {
      const id = String(input["id"] ?? "").trim();
      if (!/^[0-9a-f]{64}$/.test(id)) {
        return { output: `read_artifact: "${id}" is not an artifact id (64 hex characters).`, isError: true };
      }
      const content = await sink.get(id).catch(() => undefined);
      if (content === undefined) {

        return { output: `read_artifact: no artifact ${id}. It may have been removed.`, isError: true };
      }
      const offset = Math.max(0, Number(input["offset"] ?? 0) || 0);
      const limit = Math.max(1, Number(input["limit"] ?? 20_000) || 20_000);
      const slice = content.slice(offset, offset + limit);
      const more = content.length - (offset + slice.length);
      return {
        output:
          slice +
          (more > 0
            ? `\n\n[${more} more character(s); call again with offset ${offset + slice.length}]`
            : ""),
      };
    },
  };
}
