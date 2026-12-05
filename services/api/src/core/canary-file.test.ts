import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { FileRecordSchema } from "@workspace/schema"

import { baitMime, newBaitFile } from "./canary-file.js"
import { toFileRecord } from "./serializers.js"

const now = "2026-12-05T10:00:00.000Z"

test("builds a clean file that matches its content", () => {
  const { content, record } = newBaitFile("passwords.txt", "folder1", now)

  const file = FileRecordSchema.parse(toFileRecord("f1", record))
  assert.equal(file.scanStatus, "clean")
  assert.equal(file.folderId, "folder1")
  assert.equal(file.size, content.length)
  assert.equal(file.sha256, createHash("sha256").update(content).digest("hex"))
})

test("does not tell an intruder that the file is bait", () => {
  const { content, record } = newBaitFile("passwords.txt", null, now)

  assert.doesNotMatch(content.toString("utf8"), /canary|bait|glashus/i)
  assert.doesNotMatch(JSON.stringify(record), /canary|bait/i)
})

test("takes the type from the extension", () => {
  assert.equal(baitMime("list.CSV"), "text/csv")
  assert.equal(baitMime("bank-statements-2024.zip"), "application/zip")
  assert.equal(baitMime("no-extension"), "application/octet-stream")
  assert.equal(baitMime("file.constructor"), "application/octet-stream")
})
