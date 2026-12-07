import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdir, writeFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { afterEach, test } from "node:test"

import type { Finding } from "../src/findings.js"
import {
  createScannerServer,
  parseQuarantinePath,
  parseStorageEvent,
  type FileMeta,
  type FileStatusStore,
  type QuarantineStorage,
  type ScannerServerDeps,
} from "../src/server.js"

const FINDING: Finding = {
  id: "fnd_1",
  type: "IBAN",
  location: "Line 1",
  maskedValue: "DE89 •••• 3000",
  detector: "dlp",
  safe: false,
}

const workFolders = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith("scanner-event-"))

interface FakeHarness {
  deps: ScannerServerDeps
  quarantineObjects: Map<string, Buffer>
  cleanObjects: Map<string, Buffer>
  deletedObjects: string[]
  blockedCalls: Parameters<FileStatusStore["markBlocked"]>[0][]
  cleanCalls: Parameters<FileStatusStore["markClean"]>[0][]
  savedFindings: Finding[][]
  inspectedTexts: string[]
}

function createHarness(
  options: {
    files?: Record<string, FileMeta>
    quarantine?: Record<string, Buffer>
    scanFile?: ScannerServerDeps["scanServices"]["scanFile"]
    scanText?: ScannerServerDeps["scanServices"]["scanText"]
  } = {}
): FakeHarness {
  const files = new Map(Object.entries(options.files ?? {}))
  const quarantineObjects = new Map(Object.entries(options.quarantine ?? {}))
  const cleanObjects = new Map<string, Buffer>()
  const deletedObjects: string[] = []
  const blockedCalls: Parameters<FileStatusStore["markBlocked"]>[0][] = []
  const cleanCalls: Parameters<FileStatusStore["markClean"]>[0][] = []
  const savedFindings: Finding[][] = []
  const inspectedTexts: string[] = []

  const storage: QuarantineStorage = {
    async downloadToFile(bucket, objectName, destinationPath) {
      const content = quarantineObjects.get(`${bucket}/${objectName}`)
      if (!content) return "not_found"
      await writeFile(destinationPath, content)
      return "ok"
    },
    async deleteObject(bucket, objectName) {
      const key = `${bucket}/${objectName}`
      deletedObjects.push(key)
      quarantineObjects.delete(key)
    },
    async promoteToClean(
      sourceBucket,
      sourceObject,
      cleanBucket,
      uid,
      fileId,
      sha256
    ) {
      const srcKey = `${sourceBucket}/${sourceObject}`
      const content = quarantineObjects.get(srcKey)
      assert.ok(content, `Expected source object ${srcKey}`)
      cleanObjects.set(`${cleanBucket}/users/${uid}/files/${fileId}`, content)
      cleanObjects.set(`${cleanBucket}/users/${uid}/chunks/${sha256}`, content)
      quarantineObjects.delete(srcKey)
    },
  }

  const fileStore: FileStatusStore = {
    async getFile(uid, fileId) {
      return files.get(`${uid}/${fileId}`) ?? null
    },
    async markBlocked(input) {
      blockedCalls.push(input)
    },
    async markClean(input) {
      cleanCalls.push(input)
    },
  }

  const deps: ScannerServerDeps = {
    quarantineBucket: "glashus-quarantine",
    cleanBucket: "glashus-clean",
    storage,
    fileStore,
    now: () => "2026-12-07T12:00:00.000Z",
    scanServices: {
      scanFile: options.scanFile ?? (async () => ({ status: "clean" })),
      scanText:
        options.scanText ??
        (async (text) => {
          inspectedTexts.push(text)
          return [FINDING]
        }),
      store: () => ({
        async update(_uid, _fileId, change) {
          savedFindings.push(change([]).write)
        },
      }),
    },
  }

  return {
    deps,
    quarantineObjects,
    cleanObjects,
    deletedObjects,
    blockedCalls,
    cleanCalls,
    savedFindings,
    inspectedTexts,
  }
}

async function startServer(deps: ScannerServerDeps) {
  const server = createScannerServer(deps)
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

test("parseQuarantinePath parses initial and version quarantine paths", () => {
  assert.deepEqual(parseQuarantinePath("users/u1/quarantine/f1"), {
    uid: "u1",
    fileId: "f1",
    isVersionUpload: false,
  })
  assert.deepEqual(parseQuarantinePath("users/u1/quarantine/f1-next"), {
    uid: "u1",
    fileId: "f1",
    isVersionUpload: true,
  })
  assert.equal(parseQuarantinePath("users/u1/files/f1"), null)
  assert.equal(parseQuarantinePath("users/../quarantine/f1"), null)
  assert.equal(parseQuarantinePath("other/u1/quarantine/f1"), null)
})

test("parseStorageEvent handles binary, structured, and Pub/Sub CloudEvents", () => {
  const binary = parseStorageEvent(
    { "ce-type": "google.cloud.storage.object.v1.finalized" },
    Buffer.from(JSON.stringify({ bucket: "q", name: "users/u1/quarantine/f1" }))
  )
  assert.deepEqual(binary, {
    kind: "event",
    event: { bucket: "q", name: "users/u1/quarantine/f1" },
  })

  const structured = parseStorageEvent(
    { "content-type": "application/cloudevents+json" },
    Buffer.from(
      JSON.stringify({
        specversion: "1.0",
        type: "google.cloud.storage.object.v1.finalized",
        data: { bucket: "q", name: "users/u1/quarantine/f1" },
      })
    )
  )
  assert.deepEqual(structured, {
    kind: "event",
    event: { bucket: "q", name: "users/u1/quarantine/f1" },
  })

  const pubsubData = Buffer.from(
    JSON.stringify({ bucket: "q", name: "users/u1/quarantine/f1" })
  ).toString("base64")
  const pubsub = parseStorageEvent(
    {},
    Buffer.from(
      JSON.stringify({
        message: {
          data: pubsubData,
          attributes: { eventType: "OBJECT_FINALIZE" },
        },
      })
    )
  )
  assert.deepEqual(pubsub, {
    kind: "event",
    event: { bucket: "q", name: "users/u1/quarantine/f1" },
  })

  const ignored = parseStorageEvent(
    { "ce-type": "google.cloud.storage.object.v1.deleted" },
    Buffer.from(JSON.stringify({ bucket: "q", name: "users/u1/quarantine/f1" }))
  )
  assert.equal(ignored.kind, "ignore")

  assert.equal(parseStorageEvent({}, Buffer.from("not-json")).kind, "invalid")
})

test("answers health check and 404s unknown routes", async () => {
  const { deps } = createHarness()
  const srv = await startServer(deps)
  cleanups.push(srv.close)

  const health = await fetch(`${srv.base}/health`)
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: "ok" })

  assert.equal((await fetch(`${srv.base}/unknown`)).status, 404)
  assert.equal(
    (await fetch(`${srv.base}/`, { method: "GET" })).status,
    404
  )
})

test("promotes clean quarantine file, saves DLP findings, and updates Firestore", async () => {
  const payload = Buffer.from("iban: DE89370400440532013000")
  const expectedSha = createHash("sha256").update(payload).digest("hex")
  const harness = createHarness({
    files: { "u1/f1": { name: "notes.txt", currentVersion: 1 } },
    quarantine: { "glashus-quarantine/users/u1/quarantine/f1": payload },
  })
  const srv = await startServer(harness.deps)
  cleanups.push(srv.close)

  const earlier = await workFolders()
  const response = await fetch(`${srv.base}/`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "ce-type": "google.cloud.storage.object.v1.finalized",
    },
    body: JSON.stringify({
      bucket: "glashus-quarantine",
      name: "users/u1/quarantine/f1",
    }),
  })

  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body, {
    status: "clean",
    uid: "u1",
    fileId: "f1",
    version: 1,
    sha256: expectedSha,
    size: payload.length,
  })

  assert.equal(
    harness.quarantineObjects.has("glashus-quarantine/users/u1/quarantine/f1"),
    false
  )
  assert.deepEqual(
    harness.cleanObjects.get("glashus-clean/users/u1/files/f1"),
    payload
  )
  assert.deepEqual(
    harness.cleanObjects.get(`glashus-clean/users/u1/chunks/${expectedSha}`),
    payload
  )
  assert.deepEqual(harness.inspectedTexts, [payload.toString("utf8")])
  assert.deepEqual(harness.savedFindings, [[FINDING]])
  assert.deepEqual(harness.cleanCalls, [
    {
      uid: "u1",
      fileId: "f1",
      isVersionUpload: false,
      version: 1,
      size: payload.length,
      sha256: expectedSha,
      findingCount: 1,
      fileName: "notes.txt",
      now: "2026-12-07T12:00:00.000Z",
    },
  ])
  assert.deepEqual(harness.blockedCalls, [])
  assert.deepEqual(await workFolders(), earlier)
})

test("deletes blocked quarantine object, skips DLP, and records security audit", async () => {
  const payload = Buffer.from("eicar-test-payload")
  const expectedSha = createHash("sha256").update(payload).digest("hex")
  const harness = createHarness({
    files: { "u1/f1": { name: "bad.exe", currentVersion: 1 } },
    quarantine: { "glashus-quarantine/users/u1/quarantine/f1": payload },
    scanFile: async () => ({ status: "blocked", signature: "Eicar-Signature" }),
  })
  const srv = await startServer(harness.deps)
  cleanups.push(srv.close)

  const response = await fetch(`${srv.base}/`, {
    method: "POST",
    headers: { "content-type": "application/cloudevents+json" },
    body: JSON.stringify({
      specversion: "1.0",
      type: "google.cloud.storage.object.v1.finalized",
      data: {
        bucket: "glashus-quarantine",
        name: "users/u1/quarantine/f1",
      },
    }),
  })

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    status: "blocked",
    uid: "u1",
    fileId: "f1",
    signature: "Eicar-Signature",
  })

  assert.deepEqual(harness.deletedObjects, [
    "glashus-quarantine/users/u1/quarantine/f1",
  ])
  assert.equal(harness.cleanObjects.size, 0)
  assert.deepEqual(harness.inspectedTexts, [])
  assert.deepEqual(harness.cleanCalls, [])
  assert.deepEqual(harness.blockedCalls, [
    {
      uid: "u1",
      fileId: "f1",
      isVersionUpload: false,
      size: payload.length,
      sha256: expectedSha,
      signature: "Eicar-Signature",
      fileName: "bad.exe",
      now: "2026-12-07T12:00:00.000Z",
    },
  ])
})

test("handles Pub/Sub-wrapped version uploads (-next)", async () => {
  const payload = Buffer.from("updated version")
  const harness = createHarness({
    files: { "u1/f1": { name: "doc.txt", currentVersion: 2 } },
    quarantine: { "glashus-quarantine/users/u1/quarantine/f1-next": payload },
  })
  const srv = await startServer(harness.deps)
  cleanups.push(srv.close)

  const encoded = Buffer.from(
    JSON.stringify({
      bucket: "glashus-quarantine",
      name: "users/u1/quarantine/f1-next",
    })
  ).toString("base64")

  const response = await fetch(`${srv.base}/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message: {
        data: encoded,
        attributes: { eventType: "OBJECT_FINALIZE" },
      },
    }),
  })

  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.status, "clean")
  assert.equal(body.version, 3)
  assert.equal(harness.cleanCalls[0]?.isVersionUpload, true)
  assert.equal(harness.cleanCalls[0]?.version, 3)
})

test("ignores non-quarantine paths, wrong buckets, and missing objects", async () => {
  const harness = createHarness({
    files: { "u1/f1": { name: "doc.txt", currentVersion: 1 } },
  })
  const srv = await startServer(harness.deps)
  cleanups.push(srv.close)

  const wrongBucket = await fetch(`${srv.base}/`, {
    method: "POST",
    body: JSON.stringify({
      bucket: "other-bucket",
      name: "users/u1/quarantine/f1",
    }),
  })
  assert.equal(wrongBucket.status, 200)
  assert.equal((await wrongBucket.json()).status, "ignored")

  const nonQuarantine = await fetch(`${srv.base}/`, {
    method: "POST",
    body: JSON.stringify({
      bucket: "glashus-quarantine",
      name: "users/u1/other/f1",
    }),
  })
  assert.equal(nonQuarantine.status, 200)
  assert.equal((await nonQuarantine.json()).status, "ignored")

  const missingObject = await fetch(`${srv.base}/`, {
    method: "POST",
    body: JSON.stringify({
      bucket: "glashus-quarantine",
      name: "users/u1/quarantine/f1",
    }),
  })
  assert.equal(missingObject.status, 200)
  assert.equal((await missingObject.json()).status, "ignored")
})

test("returns 400 on malformed payloads and 500 when scanner fails", async (t) => {
  t.mock.method(console, "error", () => {})
  const payload = Buffer.from("hello")
  const harness = createHarness({
    files: { "u1/f1": { name: "doc.txt", currentVersion: 1 } },
    quarantine: { "glashus-quarantine/users/u1/quarantine/f1": payload },
    scanFile: async () => {
      throw new Error("clamd unavailable")
    },
  })
  const srv = await startServer(harness.deps)
  cleanups.push(srv.close)

  const badJson = await fetch(`${srv.base}/`, {
    method: "POST",
    body: "{bad",
  })
  assert.equal(badJson.status, 400)

  const earlier = await workFolders()
  const scanFailure = await fetch(`${srv.base}/`, {
    method: "POST",
    body: JSON.stringify({
      bucket: "glashus-quarantine",
      name: "users/u1/quarantine/f1",
    }),
  })
  assert.equal(scanFailure.status, 500)
  assert.equal(
    harness.quarantineObjects.has("glashus-quarantine/users/u1/quarantine/f1"),
    true
  )
  assert.deepEqual(harness.cleanCalls, [])
  assert.deepEqual(harness.blockedCalls, [])
  assert.deepEqual(await workFolders(), earlier)
})
