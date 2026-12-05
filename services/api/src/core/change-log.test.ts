import assert from "node:assert/strict"
import { test } from "node:test"

import { buildAuditEvent } from "./audit.js"
import { destructiveChange, fileUpdateAction } from "./change-log.js"

const headers: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36",
  "x-forwarded-for": "203.0.113.9",
}
const header = (name: string) => headers[name]

const event = {
  action: "file.delete",
  category: "files" as const,
  title: "Permanently deleted a.txt",
  detail: "",
  target: "f1",
}

test("tells a move from a trash and from another update", () => {
  assert.equal(fileUpdateAction("a", { folderId: "b" }), "file.move")
  assert.equal(fileUpdateAction("a", { folderId: null }), "file.move")
  assert.equal(fileUpdateAction("a", { folderId: "a" }), "file.update")
  assert.equal(fileUpdateAction(null, { folderId: null }), "file.update")
  assert.equal(fileUpdateAction("a", {}), "file.update")
  assert.equal(
    fileUpdateAction("a", { folderId: "b", trashed: true }),
    "file.trash"
  )
  assert.equal(fileUpdateAction("a", { trashed: false }), "file.update")
})

test("a delete or move records the device and the number of files", () => {
  const built = buildAuditEvent("e1", "u1", {
    ...event,
    ...destructiveChange(header, 12),
  })

  assert.equal(built.device, "Chrome on Windows")
  assert.match(built.deviceId ?? "", /^dev_[0-9a-f]{24}$/)
  assert.equal(built.fileCount, 12)
  assert.doesNotMatch(JSON.stringify(built), /203\.0\.113/)
})

test("other events have no device or count fields at all", () => {
  const built = buildAuditEvent("e1", "u1", event)

  assert.ok(!("deviceId" in built))
  assert.ok(!("fileCount" in built))
})
