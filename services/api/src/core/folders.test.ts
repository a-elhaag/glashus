import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  CollectionReference,
  DocumentData,
} from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"
import { app } from "../app.js"
import { assertFolderExists, assertValidMove } from "./folders.js"

// work/
//   reports/
//     2026/
// photos/
const parents = new Map<string, string | null>([
  ["work", null],
  ["reports", "work"],
  ["2026", "reports"],
  ["photos", null],
])

function httpError(status: number) {
  return (error: unknown) =>
    error instanceof HTTPException && error.status === status
}

function folderCollection(ids: string[]) {
  return {
    doc: (id: string) => ({
      get: async () => ({ exists: ids.includes(id) }),
    }),
  } as unknown as CollectionReference<DocumentData>
}

test("a folder can move to the root or to an unrelated folder", () => {
  assert.doesNotThrow(() => assertValidMove(parents, "reports", null))
  assert.doesNotThrow(() => assertValidMove(parents, "reports", "photos"))
  assert.doesNotThrow(() => assertValidMove(parents, "2026", "work"))
})

test("a move to a folder the user does not have is not found", () => {
  for (const parentId of ["missing", ""]) {
    assert.throws(
      () => assertValidMove(parents, "reports", parentId),
      httpError(404)
    )
  }
})

test("a folder cannot move into itself or any of its subfolders", () => {
  for (const parentId of ["work", "reports", "2026"]) {
    assert.throws(
      () => assertValidMove(parents, "work", parentId),
      httpError(400)
    )
  }
})

test("an existing loop is rejected as a destination but can be undone", () => {
  const looped = new Map<string, string | null>([
    ...parents,
    ["a", "b"],
    ["b", "a"],
  ])
  assert.throws(() => assertValidMove(looped, "photos", "a"), httpError(400))
  assert.doesNotThrow(() => assertValidMove(looped, "a", null))
  assert.doesNotThrow(() => assertValidMove(looped, "a", "photos"))
})

test("a parent chain that ends at a deleted folder still terminates", () => {
  const orphaned = new Map<string, string | null>([
    ...parents,
    ["orphan", "deleted"],
  ])
  assert.doesNotThrow(() => assertValidMove(orphaned, "photos", "orphan"))
})

test("the root and the user's own folders exist", async () => {
  const folders = folderCollection(["work"])
  await assertFolderExists(folders, null)
  await assertFolderExists(folders, "work")
})

test("unknown and malformed folder IDs are not found", async () => {
  const folders = folderCollection(["work", "", "work/files/x"])
  for (const folderId of ["missing", "", "work/files/x"]) {
    await assert.rejects(
      assertFolderExists(folders, folderId),
      httpError(404)
    )
  }
})

test("single folder and file routes require authentication", async () => {
  for (const path of ["/v1/folders/work", "/v1/files/notes"]) {
    const response = await app.request(path)
    assert.equal(response.status, 401)
  }
})
