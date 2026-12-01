import {
  MAX_VERSIONS_PER_FILE,
  VERSION_RETENTION_DAYS,
} from "@workspace/schema"

const MS_PER_DAY = 24 * 60 * 60 * 1000

export type VersionSummary = {
  version: number
  createdAt: string
  chunkHashes?: string[]
}

export type CleanupDocSnapshot = {
  id: string
  exists: boolean
  data: () => Record<string, unknown> | undefined
  ref: CleanupDocRef
}

export type CleanupQuerySnapshot = {
  docs: CleanupDocSnapshot[]
}

export type CleanupDocRef = {
  id: string
  collection: (name: string) => CleanupCollectionRef
  delete: () => Promise<unknown>
}

export type CleanupCollectionRef = {
  doc: (id: string) => CleanupDocRef
  get: () => Promise<CleanupQuerySnapshot>
}

export type CleanupTransaction = {
  get: (ref: CleanupDocRef) => Promise<CleanupDocSnapshot>
  update: (ref: CleanupDocRef, data: Record<string, unknown>) => unknown
  delete: (ref: CleanupDocRef) => unknown
}

export type CleanupFirestore = {
  collection: (name: string) => CleanupCollectionRef
  runTransaction: <T>(
    updateFunction: (transaction: CleanupTransaction) => Promise<T>
  ) => Promise<T>
}

export type CleanupBucketFile = {
  delete: (options?: { ignoreNotFound?: boolean }) => Promise<unknown>
}

export type CleanupBucket = {
  file: (path: string) => CleanupBucketFile
}

export type PruneFileVersionsParams = {
  db: CleanupFirestore
  bucket: CleanupBucket
  uid: string
  fileId: string
  currentVersion: number
  now?: Date
  maxVersions?: number
  retentionDays?: number
}

export type PruneFileVersionsResult = {
  versionsPruned: number
  chunksDeleted: number
  gcsObjectsDeleted: number
}

export type RunVersionCleanupJobParams = {
  db: CleanupFirestore
  bucket: CleanupBucket
  uids?: readonly string[]
  now?: Date
  maxVersions?: number
  retentionDays?: number
}

export type RunVersionCleanupJobResult = {
  usersScanned: number
  filesScanned: number
  versionsPruned: number
  chunksDeleted: number
  gcsObjectsDeleted: number
}

export function getChunkObjectPath(uid: string, hash: string): string {
  return `users/${uid}/chunks/${hash}`
}

/**
 * Selects non-current file versions to prune based on the max-versions cap and
 * retention window. Never prunes `currentVersion`.
 */
export function selectVersionsToPrune<T extends VersionSummary>(
  versions: readonly T[],
  currentVersion: number,
  now: Date,
  maxVersions = MAX_VERSIONS_PER_FILE,
  retentionDays = VERSION_RETENTION_DAYS
): T[] {
  const sorted = [...versions].sort((a, b) => b.version - a.version)
  const cutoffMs = now.getTime() - retentionDays * MS_PER_DAY
  const hasCurrent = sorted.some((v) => v.version === currentVersion)
  const maxNonCurrent = Math.max(0, maxVersions - (hasCurrent ? 1 : 0))

  let keptNonCurrent = 0
  const toPrune: T[] = []

  for (const version of sorted) {
    if (version.version === currentVersion) {
      continue
    }

    const createdMs = Date.parse(version.createdAt)
    const isExpired = Number.isFinite(createdMs) && createdMs < cutoffMs

    if (isExpired || keptNonCurrent >= maxNonCurrent) {
      toPrune.push(version)
    } else {
      keptNonCurrent += 1
    }
  }

  return toPrune
}

type StoredVersionEntry = VersionSummary & {
  ref: CleanupDocRef
}

/**
 * Prunes expired or excess versions for a single file, decrements chunk
 * reference counts, and deletes zero-ref chunk docs and GCS objects.
 */
export async function pruneFileVersions(
  params: PruneFileVersionsParams
): Promise<PruneFileVersionsResult> {
  const {
    db,
    bucket,
    uid,
    fileId,
    currentVersion,
    now = new Date(),
    maxVersions = MAX_VERSIONS_PER_FILE,
    retentionDays = VERSION_RETENTION_DAYS,
  } = params

  const versionsSnap = await db
    .collection("files")
    .doc(fileId)
    .collection("versions")
    .get()

  const versions: StoredVersionEntry[] = []
  for (const doc of versionsSnap.docs) {
    const data = doc.data()
    if (!data) continue
    const version = data.version
    const createdAt = data.createdAt
    if (typeof version !== "number" || typeof createdAt !== "string") {
      continue
    }
    const chunkHashes = Array.isArray(data.chunkHashes)
      ? data.chunkHashes.filter((h): h is string => typeof h === "string" && h.length > 0)
      : []

    versions.push({
      version,
      createdAt,
      chunkHashes,
      ref: doc.ref,
    })
  }

  const toPrune = selectVersionsToPrune(
    versions,
    currentVersion,
    now,
    maxVersions,
    retentionDays
  )

  if (toPrune.length === 0) {
    return {
      versionsPruned: 0,
      chunksDeleted: 0,
      gcsObjectsDeleted: 0,
    }
  }

  const decrementCounts = new Map<string, number>()
  for (const version of toPrune) {
    for (const hash of version.chunkHashes ?? []) {
      decrementCounts.set(hash, (decrementCounts.get(hash) ?? 0) + 1)
    }
    await version.ref.delete()
  }

  const chunksCollection = db.collection("users").doc(uid).collection("chunks")
  const hashesToDeleteFromGcs: string[] = []

  for (const [hash, decrementBy] of decrementCounts) {
    const chunkRef = chunksCollection.doc(hash)
    const deletedDoc = await db.runTransaction(async (tx) => {
      const chunkSnap = await tx.get(chunkRef)
      if (!chunkSnap.exists) {
        return false
      }
      const chunkData = chunkSnap.data() ?? {}
      const currentRefCount =
        typeof chunkData.refCount === "number" ? chunkData.refCount : 0
      const nextRefCount = currentRefCount - decrementBy

      if (nextRefCount <= 0) {
        tx.delete(chunkRef)
        return true
      }

      tx.update(chunkRef, { refCount: nextRefCount })
      return false
    })

    if (deletedDoc) {
      hashesToDeleteFromGcs.push(hash)
    }
  }

  for (const hash of hashesToDeleteFromGcs) {
    await bucket
      .file(getChunkObjectPath(uid, hash))
      .delete({ ignoreNotFound: true })
  }

  return {
    versionsPruned: toPrune.length,
    chunksDeleted: hashesToDeleteFromGcs.length,
    gcsObjectsDeleted: hashesToDeleteFromGcs.length,
  }
}

/**
 * Scans users and files in Firestore, pruning old/excess versions and
 * garbage-collecting zero-reference chunks from Firestore and Cloud Storage.
 */
export async function runVersionCleanupJob(
  params: RunVersionCleanupJobParams
): Promise<RunVersionCleanupJobResult> {
  const {
    db,
    bucket,
    uids,
    now = new Date(),
    maxVersions = MAX_VERSIONS_PER_FILE,
    retentionDays = VERSION_RETENTION_DAYS,
  } = params

  const targetUids =
    uids ??
    (await db.collection("users").get()).docs.map((userDoc) => userDoc.id)

  let filesScanned = 0
  let versionsPruned = 0
  let chunksDeleted = 0
  let gcsObjectsDeleted = 0

  for (const uid of targetUids) {
    const filesSnap = await db
      .collection("users")
      .doc(uid)
      .collection("files")
      .get()

    for (const fileDoc of filesSnap.docs) {
      filesScanned += 1
      const fileData = fileDoc.data() ?? {}
      const currentVersion =
        typeof fileData.currentVersion === "number" &&
        fileData.currentVersion > 0
          ? fileData.currentVersion
          : 1

      const result = await pruneFileVersions({
        db,
        bucket,
        uid,
        fileId: fileDoc.id,
        currentVersion,
        now,
        maxVersions,
        retentionDays,
      })

      versionsPruned += result.versionsPruned
      chunksDeleted += result.chunksDeleted
      gcsObjectsDeleted += result.gcsObjectsDeleted
    }
  }

  return {
    usersScanned: targetUids.length,
    filesScanned,
    versionsPruned,
    chunksDeleted,
    gcsObjectsDeleted,
  }
}
