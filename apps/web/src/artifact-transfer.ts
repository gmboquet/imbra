import type { ArtifactRef, ArtifactUpload } from "@imbra/client-contracts";
import type { ClientGateway } from "./gateway.js";
import type { ArtifactChunkReceipt } from "./workbench-models.js";

export interface TransferPolicy {
  chunkBytes: number;
  maxBytes: number;
}

const DEFAULT_POLICY: TransferPolicy = {
  chunkBytes: 256 * 1024,
  maxBytes: 64 * 1024 * 1024,
};

export class ArtifactTransferError extends Error {}

/**
 * The digest an artifact is addressed by.
 *
 * Exported because the drop path needs the very same number for a different purpose — naming an
 * uploaded file after its own contents, so dropping it twice is one artifact rather than two — and a
 * second implementation of "the sha256 of these bytes" is a second thing to keep in step.
 */
export const sha256 = async (content: Uint8Array): Promise<string> => {
  const input = content.buffer.slice(
    content.byteOffset,
    content.byteOffset + content.byteLength,
  ) as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
};

/** Chunked, resumable transfer of bytes as an artifact—not prompt text. */
export async function uploadArtifact(
  gateway: ClientGateway,
  artifact: ArtifactRef,
  content: Uint8Array,
  {
    uploadID = `upload-${crypto.randomUUID()}`,
    startOffset = 0,
    expiresAt = new Date(Date.now() + 15 * 60_000).toISOString(),
    policy = DEFAULT_POLICY,
  }: {
    uploadID?: string;
    startOffset?: number;
    expiresAt?: string;
    policy?: TransferPolicy;
  } = {},
): Promise<ArtifactChunkReceipt> {
  if (content.byteLength > policy.maxBytes) {
    throw new ArtifactTransferError(`artifact exceeds ${policy.maxBytes} byte client policy`);
  }
  if (artifact.size_bytes !== null && artifact.size_bytes !== content.byteLength) {
    throw new ArtifactTransferError("artifact size does not match supplied content");
  }
  if (
    !Number.isSafeInteger(startOffset) ||
    startOffset < 0 ||
    startOffset > content.byteLength ||
    !Number.isSafeInteger(policy.chunkBytes) ||
    policy.chunkBytes <= 0
  ) {
    throw new ArtifactTransferError("invalid artifact transfer offset or chunk size");
  }
  let offset = startOffset;
  let receipt: ArtifactChunkReceipt = {
    upload_id: uploadID,
    artifact_id: artifact.artifact_id,
    accepted_offset: offset,
    next_offset: offset,
    complete: offset === content.byteLength,
  };
  while (offset < content.byteLength) {
    const chunk = content.slice(offset, Math.min(content.byteLength, offset + policy.chunkBytes));
    const upload: ArtifactUpload = {
      schema_version: "1.0.0",
      upload_id: uploadID,
      artifact,
      offset,
      length: chunk.byteLength,
      total_length: content.byteLength,
      chunk_sha256: await sha256(chunk),
      idempotency_key: `${uploadID}:${offset}:${chunk.byteLength}`,
      expires_at: expiresAt,
    };
    receipt = await gateway.uploadArtifactChunk(upload, chunk);
    if (
      receipt.upload_id !== uploadID ||
      receipt.artifact_id !== artifact.artifact_id ||
      receipt.accepted_offset !== offset ||
      receipt.next_offset !== offset + chunk.byteLength
    ) {
      throw new ArtifactTransferError("gateway returned a non-contiguous upload receipt");
    }
    offset = receipt.next_offset;
  }
  if (offset === content.byteLength && !receipt.complete) {
    throw new ArtifactTransferError("gateway did not confirm the completed artifact");
  }
  return receipt;
}
