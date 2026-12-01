import {
  FieldValue,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore"
import { userCollection } from "./auth.js"
import { appendAuditEvent } from "./audit.js"
import {
  planAiRead,
  stageAuthorizedAiReads,
  type PendingAiRead,
} from "./consent.js"
import { toFileRecord, toFolder } from "./serializers.js"

export type AiReadScope = {
  uid: string
  folderId: string | null
  confirmedFolderIds: string[]
}

async function readCurrentPlan(
  db: Firestore,
  tx: Transaction,
  scope: AiReadScope,
  pending: PendingAiRead[]
) {
  const { uid, folderId, confirmedFolderIds } = scope
  const folderIds = [...new Set(pending.map((read) => read.folderId))]
  const [currentUser, currentFiles, currentFolders] = await Promise.all([
    tx.get(db.collection("users").doc(uid)),
    Promise.all(
      pending.map((read) =>
        tx.get(userCollection(db, uid, "files").doc(read.fileId))
      )
    ),
    Promise.all(
      folderIds.map((id) => tx.get(userCollection(db, uid, "folders").doc(id)))
    ),
  ])
  return planAiRead({
    accountMode: currentUser.data()?.aiMode,
    files: currentFiles.flatMap((doc) =>
      doc.exists ? [toFileRecord(doc.id, doc.data()!)] : []
    ),
    folders: currentFolders.flatMap((doc) =>
      doc.exists ? [toFolder(doc.id, doc.data()!)] : []
    ),
    folderId,
    confirmedFolderIds,
  })
}

/** Query embeddings contain only the user's question, not file contents. */
export async function verifyAiReadScope(
  db: Firestore,
  scope: AiReadScope,
  pending: PendingAiRead[]
): Promise<boolean> {
  return db.runTransaction(async (tx) =>
    stageAuthorizedAiReads(
      await readCurrentPlan(db, tx, scope, pending),
      pending,
      () => {}
    )
  )
}

/** Authorize the exact scope and append telemetry atomically before each model operation. */
export async function commitAiReadTelemetry(
  db: Firestore,
  scope: AiReadScope,
  pending: PendingAiRead[],
  model: string,
  purpose: string
): Promise<boolean> {
  const { uid } = scope
  return db.runTransaction(async (tx) => {
    const plan = await readCurrentPlan(db, tx, scope, pending)
    const now = new Date().toISOString()
    const staged = stageAuthorizedAiReads(
      plan,
      pending,
      (read, folder, mode) => {
        tx.create(db.collection("aiLog").doc(uid).collection("reads").doc(), {
          fileId: read.fileId,
          fileName: read.fileName,
          folderName: folder.name,
          consentMode: mode,
          purpose,
          sentSummary: `${read.sentChars} chars · ${read.maskedCount} value(s) masked`,
          maskedCount: read.maskedCount,
          model,
          time: now,
        })
        appendAuditEvent(db, tx, uid, {
          action: "ai.read",
          category: "ai",
          title: `AI read ${read.fileName}`,
          detail: `${purpose} · ${read.maskedCount} value(s) masked`,
          target: read.fileId,
        })
      }
    )
    if (!staged) return false
    tx.set(
      db.collection("usage").doc(uid).collection("months").doc(now.slice(0, 7)),
      { aiReads: FieldValue.increment(pending.length) },
      { merge: true }
    )
    return true
  })
}

export class AiConsentChangedError extends Error {
  constructor() {
    super("AI consent or folder scope changed during this request.")
    this.name = "AiConsentChangedError"
  }
}
