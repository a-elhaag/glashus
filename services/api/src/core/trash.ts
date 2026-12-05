import type { DocumentReference, Firestore } from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"

/**
 * Writes to a file record unless the trash purge job has started deleting it.
 * The check and the write share a transaction, so the job cannot slip between.
 */
export async function updateUnlessPurging(
  db: Firestore,
  ref: DocumentReference,
  updates: Record<string, unknown>
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data()
    if (!data) {
      throw new HTTPException(404, { message: "File not found." })
    }
    if (data.purgeStartedAt) {
      throw new HTTPException(409, {
        message: "This file is being permanently deleted.",
      })
    }
    tx.set(ref, updates, { merge: true })
  })
}
