import assert from "node:assert/strict"
import { test } from "node:test"
import { Writable } from "node:stream"
import type { Bucket } from "@google-cloud/storage"
import { createTemporaryDelivery } from "./temporary-delivery.js"

const content = async function* () { yield Buffer.from("test file") }

test("delivery uses unique object, no caching, and short read-only URL", async () => {
  const paths: string[] = []
  const bucket = { file(path: string) {
    paths.push(path)
    return {
      name: path,
      getMetadata: async () => [{ generation: "123" }],
      createWriteStream(options: Record<string, unknown>) {
        assert.deepEqual(options.preconditionOpts, { ifGenerationMatch: 0 })
        const metadata = options.metadata as Record<string, unknown>
        assert.equal(metadata.cacheControl, "private, no-store, max-age=0")
        assert.match(String(metadata.contentDisposition), /^attachment;/)
        return new Writable({ write(_chunk, _encoding, done) { done() } })
      },
      async getSignedUrl(options: Record<string, unknown>) {
        assert.equal(options.action, "read")
        assert.ok(Number(options.expires) <= Date.now() + 60_000)
        return ["https://example.invalid/signed"]
      },
    }
  } } as unknown as Bucket
  const schedule = async (task: { name: string; generation: string; expiresAt: number }) => {
    assert.equal(task.name, paths.at(-1))
    assert.equal(task.generation, "123")
    assert.ok(task.expiresAt > Date.now() + 60_000)
  }
  await createTemporaryDelivery(bucket, content(), "example.html", "text/html", true, undefined, schedule)
  await createTemporaryDelivery(bucket, content(), "example.html", "text/html", true, undefined, schedule)
  assert.notEqual(paths[0], paths[1])
  assert.match(paths[0]!, /^delivery\/[\da-f-]+$/)
})

test("queue failure prevents signing and removes the temporary file", async () => {
  let deleted = false
  const bucket = { file(name: string) { return {
    name,
    createWriteStream: () => new Writable({ write(_chunk, _encoding, done) { done() } }),
    getMetadata: async () => [{ generation: "123" }],
    getSignedUrl: () => { assert.fail("must not sign without cleanup task") },
    delete: async () => { deleted = true },
  } } } as unknown as Bucket
  await assert.rejects(createTemporaryDelivery(bucket, content(), "file.txt", "text/plain", false, undefined, async () => { throw new Error("queue unavailable") }), /queue unavailable/)
  assert.ok(deleted)
})

test("failed source is not signed and temporary object is cleaned up", async () => {
  let deleted = false
  const bucket = { file() { return {
    createWriteStream: () => new Writable({ write(_chunk, _encoding, done) { done() } }),
    getSignedUrl: () => { assert.fail("must not sign partial content") },
    delete: async () => { deleted = true },
  } } } as unknown as Bucket
  async function* failedSource() { yield Buffer.from("partial"); throw new Error("read failed") }
  await assert.rejects(createTemporaryDelivery(bucket, failedSource(), "file.txt", "text/plain"), /read failed/)
  assert.ok(deleted)
})
