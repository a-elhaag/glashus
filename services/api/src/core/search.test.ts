import assert from "node:assert/strict"
import { test } from "node:test"
import type { FileRecord, Folder, SearchQuery } from "@workspace/schema"

import { searchDrive } from "./search.js"

const file = (name: string, extra: Partial<FileRecord> = {}) =>
  ({
    name,
    folderId: null,
    mime: "application/pdf",
    exposure: "private",
    trashedAt: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  }) as FileRecord

const folder = (name: string, parentId: string | null = null) =>
  ({ name, parentId, updatedAt: "2026-12-01T00:00:00.000Z" }) as Folder

function search(
  files: FileRecord[],
  query: Partial<SearchQuery> = {},
  folders: Folder[] = []
) {
  const result = searchDrive(folders, files, {
    q: "tax",
    limit: 20,
    ...query,
  })
  return {
    files: result.files.map((f) => f.name),
    folders: result.folders.map((f) => f.name),
    total: result.total,
  }
}

test("matches part of a name, ignoring case", () => {
  const result = search(
    [file("My TAX form"), file("holiday.jpg")],
    { q: "Tax" },
    [folder("Taxes"), folder("Photos")]
  )
  assert.deepEqual(result, {
    files: ["My TAX form"],
    folders: ["Taxes"],
    total: 2,
  })
})

test("orders by exact name, then start, then anywhere, then newest", () => {
  const result = search([
    file("old-tax"),
    file("tax-2025"),
    file("tax-2026", { updatedAt: "2026-12-04T00:00:00.000Z" }),
    file("tax"),
  ])
  assert.deepEqual(result.files, ["tax", "tax-2026", "tax-2025", "old-tax"])
})

test("leaves out Trash", () => {
  const result = search([
    file("tax", { trashedAt: "2026-12-02T00:00:00.000Z" }),
  ])
  assert.equal(result.total, 0)
})

test("filters by each file type", () => {
  const files = [
    file("tax.pdf"),
    file("tax.png", { mime: "image/png" }),
    file("tax.mp4", { mime: "video/mp4" }),
    file("tax.m4a", { mime: "audio/mp4" }),
    file("tax.csv", { mime: "text/csv" }),
    file("tax.docx", {
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  ]
  const expected = {
    pdf: ["tax.pdf"],
    image: ["tax.png"],
    video: ["tax.mp4"],
    audio: ["tax.m4a"],
    text: ["tax.csv"],
    document: ["tax.docx"],
  } as const
  for (const [type, names] of Object.entries(expected)) {
    assert.deepEqual(
      search(files, { type: type as keyof typeof expected }).files,
      names
    )
  }
})

test("filters by folder, including the top level, without subfolders", () => {
  const files = [
    file("tax-top"),
    file("tax-in", { folderId: "money" }),
    file("tax-deeper", { folderId: "child" }),
  ]
  const folders = [folder("tax sub", "money"), folder("tax root")]

  assert.deepEqual(search(files, { folderId: "money" }, folders), {
    files: ["tax-in"],
    folders: ["tax sub"],
    total: 2,
  })
  assert.deepEqual(search(files, { folderId: "root" }, folders), {
    files: ["tax-top"],
    folders: ["tax root"],
    total: 2,
  })
})

test("exposure and type filters return files only", () => {
  const files = [file("tax-a"), file("tax-b", { exposure: "public" })]
  assert.deepEqual(search(files, { exposure: "public" }, [folder("tax")]), {
    files: ["tax-b"],
    folders: [],
    total: 1,
  })
  assert.deepEqual(search(files, { type: "pdf" }, [folder("tax")]).folders, [])
})

test("filters by date changed, and all filters must match", () => {
  const files = [
    file("tax-old", { updatedAt: "2026-01-01T00:00:00.000Z" }),
    file("tax-new"),
    file("tax-new.png", { mime: "image/png" }),
  ]
  const result = search(files, {
    updatedAfter: "2026-06-01T00:00:00.000Z",
    type: "pdf",
  })
  assert.deepEqual(result.files, ["tax-new"])
})

test("limits each list but counts every match", () => {
  const result = search([file("tax1"), file("tax2")], { limit: 1 }, [
    folder("tax3"),
    folder("tax4"),
  ])
  assert.equal(result.files.length, 1)
  assert.equal(result.folders.length, 1)
  assert.equal(result.total, 4)
})
