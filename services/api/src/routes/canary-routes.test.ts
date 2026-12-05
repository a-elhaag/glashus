// Calls the real routes, with sign-in, Firestore, Storage and Sensitive Data
// Protection replaced by stand-ins. Needs --experimental-test-module-mocks.

import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"

type Data = Record<string, unknown>

/** Documents kept by path, with just the parts of Firestore these routes use. */
const documents = new Map<string, Data>()
let nextId = 0

type Ref = ReturnType<typeof document>

function snapshot(path: string) {
  return {
    id: path.split("/").at(-1)!,
    exists: documents.has(path),
    data: () => documents.get(path),
    ref: document(path),
  }
}

function query(path: string, keep: (data: Data) => boolean) {
  return {
    get: async () => {
      const docs = [...documents]
        .filter(
          ([key, data]) =>
            key.startsWith(`${path}/`) &&
            !key.slice(path.length + 1).includes("/") &&
            keep(data)
        )
        .map(([key]) => snapshot(key))
      return { docs, empty: docs.length === 0, size: docs.length }
    },
  }
}

function collection(path: string) {
  return {
    ...query(path, () => true),
    doc: (id = `auto${(nextId += 1)}`) => document(`${path}/${id}`),
    where: (field: string, operator: "==" | ">=", value: string) =>
      query(path, (data) =>
        operator === "==" ? data[field] === value : String(data[field]) >= value
      ),
    limit: () => query(path, () => true),
  }
}

const write = (path: string, data: Data, merge: boolean) =>
  void documents.set(path, merge ? { ...documents.get(path), ...data } : data)

function document(path: string) {
  return {
    id: path.split("/").at(-1)!,
    path,
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => snapshot(path),
    set: async (data: Data, options?: { merge?: boolean }) =>
      write(path, data, options?.merge === true),
    update: async (data: Data) => write(path, data, true),
    create: async (data: Data) => write(path, data, false),
  }
}

/** Used for both batches and transactions: writes happen at once. */
const writer = {
  get: (target: { get: () => Promise<unknown> }) => target.get(),
  set: (ref: Ref, data: Data, options?: { merge?: boolean }) =>
    write(ref.path, data, options?.merge === true),
  create: (ref: Ref, data: Data) => write(ref.path, data, false),
  update: (ref: Ref, data: Data) => write(ref.path, data, true),
  delete: (ref: Ref) => void documents.delete(ref.path),
  commit: async () => {},
}

const db = {
  collection,
  batch: () => writer,
  runTransaction: <T>(run: (tx: typeof writer) => Promise<T>) => run(writer),
}

/** The ids of the files whose content was read from storage. */
const contentReads: string[] = []
let storedContent: Buffer = Buffer.alloc(0)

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
  writeFileToClean: async (_uid: string, _id: string, content: Buffer) => {
    storedContent = content
  },
  readCleanSample: async (_uid: string, fileId: string) => {
    contentReads.push(fileId)
    if (storedContent.length === 0) throw new Error("not stored")
    return { sample: storedContent, contentType: "text/plain" }
  },
})
await replace("../core/export-dlp.ts", { inspectExportText: async () => [] })

const { app } = await import("../app.js")

const browser = "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36"

function post(path: string, body?: unknown) {
  return app.request(path, {
    method: "POST",
    headers: {
      authorization: "Bearer test",
      "content-type": "application/json",
      "user-agent": browser,
    },
    body: JSON.stringify(body ?? {}),
  })
}

const under = (prefix: string) =>
  [...documents]
    .filter(([key]) => key.startsWith(prefix))
    .map(([, data]) => data)
const history = () => under("canaryHistory/u1/triggers/")
const alerts = () =>
  under("audit/u1/events/").filter((event) => event.action === "canary.trigger")

beforeEach(() => {
  documents.clear()
  contentReads.length = 0
  storedContent = Buffer.alloc(0)
  documents.set("users/u1", { aiMode: "allow" })
})

/** Arms a canary through the API and returns its records. */
async function arm(folderId: string | null = null) {
  const response = await post("/v1/canaries", {
    name: "passwords.txt",
    folderId,
  })
  assert.equal(response.status, 201)
  const canary = (await response.json()) as { id: string; fileId: string }
  return {
    fileId: canary.fileId,
    record: () => documents.get(`canaries/${canary.id}`)!,
  }
}

test("arming a canary stores a file that can be opened", async () => {
  const { fileId, record } = await arm()

  const file = documents.get(`users/u1/files/${fileId}`)!
  assert.equal(file.scanStatus, "clean")
  assert.equal(file.size, storedContent.length)
  assert.equal(record().status, "armed")
})

test("previewing the bait raises an alert", async () => {
  const { fileId, record } = await arm()

  const response = await post(`/v1/files/${fileId}/download-url?inline=true`)

  assert.equal(response.status, 200)
  assert.equal(record().status, "triggered")
  assert.equal(history()[0]!.source, "New device · Chrome on Windows · preview")
  assert.equal(alerts().length, 1)
})

test("downloading another file raises nothing", async () => {
  const { fileId, record } = await arm()
  documents.set("users/u1/files/notes", {
    ...documents.get(`users/u1/files/${fileId}`),
    name: "notes.txt",
  })

  const response = await post("/v1/files/notes/download-url")

  assert.equal(response.status, 200)
  assert.equal(record().status, "armed")
  assert.equal(history().length, 0)
})

test("a download through a share link raises an alert", async () => {
  const { fileId } = await arm()
  documents.set("shares/s1", {
    ownerUid: "u1",
    fileId,
    fileName: "passwords.txt",
    fileSize: 10,
    audience: "anyone",
  })

  const response = await post("/v1/public/shares/s1/unlock")

  assert.equal(response.status, 200)
  assert.equal(
    history()[0]!.source,
    "Share link · Chrome on Windows · download"
  )
  assert.equal(alerts().length, 1)
})

test("an AI-safe export of the bait raises an alert", async () => {
  const { fileId } = await arm()

  const response = await post("/v1/ai-safe-export", { fileIds: [fileId] })

  assert.equal(response.status, 200)
  assert.match(String(history()[0]!.source), /AI-safe export$/)
  assert.equal(alerts().length, 1)
})

test("asking the AI never reads the bait", async () => {
  documents.set("users/u1/folders/work", { name: "Work", aiConsent: "allow" })
  const { fileId } = await arm("work")
  documents.set("users/u1/files/notes", {
    ...documents.get(`users/u1/files/${fileId}`),
    name: "notes.txt",
  })
  // Reading fails, so the request stops before any model is called.
  storedContent = Buffer.alloc(0)

  const response = await post("/v1/ai/ask", {
    question: "Summarize",
    folderId: "work",
  })

  assert.equal(response.status, 200)
  assert.deepEqual(contentReads, ["notes"])
  assert.equal(alerts().length, 0)
})
