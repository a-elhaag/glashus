import type {
  CleanupSuggestion,
  FileRecord,
  ShareRecord,
} from "@workspace/schema"

export const STALE_DAYS = 180
export const STALE_MS = STALE_DAYS * 24 * 60 * 60 * 1000
export type CleanupFile = FileRecord & {
  checksum: string | null
  protected: boolean
}
type Activity = { action: string; target: string; time: string }

export function activeShare(share: ShareRecord, now: number): boolean {
  return (
    share.revokedAt === null &&
    (share.expiresAt === null || Date.parse(share.expiresAt) > now) &&
    (share.maxDownloads === null || share.downloads < share.maxDownloads)
  )
}

/** Upload SHA-256 may be only a sample; it is never proof of a full match. */
export function duplicateCandidates(
  files: readonly CleanupFile[]
): CleanupFile[] {
  const groups = new Map<string, CleanupFile[]>()
  for (const file of files) {
    if (
      file.protected ||
      file.trashedAt !== null ||
      file.scanStatus !== "clean" ||
      !file.sha256
    )
      continue
    const key = `${file.size}:${file.sha256}`
    const group = groups.get(key) ?? []
    group.push(file)
    groups.set(key, group)
  }
  return [...groups.values()].filter((group) => group.length > 1).flat()
}

export function calculateCleanup(input: {
  files: CleanupFile[]
  shares: ShareRecord[]
  activity: Activity[]
  now: number
}): CleanupSuggestion[] {
  const files = input.files.filter((file) => file.trashedAt === null)
  const byId = new Map(files.map((file) => [file.id, file]))
  const shares = input.shares.filter(
    (share) => activeShare(share, input.now) && byId.has(share.fileId)
  )
  const sharedIds = new Set(shares.map((share) => share.fileId))
  const shareFile = new Map(
    input.shares.map((share) => [share.id, share.fileId])
  )
  const recent = new Set<string>()
  for (const event of input.activity) {
    if (Date.parse(event.time) < input.now - STALE_MS) continue
    if (event.action === "share.download") {
      const fileId = shareFile.get(event.target)
      if (fileId) recent.add(fileId)
    } else if (
      ["file.preview", "file.download", "ai.read"].includes(event.action)
    ) {
      recent.add(event.target)
    }
  }
  const suggestions: CleanupSuggestion[] = []
  const duplicateGroupIds = new Set<string>()
  const groups = new Map<string, CleanupFile[]>()
  for (const file of duplicateCandidates(files)) {
    if (!file.checksum) continue
    const key = `${file.size}:${file.sha256}:${file.checksum}`
    const group = groups.get(key) ?? []
    group.push(file)
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    for (const file of group) duplicateGroupIds.add(file.id)
    // Keep an actively shared copy first; otherwise keep the most recent one.
    const sorted = [...group].sort(
      (a, b) =>
        Number(sharedIds.has(b.id)) - Number(sharedIds.has(a.id)) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id)
    )
    const keeper = sorted[0]!
    for (const file of sorted.slice(1)) {
      if (sharedIds.has(file.id)) continue
      suggestions.push({
        id: `duplicate-${file.id}`,
        kind: "duplicate",
        title: `Duplicate file: ${file.name}`,
        reason: `Same size, stored SHA-256 sample and full-object checksums as ${keeper.name}. Keep that copy; this one has no active shares.`,
        reclaimBytes: file.size,
        actionLabel: "Move to Trash",
        fileId: file.id,
        shareId: null,
      })
    }
  }

  for (const file of files) {
    if (
      file.protected ||
      duplicateGroupIds.has(file.id) ||
      sharedIds.has(file.id)
    )
      continue
    if (file.scanStatus === "blocked") {
      suggestions.push({
        id: `blocked-${file.id}`,
        kind: "blocked",
        title: `Blocked upload: ${file.name}`,
        reason:
          "This upload was blocked by the security scan. Moving its record to Trash does not reclaim counted clean storage.",
        reclaimBytes: 0,
        actionLabel: "Move to Trash",
        fileId: file.id,
        shareId: null,
      })
      continue
    }
    if (file.scanStatus !== "clean" || recent.has(file.id)) continue
    const created = Date.parse(file.createdAt)
    const updated = Date.parse(file.updatedAt)
    if (!Number.isFinite(created) || !Number.isFinite(updated)) continue
    const lastChange = Math.max(created, updated)
    if (input.now - lastChange < STALE_MS) continue
    const days = Math.floor((input.now - lastChange) / (24 * 60 * 60 * 1000))
    suggestions.push({
      id: `stale-${file.id}`,
      kind: "stale",
      title: `Stale file: ${file.name}`,
      reason: `Last metadata change was ${days} days ago, no recorded access in the last ${STALE_DAYS} days, and no active shares. Review before moving to Trash.`,
      reclaimBytes: file.size,
      actionLabel: "Move to Trash",
      fileId: file.id,
      shareId: null,
    })
  }
  for (const share of shares) {
    if (share.expiresAt !== null) continue
    suggestions.push({
      id: `share-${share.id}`,
      kind: "never_expires",
      title: `Permanent share link: ${share.fileName}`,
      reason:
        "This active link has no expiry date. Revoking it disables access without deleting the file.",
      reclaimBytes: 0,
      actionLabel: "Revoke link",
      fileId: null,
      shareId: share.id,
    })
  }
  return suggestions.sort(
    (a, b) => b.reclaimBytes - a.reclaimBytes || a.id.localeCompare(b.id)
  )
}
