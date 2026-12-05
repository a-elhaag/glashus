import assert from "node:assert/strict"
import { test } from "node:test"
import type { DocumentReference, Firestore } from "firebase-admin/firestore"

import { assertInTrash, updateUnlessPurging } from "./trash.js"

type Data = Record<string, unknown>

function fileRecord(initial: Data | undefined) {
  const record = { data: initial }
  const transaction = {
    get: async () => ({ data: () => record.data }),
    set: (_ref: unknown, updates: Data) => {
      record.data = { ...record.data, ...updates }
    },
  }
  const db = {
    runTransaction: (run: (t: typeof transaction) => Promise<void>) =>
      run(transaction),
  } as unknown as Firestore
  const restore = () =>
    updateUnlessPurging(db, {} as DocumentReference, { trashedAt: null })
  return { record, restore }
}

test("restores a file the purge job has not started on", async () => {
  const { record, restore } = fileRecord({ trashedAt: "2026-11-01" })
  await restore()
  assert.equal(record.data?.trashedAt, null)
})

test("refuses to restore a file that is being purged", async () => {
  const { record, restore } = fileRecord({
    trashedAt: "2026-11-01",
    purgeStartedAt: "2026-12-05",
  })
  await assert.rejects(restore, { status: 409 })
  assert.equal(record.data?.trashedAt, "2026-11-01")
})

test("does not recreate a file that is already gone", async () => {
  const { record, restore } = fileRecord(undefined)
  await assert.rejects(restore, { status: 404 })
  assert.equal(record.data, undefined)
})

test("allows deleting forever only a file that is in Trash", () => {
  assert.doesNotThrow(() => assertInTrash({ trashedAt: "2026-11-01" }))
  assert.throws(() => assertInTrash({ trashedAt: null }), { status: 409 })
  assert.throws(() => assertInTrash({}), { status: 409 })
  assert.throws(() => assertInTrash(undefined), { status: 404 })
})
