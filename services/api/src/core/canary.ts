// What happens when a canary's bait file is opened.

import type { Firestore } from "firebase-admin/firestore"

import { appendAuditEvent } from "./audit.js"

export const CANARY_TRIGGER_ACTION = "canary.trigger"

// A preview followed by a download is one visit, not two alarms.
export const CANARY_REPEAT_WINDOW_MS = 5 * 60 * 1000

/** Who opened it, as shown in the history. A function is only run for bait. */
export type OpenSource = string | (() => Promise<string>)

/**
 * Records an open of a file, if it is the bait of one of the user's canaries.
 * Every open of an armed or triggered canary goes to the trigger history.
 * Returns true if this call raised an alert.
 */
export async function recordCanaryOpen(
  db: Firestore,
  uid: string,
  fileId: string,
  source: OpenSource,
  now: number
): Promise<boolean> {
  const matches = await db
    .collection("canaries")
    .where("fileId", "==", fileId)
    .get()
  const ref = matches.docs.find((doc) => doc.data().ownerUid === uid)?.ref
  if (!ref) return false

  const time = new Date(now).toISOString()
  const openedBy = typeof source === "string" ? source : await source()

  // One transaction, so opens that arrive together raise one alert.
  return db.runTransaction(async (tx) => {
    const canary = (await tx.get(ref)).data()
    if (!canary) return false
    const user = (await tx.get(db.collection("users").doc(uid))).data()

    const paused = canary.status === "paused"
    const repeat =
      canary.status === "triggered" &&
      typeof canary.lastAlertAt === "number" &&
      now - canary.lastAlertAt < CANARY_REPEAT_WINDOW_MS
    const alert = !paused && !repeat && user?.canaryAlerts !== false
    const name = String(canary.name ?? "canary")

    const history = db
      .collection("canaryHistory")
      .doc(uid)
      .collection("triggers")
      .doc()
    tx.create(history, {
      canaryId: ref.id,
      canaryName: name,
      when: time,
      source: openedBy,
      result: alert ? "alert_sent" : "ignored",
    })

    // A paused canary stays paused; its history still shows the open.
    if (paused) return false

    tx.update(ref, {
      status: "triggered",
      lastTriggeredAt: time,
      detail: `Opened by: ${openedBy}`,
      ...(alert && { lastAlertAt: now }),
    })
    if (alert) {
      appendAuditEvent(db, tx, uid, {
        action: CANARY_TRIGGER_ACTION,
        category: "security",
        title: `Canary opened: ${name}`,
        detail: openedBy,
        target: ref.id,
      })
    }
    return alert
  })
}

/**
 * For routes. The file is already being handed out when this runs, so a failure
 * is logged and does not fail the request, which would also hint at the bait.
 */
export async function checkCanaryOpen(
  db: Firestore,
  uid: string,
  fileId: string,
  source: OpenSource
): Promise<void> {
  try {
    await recordCanaryOpen(db, uid, fileId, source, Date.now())
  } catch {
    console.error("Could not check for a canary")
  }
}

/**
 * Leaves bait files out of what the AI reads. It reads whole folders by itself,
 * so alerting there would fire on the owner's own questions.
 */
export async function withoutBaitFiles<T extends { id: string }>(
  db: Firestore,
  uid: string,
  files: T[]
): Promise<T[]> {
  const canaries = await db
    .collection("canaries")
    .where("ownerUid", "==", uid)
    .get()
  const bait = new Set(canaries.docs.map((doc) => doc.data().fileId))
  return files.filter((file) => !bait.has(file.id))
}
