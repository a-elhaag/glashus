import assert from "node:assert/strict"
import test from "node:test"
import {
  adjustBytesUsed,
  computeNextVersion,
  isWholeFileDuplicate,
  selectVersionsOverCap,
  toFileVersion,
} from "./versions.js"

test("computeNextVersion increments sequential versions", () => {
  assert.equal(computeNextVersion(1), 2)
  assert.equal(computeNextVersion(19), 20)
  assert.equal(computeNextVersion(0), 1)
})

test("isWholeFileDuplicate matches only when current sha256 equals new sha256", () => {
  assert.equal(isWholeFileDuplicate("abc", "abc"), true)
  assert.equal(isWholeFileDuplicate("abc", "def"), false)
  assert.equal(isWholeFileDuplicate(null, "abc"), false)
  assert.equal(isWholeFileDuplicate(undefined, "abc"), false)
})

test("adjustBytesUsed replaces previous size and clamps at zero", () => {
  assert.equal(adjustBytesUsed(1000, 400, 750), 1350)
  assert.equal(adjustBytesUsed(1000, 400, 100), 700)
  assert.equal(adjustBytesUsed(200, 500, 50), 0)
})

test("selectVersionsOverCap keeps newest maxVersions and never prunes currentVersion", () => {
  const versions = Array.from({ length: 22 }, (_, i) => ({
    version: i + 1,
    chunkHashes: [`h-${i + 1}`],
    size: 100,
    createdAt: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
    author: "u1",
  }))

  const pruned = selectVersionsOverCap(versions, 22, 20)
  assert.deepEqual(
    pruned.map((v) => v.version),
    [2, 1]
  )

  const prunedWithOldCurrent = selectVersionsOverCap(versions, 1, 20)
  assert.equal(
    prunedWithOldCurrent.some((v) => v.version === 1),
    false
  )
  assert.equal(prunedWithOldCurrent.length, 2)
})

test("toFileVersion normalizes Firestore fields", () => {
  const v = toFileVersion("3", {
    chunkHashes: ["hash-a", 123],
    size: 512,
    createdAt: "2026-11-30T10:00:00.000Z",
    author: "user-1",
  })
  assert.deepEqual(v, {
    version: 3,
    chunkHashes: ["hash-a"],
    size: 512,
    createdAt: "2026-11-30T10:00:00.000Z",
    author: "user-1",
  })
})
