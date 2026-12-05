// Calls the real preview route, with sign-in, Firestore, Storage and the
// preview service replaced by stand-ins. Needs --experimental-test-module-mocks.

import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { PREVIEW_MAX_SOURCE_BYTES } from "@workspace/schema"

type Data = Record<string, unknown>

Object.assign(process.env, {
  GCP_PROJECT_ID: "test",
  GCS_QUARANTINE_BUCKET: "q",
  GCS_CLEAN_BUCKET: "c",
  KMS_KEY_NAME: "k",
  PREVIEW_SERVICE_URL: "http://preview.invalid",
})

const documents = new Map<string, Data>()
let nextId = 0
const saved = new Set<string>()
const calls: string[] = []
let serviceStatus = 200
let duringConversion = () => {}

const snapshot = (path: string) => ({
  id: path.split("/").at(-1)!,
  exists: documents.has(path),
  data: () => documents.get(path),
})
function collection(path: string) {
  const query = {
    get: async () => {
      const docs = [...documents.keys()]
        .filter(
          (key) =>
            key.startsWith(`${path}/`) &&
            !key.slice(path.length + 1).includes("/")
        )
        .map(snapshot)
      return { docs, empty: docs.length === 0 }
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
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => snapshot(path),
    create: async (data: Data) => void documents.set(path, data),
  }
}

async function replace(specifier: string, exports: Data) {
  const real = await import(specifier)
  mock.module(new URL(specifier, import.meta.url).href, {
    namedExports: { ...real, ...exports },
  })
}
await replace("../core/firebase.ts", {
  getAdminDb: () => ({ collection }),
  getAdminAuth: () => ({ verifyIdToken: async (uid: string) => ({ uid }) }),
})
await replace("../core/storage.ts", {
  createDownloadSignedUrl: async (path: string) =>
    `https://storage.invalid/${path}`,
  previewExists: async (path: string) => saved.has(path),
  readCleanFile: async () => Buffer.from("PK office"),
  writePreview: async (path: string) => void saved.add(path),
  deletePreviews: async () => saved.clear(),
})
mock.method(globalThis, "fetch", async (url: URL) => {
  calls.push(String(url))
  duringConversion()
  return new Response("%PDF-", { status: serviceStatus })
})
const { app } = await import("../app.js")

const record = {
  name: "report.docx",
  folderId: null,
  mime: "application/octet-stream",
  size: 100,
  currentVersion: 1,
  scanStatus: "clean",
  trashedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
}
const FILE = "users/sara/files/f1"
const PDF = "users/sara/previews/f1/1.pdf"
const change = (data: Data) => documents.set(FILE, { ...record, ...data })

const preview = (user = "sara") =>
  app.request("/v1/files/f1/preview-pdf", {
    method: "POST",
    headers: { authorization: `Bearer ${user}` },
  })

beforeEach(() => {
  documents.clear()
  saved.clear()
  calls.length = 0
  serviceStatus = 200
  duringConversion = () => {}
  change({})
})

test("converts once, saves the PDF and reuses it", async () => {
  for (let i = 0; i < 2; i++) {
    const response = await preview()
    assert.equal(response.status, 200)
    const body = (await response.json()) as { previewUrl: string }
    assert.equal(body.previewUrl, `https://storage.invalid/${PDF}`)
  }
  assert.deepEqual(calls, ["http://preview.invalid/convert?type=docx"])
  assert.deepEqual([...saved], [PDF])
  // Previews are not counted against the download cap.
  assert.ok(![...documents.keys()].some((key) => key.startsWith("usage/")))
})

test("makes a new PDF for a new version", async () => {
  await preview()
  change({ currentVersion: 2 })
  await preview()
  assert.equal(calls.length, 2)
  assert.ok(saved.has("users/sara/previews/f1/2.pdf"))
})

test("gives another user nothing", async () => {
  assert.equal((await preview("omar")).status, 404)
  assert.equal(calls.length, 0)
})

test("refuses files that may not be previewed, without converting", async () => {
  documents.set("users/sara/folders/safe", { name: "Safe", vault: true })
  documents.set("users/sara/folders/in", { name: "In", parentId: "safe" })
  const cases: [Data, number][] = [
    [{ scanStatus: "quarantined" }, 403],
    [{ scanStatus: "blocked" }, 403],
    [{ trashedAt: "2026-12-02T00:00:00.000Z" }, 403],
    [{ folderId: "safe" }, 403],
    [{ folderId: "in" }, 403],
    [{ name: "photo.png" }, 415],
    [{ size: PREVIEW_MAX_SOURCE_BYTES + 1 }, 413],
  ]
  for (const [data, status] of cases) {
    change(data)
    assert.equal((await preview()).status, status, JSON.stringify(data))
  }
  assert.equal(calls.length, 0)
})

test("saves nothing when the service fails", async () => {
  for (const [from, to] of [
    [422, 415],
    [413, 413],
    [504, 503],
    [500, 503],
  ] as const) {
    serviceStatus = from
    assert.equal((await preview()).status, to)
  }
  assert.equal(saved.size, 0)
})

test("saves nothing if the file changes during conversion", async () => {
  duringConversion = () => change({ currentVersion: 2 })
  assert.equal((await preview()).status, 409)
  assert.equal(saved.size, 0)
})
