import type { FileRecord, Folder, UserProfile } from "@workspace/schema"
import { isTextInspectable } from "./scanner.js"

type ConsentMode = UserProfile["aiMode"]

/** Both the account and a real, non-Vault folder must permit AI access. */
export function effectiveAiConsent(
  account: unknown,
  folder: Folder | undefined
): ConsentMode {
  if (account !== "allow" && account !== "ask") return "off"
  if (
    !folder ||
    folder.vault ||
    (folder.aiConsent !== "allow" && folder.aiConsent !== "ask")
  )
    return "off"
  return account === "ask" || folder.aiConsent === "ask" ? "ask" : "allow"
}

export function isAiEligibleFile(file: FileRecord): boolean {
  return (
    file.trashedAt === null &&
    file.scanStatus === "clean" &&
    isTextInspectable(file.name, file.mime)
  )
}

type ConsentedFile = { file: FileRecord; folder: Folder; mode: "ask" | "allow" }

/** Decide the exact request scope before reading any file or invoking a model. */
export function planAiRead(input: {
  accountMode: unknown
  folders: Folder[]
  files: FileRecord[]
  folderId: string | null
  confirmedFolderIds: string[]
}): {
  candidates: ConsentedFile[]
  blockedReason: string | null
  confirmationFolders: { id: string; name: string }[]
} {
  const deny = (blockedReason: string) => ({
    candidates: [],
    blockedReason,
    confirmationFolders: [],
  })
  if (input.accountMode !== "ask" && input.accountMode !== "allow") {
    return deny(
      "AI access is turned off for your account. Review AI consent in Settings."
    )
  }
  const folderMap = new Map(input.folders.map((folder) => [folder.id, folder]))
  if (
    input.folderId !== null &&
    effectiveAiConsent(input.accountMode, folderMap.get(input.folderId)) ===
      "off"
  ) {
    return deny(
      "This folder does not permit AI access. Review folder consent in Settings."
    )
  }
  const candidates: ConsentedFile[] = []
  for (const file of input.files) {
    if (!file.folderId || !isAiEligibleFile(file)) continue
    if (input.folderId !== null && file.folderId !== input.folderId) continue
    const folder = folderMap.get(file.folderId)
    const mode = effectiveAiConsent(input.accountMode, folder)
    if (!folder || mode === "off") continue
    candidates.push({ file, folder, mode })
    if (candidates.length === 6) break
  }
  const confirmed = new Set(input.confirmedFolderIds)
  const required = new Map<string, { id: string; name: string }>()
  for (const { folder, mode } of candidates) {
    if (mode === "ask" && !confirmed.has(folder.id))
      required.set(folder.id, { id: folder.id, name: folder.name })
  }
  if (required.size > 0) {
    return {
      candidates: [],
      blockedReason:
        "Confirm AI access for the listed folders for this question only.",
      confirmationFolders: [...required.values()],
    }
  }
  return { candidates, blockedReason: null, confirmationFolders: [] }
}
