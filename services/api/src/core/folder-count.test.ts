import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  CollectionReference,
  DocumentData,
} from "firebase-admin/firestore"

import { countFilesInTree } from "./folder-count.js"

/** Just enough of a collection to answer `where(field, "==", value)`. */
function collection(documents: Record<string, DocumentData>) {
  return {
    where: (field: string, _operator: "==", value: string) => ({
      get: async () => ({
        docs: Object.entries(documents)
          .filter(([, data]) => data[field] === value)
          .map(([id, data]) => ({ id, data: () => data })),
      }),
    }),
  } as unknown as CollectionReference<DocumentData>
}

// work/ (a, b)
//   reports/ (c)
//     2026/ (d, trashed)
// photos/ (e)
const folders = collection({
  work: { parentId: null },
  reports: { parentId: "work" },
  "2026": { parentId: "reports" },
  photos: { parentId: null },
})
const files = collection({
  a: { folderId: "work", trashedAt: null },
  b: { folderId: "work" },
  c: { folderId: "reports", trashedAt: null },
  d: { folderId: "2026", trashedAt: null },
  trashed: { folderId: "2026", trashedAt: "2026-12-01T00:00:00Z" },
  e: { folderId: "photos", trashedAt: null },
})

test("counts the files of a folder and everything under it", async () => {
  assert.equal(await countFilesInTree(folders, files, "work"), 4)
  assert.equal(await countFilesInTree(folders, files, "reports"), 2)
})

test("an empty folder has no files", async () => {
  assert.equal(await countFilesInTree(folders, files, "missing"), 0)
})

test("stops on a folder loop", async () => {
  const loop = collection({ x: { parentId: "y" }, y: { parentId: "x" } })
  const inLoop = collection({ a: { folderId: "x" }, b: { folderId: "y" } })

  assert.equal(await countFilesInTree(loop, inLoop, "x"), 2)
})
