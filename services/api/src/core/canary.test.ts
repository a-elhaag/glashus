import assert from "node:assert/strict"
import { test } from "node:test"
import type { Firestore } from "firebase-admin/firestore"
import { CanaryTriggerSchema } from "@workspace/schema"

import {
  CANARY_REPEAT_WINDOW_MS,
  CANARY_TRIGGER_ACTION,
  checkCanaryOpen,
  recordCanaryOpen,
  withoutBaitFiles,
} from "./canary.js"

type Data = Record<string, unknown>

/** Just enough of Firestore: documents kept by path. */
function memoryDb() {
  const documents = new Map<string, Data>()
  let nextId = 0
  const document = (path: string) => ({
    path,
    id: path.split("/").at(-1)!,
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => ({ data: () => documents.get(path) }),
  })
  const collection = (path: string) => ({
    doc: (id = `auto${(nextId += 1)}`) => document(`${path}/${id}`),
    where: (field: string, _operator: "==", value: string) => ({
      get: async () => ({
        docs: [...documents]
          .filter(
            ([key, data]) => key.startsWith(`${path}/`) && data[field] === value
          )
          .map(([key, data]) => ({ ref: document(key), data: () => data })),
      }),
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

  return { db, documents }
}

/** A user with one canary on the file "bait". */
function account({ status = "armed", profile = {} as Data } = {}) {
  const memory = memoryDb()
  memory.documents.set("users/u1", profile)
  memory.documents.set("canaries/c1", {
    ownerUid: "u1",
    fileId: "bait",
    name: "passwords.txt",
    status,
  })
  const under = (prefix: string) =>
    [...memory.documents]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, data]) => ({ id: key.split("/").at(-1), ...data }) as Data)
  return {
    ...memory,
    canary: () => memory.documents.get("canaries/c1")!,
    history: () => under("canaryHistory/u1/triggers/"),
    alerts: () =>
      under("audit/u1/events/").filter(
        (event) => event.action === CANARY_TRIGGER_ACTION
      ),
  }
}

const now = Date.parse("2026-12-05T10:00:00.000Z")
const source = "Chrome on Windows"

test("opening the bait triggers the canary and alerts", async () => {
  const { db, canary, history, alerts } = account()

  assert.equal(await recordCanaryOpen(db, "u1", "bait", source, now), true)

  assert.equal(canary().status, "triggered")
  assert.equal(canary().lastTriggeredAt, "2026-12-05T10:00:00.000Z")
  const [row, ...rest] = history()
  assert.equal(rest.length, 0)
  assert.equal(CanaryTriggerSchema.parse(row).result, "alert_sent")
  assert.equal(alerts().length, 1)
  assert.equal(alerts()[0]!.category, "security")
})

test("ignores other files and other users", async () => {
  const { db, canary, history } = account()

  assert.equal(await recordCanaryOpen(db, "u1", "other", source, now), false)
  assert.equal(await recordCanaryOpen(db, "u2", "bait", source, now), false)
  assert.equal(canary().status, "armed")
  assert.equal(history().length, 0)
})

test("an open soon after an alert is only added to the history", async () => {
  const { db, history, alerts } = account()
  await recordCanaryOpen(db, "u1", "bait", source, now)

  assert.equal(
    await recordCanaryOpen(db, "u1", "bait", source, now + 1000),
    false
  )
  assert.equal(history().length, 2)
  assert.equal(alerts().length, 1)

  const later = now + CANARY_REPEAT_WINDOW_MS
  assert.equal(await recordCanaryOpen(db, "u1", "bait", source, later), true)
  assert.equal(alerts().length, 2)
})

test("arming again alerts on the next open", async () => {
  const { db, canary, alerts } = account()
  await recordCanaryOpen(db, "u1", "bait", source, now)
  canary().status = "armed"

  assert.equal(
    await recordCanaryOpen(db, "u1", "bait", source, now + 1000),
    true
  )
  assert.equal(alerts().length, 2)
})

test("opens that arrive together raise one alert", async () => {
  const { db, history, alerts } = account()

  const raised = await Promise.all([
    recordCanaryOpen(db, "u1", "bait", source, now),
    recordCanaryOpen(db, "u1", "bait", source, now),
  ])

  assert.deepEqual(raised.sort(), [false, true])
  assert.equal(history().length, 2)
  assert.equal(alerts().length, 1)
})

test("a paused canary does not alert and stays paused", async () => {
  const { db, canary, history, alerts } = account({ status: "paused" })

  assert.equal(await recordCanaryOpen(db, "u1", "bait", source, now), false)
  assert.equal(canary().status, "paused")
  assert.equal(history()[0]!.result, "ignored")
  assert.equal(alerts().length, 0)
})

test("with alerts turned off the open is still recorded", async () => {
  const { db, canary, history, alerts } = account({
    profile: { canaryAlerts: false },
  })

  assert.equal(await recordCanaryOpen(db, "u1", "bait", source, now), false)
  assert.equal(canary().status, "triggered")
  assert.equal(history()[0]!.result, "ignored")
  assert.equal(alerts().length, 0)
})

test("a failed check does not fail the request", async (t) => {
  const logged = t.mock.method(console, "error", () => {})
  const broken = {
    collection: () => {
      throw new Error("offline")
    },
  } as unknown as Firestore

  await checkCanaryOpen(broken, "u1", "bait", source)
  assert.equal(logged.mock.callCount(), 1)
})

test("leaves the user's bait files out of what the AI reads", async () => {
  const { db } = account()
  const files = [{ id: "bait" }, { id: "notes" }]

  assert.deepEqual(await withoutBaitFiles(db, "u1", files), [{ id: "notes" }])
  assert.deepEqual(await withoutBaitFiles(db, "u2", files), files)
})

test("works out the source only for bait", async () => {
  const { db, history } = account()
  let asked = 0
  const describe = async () => {
    asked += 1
    return source
  }

  await recordCanaryOpen(db, "u1", "other", describe, now)
  assert.equal(asked, 0)
  await recordCanaryOpen(db, "u1", "bait", describe, now)
  assert.equal(asked, 1)
  assert.equal(history()[0]!.source, source)
})
