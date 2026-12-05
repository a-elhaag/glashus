import assert from "node:assert/strict"
import { test } from "node:test"
import type { Firestore } from "firebase-admin/firestore"

import { sessionSource, shareSource } from "./canary-source.js"
import { identifyDevice } from "./devices.js"
import { NEW_DEVICE_AGE_MS } from "./mass-change.js"

const headers: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36",
  "x-forwarded-for": "203.0.113.9",
}
const header = (name: string) => headers[name]
const device = identifyDevice({
  userAgent: headers["user-agent"],
  forwardedFor: headers["x-forwarded-for"],
})
const now = Date.parse("2026-12-05T10:00:00.000Z")

/** A database whose only content is this account's record of the device. */
function withDevice(stored: Record<string, unknown> | undefined) {
  const paths: string[] = []
  const at = (path: string): unknown => ({
    doc: (id: string) => at(`${path}/${id}`),
    collection: (name: string) => at(`${path}/${name}`),
    get: async () => {
      paths.push(path)
      return { data: () => stored }
    },
  })
  const db = { collection: (name: string) => at(name) } as unknown as Firestore
  return { db, paths }
}

const source = (stored: Record<string, unknown> | undefined) =>
  sessionSource(withDevice(stored).db, "u1", header, "download", now)

test("says that a device never seen before is new", async () => {
  assert.equal(
    await source(undefined),
    "New device · Chrome on Windows · download"
  )
})

test("a device stays new for a day, unless it was the first one", async () => {
  const recent = { firstSeen: now - 1000, firstDevice: false }
  const old = { firstSeen: now - NEW_DEVICE_AGE_MS, firstDevice: false }

  assert.match(await source(recent), /^New device/)
  assert.match(await source(old), /^Known device/)
  assert.match(await source({ ...recent, firstDevice: true }), /^Known device/)
})

test("looks only at the account's own record of the device", async () => {
  const { db, paths } = withDevice(undefined)
  await sessionSource(db, "u1", header, "preview", now)

  assert.deepEqual(paths, [`users/u1/devices/${device.id}`])
})

test("still names the browser when the devices cannot be read", async () => {
  const broken = {
    collection: () => {
      throw new Error("offline")
    },
  } as unknown as Firestore

  assert.equal(
    await sessionSource(broken, "u1", header, "preview", now),
    "Chrome on Windows · preview"
  )
})

test("never shows the address", async () => {
  assert.doesNotMatch(await source(undefined), /203\.0\.113/)
  assert.equal(shareSource(header), "Share link · Chrome on Windows · download")
})
