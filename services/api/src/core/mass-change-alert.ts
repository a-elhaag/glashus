// Raises a security event when a new device deletes or moves many files. Runs
// after a delete or move has been written to the audit log.

import type { Firestore } from "firebase-admin/firestore"

import { appendAuditEvent } from "./audit.js"
import { userCollection } from "./auth.js"
import { rememberDevice, requestDevice, type Device } from "./devices.js"
import {
  detectMassChange,
  isNewDevice,
  MASS_CHANGE_WINDOW_MS,
  type FileChange,
} from "./mass-change.js"

export const MASS_CHANGE_ACTION = "security.mass_change"

function alertedRecently(lastAlertAt: unknown, now: number): boolean {
  return (
    typeof lastAlertAt === "number" && now - lastAlertAt < MASS_CHANGE_WINDOW_MS
  )
}

/** Returns true if this call raised an alert. */
export async function raiseMassChangeAlert(
  db: Firestore,
  uid: string,
  device: Device,
  now: number
): Promise<boolean> {
  const profile = await db.collection("users").doc(uid).get()
  if (profile.data()?.massAlerts === false) return false

  const deviceFirstSeen = await rememberDevice(db, uid, device, now)
  // Both checks avoid reading recent events when no alert could follow.
  if (!isNewDevice(deviceFirstSeen, now)) return false
  const record = userCollection(db, uid, "devices").doc(device.id)
  if (alertedRecently((await record.get()).data()?.lastAlertAt, now)) {
    return false
  }

  const recent = await db
    .collection("audit")
    .doc(uid)
    .collection("events")
    .where("time", ">=", new Date(now - MASS_CHANGE_WINDOW_MS).toISOString())
    .get()
  const changes: FileChange[] = recent.docs.flatMap((doc) => {
    const { deviceId, fileCount, time } = doc.data()
    return typeof deviceId === "string" && typeof fileCount === "number"
      ? [{ deviceId, fileCount, time: Date.parse(time) }]
      : []
  })
  const result = detectMassChange({
    changes,
    deviceId: device.id,
    deviceFirstSeen,
    now,
  })
  if (!result.flagged) return false

  // One alert per device and window, also when many requests arrive together.
  return db.runTransaction(async (tx) => {
    // Checked again here: another request may have alerted in the meantime.
    if (alertedRecently((await tx.get(record)).data()?.lastAlertAt, now)) {
      return false
    }
    tx.update(record, { lastAlertAt: now })
    appendAuditEvent(db, tx, uid, {
      action: MASS_CHANGE_ACTION,
      category: "security",
      title: `Unusual activity from ${device.label}`,
      detail: `${result.fileCount} files deleted or moved within ${MASS_CHANGE_WINDOW_MS / 60000} minutes by a new device`,
      target: device.id,
      // No fileCount: an alert is not itself a change.
      device: device.label,
      deviceId: device.id,
    })
    return true
  })
}

/**
 * For routes. The files are already changed when this runs, so a failure here is
 * logged and does not fail the request.
 */
export async function checkForMassChange(
  db: Firestore,
  uid: string,
  header: (name: string) => string | undefined
): Promise<void> {
  try {
    await raiseMassChangeAlert(db, uid, requestDevice(header), Date.now())
  } catch {
    console.error("Could not check for a mass change")
  }
}
