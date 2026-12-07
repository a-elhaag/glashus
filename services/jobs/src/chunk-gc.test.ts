import assert from "node:assert/strict"
import test from "node:test"
import {
  collectUserChunks,
  isZeroRefChunk,
  runChunkGcJob,
} from "./chunk-gc.js"
import {
  getChunkObjectPath,
  type CleanupBucket,
  type CleanupCollectionRef,
  type CleanupDocRef,
  type CleanupDocSnapshot,
  type CleanupFirestore,
  type CleanupTransaction,
} from "./version-cleanup.js"

function createFakeStore(initial?: {
  docs?: Record<string, Record<string, unknown>>
  gcsObjects?: string[]
  failingGcsPaths?: string[]
  onTransactionGet?: (path: string) => void
}) {
  const docs = new Map<string, Record<string, unknown>>(
    Object.entries(initial?.docs ?? {})
  )
  const gcsObjects = new Set<string>(initial?.gcsObjects ?? [])
  const failingGcsPaths = new Set<string>(initial?.failingGcsPaths ?? [])
  const deletedGcsPaths: string[] = []
  const refPaths = new WeakMap<CleanupDocRef, string>()

  const makeDocRef = (path: string, id: string): CleanupDocRef => {
    const ref: CleanupDocRef = {
      id,
      collection: (name: string) => makeCollectionRef(`${path}/${name}`),
      delete: async () => {
        docs.delete(path)
      },
    }
    refPaths.set(ref, path)
    return ref
  }

  const makeSnapshot = (path: string, id: string): CleanupDocSnapshot => {
    const data = docs.get(path)
    return {
      id,
      exists: data !== undefined,
      data: () => (data ? { ...data } : undefined),
      ref: makeDocRef(path, id),
    }
  }

  const makeCollectionRef = (prefix: string): CleanupCollectionRef => ({
    doc: (id: string) => makeDocRef(`${prefix}/${id}`, id),
    get: async () => {
      const prefixSlash = `${prefix}/`
      const matched: CleanupDocSnapshot[] = []
      for (const path of docs.keys()) {
        if (!path.startsWith(prefixSlash)) continue
        const remainder = path.slice(prefixSlash.length)
        if (remainder.includes("/")) continue
        matched.push(makeSnapshot(path, remainder))
      }
      return { docs: matched }
    },
  })

  const db: CleanupFirestore = {
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async <T>(
      fn: (tx: CleanupTransaction) => Promise<T>
    ): Promise<T> => {
      const tx: CleanupTransaction = {
        get: async (ref) => {
          const path = refPaths.get(ref)!
          initial?.onTransactionGet?.(path)
          return makeSnapshot(path, ref.id)
        },
        update: (ref, patch) => {
          const path = refPaths.get(ref)!
          const prev = docs.get(path) ?? {}
          docs.set(path, { ...prev, ...patch })
        },
        delete: (ref) => {
          docs.delete(refPaths.get(ref)!)
        },
      }
      return fn(tx)
    },
  }

  const bucket: CleanupBucket = {
    file: (path: string) => ({
      delete: async () => {
        if (failingGcsPaths.has(path)) {
          throw new Error(`failed to delete ${path}`)
        }
        gcsObjects.delete(path)
        deletedGcsPaths.push(path)
      },
    }),
  }

  return { db, bucket, docs, gcsObjects, deletedGcsPaths }
}

test("isZeroRefChunk returns true only for finite numeric refCount <= 0", () => {
  assert.equal(isZeroRefChunk({ refCount: 0 }), true)
  assert.equal(isZeroRefChunk({ refCount: -1 }), true)
  assert.equal(isZeroRefChunk({ refCount: 1 }), false)
  assert.equal(isZeroRefChunk({ refCount: "0" }), false)
  assert.equal(isZeroRefChunk({ refCount: null }), false)
  assert.equal(isZeroRefChunk({ refCount: Number.NaN }), false)
  assert.equal(isZeroRefChunk({}), false)
})

test("collectUserChunks deletes zero-ref chunks from Firestore and GCS and keeps active ones", async () => {
  const uid = "u1"
  const store = createFakeStore({
    docs: {
      [`users/${uid}/chunks/zero`]: { hash: "zero", refCount: 0, packId: null, offset: 0, length: 64 },
      [`users/${uid}/chunks/negative`]: { hash: "negative", refCount: -1, packId: null, offset: 0, length: 64 },
      [`users/${uid}/chunks/active`]: { hash: "active", refCount: 2, packId: null, offset: 0, length: 128 },
      [`users/${uid}/chunks/malformed`]: { hash: "malformed", refCount: null },
    },
    gcsObjects: [
      getChunkObjectPath(uid, "zero"),
      getChunkObjectPath(uid, "negative"),
      getChunkObjectPath(uid, "active"),
      getChunkObjectPath(uid, "malformed"),
    ],
  })

  const result = await collectUserChunks({
    db: store.db,
    bucket: store.bucket,
    uid,
  })

  assert.deepEqual(result, {
    chunksScanned: 4,
    chunksDeleted: 2,
    gcsObjectsDeleted: 2,
    chunksFailed: 0,
  })

  assert.equal(store.docs.has(`users/${uid}/chunks/zero`), false)
  assert.equal(store.docs.has(`users/${uid}/chunks/negative`), false)
  assert.equal(store.docs.has(`users/${uid}/chunks/active`), true)
  assert.equal(store.docs.has(`users/${uid}/chunks/malformed`), true)

  assert.deepEqual(store.deletedGcsPaths.sort(), [
    getChunkObjectPath(uid, "negative"),
    getChunkObjectPath(uid, "zero"),
  ])
  assert.equal(store.gcsObjects.has(getChunkObjectPath(uid, "active")), true)
  assert.equal(store.gcsObjects.has(getChunkObjectPath(uid, "malformed")), true)
})

test("collectUserChunks skips deletion if refCount is incremented before transaction", async () => {
  const uid = "u1"
  const chunkPath = `users/${uid}/chunks/reused`
  const gcsPath = getChunkObjectPath(uid, "reused")

  let bumped = false
  const store = createFakeStore({
    docs: {
      [chunkPath]: { hash: "reused", refCount: 0 },
    },
    gcsObjects: [gcsPath],
    onTransactionGet: (path) => {
      if (path === chunkPath && !bumped) {
        bumped = true
        store.docs.set(chunkPath, { hash: "reused", refCount: 1 })
      }
    },
  })

  const result = await collectUserChunks({
    db: store.db,
    bucket: store.bucket,
    uid,
  })

  assert.deepEqual(result, {
    chunksScanned: 1,
    chunksDeleted: 0,
    gcsObjectsDeleted: 0,
    chunksFailed: 0,
  })
  assert.equal(store.docs.get(chunkPath)?.refCount, 1)
  assert.equal(store.gcsObjects.has(gcsPath), true)
  assert.deepEqual(store.deletedGcsPaths, [])
})

test("collectUserChunks continues when one chunk GCS deletion fails", async () => {
  const uid = "u1"
  const badPath = getChunkObjectPath(uid, "bad")
  const goodPath = getChunkObjectPath(uid, "good")

  const store = createFakeStore({
    docs: {
      [`users/${uid}/chunks/bad`]: { hash: "bad", refCount: 0 },
      [`users/${uid}/chunks/good`]: { hash: "good", refCount: 0 },
    },
    gcsObjects: [badPath, goodPath],
    failingGcsPaths: [badPath],
  })
  const errors = test.mock.method(console, "error", () => {})

  const result = await collectUserChunks({
    db: store.db,
    bucket: store.bucket,
    uid,
  })
  errors.mock.restore()

  assert.deepEqual(result, {
    chunksScanned: 2,
    chunksDeleted: 2,
    gcsObjectsDeleted: 1,
    chunksFailed: 1,
  })
  assert.deepEqual(store.deletedGcsPaths, [goodPath])
})

test("runChunkGcJob scans all users and aggregates results", async () => {
  const store = createFakeStore({
    docs: {
      "users/u1": { email: "u1@example.com" },
      "users/u1/chunks/c1": { hash: "c1", refCount: 0 },
      "users/u1/chunks/c2": { hash: "c2", refCount: 1 },
      "users/u2": { email: "u2@example.com" },
      "users/u2/chunks/c3": { hash: "c3", refCount: 0 },
    },
    gcsObjects: [
      getChunkObjectPath("u1", "c1"),
      getChunkObjectPath("u1", "c2"),
      getChunkObjectPath("u2", "c3"),
    ],
  })

  const result = await runChunkGcJob({
    db: store.db,
    bucket: store.bucket,
  })

  assert.deepEqual(result, {
    usersScanned: 2,
    chunksScanned: 3,
    chunksDeleted: 2,
    gcsObjectsDeleted: 2,
    chunksFailed: 0,
  })
  assert.equal(store.docs.has("users/u1/chunks/c1"), false)
  assert.equal(store.docs.has("users/u1/chunks/c2"), true)
  assert.equal(store.docs.has("users/u2/chunks/c3"), false)
})

test("runChunkGcJob respects explicit uids filter", async () => {
  const store = createFakeStore({
    docs: {
      "users/u1": {},
      "users/u1/chunks/c1": { hash: "c1", refCount: 0 },
      "users/u2": {},
      "users/u2/chunks/c2": { hash: "c2", refCount: 0 },
    },
    gcsObjects: [
      getChunkObjectPath("u1", "c1"),
      getChunkObjectPath("u2", "c2"),
    ],
  })

  const result = await runChunkGcJob({
    db: store.db,
    bucket: store.bucket,
    uids: ["u1"],
  })

  assert.deepEqual(result, {
    usersScanned: 1,
    chunksScanned: 1,
    chunksDeleted: 1,
    gcsObjectsDeleted: 1,
    chunksFailed: 0,
  })
  assert.equal(store.docs.has("users/u1/chunks/c1"), false)
  assert.equal(store.docs.has("users/u2/chunks/c2"), true)
})
