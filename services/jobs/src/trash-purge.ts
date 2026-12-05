import {
  getChunkObjectPath,
  type CleanupBucket,
  type CleanupCollectionRef,
  type CleanupDocRef,
  type CleanupFirestore,
  type CleanupQuerySnapshot,
} from "./version-cleanup.js"

/** The version cleanup's database, plus the search used to find share links. */
export type PurgeFirestore = Omit<CleanupFirestore, "collection"> & {
  collection: (name: string) => CleanupCollectionRef & {
    where: (
      field: string,
      operator: "==",
      value: string
    ) => { get: () => Promise<CleanupQuerySnapshot> }
  }
}

/** The clean bucket, which also holds one PDF preview per file version. */
export type PurgeCleanBucket = CleanupBucket & {
  deleteFiles: (options: { prefix: string }) => Promise<unknown>
}

export type ExpiredTrashFile = {
  uid: string
  fileId: string
  ref: CleanupDocRef
}

export type FindExpiredTrashFilesParams = {
  db: CleanupFirestore
  uids?: readonly string[]
  now?: Date
}

/**
 * True when a file is in Trash and its self-destruct time has passed. A missing
 * or unreadable date never counts as expired, so a bad record is not deleted.
 */
export function isExpiredTrash(
  file: Record<string, unknown>,
  now: Date
): boolean {
  const { trashedAt, purgeAt } = file
  if (typeof trashedAt !== "string" || typeof purgeAt !== "string") {
    return false
  }
  const purgeMs = Date.parse(purgeAt)
  return Number.isFinite(purgeMs) && purgeMs <= now.getTime()
}

/** Looks through each user's files and returns the expired ones in Trash. */
export async function findExpiredTrashFiles(
  params: FindExpiredTrashFilesParams
): Promise<ExpiredTrashFile[]> {
  const { db, uids, now = new Date() } = params

  const targetUids =
    uids ??
    (await db.collection("users").get()).docs.map((userDoc) => userDoc.id)

  const expired: ExpiredTrashFile[] = []

  for (const uid of targetUids) {
    const filesSnap = await db
      .collection("users")
      .doc(uid)
      .collection("files")
      .get()

    for (const fileDoc of filesSnap.docs) {
      if (isExpiredTrash(fileDoc.data() ?? {}, now)) {
        expired.push({ uid, fileId: fileDoc.id, ref: fileDoc.ref })
      }
    }
  }

  return expired
}

export type PurgeTrashFileParams = {
  db: PurgeFirestore
  cleanBucket: PurgeCleanBucket
  quarantineBucket: CleanupBucket
  uid: string
  fileId: string
  now?: Date
}

/** Removes one version and lowers the count on each of its chunks, together. */
async function releaseVersion(
  params: PurgeTrashFileParams,
  versionRef: CleanupDocRef
): Promise<void> {
  const { db, cleanBucket, uid } = params
  const chunks = db.collection("users").doc(uid).collection("chunks")

  const unused = await db.runTransaction(async (tx) => {
    const version = await tx.get(versionRef)
    if (!version.exists) return []

    const hashes = version.data()?.chunkHashes
    const counts = new Map<string, number>()
    for (const hash of Array.isArray(hashes) ? hashes : []) {
      if (typeof hash !== "string" || !hash) continue
      counts.set(hash, (counts.get(hash) ?? 0) + 1)
    }

    // A transaction must finish all its reads before its first write.
    const found = await Promise.all(
      [...counts].map(async ([hash, used]) => {
        const ref = chunks.doc(hash)
        return { hash, used, ref, snap: await tx.get(ref) }
      })
    )

    const removed: string[] = []
    for (const { hash, used, ref, snap } of found) {
      if (!snap.exists) continue
      const refCount = snap.data()?.refCount
      const next = (typeof refCount === "number" ? refCount : 0) - used
      if (next <= 0) {
        tx.delete(ref)
        removed.push(hash)
      } else {
        tx.update(ref, { refCount: next })
      }
    }
    tx.delete(versionRef)
    return removed
  })

  for (const hash of unused) {
    await cleanBucket
      .file(getChunkObjectPath(uid, hash))
      .delete({ ignoreNotFound: true })
  }
}

/**
 * Deletes one expired file for good, following `permanentlyDeleteFile` in the
 * API. The file record goes last, so a run that fails partway is retried by the
 * next one. Returns false if the file is no longer expired Trash.
 */
export async function purgeTrashFile(
  params: PurgeTrashFileParams
): Promise<boolean> {
  const {
    db,
    cleanBucket,
    quarantineBucket,
    uid,
    fileId,
    now = new Date(),
  } = params
  const userRef = db.collection("users").doc(uid)
  const fileRef = userRef.collection("files").doc(fileId)

  // Read again, as the user may have restored the file since it was found. The
  // mark makes the API refuse any later change, including Restore.
  const claimed = await db.runTransaction(async (tx) => {
    const file = await tx.get(fileRef)
    if (!file.exists || !isExpiredTrash(file.data() ?? {}, now)) return false
    tx.update(fileRef, { purgeStartedAt: now.toISOString() })
    return true
  })
  if (!claimed) return false

  // Same paths as `services/api/src/core/storage.ts`.
  const objects: [CleanupBucket, string][] = [
    [quarantineBucket, `users/${uid}/quarantine/${fileId}`],
    [quarantineBucket, `users/${uid}/quarantine/${fileId}-next`],
    [cleanBucket, `users/${uid}/files/${fileId}`],
    [cleanBucket, `users/${uid}/redacted/${fileId}`],
  ]
  for (const [bucket, path] of objects) {
    await bucket.file(path).delete({ ignoreNotFound: true })
  }
  await cleanBucket.deleteFiles({ prefix: `users/${uid}/previews/${fileId}/` })

  const shares = await db
    .collection("shares")
    .where("fileId", "==", fileId)
    .get()
  for (const share of shares.docs) {
    const data = share.data()
    if (data?.ownerUid !== uid || data.revokedAt) continue
    await db.runTransaction(async (tx) => {
      tx.update(share.ref, { revokedAt: now.toISOString() })
    })
  }

  const fileData = db.collection("files").doc(fileId)
  for (const finding of (await fileData.collection("findings").get()).docs) {
    await finding.ref.delete()
  }
  for (const version of (await fileData.collection("versions").get()).docs) {
    await releaseVersion(params, version.ref)
  }

  // Together, so the storage space is given back exactly once.
  await db.runTransaction(async (tx) => {
    const file = await tx.get(fileRef)
    if (!file.exists) return
    const user = await tx.get(userRef)
    const { size, scanStatus } = file.data() ?? {}
    const bytesUsed = user.data()?.bytesUsed
    if (user.exists && scanStatus === "clean" && typeof size === "number") {
      const used = typeof bytesUsed === "number" ? bytesUsed : 0
      tx.update(userRef, { bytesUsed: Math.max(0, used - size) })
    }
    tx.delete(fileRef)
  })

  return true
}

export type RunTrashPurgeJobParams = {
  db: PurgeFirestore
  cleanBucket: PurgeCleanBucket
  quarantineBucket: CleanupBucket
  uids?: readonly string[]
  now?: Date
}

export type RunTrashPurgeJobResult = {
  filesExpired: number
  filesPurged: number
  filesFailed: number
}

/** Purges every expired file. One that fails does not stop the others. */
export async function runTrashPurgeJob(
  params: RunTrashPurgeJobParams
): Promise<RunTrashPurgeJobResult> {
  const expired = await findExpiredTrashFiles(params)
  let filesPurged = 0
  let filesFailed = 0

  for (const { uid, fileId } of expired) {
    try {
      if (await purgeTrashFile({ ...params, uid, fileId })) filesPurged += 1
    } catch (error) {
      filesFailed += 1
      console.error(`Could not purge file ${fileId}:`, error)
    }
  }

  return { filesExpired: expired.length, filesPurged, filesFailed }
}
