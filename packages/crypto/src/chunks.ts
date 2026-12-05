import { createHash } from "node:crypto"

export const DEFAULT_CHUNK_BYTES = 1024 * 1024

export interface DataChunk {
  index: number
  hash: string
  bytes: Uint8Array
}

/** Computes the lowercase hex SHA-256 digest of a byte slice. */
export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex")
}

/** Splits a buffer into fixed-size chunks with per-chunk SHA-256 hashes. */
export function chunkBuffer(
  data: Uint8Array,
  chunkSize: number = DEFAULT_CHUNK_BYTES
): DataChunk[] {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new RangeError("chunkSize must be a positive integer")
  }
  if (data.byteLength === 0) return []
  const chunks: DataChunk[] = []
  for (let offset = 0, index = 0; offset < data.byteLength; offset += chunkSize, index += 1) {
    const bytes = data.subarray(offset, Math.min(offset + chunkSize, data.byteLength))
    chunks.push({
      index,
      hash: sha256Hex(bytes),
      bytes,
    })
  }
  return chunks
}
