import type {
  CollectionReference,
  DocumentData,
} from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"

/**
 * Throws 404 unless `folderId` is the Drive root (`null`) or a folder in
 * `folders`, which must be the caller's own folder collection.
 */
export async function assertFolderExists(
  folders: CollectionReference<DocumentData>,
  folderId: string | null,
  message = "Folder not found."
): Promise<void> {
  if (folderId === null) return
  // `doc()` throws on an empty ID and reads a slash as a nested path.
  if (folderId !== "" && !folderId.includes("/")) {
    const snap = await folders.doc(folderId).get()
    if (snap.exists) return
  }
  throw new HTTPException(404, { message })
}

/**
 * Checks that `folderId` can move under `parentId`. `parents` maps each of the
 * caller's folder IDs to its parent ID.
 */
export function assertValidMove(
  parents: ReadonlyMap<string, string | null>,
  folderId: string,
  parentId: string | null
): void {
  if (parentId === null) return
  if (!parents.has(parentId)) {
    throw new HTTPException(404, { message: "Parent folder not found." })
  }

  // Walk from the new parent up to the root.
  const seen = new Set<string>()
  let cursor: string | null = parentId
  while (cursor !== null) {
    if (cursor === folderId) {
      throw new HTTPException(400, {
        message: "A folder cannot be moved into itself or its subfolders.",
      })
    }
    if (seen.has(cursor)) {
      throw new HTTPException(400, {
        message: "The destination folder is part of a folder loop.",
      })
    }
    seen.add(cursor)
    cursor = parents.get(cursor) ?? null
  }
}
