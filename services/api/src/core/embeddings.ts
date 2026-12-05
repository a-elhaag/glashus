import { createHash } from "node:crypto"
import { FieldValue, type Firestore } from "firebase-admin/firestore"
import { userCollection } from "./auth.js"
import {
  AiConsentChangedError,
  commitAiReadTelemetry,
  type AiReadScope,
} from "./ai-telemetry.js"
import { planAiRead, type PendingAiRead } from "./consent.js"
import { toFileRecord, toFolder } from "./serializers.js"
import {
  EMBEDDING_MODEL,
  MAX_CONTEXT_BYTES,
  embedMaskedText,
  truncateUtf8,
  isEmbeddingVector,
} from "./vertex.js"

const CHUNK_BYTES = 1600
const MAX_CHUNKS = 4
export type EmbeddingChunk = {
  index: number
  start: number
  end: number
  text: string
  hash: string
}
export function contentHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

/** Offsets are UTF-16 positions in the bounded, redacted source excerpt. */
export function splitEmbeddingChunks(input: string): EmbeddingChunk[] {
  const text = truncateUtf8(input, MAX_CONTEXT_BYTES)
  const chunks: EmbeddingChunk[] = []
  let start = 0
  while (start < text.length) {
    const part = truncateUtf8(text.slice(start), CHUNK_BYTES)
    const end = start + part.length
    if (part.trim())
      chunks.push({
        index: chunks.length,
        start,
        end,
        text: part,
        hash: contentHash(part),
      })
    start = end
  }
  return chunks
}

export function embeddingDocumentId(
  uid: string,
  fileId: string,
  index: number
): string {
  return contentHash(JSON.stringify([uid, fileId, index]))
}

/** Index only the same bounded redacted excerpt used in the current consented request.
 * Nothing is sent on cache hits; raw text is not stored in the vector collection. */
export async function indexMaskedExcerpt(
  db: Firestore,
  scope: AiReadScope,
  read: PendingAiRead,
  excerpt: string,
  redactionSpans: { start: number; end: number }[]
): Promise<{ chunk: EmbeddingChunk; vector: number[] }[]> {
  if (read.sourceVersion === undefined || read.sourceUpdatedAt === undefined) {
    throw new AiConsentChangedError()
  }
  const chunks = splitEmbeddingChunks(excerpt)
  if (chunks.length === 0) return []
  const sourceHash = contentHash(excerpt)
  const refs = Array.from({ length: MAX_CHUNKS }, (_, index) =>
    db
      .collection("embeddings")
      .doc(embeddingDocumentId(scope.uid, read.fileId, index))
  )
  const existing = await db.getAll(...refs)
  const records = [] as { chunk: EmbeddingChunk; vector: number[] }[]
  for (const chunk of chunks) {
    const previous = existing[chunk.index]?.data()
    const oldVector: unknown =
      typeof previous?.vector?.toArray === "function"
        ? previous.vector.toArray()
        : undefined
    if (
      previous?.uid === scope.uid &&
      previous?.fileId === read.fileId &&
      previous?.folderId === read.folderId &&
      previous?.model === EMBEDDING_MODEL &&
      previous?.sourceHash === sourceHash &&
      previous?.chunkHash === chunk.hash &&
      isEmbeddingVector(oldVector)
    ) {
      records.push({ chunk, vector: oldVector })
      continue
    }
    const approved = await commitAiReadTelemetry(
      db,
      scope,
      [
        {
          ...read,
          sentChars: chunk.text.length,
          maskedCount: redactionSpans.filter(
            (span) => span.start < chunk.end && span.end > chunk.start
          ).length,
        },
      ],
      EMBEDDING_MODEL,
      "Index file excerpt"
    )
    if (!approved) throw new AiConsentChangedError()
    records.push({
      chunk,
      vector: await embedMaskedText(chunk.text, "RETRIEVAL_DOCUMENT"),
    })
  }
  // Re-check permission before publishing the derived vectors, and replace the
  // entire bounded chunk set so stale trailing chunks cannot remain searchable.
  const written = await db.runTransaction(async (tx) => {
    const [account, file, folder] = await Promise.all([
      tx.get(db.collection("users").doc(scope.uid)),
      tx.get(userCollection(db, scope.uid, "files").doc(read.fileId)),
      tx.get(userCollection(db, scope.uid, "folders").doc(read.folderId)),
    ])
    const plan = planAiRead({
      accountMode: account.data()?.aiMode,
      files: file.exists ? [toFileRecord(file.id, file.data()!)] : [],
      folders: folder.exists ? [toFolder(folder.id, folder.data()!)] : [],
      folderId: scope.folderId,
      confirmedFolderIds: scope.confirmedFolderIds,
    })
    if (
      plan.blockedReason ||
      plan.candidates.length !== 1 ||
      plan.candidates[0]?.folder.id !== read.folderId ||
      plan.candidates[0]?.file.currentVersion !== read.sourceVersion ||
      plan.candidates[0]?.file.updatedAt !== read.sourceUpdatedAt
    )
      return false
    for (const { chunk, vector } of records) {
      tx.set(refs[chunk.index]!, {
        uid: scope.uid,
        fileId: read.fileId,
        folderId: read.folderId,
        model: EMBEDDING_MODEL,
        sourceHash,
        sourceVersion: read.sourceVersion,
        sourceUpdatedAt: read.sourceUpdatedAt,
        chunkHash: chunk.hash,
        chunkIndex: chunk.index,
        start: chunk.start,
        end: chunk.end,
        vector: FieldValue.vector(vector),
        indexedAt: new Date().toISOString(),
      })
    }
    for (let i = chunks.length; i < refs.length; i++) tx.delete(refs[i]!)
    return true
  })
  if (!written) throw new AiConsentChangedError()
  return records
}
