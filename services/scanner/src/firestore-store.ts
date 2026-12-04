import { Firestore } from "@google-cloud/firestore"

import type { Finding } from "./findings.js"
import type { FindingsStore } from "./save-findings.js"

export function firestoreStore(db: Firestore = new Firestore()): FindingsStore {
  return {
    async update(uid, fileId, change) {
      const file = db.doc(`users/${uid}/files/${fileId}`)
      const findings = db.collection(`files/${fileId}/findings`)

      await db.runTransaction(async (transaction) => {
        // Findings are not stored under a user, so check the owner's record.
        if (!(await transaction.get(file)).exists) {
          throw new Error("File record not found")
        }
        const snapshot = await transaction.get(findings)
        const { write, removeIds, findingCount } = change(
          snapshot.docs.map((doc) => ({
            ...(doc.data() as Finding),
            id: doc.id,
          }))
        )

        for (const id of removeIds) transaction.delete(findings.doc(id))
        for (const { id, ...fields } of write) {
          transaction.set(findings.doc(id), fields)
        }
        transaction.update(file, {
          findingCount,
          updatedAt: new Date().toISOString(),
        })
      })
    },
  }
}
