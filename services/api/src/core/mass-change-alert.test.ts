import assert from "node:assert/strict"
import { test } from "node:test"
import type { Firestore } from "firebase-admin/firestore"

import { appendAuditEvent } from "./audit.js"
import { identifyDevice } from "./devices.js"
import {
  checkForMassChange,
  MASS_CHANGE_ACTION,
  raiseMassChangeAlert,
} from "./mass-change-alert.js"
import { MASS_CHANGE_WINDOW_MS } from "./mass-change.js"

type Data = Record<string, unknown>

/** Just enough of Firestore: documents kept by path. */
function memoryDb() {
  const documents = new Map<string, Data>()
  let nextId = 0
  const reads = { events: 0 }
  const hooks = { afterEventRead: async () => {} }
  const children = (path: string) =>
    [...documents].filter(
      ([key]) =>
        key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes("/")
    )
  const snapshot = (entries: [string, Data][]) => ({
    empty: entries.length === 0,
    docs: entries.map(([, data]) => ({ data: () => data })),
  })
  const document = (path: string) => ({
    path,
    id: path.split("/").at(-1)!,
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => ({ data: () => documents.get(path) }),
  })
  const collection = (path: string) => ({
    doc: (id = `auto${(nextId += 1)}`) => document(`${path}/${id}`),
    limit: () => ({ get: async () => snapshot(children(path)) }),
    where: (field: string, _operator: ">=", value: string) => ({
      get: async () => {
        reads.events += 1
        await hooks.afterEventRead()
        return snapshot(
          children(path).filter(([, data]) => String(data[field]) >= value)
        )
      },
    }),
  })
  const transaction = {
    get: (target: { get: () => Promise<unknown> }) => target.get(),
    create: (ref: { path: string }, data: Data) =>
      documents.set(ref.path, data),
    update: (ref: { path: string }, data: Data) =>
      documents.set(ref.path, { ...documents.get(ref.path), ...data }),
  }
  // Like Firestore, never lets two transactions on a record overlap.
  let queue: Promise<unknown> = Promise.resolve()
  const db = {
    collection,
    runTransaction: <T>(run: (t: never) => Promise<T>) => {
      const result = queue.then(() => run(transaction as never))
      queue = result.catch(() => {})
      return result
    },
  } as unknown as Firestore

  return { db, documents, transaction, reads, hooks }
}

const owner = identifyDevice({
  userAgent: "Firefox/140",
  forwardedFor: "203.0.113.9",
})
const stranger = identifyDevice({
  userAgent: "Chrome/140",
  forwardedFor: "198.51.100.9",
})

/** A user whose own device is already registered. */
function account(profile: Data = {}) {
  const memory = memoryDb()
  memory.documents.set("users/u1", profile)
  memory.documents.set(`users/u1/devices/${owner.id}`, {
    firstSeen: 0,
    firstDevice: true,
  })
  function deleted(by: typeof owner, fileCount: number) {
    appendAuditEvent(memory.db, memory.transaction as never, "u1", {
      action: "file.delete",
      category: "files",
      title: "Deleted",
      detail: "",
      target: "f",
      deviceId: by.id,
      fileCount,
    })
  }
  const alerts = () =>
    [...memory.documents.values()].filter(
      (data) => data.action === MASS_CHANGE_ACTION
    )
  return { ...memory, deleted, alerts }
}

test("alerts once when a new device deletes many files", async () => {
  const { db, deleted, alerts } = account()
  deleted(stranger, 25)

  assert.equal(await raiseMassChangeAlert(db, "u1", stranger, Date.now()), true)
  deleted(stranger, 1)
  assert.equal(
    await raiseMassChangeAlert(db, "u1", stranger, Date.now()),
    false
  )

  const [alert, ...rest] = alerts()
  assert.equal(rest.length, 0)
  assert.equal(alert?.category, "security")
  assert.match(String(alert?.detail), /^25 files/)
  assert.ok(!("fileCount" in alert!))
})

test("adds up separate requests", async () => {
  const { db, deleted, alerts } = account()
  for (let i = 0; i < 20; i += 1) {
    deleted(stranger, 1)
    await raiseMassChangeAlert(db, "u1", stranger, Date.now())
  }
  assert.equal(alerts().length, 1)
})

test("does not alert for the owner's known device", async () => {
  const { db, deleted, alerts } = account()
  deleted(owner, 100)

  assert.equal(await raiseMassChangeAlert(db, "u1", owner, Date.now()), false)
  assert.equal(alerts().length, 0)
})

test("does not count old events or another device", async () => {
  const { db, deleted, alerts } = account()
  deleted(owner, 100)
  deleted(stranger, 19)
  const later = Date.now() + MASS_CHANGE_WINDOW_MS + 1000

  assert.equal(
    await raiseMassChangeAlert(db, "u1", stranger, Date.now()),
    false
  )
  assert.equal(await raiseMassChangeAlert(db, "u1", stranger, later), false)
  assert.equal(alerts().length, 0)
})

test("does not read events for a known device", async () => {
  const { db, deleted, reads } = account()
  deleted(owner, 100)
  await raiseMassChangeAlert(db, "u1", owner, Date.now())

  assert.equal(reads.events, 0)
})

test("does not read events again right after an alert", async () => {
  const { db, deleted, reads, alerts } = account()
  deleted(stranger, 25)
  const first = Date.now()
  await raiseMassChangeAlert(db, "u1", stranger, first)
  assert.equal(reads.events, 1)

  deleted(stranger, 1)
  await raiseMassChangeAlert(db, "u1", stranger, first + 1000)
  assert.equal(reads.events, 1)

  // Counting starts again once the window has passed.
  await raiseMassChangeAlert(
    db,
    "u1",
    stranger,
    first + MASS_CHANGE_WINDOW_MS + 1000
  )
  assert.equal(reads.events, 2)
  assert.equal(alerts().length, 1)
})

test("two requests at the same time raise one alert", async () => {
  const { db, deleted, reads, hooks, alerts } = account()
  deleted(stranger, 25)
  // Hold each request after reading events until both have, so that neither
  // can see the other's alert before its own transaction.
  let release = () => {}
  const bothRead = new Promise<void>((resolve) => (release = resolve))
  hooks.afterEventRead = () => {
    if (reads.events === 2) release()
    return bothRead
  }
  const now = Date.now()
  const raised = await Promise.all([
    raiseMassChangeAlert(db, "u1", stranger, now),
    raiseMassChangeAlert(db, "u1", stranger, now),
  ])

  // Both got past the early check, so only the one in the transaction helps.
  assert.equal(reads.events, 2)
  assert.deepEqual(raised.sort(), [false, true])
  assert.equal(alerts().length, 1)
})

test("respects the setting that turns alerts off", async () => {
  const { db, deleted, alerts } = account({ massAlerts: false })
  deleted(stranger, 100)

  assert.equal(
    await raiseMassChangeAlert(db, "u1", stranger, Date.now()),
    false
  )
  assert.equal(alerts().length, 0)
})

test("a failed check does not fail the request", async (t) => {
  const logged = t.mock.method(console, "error", () => {})
  const broken = {
    collection: () => {
      throw new Error("offline")
    },
  } as unknown as Firestore

  await checkForMassChange(broken, "u1", () => undefined)
  assert.equal(logged.mock.callCount(), 1)
})
