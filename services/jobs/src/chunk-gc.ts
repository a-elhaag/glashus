import {
  getChunkObjectPath,
  type CleanupBucket,
  type CleanupFirestore,
} from "./version-cleanup.js"

export type CollectUserChunksParams = {
  db: CleanupFirestore
  bucket: CleanupBucket
  uid: string
}

export type CollectUserChunksResult = {
  chunksScanned: number
  chunksDeleted: number
  gcsObjectsDeleted: number
  chunksFailed: number
}

export type RunChunkGcJobParams = {
  db: CleanupFirestore
  bucket: CleanupBucket
  uids?: readonly string[]
}

export type RunChunkGcJobResult = {
  usersScanned: number
  chunksScanned: number
  chunksDeleted: number
  gcsObjectsDeleted: number
  chunksFailed: number
}

/**
 * True when a chunk record has a finite numeric `refCount` at or below zero.
 * Missing or non-numeric counts return false so malformed records are not deleted.
 */
export function isZeroRefChunk(chunk: Record<string, unknown>): boolean {
  const { refCount } = chunk
  return (
    typeof refCount === "number" &&
    Number.isFinite(refCount) &&
    refCount <= 0
  )
}

/**
 * Garbage-collects zero-reference chunks for a single user. Re-checks `refCount`
 * inside a transaction before deleting the Firestore doc and GCS object so a
 * concurrent upload that reuses the chunk is not lost.
 */
export async function collectUserChunks(
  params: CollectUserChunksParams
): Promise<CollectUserChunksResult> {
  const { db, bucket, uid } = params
  const chunksSnap = await db
    .collection("users")
    .doc(uid)
    .collection("chunks")
    .get()

  let chunksScanned = 0
  let chunksDeleted = 0
  let gcsObjectsDeleted = 0
  let chunksFailed = 0

  for (const chunkDoc of chunksSnap.docs) {
    chunksScanned += 1
    if (!isZeroRefChunk(chunkDoc.data() ?? {})) {
      continue
    }

    try {
      const deletedDoc = await db.runTransaction(async (tx) => {
        const snap = await tx.get(chunkDoc.ref)
        if (!snap.exists || !isZeroRefChunk(snap.data() ?? {})) {
          return false
        }
        tx.delete(chunkDoc.ref)
        return true
      })

      if (!deletedDoc) {
        continue
      }
      chunksDeleted += 1

      await bucket
        .file(getChunkObjectPath(uid, chunkDoc.id))
        .delete({ ignoreNotFound: true })
      gcsObjectsDeleted += 1
    } catch (error) {
      chunksFailed += 1
      console.error(`Could not collect chunk ${uid}/${chunkDoc.id}:`, error)
    }
  }

  return {
    chunksScanned,
    chunksDeleted,
    gcsObjectsDeleted,
    chunksFailed,
  }
}

/**
 * Scans users in Firestore and deletes any chunk records (and their GCS
 * objects) whose `refCount` has reached zero.
 */
export async function runChunkGcJob(
  params: RunChunkGcJobParams
): Promise<RunChunkGcJobResult> {
  const { db, bucket, uids } = params

  const targetUids =
    uids ??
    (await db.collection("users").get()).docs.map((userDoc) => userDoc.id)

  let chunksScanned = 0
  let chunksDeleted = 0
  let gcsObjectsDeleted = 0
  let chunksFailed = 0

  for (const uid of targetUids) {
    const result = await collectUserChunks({ db, bucket, uid })
    chunksScanned += result.chunksScanned
    chunksDeleted += result.chunksDeleted
    gcsObjectsDeleted += result.gcsObjectsDeleted
    chunksFailed += result.chunksFailed
  }

  return {
    usersScanned: targetUids.length,
    chunksScanned,
    chunksDeleted,
    gcsObjectsDeleted,
    chunksFailed,
  }
}
