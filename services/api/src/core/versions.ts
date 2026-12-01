import type { Firestore, Transaction } from "firebase-admin/firestore"
import { MAX_VERSIONS_PER_FILE, type FileVersion } from "@workspace/schema"
import { userCollection } from "./auth.js"

/** Normalizes a Firestore version manifest document into the API `FileVersion` shape. */
export function toFileVersion(
  docId: string,
  data: Record<string, unknown>
): FileVersion {
  const rawVersion =
    typeof data.version === "number" ? data.version : Number(docId)
  const chunkHashes = Array.isArray(data.chunkHashes)
    ? data.chunkHashes.filter((item): item is string => typeof item === "string")
    : []

  return {
    version: Number.isFinite(rawVersion) && rawVersion > 0 ? rawVersion : 1,
    chunkHashes,
    size: typeof data.size === "number" ? data.size : 0,
    createdAt:
      typeof data.createdAt === "string"
        ? data.createdAt
        : new Date().toISOString(),
    author: typeof data.author === "string" ? data.author : "",
  }
}

/** Returns the next sequential version number for a file. */
export function computeNextVersion(currentVersion: number): number {
  return Number.isFinite(currentVersion) && currentVersion >= 1
    ? Math.floor(currentVersion) + 1
    : 1
}

/** Checks whether the newly uploaded content has the same whole-file SHA-256 as the current version. */
export function isWholeFileDuplicate(
  currentSha256: string | null | undefined,
  newSha256: string
): boolean {
  return Boolean(currentSha256 && currentSha256 === newSha256)
}

/** Computes updated user `bytesUsed` when replacing a clean version's size, clamped at 0. */
export function adjustBytesUsed(
  currentBytesUsed: number,
  previousSize: number,
  nextSize: number
): number {
  return Math.max(0, currentBytesUsed - previousSize + nextSize)
}

/**
 * Selects non-current versions exceeding `maxVersions`, keeping the newest
 * versions (and never selecting `currentVersion`).
 */
export function selectVersionsOverCap(
  versions: readonly FileVersion[],
  currentVersion: number,
  maxVersions = MAX_VERSIONS_PER_FILE
): FileVersion[] {
  const sorted = [...versions].sort((a, b) => b.version - a.version)
  const kept = new Set<number>([currentVersion])
  const pruned: FileVersion[] = []

  for (const item of sorted) {
    if (item.version === currentVersion) continue
    if (kept.size < maxVersions) {
      kept.add(item.version)
    } else {
      pruned.push(item)
    }
  }

  return pruned
}

/** Increments (or creates) a per-user chunk reference record inside a Firestore transaction. */
export async function incrementChunkRefInTx(
  tx: Transaction,
  db: Firestore,
  uid: string,
  hash: string,
  length: number
): Promise<void> {
  const ref = userCollection(db, uid, "chunks").doc(hash)
  const snap = await tx.get(ref)
  const currentCount =
    snap.exists && typeof snap.data()?.refCount === "number"
      ? snap.data()!.refCount
      : 0

  tx.set(ref, {
    hash,
    refCount: currentCount + 1,
    packId: null,
    offset: 0,
    length: Math.max(1, length),
  })
}

/**
 * Decrements per-user chunk reference counts for the given hashes and deletes
 * both the Firestore chunk doc and GCS chunk object when `refCount` reaches 0.
 */
export async function decrementChunkRefs(
  db: Firestore,
  uid: string,
  hashes: readonly string[],
  deleteChunkObject: (uid: string, hash: string) => Promise<void>
): Promise<void> {
  if (hashes.length === 0) return

  const counts = new Map<string, number>()
  for (const hash of hashes) {
    if (!hash) continue
    counts.set(hash, (counts.get(hash) ?? 0) + 1)
  }

  const zeroedHashes = await db.runTransaction(async (tx) => {
    const entries = [...counts.entries()]
    const refs = entries.map(([hash]) => userCollection(db, uid, "chunks").doc(hash))
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)))
    const removed: string[] = []

    for (let i = 0; i < entries.length; i++) {
      const [hash, dec] = entries[i]!
      const snap = snaps[i]!
      if (!snap.exists || !snap.data()) continue
      const current =
        typeof snap.data()!.refCount === "number" ? snap.data()!.refCount : 0
      const next = current - dec
      if (next <= 0) {
        tx.delete(refs[i]!)
        removed.push(hash)
      } else {
        tx.set(refs[i]!, { refCount: next }, { merge: true })
      }
    }

    return removed
  })

  await Promise.all(zeroedHashes.map((hash) => deleteChunkObject(uid, hash)))
}
