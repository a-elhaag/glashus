import assert from "node:assert/strict"
import { test } from "node:test"
import type { FileRecord, Folder } from "@workspace/schema"

import { isExportable, zipPaths } from "./zip-export.js"

const file = (id: string, name: string, folderId: string | null = null) =>
  ({ id, name, folderId, scanStatus: "clean", trashedAt: null }) as FileRecord
const folder = (id: string, name: string, parentId: string | null = null) =>
  ({ id, name, parentId }) as Folder

test("leaves out Trash and files that are not clean", () => {
  const base = file("a", "a.txt")
  assert.equal(isExportable(base), true)
  assert.equal(isExportable({ ...base, trashedAt: "2026-12-01" }), false)
  assert.equal(isExportable({ ...base, scanStatus: "blocked" }), false)
  assert.equal(isExportable({ ...base, scanStatus: "quarantined" }), false)
})

test("keeps the folder structure", () => {
  const paths = zipPaths(
    [file("a", "tax.pdf", "child")],
    [folder("root", "Money"), folder("child", "2026", "root")]
  )
  assert.equal(paths.get("a"), "Money/2026/tax.pdf")
})

test("numbers names that clash, ignoring case", () => {
  const paths = zipPaths(
    [file("a", "n.txt"), file("b", "N.txt"), file("c", "Work")],
    [folder("w", "work")]
  )
  assert.equal(paths.get("a"), "n.txt")
  assert.equal(paths.get("b"), "N (2).txt")
  const withFolder = zipPaths(
    [file("c", "Work"), file("d", "x", "w")],
    [folder("w", "work")]
  )
  assert.equal(withFolder.get("c"), "Work (2)")
})

test("a name cannot climb out of the ZIP, and folder loops end", () => {
  const paths = zipPaths(
    [file("a", "../../evil", "x"), file("b", "..")],
    [folder("x", "..", "y"), folder("y", "a/b", "x")]
  )
  assert.equal(paths.get("a"), "a_b/_/.._.._evil")
  assert.equal(paths.get("b"), "_")
})
