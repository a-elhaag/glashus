// Calls the real export routes, with sign-in, Firestore and Storage replaced by
// stand-ins. Needs --experimental-test-module-mocks.

import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { FREE_MONTHLY_DOWNLOAD_CAP_BYTES } from "@workspace/schema"

type Data = Record<string, unknown>

const documents = new Map<string, Data>()
let nextId = 0

const snapshot = (path: string) => ({
  id: path.split("/").at(-1)!,
  exists: documents.has(path),
  data: () => documents.get(path),
})
const children = (path: string) =>
  [...documents.keys()].filter(
    (key) =>
      key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes("/")
  )
function collection(path: string) {
  const query = {
    get: async () => {
      const docs = children(path).map(snapshot)
      return { docs, empty: docs.length === 0, size: docs.length }
    },
  }
  return {
    ...query,
    where: () => query,
    doc: (id = `auto${(nextId += 1)}`) => document(`${path}/${id}`),
  }
}
function document(path: string) {
  return {
    id: path.split("/").at(-1)!,
    path,
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => snapshot(path),
    set: async (data: Data) => void documents.set(path, data),
    create: async (data: Data) => void documents.set(path, data),
  }
}
type Ref = ReturnType<typeof document>
const merge = (ref: Ref, data: Data) =>
  void documents.set(ref.path, { ...documents.get(ref.path), ...data })
const transaction = {
  get: (ref: Ref) => ref.get(),
  set: merge,
  update: merge,
  create: merge,
}
const db = {
  collection,
  runTransaction: <T>(run: (tx: typeof transaction) => Promise<T>) =>
    run(transaction),
}

async function replace(specifier: string, exports: Data) {
  const real = await import(specifier)
  mock.module(new URL(specifier, import.meta.url).href, {
    namedExports: { ...real, ...exports },
  })
}
await replace("../core/firebase.ts", {
  getAdminDb: () => db,
  getAdminAuth: () => ({ verifyIdToken: async () => ({ uid: "u1" }) }),
})
await replace("../core/storage.ts", {
  createDownloadSignedUrl: async () => "https://storage.invalid/signed",
})
const { app } = await import("../app.js")

function post(path: string, body?: unknown) {
  return app.request(path, {
    method: "POST",
    headers: {
      authorization: "Bearer test",
      "content-type": "application/json",
    },
    body: JSON.stringify(body ?? {}),
  })
}

const record = {
  folderId: null,
  mime: "text/plain",
  size: 100,
  currentVersion: 1,
  scanStatus: "clean",
  exposure: "private",
  trashedAt: null,
  purgeAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
}
const used = () =>
  [...documents].find(([key]) => key.startsWith("usage/u1/months/"))?.[1]
    .downloadBytes
const events = () =>
  [...documents.keys()].filter((key) => key.startsWith("audit/u1/events/"))

beforeEach(() => {
  documents.clear()
  documents.set("users/u1", {})
  documents.set("users/u1/files/a", { ...record, name: "a.txt" })
  documents.set("users/u1/files/b", { ...record, name: "b.txt", size: 50 })
  documents.set("users/u1/files/bin", {
    ...record,
    name: "bin.txt",
    trashedAt: "2026-12-02T00:00:00.000Z",
  })
  documents.set("users/u1/files/bad", {
    ...record,
    name: "bad.txt",
    scanStatus: "blocked",
  })
})

async function start() {
  const response = await post("/v1/export/files")
  assert.equal(response.status, 200)
  return (await response.json()) as {
    exportId: string
    totalBytes: number
    skippedCount: number
    files: { fileId: string }[]
  }
}

test("counts the total once and writes one log entry", async () => {
  const result = await start()

  assert.deepEqual(
    result.files.map((file) => file.fileId),
    ["a", "b"]
  )
  assert.equal(result.totalBytes, 150)
  assert.equal(result.skippedCount, 1)
  for (const { fileId } of result.files) {
    const response = await post(`/v1/export/files/${result.exportId}/url`, {
      fileId,
    })
    assert.equal(response.status, 200)
  }
  assert.equal(used(), 150)
  assert.equal(events().length, 1)
})

test("refuses the whole export when it does not fit the cap", async () => {
  const month = new Date().toISOString().slice(0, 7)
  documents.set(`usage/u1/months/${month}`, {
    downloadBytes: FREE_MONTHLY_DOWNLOAD_CAP_BYTES - 120,
  })

  const response = await post("/v1/export/files")

  assert.equal(response.status, 429)
  assert.equal(used(), FREE_MONTHLY_DOWNLOAD_CAP_BYTES - 120)
  assert.equal(events().length, 0)
})

test("gives each counted file only once, and nothing else", async () => {
  const { exportId } = await start()
  const url = (fileId: string) =>
    post(`/v1/export/files/${exportId}/url`, { fileId })

  assert.equal((await url("a")).status, 200)
  assert.equal((await url("a")).status, 409)
  assert.equal((await url("bin")).status, 409)
  documents.set("users/u1/files/b", { ...record, name: "b.txt", size: 999 })
  assert.equal((await url("b")).status, 409)
})

test("refuses an expired or unknown export", async () => {
  const { exportId } = await start()
  documents.set(`users/u1/exports/${exportId}`, {
    expiresAt: "2020-01-01T00:00:00.000Z",
    pending: { a: 100 },
  })

  for (const id of [exportId, "nothing"]) {
    const response = await post(`/v1/export/files/${id}/url`, { fileId: "a" })
    assert.equal(response.status, 404)
  }
})

test("excludes canary bait files from ZIP export", async () => {
  documents.set("canaries/c1", {
    ownerUid: "u1",
    fileId: "a",
    status: "armed",
  })

  const result = await start()

  assert.deepEqual(
    result.files.map((file) => file.fileId),
    ["b"]
  )
  assert.equal(result.totalBytes, 50)
  assert.equal(result.skippedCount, 1)
})
