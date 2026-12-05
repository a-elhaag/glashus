import type { FileRecord, Folder, UserProfile } from "@workspace/schema"
import { isSupportedDocumentFile } from "./extract-text.js"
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
    (isTextInspectable(file.name, file.mime) ||
      isSupportedDocumentFile(file.name, file.mime))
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

/** Prepared metadata contains no file contents. It can only be staged after
 * the final policy check approves the entire scope. */
export type PendingAiRead = {
  fileId: string
  folderId: string
  fileName: string
  maskedCount: number
  sentChars: number
  sourceVersion?: number
  sourceUpdatedAt?: string
}

export function stageAuthorizedAiReads(
  plan: ReturnType<typeof planAiRead>,
  pending: PendingAiRead[],
  stage: (read: PendingAiRead, folder: Folder, mode: "ask" | "allow") => void
): boolean {
  if (
    plan.blockedReason ||
    pending.length === 0 ||
    plan.candidates.length !== pending.length
  )
    return false
  const approved = new Map(
    plan.candidates.map((candidate) => [candidate.file.id, candidate])
  )
  if (
    approved.size !== pending.length ||
    new Set(pending.map((read) => read.fileId)).size !== pending.length
  )
    return false
  if (
    pending.some((read) => {
      const candidate = approved.get(read.fileId)
      return (
        candidate?.folder.id !== read.folderId ||
        (read.sourceVersion !== undefined &&
          candidate?.file.currentVersion !== read.sourceVersion) ||
        (read.sourceUpdatedAt !== undefined &&
          candidate?.file.updatedAt !== read.sourceUpdatedAt)
      )
    })
  )
    return false
  for (const read of pending) {
    const candidate = approved.get(read.fileId)!
    stage(read, candidate.folder, candidate.mode)
  }
  return true
}
