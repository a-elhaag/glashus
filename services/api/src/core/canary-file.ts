// The bait file behind a canary: an ordinary file in the user's drive, filled
// with made-up text. It must never contain real data, and nothing in it may
// tell an intruder that it is bait.

import { createHash } from "node:crypto"

const BAIT_TEXT = `Internal archive - do not distribute

ref,entry,updated
A-001,primary,2024-03-11
A-002,secondary,2024-05-02
A-003,backup,2024-08-19
`

const MIME_BY_EXTENSION: Record<string, string> = {
  csv: "text/csv",
  txt: "text/plain",
  pdf: "application/pdf",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

export function baitMime(name: string): string {
  const extension = name.split(".").at(-1)?.toLowerCase() ?? ""
  return Object.hasOwn(MIME_BY_EXTENSION, extension)
    ? MIME_BY_EXTENSION[extension]!
    : "application/octet-stream"
}

/** The content to store and the file record that points to it. */
export function newBaitFile(
  name: string,
  folderId: string | null,
  now: string
) {
  const content = Buffer.from(BAIT_TEXT, "utf8")
  return {
    content,
    record: {
      name,
      folderId,
      mime: baitMime(name),
      size: content.length,
      currentVersion: 1,
      // Written by the API itself, so there is nothing to scan. Only clean
      // files can be opened, and an opened canary is the point.
      scanStatus: "clean" as const,
      exposure: "private" as const,
      findingCount: 0,
      originalBlocked: false,
      hasRedactedCopy: false,
      trashedAt: null,
      purgeAt: null,
      sha256: createHash("sha256").update(content).digest("hex"),
      createdAt: now,
      updatedAt: now,
    },
  }
}
