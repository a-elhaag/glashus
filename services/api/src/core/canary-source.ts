// Words for who opened a canary, shown in its trigger history. They come from
// the request headers, which can be forged, so they are a hint only.

import type { Firestore } from "firebase-admin/firestore"

import { userCollection } from "./auth.js"
import { requestDevice } from "./devices.js"
import { isNewDevice } from "./mass-change.js"

type Header = (name: string) => string | undefined

/**
 * An open by someone signed in to the account, such as "New device · Chrome on
 * Windows · download". It only reads the account's devices.
 */
export async function sessionSource(
  db: Firestore,
  uid: string,
  header: Header,
  how: string,
  now: number = Date.now()
): Promise<string> {
  const { id, label } = requestDevice(header)
  let device = label
  try {
    const stored = (
      await userCollection(db, uid, "devices").doc(id).get()
    ).data()
    const known =
      stored !== undefined &&
      (stored.firstDevice === true || !isNewDevice(stored.firstSeen, now))
    device = `${known ? "Known" : "New"} device · ${label}`
  } catch {
    // Saying less is better than losing the alert.
  }
  return `${device} · ${how}`
}

/**
 * An open through a share link. The visitor is not the owner, so their device is
 * neither looked up nor remembered.
 */
export function shareSource(header: Header): string {
  return `Share link · ${requestDevice(header).label} · download`
}
