import type {
  ExposureRisk,
  ExposureSummaryResponse,
  FileRecord,
  Folder,
  ShareRecord,
  UserProfile,
} from "@workspace/schema"
import { isTextInspectable } from "./scanner.js"

type ExposureInput = {
  files: FileRecord[]
  shares: ShareRecord[]
  folders: Folder[]
  aiMode: UserProfile["aiMode"]
  armedCanaries: number
  now: number
}

// Higher is safer. These are product policy weights, not measured probabilities.
export function calculateExposure(
  input: ExposureInput
): ExposureSummaryResponse {
  const files = input.files.filter((file) => file.trashedAt === null)
  const fileMap = new Map(files.map((file) => [file.id, file]))
  const activeShares = input.shares.filter((share) => {
    if (share.revokedAt !== null) return false
    if (share.expiresAt !== null && Date.parse(share.expiresAt) <= input.now)
      return false
    if (share.maxDownloads !== null && share.downloads >= share.maxDownloads)
      return false
    return fileMap.has(share.fileId)
  })

  const ranked: { penalty: number; risk: ExposureRisk }[] = []
  const add = (penalty: number, risk: ExposureRisk) =>
    ranked.push({ penalty, risk })
  for (const share of activeShares) {
    const file = fileMap.get(share.fileId)!
    const sensitive = file.findingCount > 0 && !share.redacted
    if (share.audience === "anyone") {
      add(sensitive ? 18 : share.hasPin ? 4 : 8, {
        id: `risk-public-${share.id}`,
        kind: "public_link",
        fileId: file.id,
        shareId: share.id,
        title: sensitive
          ? `${file.name} is publicly shared unredacted`
          : `${file.name} has a public link`,
        detail: sensitive
          ? `${file.findingCount} sensitive finding(s) in the original. ${share.hasPin ? "PIN required." : "No PIN required."}`
          : share.hasPin
            ? "Anyone with the link and PIN can request access."
            : "Anyone with the link can request access.",
        actionLabel: "Revoke link",
      })
    } else if (sensitive) {
      add(12, {
        id: `risk-shared-${share.id}`,
        kind: "sensitive_shared",
        fileId: file.id,
        shareId: share.id,
        title: `${file.name} has ${file.findingCount} shared sensitive finding(s)`,
        detail:
          "The original is available to the invited recipient. Revoke access or share a redacted copy.",
        actionLabel: "Revoke access",
      })
    }

    if (share.expiresAt === null) {
      add(4, {
        id: `risk-never-${share.id}`,
        kind: "never_expires",
        fileId: file.id,
        shareId: share.id,
        title: `${file.name} has a link with no expiry`,
        detail:
          "Access has no time limit. Revoke the link or replace it with an expiring link.",
        actionLabel: "Revoke link",
      })
    }
  }

  // Consent is permission, not evidence that the AI has read a file.
  // Mirror the currently supported AI scope without changing consent enforcement.
  if (input.aiMode !== "off") {
    const folderMap = new Map(
      input.folders.map((folder) => [folder.id, folder])
    )
    const groups = new Map<string | null, FileRecord[]>()
    for (const file of files) {
      if (
        file.scanStatus !== "clean" ||
        !isTextInspectable(file.name, file.mime)
      )
        continue
      const folder =
        file.folderId === null ? null : folderMap.get(file.folderId)
      if (
        file.folderId !== null &&
        (!folder || folder.vault || folder.aiConsent === "off")
      )
        continue
      const group = groups.get(file.folderId) ?? []
      group.push(file)
      groups.set(file.folderId, group)
    }
    for (const [folderId, group] of groups) {
      const folder = folderId === null ? null : folderMap.get(folderId)!
      const mode =
        input.aiMode === "ask" || folder?.aiConsent === "ask" ? "ask" : "allow"
      const sensitive = group.some((file) => file.findingCount > 0)
      add((mode === "allow" ? 6 : 3) + (sensitive ? 4 : 0), {
        id: `risk-ai-${folderId === null ? "root" : `folder-${folderId}`}`,
        kind: "ai_consent",
        fileId: null,
        shareId: null,
        title: `AI access enabled for ${folder?.name ?? "Drive root"}`,
        detail: `${group.length} eligible file(s); consent mode: ${mode}.${sensitive ? " Includes files with sensitive findings." : ""} Review AI permissions in Settings.`,
        actionLabel: "Review AI consent",
      })
    }
  }

  ranked.sort(
    (a, b) => b.penalty - a.penalty || a.risk.id.localeCompare(b.risk.id)
  )
  return {
    score: Math.max(
      0,
      100 - ranked.reduce((total, item) => total + item.penalty, 0)
    ),
    publicLinks: activeShares.filter((share) => share.audience === "anyone")
      .length,
    sensitiveFindings: files.reduce(
      (total, file) => total + file.findingCount,
      0
    ),
    armedCanaries: input.armedCanaries,
    risks: ranked.map(({ risk }) => risk),
  }
}
