// Decides what a scan changes in a file's stored findings. The database access
// itself is behind FindingsStore.

import type { Finding } from "./findings.js"

export interface FindingChanges {
  write: Finding[]
  removeIds: string[]
  /** Findings the user has not marked as safe. */
  findingCount: number
}

export interface FindingsStore {
  /** Reads the stored findings and applies the changes atomically. */
  update(
    uid: string,
    fileId: string,
    change: (stored: Finding[]) => FindingChanges
  ): Promise<void>
}

/**
 * A user's "safe" mark survives a rescan only if the finding still looks the
 * same. A fully hidden value cannot be compared, so its mark is dropped.
 */
function staysSafe(finding: Finding, previous: Finding | undefined): boolean {
  return (
    previous?.safe === true &&
    previous.type === finding.type &&
    previous.maskedValue === finding.maskedValue &&
    finding.maskedValue !== "••••"
  )
}

export function planChanges(
  stored: Finding[],
  found: Finding[]
): FindingChanges {
  const previous = new Map(stored.map((finding) => [finding.id, finding]))
  const write = found.map((finding) => ({
    ...finding,
    safe: staysSafe(finding, previous.get(finding.id)),
  }))
  const kept = new Set(found.map((finding) => finding.id))

  return {
    write,
    removeIds: [...previous.keys()].filter((id) => !kept.has(id)),
    findingCount: write.filter((finding) => !finding.safe).length,
  }
}

/** Replaces a file's findings with the result of a complete scan. */
export async function saveFindings(
  store: FindingsStore,
  uid: string,
  fileId: string,
  found: Finding[]
): Promise<void> {
  await store.update(uid, fileId, (stored) => planChanges(stored, found))
}
