import type {
  FileRecord,
  Folder,
  SearchFileType,
  SearchQuery,
  SearchResponse,
} from "@workspace/schema"

// Word, Excel, PowerPoint, OpenDocument and RTF.
const DOCUMENT_MIME =
  /^(application\/(msword|rtf|vnd\.ms-|vnd\.openxmlformats-officedocument\.|vnd\.oasis\.opendocument\.)|text\/rtf$)/

function isType(mime: string, type: SearchFileType): boolean {
  const value = mime.toLowerCase()
  if (type === "pdf") return value === "application/pdf"
  if (type === "document") return DOCUMENT_MIME.test(value)
  return value.startsWith(`${type}/`)
}

const normalize = (text: string) => text.normalize("NFC").toLowerCase()

/** 0 for the whole name, 1 for its start, 2 elsewhere, null for no match. */
function rank(name: string, query: string): number | null {
  const value = normalize(name)
  if (value === query) return 0
  if (value.startsWith(query)) return 1
  return value.includes(query) ? 2 : null
}

/** Matching names, best match first and then most recently changed. */
function byName<T extends { name: string; updatedAt: string }>(
  items: readonly T[],
  query: string
): T[] {
  return items
    .flatMap((item) => {
      const score = rank(item.name, query)
      return score === null ? [] : [{ item, score }]
    })
    .sort(
      (a, b) =>
        a.score - b.score || b.item.updatedAt.localeCompare(a.item.updatedAt)
    )
    .map(({ item }) => item)
}

/**
 * Searches one user's folders and files by name, narrowed by metadata filters.
 * Trash is never included. The limit applies to each list on its own.
 */
export function searchDrive(
  folders: readonly Folder[],
  files: readonly FileRecord[],
  query: SearchQuery
): SearchResponse {
  const { type, folderId, exposure, updatedAfter, limit } = query
  const after = updatedAfter ? Date.parse(updatedAfter) : null
  const wanted = normalize(query.q)

  const inScope = (parent: string | null, updatedAt: string) =>
    (folderId === undefined ||
      parent === (folderId === "root" ? null : folderId)) &&
    (after === null || Date.parse(updatedAt) > after)

  // Folders have no type or exposure, so those filters leave only files.
  const matchingFolders =
    type || exposure
      ? []
      : byName(
          folders.filter((f) => inScope(f.parentId, f.updatedAt)),
          wanted
        )
  const matchingFiles = byName(
    files.filter(
      (f) =>
        f.trashedAt === null &&
        inScope(f.folderId, f.updatedAt) &&
        (!type || isType(f.mime, type)) &&
        (!exposure || f.exposure === exposure)
    ),
    wanted
  )

  return {
    folders: matchingFolders.slice(0, limit),
    files: matchingFiles.slice(0, limit),
    total: matchingFolders.length + matchingFiles.length,
  }
}
