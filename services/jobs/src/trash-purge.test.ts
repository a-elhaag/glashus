import assert from "node:assert/strict"
import test from "node:test"

import {
  findExpiredTrashFiles,
  isExpiredTrash,
  purgeTrashFile,
  runTrashPurgeJob,
  type PurgeCleanBucket,
  type PurgeFirestore,
} from "./trash-purge.js"
import type { CleanupBucket, CleanupDocRef } from "./version-cleanup.js"

type Data = Record<string, unknown>
type Ref = CleanupDocRef & { path: string }

const now = new Date("2026-12-05T00:00:00Z")
const trashed = {
  trashedAt: "2026-11-01T00:00:00Z",
  purgeAt: "2026-12-01T00:00:00Z",
}
const expired = { ...trashed, scanStatus: "clean", size: 40 }
const waiting = { ...expired, purgeAt: "2026-12-20T00:00:00Z" }
const normal = { ...expired, trashedAt: null, purgeAt: null }

/** Documents and stored objects kept in memory, so nothing real is touched. */
function createFakeStore(initial: Record<string, Data>) {
  const docs = new Map(Object.entries(initial))
  const deletedObjects: string[] = []
  const failingObjects = new Set<string>()

  const children = (path: string) =>
    [...docs.keys()].filter(
      (key) =>
        key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes("/")
    )
  const ref = (path: string): Ref => ({
    path,
    id: path.split("/").at(-1)!,
    collection: (name) => collection(`${path}/${name}`),
    delete: async () => docs.delete(path),
  })
  const snapshot = (path: string) => ({
    id: path.split("/").at(-1)!,
    ref: ref(path),
    exists: docs.has(path),
    data: () => docs.get(path),
  })
  const collection = (path: string) => ({
    doc: (id: string) => ref(`${path}/${id}`),
    get: async () => ({ docs: children(path).map(snapshot) }),
    where: (field: string, _operator: "==", value: string) => ({
      get: async () => ({
        docs: children(path)
          .filter((key) => docs.get(key)?.[field] === value)
          .map(snapshot),
      }),
    }),
  })

  const db: PurgeFirestore = {
    collection,
    runTransaction: (run) =>
      run({
        get: async (target) => snapshot((target as Ref).path),
        update: (target, data) => {
          const { path } = target as Ref
          docs.set(path, { ...docs.get(path), ...data })
        },
        delete: (target) => docs.delete((target as Ref).path),
      }),
  }
  const bucket = (name: string): PurgeCleanBucket => ({
    deleteFiles: async ({ prefix }) => {
      deletedObjects.push(`${name}/${prefix}*`)
    },
    file: (path) => ({
      delete: async () => {
        const object = `${name}/${path}`
        if (failingObjects.has(object)) throw new Error("storage is down")
        deletedObjects.push(object)
      },
    }),
  })

  const params = {
    db,
    cleanBucket: bucket("clean"),
    quarantineBucket: bucket("quarantine"),
    now,
  }
  return { docs, deletedObjects, failingObjects, params }
}

/** One expired file with everything that belongs to it, beside two to keep. */
function drive() {
  return createFakeStore({
    "users/u1": { bytesUsed: 120 },
    "users/u1/files/old": expired,
    "users/u1/files/waiting": waiting,
    "users/u1/files/normal": normal,
    "files/old/versions/1": { chunkHashes: ["own", "shared"] },
    "files/old/versions/2": { chunkHashes: ["own"] },
    "files/old/findings/f1": { type: "iban" },
    "files/normal/versions/1": { chunkHashes: ["shared"] },
    "users/u1/chunks/own": { refCount: 2 },
    "users/u1/chunks/shared": { refCount: 2 },
    "shares/mine": { fileId: "old", ownerUid: "u1" },
    "shares/other-file": { fileId: "normal", ownerUid: "u1" },
  })
}

test("isExpiredTrash is true only once a trashed file's time has passed", () => {
  assert.equal(isExpiredTrash(expired, now), true)
  assert.equal(
    isExpiredTrash({ ...trashed, purgeAt: now.toISOString() }, now),
    true
  )
  assert.equal(isExpiredTrash(waiting, now), false)
  assert.equal(isExpiredTrash(normal, now), false)
  assert.equal(isExpiredTrash({ ...trashed, trashedAt: null }, now), false)
  assert.equal(isExpiredTrash({ ...trashed, purgeAt: "oops" }, now), false)
})

test("findExpiredTrashFiles looks through every user", async () => {
  const { params } = createFakeStore({
    "users/u1": {},
    "users/u2": {},
    "users/u1/files/a": expired,
    "users/u1/files/b": waiting,
    "users/u2/files/c": expired,
  })

  const found = await findExpiredTrashFiles(params)

  assert.deepEqual(
    found.map((file) => `${file.uid}/${file.fileId}`),
    ["u1/a", "u2/c"]
  )
})

test("purges an expired file and everything that belongs to it", async () => {
  const { docs, deletedObjects, params } = drive()

  const result = await runTrashPurgeJob(params)

  assert.deepEqual(result, { filesExpired: 1, filesPurged: 1, filesFailed: 0 })
  assert.ok(!docs.has("users/u1/files/old"))
  assert.ok(!docs.has("files/old/versions/1"))
  assert.ok(!docs.has("files/old/versions/2"))
  assert.ok(!docs.has("files/old/findings/f1"))
  assert.equal(docs.get("shares/mine")?.revokedAt, now.toISOString())
  assert.equal(docs.get("users/u1")?.bytesUsed, 80)
  assert.deepEqual(deletedObjects.sort(), [
    "clean/users/u1/chunks/own",
    "clean/users/u1/files/old",
    "clean/users/u1/previews/old/*",
    "clean/users/u1/redacted/old",
    "quarantine/users/u1/quarantine/old",
    "quarantine/users/u1/quarantine/old-next",
  ])
})

test("keeps other files, their shares and chunks still in use", async () => {
  const { docs, params } = drive()

  await runTrashPurgeJob(params)

  assert.deepEqual(docs.get("users/u1/files/waiting"), waiting)
  assert.deepEqual(docs.get("users/u1/files/normal"), normal)
  assert.ok(docs.has("files/normal/versions/1"))
  assert.equal(docs.get("shares/other-file")?.revokedAt, undefined)
  assert.ok(!docs.has("users/u1/chunks/own"))
  assert.equal(docs.get("users/u1/chunks/shared")?.refCount, 1)
})

test("leaves a file alone if it was restored after being found", async () => {
  const { docs, deletedObjects, params } = drive()
  docs.set("users/u1/files/old", normal)

  const purged = await purgeTrashFile({ ...params, uid: "u1", fileId: "old" })

  assert.equal(purged, false)
  assert.deepEqual(docs.get("users/u1/files/old"), normal)
  assert.deepEqual(deletedObjects, [])
})

test("a failed purge stays marked and the next run finishes it", async () => {
  const { docs, failingObjects, params } = drive()
  failingObjects.add("clean/users/u1/files/old")
  const errors = test.mock.method(console, "error", () => {})

  const first = await runTrashPurgeJob(params)

  assert.deepEqual(first, { filesExpired: 1, filesPurged: 0, filesFailed: 1 })
  assert.equal(
    docs.get("users/u1/files/old")?.purgeStartedAt,
    now.toISOString()
  )
  assert.equal(docs.get("users/u1")?.bytesUsed, 120)

  failingObjects.clear()
  const second = await runTrashPurgeJob(params)
  errors.mock.restore()

  assert.equal(second.filesPurged, 1)
  assert.ok(!docs.has("users/u1/files/old"))
  assert.equal(docs.get("users/u1")?.bytesUsed, 80)
})

test("one failing file does not stop the others", async () => {
  const { docs, failingObjects, params } = createFakeStore({
    "users/u1": { bytesUsed: 80 },
    "users/u1/files/bad": expired,
    "users/u1/files/good": expired,
  })
  failingObjects.add("clean/users/u1/files/bad")
  const errors = test.mock.method(console, "error", () => {})

  const result = await runTrashPurgeJob(params)
  errors.mock.restore()

  assert.deepEqual(result, { filesExpired: 2, filesPurged: 1, filesFailed: 1 })
  assert.ok(docs.has("users/u1/files/bad"))
  assert.ok(!docs.has("users/u1/files/good"))
})
