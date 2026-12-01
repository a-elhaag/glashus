import assert from "node:assert/strict"
import { test } from "node:test"
import { CleanupResponseSchema, type ShareRecord } from "@workspace/schema"
import { app } from "../app.js"
import {
  calculateCleanup,
  duplicateCandidates,
  STALE_MS,
  type CleanupFile,
} from "./cleanup.js"

const now = Date.parse("2026-11-28T12:00:00Z")
const fresh = new Date(now).toISOString()
const old = new Date(now - STALE_MS - 86400000).toISOString()
const file: CleanupFile = {
  id: "file",
  name: "notes.txt",
  folderId: null,
  mime: "text/plain",
  size: 100,
  currentVersion: 1,
  scanStatus: "clean",
  exposure: "private",
  findingCount: 0,
  originalBlocked: false,
  hasRedactedCopy: false,
  trashedAt: null,
  purgeAt: null,
  sha256: "sample",
  createdAt: old,
  updatedAt: fresh,
  protected: false,
  checksum: "whole-a",
}
const share: ShareRecord = {
  id: "share",
  fileId: file.id,
  fileName: file.name,
  fileMime: file.mime,
  fileSize: file.size,
  ownerUid: "owner",
  audience: "anyone",
  recipientEmail: null,
  expiresAt: null,
  maxDownloads: 2,
  downloads: 0,
  hasPin: false,
  redacted: false,
  revokedAt: null,
  createdAt: fresh,
}
const base = {
  files: [file],
  shares: [] as ShareRecord[],
  activity: [] as { action: string; target: string; time: string }[],
  now,
}

test("sample hashes alone cannot establish duplicates", () => {
  const cases = [null, "whole-b"]
  for (const checksum of cases) {
    const files = [file, { ...file, id: "second", checksum }]
    assert.equal(duplicateCandidates(files).length, 2)
    assert.equal(calculateCleanup({ ...base, files }).length, 0)
  }
})

test("verified duplicates retain at least one copy, even when all are old", () => {
  const files = [
    { ...file, updatedAt: old },
    { ...file, id: "second", updatedAt: old },
  ]
  const result = calculateCleanup({ ...base, files })
  assert.deepEqual(
    result.map((item) => item.kind),
    ["duplicate"]
  )
  assert.equal(result[0]?.fileId, "second")
  assert.equal(result[0]?.reclaimBytes, 100)
  assert.equal(
    CleanupResponseSchema.safeParse({
      suggestions: result,
      unverifiedCandidates: 0,
    }).success,
    true
  )
})

test("different sizes or missing sample hashes cannot be duplicate candidates", () => {
  for (const second of [
    { ...file, id: "second", size: 200 },
    { ...file, id: "second", sha256: null },
  ]) {
    assert.deepEqual(duplicateCandidates([file, second]), [])
  }
})

test("actively shared copies are protected from Trash suggestions", () => {
  const files = [
    { ...file, updatedAt: old },
    { ...file, id: "second", updatedAt: old },
  ]
  const result = calculateCleanup({ ...base, files, shares: [share] })
  assert.equal(
    result.find((item) => item.kind === "duplicate")?.fileId,
    "second"
  )
  assert.equal(
    result.some((item) => item.fileId === file.id),
    false
  )
})

test("stale considers age, recorded access and active shares, not guessed last-open time", () => {
  const stale = { ...file, updatedAt: old }
  const result = calculateCleanup({ ...base, files: [stale] })
  assert.equal(result[0]?.kind, "stale")
  assert.match(result[0]!.reason, /no recorded access in the last 180 days/)
  for (const action of ["file.preview", "file.download", "ai.read"]) {
    assert.equal(
      calculateCleanup({
        ...base,
        files: [stale],
        activity: [{ action, target: file.id, time: fresh }],
      }).length,
      0
    )
  }
  assert.equal(
    calculateCleanup({ ...base, files: [stale], shares: [share] }).some(
      (item) => item.kind === "stale"
    ),
    false
  )
})

test("recent shared downloads protect a stale file even after revocation", () => {
  const result = calculateCleanup({
    ...base,
    files: [{ ...file, updatedAt: old }],
    shares: [{ ...share, revokedAt: fresh }],
    activity: [{ action: "share.download", target: share.id, time: fresh }],
  })
  assert.deepEqual(result, [])
})

test("expired, revoked and exhausted links are not active cleanup actions", () => {
  const result = calculateCleanup({
    ...base,
    shares: [
      { ...share, id: "expired", expiresAt: old },
      { ...share, id: "revoked", revokedAt: fresh },
      { ...share, id: "exhausted", downloads: 2 },
    ],
  })
  assert.deepEqual(result, [])
})

test("blocked uploads reclaim zero counted bytes; protected and trashed files are excluded", () => {
  const result = calculateCleanup({
    ...base,
    files: [
      { ...file, scanStatus: "blocked" },
      { ...file, id: "vault", protected: true, updatedAt: old },
      { ...file, id: "trash", trashedAt: fresh, updatedAt: old },
      { ...file, id: "pending", scanStatus: "quarantined", updatedAt: old },
    ],
  })
  assert.equal(result.length, 1)
  assert.equal(result[0]?.kind, "blocked")
  assert.equal(result[0]?.reclaimBytes, 0)
})

test("the cleanup endpoint requires authentication", async () => {
  assert.equal((await app.request("/v1/cleanup")).status, 401)
})
