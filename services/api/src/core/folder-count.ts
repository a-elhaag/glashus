import type {
  CollectionReference,
  DocumentData,
} from "firebase-admin/firestore"

/**
 * Counts the files in a folder and all folders under it, for mass-change
 * alerts. Files already in Trash were counted when they were trashed.
 */
export async function countFilesInTree(
  folders: CollectionReference<DocumentData>,
  files: CollectionReference<DocumentData>,
  folderId: string
): Promise<number> {
  // Guards against a loop in the stored folder data.
  const seen = new Set([folderId])
  let level = [folderId]
  let count = 0

  while (level.length > 0) {
    const results = await Promise.all(
      level.map((id) =>
        Promise.all([
          files.where("folderId", "==", id).get(),
          folders.where("parentId", "==", id).get(),
        ])
      )
    )
    level = []
    for (const [fileSnap, folderSnap] of results) {
      count += fileSnap.docs.filter(
        (doc) => typeof doc.data().trashedAt !== "string"
      ).length
      for (const { id } of folderSnap.docs) {
        if (seen.has(id)) continue
        seen.add(id)
        level.push(id)
      }
    }
  }
  return count
}
