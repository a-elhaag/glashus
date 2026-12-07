import assert from "node:assert/strict"
import { test } from "node:test"
import type { Bucket } from "@google-cloud/storage"
import { deleteExpiredDelivery, parseDeliveryDeletion } from "./delivery-cleanup.js"

test("cleanup only deletes the specified expired delivery generation", async () => {
  const now = Date.now()
  const task = parseDeliveryDeletion({ name: "delivery/12345678-1234-1234-1234-123456789abc", generation: "123", expiresAt: now - 1000 })
  let deleted = false
  const bucket = { file(name: string, options: Record<string, unknown>) {
    assert.equal(name, task.name)
    assert.equal(options.generation, 123)
    return { getMetadata: async () => [{ generation: "123", metadata: { deliveryExpiresAt: new Date(task.expiresAt).toISOString() } }], delete: async (options: Record<string, unknown>) => { assert.equal(options.ifGenerationMatch, 123); deleted = true } }
  } } as unknown as Bucket
  await assert.rejects(deleteExpiredDelivery(bucket, task, now - 2000), /not expired/)
  assert.equal(deleted, false)
  await deleteExpiredDelivery(bucket, task, now)
  assert.equal(deleted, true)
  assert.throws(() => parseDeliveryDeletion({ ...task, name: "users/other/files/private" }))
})

test("already-deleted task is idempotent", async () => {
  const task = parseDeliveryDeletion({ name: "delivery/12345678-1234-1234-1234-123456789abc", generation: "123", expiresAt: Date.now() - 1000 })
  const bucket = { file: () => ({ getMetadata: async () => { throw Object.assign(new Error("missing"), { code: 404 }) } }) } as unknown as Bucket
  await deleteExpiredDelivery(bucket, task)
})
