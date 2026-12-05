import type {
  CleanupDocRef,
  CleanupFirestore,
} from "./version-cleanup.js"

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
