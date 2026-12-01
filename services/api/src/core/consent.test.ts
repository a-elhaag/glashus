import assert from "node:assert/strict"
import { test } from "node:test"
import {
  AskFilesRequestSchema,
  type FileRecord,
  type Folder,
} from "@workspace/schema"
import { app } from "../app.js"
import {
  effectiveAiConsent,
  planAiRead,
  stageAuthorizedAiReads,
  type PendingAiRead,
} from "./consent.js"

const date = "2026-11-28T00:00:00.000Z"
const folder: Folder = {
  id: "folder",
  name: "Notes",
  parentId: null,
  aiConsent: "allow",
  vault: false,
  createdAt: date,
  updatedAt: date,
}
const file: FileRecord = {
  id: "file",
  folderId: folder.id,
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
const base = {
  accountMode: "allow",
  folders: [folder],
  files: [file],
  folderId: null,
  confirmedFolderIds: [] as string[],
}

test("effective consent uses the stricter account and folder mode", () => {
  for (const account of ["off", "ask", "allow"] as const) {
    for (const aiConsent of ["off", "ask", "allow"] as const) {
      const expected =
        account === "off" || aiConsent === "off"
          ? "off"
          : account === "ask" || aiConsent === "ask"
            ? "ask"
            : "allow"
      assert.equal(
        effectiveAiConsent(account, { ...folder, aiConsent }),
        expected
      )
    }
  }
  for (const missing of [undefined, null, "invalid"])
    assert.equal(effectiveAiConsent(missing, folder), "off")
  assert.equal(effectiveAiConsent("allow", undefined), "off")
  assert.equal(effectiveAiConsent("allow", { ...folder, vault: true }), "off")
})

test("Allow can proceed only for an eligible file in a consented folder", () => {
  const result = planAiRead(base)
  assert.equal(result.blockedReason, null)
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0]?.mode, "allow")
  assert.deepEqual(result.confirmationFolders, [])
})

test("Ask mode does not release any candidate before explicit confirmation", () => {
  for (const data of [
    { ...base, accountMode: "ask" },
    { ...base, folders: [{ ...folder, aiConsent: "ask" as const }] },
  ]) {
    const pending = planAiRead(data)
    assert.deepEqual(pending.candidates, [])
    assert.deepEqual(pending.confirmationFolders, [
      { id: folder.id, name: folder.name },
    ])
    const confirmed = planAiRead({ ...data, confirmedFolderIds: [folder.id] })
    assert.equal(confirmed.candidates[0]?.mode, "ask")
    assert.equal(confirmed.blockedReason, null)
    assert.equal(planAiRead(data).candidates.length, 0)
  }
})

test("confirmation is folder-specific and cannot override Off or Vault", () => {
  const data = { ...base, accountMode: "ask", folderId: folder.id }
  assert.equal(
    planAiRead({ ...data, confirmedFolderIds: ["another-folder"] }).candidates
      .length,
    0
  )
  for (const folders of [
    [],
    [{ ...folder, aiConsent: "off" as const }],
    [{ ...folder, vault: true }],
  ]) {
    const blocked = planAiRead({
      ...data,
      folders,
      confirmedFolderIds: [folder.id],
    })
    assert.equal(blocked.candidates.length, 0)
    assert.ok(blocked.blockedReason)
    assert.deepEqual(blocked.confirmationFolders, [])
  }
  assert.equal(
    planAiRead({ ...data, accountMode: "off", confirmedFolderIds: [folder.id] })
      .candidates.length,
    0
  )
})

test("mixed-scope requests require every Ask folder before any file is released", () => {
  const second = { ...folder, id: "second", aiConsent: "ask" as const }
  const third = { ...folder, id: "third", aiConsent: "ask" as const }
  const input = {
    ...base,
    folders: [folder, second, third],
    files: [
      file,
      { ...file, id: "b", folderId: second.id },
      { ...file, id: "c", folderId: third.id },
    ],
  }
  const pending = planAiRead({ ...input, confirmedFolderIds: [second.id] })
  assert.deepEqual(pending.candidates, [])
  assert.deepEqual(
    pending.confirmationFolders.map((item) => item.id),
    [third.id]
  )
  assert.equal(
    planAiRead({ ...input, confirmedFolderIds: [second.id, third.id] })
      .candidates.length,
    3
  )
})

test("root, missing folder, quarantined, blocked, trashed and non-text files never enter AI scope", () => {
  for (const invalid of [
    { ...file, folderId: null },
    { ...file, folderId: "missing" },
    { ...file, scanStatus: "quarantined" as const },
    { ...file, scanStatus: "blocked" as const },
    { ...file, trashedAt: date },
    { ...file, name: "photo.png", mime: "image/png" },
  ]) {
    assert.deepEqual(
      planAiRead({ ...base, files: [invalid], confirmedFolderIds: [folder.id] })
        .candidates,
      []
    )
  }
})

test("request contract defaults to no confirmation and rejects invalid confirmation values", () => {
  assert.deepEqual(
    AskFilesRequestSchema.parse({ question: "Summarize" }).confirmedFolderIds,
    []
  )
  assert.equal(
    AskFilesRequestSchema.safeParse({
      question: "Summarize",
      confirmedFolderIds: true,
    }).success,
    false
  )
  assert.equal(
    AskFilesRequestSchema.safeParse({ question: "Summarize", folderId: "" })
      .success,
    false
  )
})

test("asking requires an authenticated account", async () => {
  const response = await app.request("/v1/ai/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question: "Summarize" }),
  })
  assert.equal(response.status, 401)
})

test("a newly restricted folder requires fresh approval on a subsequent plan", () => {
  assert.equal(planAiRead(base).candidates.length, 1)
  const after = planAiRead({
    ...base,
    folders: [{ ...folder, aiConsent: "ask" }],
  })
  assert.equal(after.candidates.length, 0)
  assert.deepEqual(
    after.confirmationFolders.map((item) => item.id),
    [folder.id]
  )
})

const pending: PendingAiRead = {
  fileId: file.id,
  folderId: folder.id,
  fileName: file.name,
  maskedCount: 2,
  sentChars: 10,
}

test("final consent denial stages no AI logs, even if file content was already prepared", () => {
  for (const input of [
    { ...base, accountMode: "off" },
    { ...base, folders: [{ ...folder, aiConsent: "ask" as const }] },
    { ...base, folders: [{ ...folder, vault: true }] },
    { ...base, files: [] },
  ]) {
    let staged = 0
    assert.equal(
      stageAuthorizedAiReads(planAiRead(input), [pending], () => {
        staged++
      }),
      false
    )
    assert.equal(staged, 0)
  }
})

test("a moved file or partially revoked scope stages no telemetry", () => {
  const moved = { ...folder, id: "new-folder" }
  const plan = planAiRead({
    ...base,
    folders: [folder, moved],
    files: [{ ...file, folderId: moved.id }],
  })
  assert.equal(
    stageAuthorizedAiReads(plan, [pending], () =>
      assert.fail("Unexpected telemetry")
    ),
    false
  )
  assert.equal(
    stageAuthorizedAiReads(
      planAiRead(base),
      [pending, { ...pending, fileId: "other" }],
      () => assert.fail("Unexpected telemetry")
    ),
    false
  )
})

test("prepared content is rejected when the source version or metadata changes", () => {
  const prepared = {
    ...pending,
    sourceVersion: file.currentVersion,
    sourceUpdatedAt: file.updatedAt,
  }
  const changed = planAiRead({
    ...base,
    files: [{ ...file, currentVersion: file.currentVersion + 1 }],
  })
  assert.equal(
    stageAuthorizedAiReads(changed, [prepared], () =>
      assert.fail("Unexpected telemetry")
    ),
    false
  )
  const renamed = planAiRead({
    ...base,
    files: [{ ...file, updatedAt: "2026-11-29T00:00:00.000Z" }],
  })
  assert.equal(
    stageAuthorizedAiReads(renamed, [prepared], () =>
      assert.fail("Unexpected telemetry")
    ),
    false
  )
})

test("an authorized final plan stages exactly one record per prepared file using final consent mode", () => {
  const plan = planAiRead({
    ...base,
    folders: [{ ...folder, name: "Renamed", aiConsent: "ask" }],
    confirmedFolderIds: [folder.id],
  })
  const records: unknown[] = []
  assert.equal(
    stageAuthorizedAiReads(plan, [pending], (read, approvedFolder, mode) =>
      records.push({ read, name: approvedFolder.name, mode })
    ),
    true
  )
  assert.deepEqual(records, [{ read: pending, name: "Renamed", mode: "ask" }])
})
