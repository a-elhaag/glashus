import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ExposureSummaryResponseSchema,
  type FileRecord,
  type Folder,
  type ShareRecord,
} from "@workspace/schema"
import { calculateExposure } from "./exposure.js"
import { app } from "../app.js"

const now = Date.parse("2026-11-28T12:00:00Z")
const date = new Date(now).toISOString()
const file: FileRecord = {
  id: "file",
  folderId: "folder",
  name: "notes.txt",
  mime: "text/plain",
  size: 10,
  currentVersion: 1,
  scanStatus: "clean",
  exposure: "private",
  findingCount: 0,
  originalBlocked: false,
  hasRedactedCopy: false,
  trashedAt: null,
  purgeAt: null,
  sha256: null,
  createdAt: date,
  updatedAt: date,
}
const folder: Folder = {
  id: "folder",
  name: "Notes",
  parentId: null,
  aiConsent: "allow",
  vault: false,
  createdAt: date,
  updatedAt: date,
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
  expiresAt: new Date(now + 60000).toISOString(),
  maxDownloads: 2,
  downloads: 0,
  hasPin: false,
  redacted: false,
  revokedAt: null,
  createdAt: date,
}
const base = {
  files: [file],
  shares: [] as ShareRecord[],
  folders: [folder],
  aiMode: "off" as const,
  armedCanaries: 0,
  now,
}

test("private files with AI disabled have no exposure penalties", () => {
  assert.deepEqual(calculateExposure(base), {
    score: 100,
    publicLinks: 0,
    sensitiveFindings: 0,
    armedCanaries: 0,
    risks: [],
  })
})

test("public links reduce the score even with a PIN", () => {
  assert.equal(calculateExposure({ ...base, shares: [share] }).score, 92)
  const pinned = calculateExposure({
    ...base,
    shares: [{ ...share, hasPin: true }],
  })
  assert.equal(pinned.score, 96)
  assert.equal(pinned.publicLinks, 1)
})

test("expired, revoked, exhausted and missing-file links do not count", () => {
  const result = calculateExposure({
    ...base,
    shares: [
      { ...share, id: "expired", expiresAt: date },
      { ...share, id: "revoked", revokedAt: date },
      { ...share, id: "exhausted", downloads: 2 },
      { ...share, id: "missing", fileId: "missing" },
    ],
  })
  assert.equal(result.score, 100)
  assert.equal(result.publicLinks, 0)
})

test("sensitive findings and redaction affect shared-file risk", () => {
  const sensitive = { ...file, findingCount: 2 }
  const unredacted = calculateExposure({
    ...base,
    files: [sensitive],
    shares: [share],
  })
  const redacted = calculateExposure({
    ...base,
    files: [sensitive],
    shares: [{ ...share, redacted: true }],
  })
  assert.equal(unredacted.score, 82)
  assert.equal(redacted.score, 92)
  assert.equal(redacted.sensitiveFindings, 2)
  const specific = calculateExposure({
    ...base,
    files: [sensitive],
    shares: [{ ...share, audience: "specific_people" }],
  })
  assert.equal(specific.score, 88)
})

test("each non-expiring share has its own actionable risk", () => {
  const result = calculateExposure({
    ...base,
    shares: [
      { ...share, expiresAt: null },
      { ...share, id: "second", expiresAt: null },
    ],
  })
  assert.equal(result.score, 76)
  assert.equal(
    result.risks.filter((risk) => risk.kind === "never_expires").length,
    2
  )
})

test("AI permissions affect the score and disabling consent improves it", () => {
  const allowed = calculateExposure({ ...base, aiMode: "allow" })
  const ask = calculateExposure({ ...base, aiMode: "ask" })
  const off = calculateExposure({
    ...base,
    aiMode: "allow",
    folders: [{ ...folder, aiConsent: "off" }],
  })
  assert.equal(allowed.score, 94)
  assert.equal(ask.score, 97)
  assert.equal(off.score, 100)
  assert.equal(allowed.risks[0]?.kind, "ai_consent")
  assert.equal(allowed.risks[0]?.shareId, null)
  assert.equal(ExposureSummaryResponseSchema.safeParse(allowed).success, true)
})

test("vault, missing folder, blocked, trashed and unsupported files are excluded from AI scope", () => {
  for (const input of [
    { ...base, files: [{ ...file, folderId: null }] },
    { ...base, folders: [{ ...folder, vault: true }] },
    { ...base, folders: [] },
    { ...base, files: [{ ...file, scanStatus: "blocked" as const }] },
    { ...base, files: [{ ...file, trashedAt: date }] },
    { ...base, files: [{ ...file, name: "photo.png", mime: "image/png" }] },
  ])
    assert.equal(calculateExposure({ ...input, aiMode: "allow" }).score, 100)
})

test("score is bounded and equal risks have deterministic ordering", () => {
  const shares = Array.from({ length: 30 }, (_, i) => ({
    ...share,
    id: String(i),
  }))
  const result = calculateExposure({ ...base, shares })
  assert.equal(result.score, 0)
  assert.deepEqual(
    result,
    calculateExposure({ ...base, shares: [...shares].reverse() })
  )
})

test("the account switch and folder switch both affect effective AI exposure", () => {
  const files = [{ ...file, findingCount: 2 }]
  const input = { ...base, files, aiMode: "allow" as const }
  assert.equal(calculateExposure(input).score, 90)
  assert.equal(calculateExposure({ ...input, aiMode: "off" }).score, 100)
  assert.equal(
    calculateExposure({ ...input, folders: [{ ...folder, aiConsent: "ask" }] })
      .score,
    93
  )
})

test("the authenticated exposure endpoint rejects anonymous reads", async () => {
  assert.equal((await app.request("/v1/exposure")).status, 401)
})
