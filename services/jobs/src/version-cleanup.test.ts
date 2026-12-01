import assert from "node:assert/strict"
import test from "node:test"
import {
  MAX_VERSIONS_PER_FILE,
  VERSION_RETENTION_DAYS,
} from "@workspace/schema"
import {
  getChunkObjectPath,
  pruneFileVersions,
  runVersionCleanupJob,
  selectVersionsToPrune,
  type CleanupBucket,
  type CleanupCollectionRef,
  type CleanupDocRef,
  type CleanupDocSnapshot,
  type CleanupFirestore,
  type CleanupTransaction,
  type VersionSummary,
} from "./version-cleanup.js"

function daysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
}

function createFakeStore(initial?: {
  docs?: Record<string, Record<string, unknown>>
  gcsObjects?: string[]
}): {
  db: CleanupFirestore
  bucket: CleanupBucket
  docs: Map<string, Record<string, unknown>>
  gcsObjects: Set<string>
  deletedGcsPaths: string[]
} {
  const docs = new Map<string, Record<string, unknown>>(
    Object.entries(initial?.docs ?? {})
  )
  const gcsObjects = new Set<string>(initial?.gcsObjects ?? [])
  const deletedGcsPaths: string[] = []

  const makeDocRef = (path: string, id: string): CleanupDocRef => ({
    id,
    collection: (name: string) => makeCollectionRef(`${path}/${name}`),
    delete: async () => {
      docs.delete(path)
    },
  })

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

  const pathFromRef = (ref: CleanupDocRef): string => {
    // Reconstruct path by checking known docs or using a symbol-free lookup
    // Since our fake only creates refs via makeDocRef, we can attach path via WeakMap.
    return refPaths.get(ref)!
  }

  const refPaths = new WeakMap<CleanupDocRef, string>()

  const trackedDocRef = (path: string, id: string): CleanupDocRef => {
    const ref: CleanupDocRef = {
      id,
      collection: (name: string) => trackedCollectionRef(`${path}/${name}`),
      delete: async () => {
        docs.delete(path)
      },
    }
    refPaths.set(ref, path)
    return ref
  }

  const trackedSnapshot = (path: string, id: string): CleanupDocSnapshot => {
    const data = docs.get(path)
    return {
      id,
      exists: data !== undefined,
      data: () => (data ? { ...data } : undefined),
      ref: trackedDocRef(path, id),
    }
  }

  const trackedCollectionRef = (prefix: string): CleanupCollectionRef => ({
    doc: (id: string) => trackedDocRef(`${prefix}/${id}`, id),
    get: async () => {
      const prefixSlash = `${prefix}/`
      const matched: CleanupDocSnapshot[] = []
      for (const path of docs.keys()) {
        if (!path.startsWith(prefixSlash)) continue
        const remainder = path.slice(prefixSlash.length)
        if (remainder.includes("/")) continue
        matched.push(trackedSnapshot(path, remainder))
      }
      return { docs: matched }
    },
  })

  void makeCollectionRef

  const db: CleanupFirestore = {
    collection: (name: string) => trackedCollectionRef(name),
    runTransaction: async <T>(
      fn: (tx: CleanupTransaction) => Promise<T>
    ): Promise<T> => {
      const tx: CleanupTransaction = {
        get: async (ref) => trackedSnapshot(pathFromRef(ref), ref.id),
        update: (ref, patch) => {
          const path = pathFromRef(ref)
          const prev = docs.get(path) ?? {}
          docs.set(path, { ...prev, ...patch })
        },
        delete: (ref) => {
          docs.delete(pathFromRef(ref))
        },
      }
      return fn(tx)
    },
  }

  const bucket: CleanupBucket = {
    file: (path: string) => ({
      delete: async () => {
        gcsObjects.delete(path)
        deletedGcsPaths.push(path)
      },
    }),
  }

  return { db, bucket, docs, gcsObjects, deletedGcsPaths }
}

test("selectVersionsToPrune enforces 20-version cap on fresh versions", () => {
  const now = new Date("2026-12-01T00:00:00.000Z")
  const versions: VersionSummary[] = Array.from({ length: 24 }, (_, idx) => ({
    version: idx + 1,
    createdAt: daysAgo(now, 24 - idx),
  }))

  // Pass unsorted input to verify descending sort
  const shuffled = [...versions].reverse()
  const pruned = selectVersionsToPrune(shuffled, 24, now)

  assert.equal(pruned.length, 24 - MAX_VERSIONS_PER_FILE)
  assert.deepEqual(
    pruned.map((v) => v.version),
    [4, 3, 2, 1]
  )
})

test("selectVersionsToPrune prunes non-current versions older than 90 days", () => {
  const now = new Date("2026-12-01T00:00:00.000Z")
  const versions: VersionSummary[] = [
    { version: 1, createdAt: daysAgo(now, VERSION_RETENTION_DAYS + 10) },
    { version: 2, createdAt: daysAgo(now, VERSION_RETENTION_DAYS + 1) },
    { version: 3, createdAt: daysAgo(now, VERSION_RETENTION_DAYS) },
    { version: 4, createdAt: daysAgo(now, 10) },
    { version: 5, createdAt: daysAgo(now, 1) },
  ]

  const pruned = selectVersionsToPrune(versions, 5, now)
  assert.deepEqual(
    pruned.map((v) => v.version),
    [2, 1]
  )
})

test("selectVersionsToPrune never prunes currentVersion even if older than 90 days or beyond cap", () => {
  const now = new Date("2026-12-01T00:00:00.000Z")
  const versions: VersionSummary[] = Array.from({ length: 22 }, (_, idx) => ({
    version: idx + 1,
    createdAt: idx === 0 ? daysAgo(now, 200) : daysAgo(now, 5),
  }))

  const pruned = selectVersionsToPrune(versions, 1, now)
  const prunedNums = pruned.map((v) => v.version)

  assert.equal(prunedNums.includes(1), false)
  // 22 total versions, cap 20 -> 2 pruned (versions 3 and 2), keeping 22..4 (19) + 1 (current) = 20
  assert.deepEqual(prunedNums, [3, 2])
})

test("pruneFileVersions deletes pruned version docs, decrements refCount, and GCs zero-ref chunks", async () => {
  const now = new Date("2026-12-01T00:00:00.000Z")
  const uid = "user-1"
  const fileId = "file-1"

  const chunkA = "hash-shared"
  const chunkB = "hash-orphan"
  const chunkC = "hash-current-only"

  const store = createFakeStore({
    docs: {
      [`files/${fileId}/versions/1`]: {
        version: 1,
        createdAt: daysAgo(now, 120),
        chunkHashes: [chunkA, chunkB],
      },
      [`files/${fileId}/versions/2`]: {
        version: 2,
        createdAt: daysAgo(now, 2),
        chunkHashes: [chunkA, chunkC],
      },
      [`users/${uid}/chunks/${chunkA}`]: { hash: chunkA, refCount: 2 },
      [`users/${uid}/chunks/${chunkB}`]: { hash: chunkB, refCount: 1 },
      [`users/${uid}/chunks/${chunkC}`]: { hash: chunkC, refCount: 1 },
    },
    gcsObjects: [
      getChunkObjectPath(uid, chunkA),
      getChunkObjectPath(uid, chunkB),
      getChunkObjectPath(uid, chunkC),
    ],
  })

  const result = await pruneFileVersions({
    db: store.db,
    bucket: store.bucket,
    uid,
    fileId,
    currentVersion: 2,
    now,
  })

  assert.deepEqual(result, {
    versionsPruned: 1,
    chunksDeleted: 1,
    gcsObjectsDeleted: 1,
  })

  // Version 1 deleted, version 2 kept
  assert.equal(store.docs.has(`files/${fileId}/versions/1`), false)
  assert.equal(store.docs.has(`files/${fileId}/versions/2`), true)

  // Shared chunkA decremented from 2 -> 1 and kept in Firestore + GCS
  assert.equal(store.docs.get(`users/${uid}/chunks/${chunkA}`)?.refCount, 1)
  assert.equal(store.gcsObjects.has(getChunkObjectPath(uid, chunkA)), true)

  // Orphan chunkB reached 0 and was deleted from Firestore + GCS
  assert.equal(store.docs.has(`users/${uid}/chunks/${chunkB}`), false)
  assert.equal(store.gcsObjects.has(getChunkObjectPath(uid, chunkB)), false)
  assert.deepEqual(store.deletedGcsPaths, [getChunkObjectPath(uid, chunkB)])

  // Current-only chunkC untouched
  assert.equal(store.docs.get(`users/${uid}/chunks/${chunkC}`)?.refCount, 1)
  assert.equal(store.gcsObjects.has(getChunkObjectPath(uid, chunkC)), true)
})

test("runVersionCleanupJob scans users and files and aggregates results", async () => {
  const now = new Date("2026-12-01T00:00:00.000Z")
  const store = createFakeStore({
    docs: {
      "users/u1": { email: "u1@example.com" },
      "users/u1/files/f1": { currentVersion: 2 },
      "files/f1/versions/1": {
        version: 1,
        createdAt: daysAgo(now, 95),
        chunkHashes: ["c1"],
      },
      "files/f1/versions/2": {
        version: 2,
        createdAt: daysAgo(now, 1),
        chunkHashes: ["c2"],
      },
      "users/u1/chunks/c1": { hash: "c1", refCount: 1 },
      "users/u1/chunks/c2": { hash: "c2", refCount: 1 },

      "users/u2": { email: "u2@example.com" },
      "users/u2/files/f2": { currentVersion: 1 },
      "files/f2/versions/1": {
        version: 1,
        createdAt: daysAgo(now, 200),
        chunkHashes: ["c3"],
      },
      "users/u2/chunks/c3": { hash: "c3", refCount: 1 },
    },
    gcsObjects: ["users/u1/chunks/c1", "users/u1/chunks/c2", "users/u2/chunks/c3"],
  })

  const summary = await runVersionCleanupJob({
    db: store.db,
    bucket: store.bucket,
    now,
  })

  assert.deepEqual(summary, {
    usersScanned: 2,
    filesScanned: 2,
    versionsPruned: 1,
    chunksDeleted: 1,
    gcsObjectsDeleted: 1,
  })
  assert.equal(store.docs.has("files/f2/versions/1"), true) // u2 v1 is currentVersion, so kept
})
