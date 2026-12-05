// How deletes and moves are written to the audit log, so they can be counted.

import { requestDevice } from "./devices.js"

export type FileUpdateAction = "file.trash" | "file.move" | "file.update"

export function fileUpdateAction(
  folderId: string | null,
  update: { folderId?: string | null; trashed?: boolean }
): FileUpdateAction {
  if (update.trashed) return "file.trash"
  if (update.folderId !== undefined && update.folderId !== folderId) {
    return "file.move"
  }
  return "file.update"
}

/** The extra audit fields of a request that deletes or moves files. */
export function destructiveChange(
  header: (name: string) => string | undefined,
  fileCount: number
) {
  const { id, label } = requestDevice(header)
  // The label is what the Activity screen shows.
  return { device: label, deviceId: id, fileCount }
}
