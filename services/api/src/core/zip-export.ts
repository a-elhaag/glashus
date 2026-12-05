import type { FileRecord, Folder } from "@workspace/schema"

/** Only clean files outside Trash go into the ZIP. */
export function isExportable(file: FileRecord): boolean {
  return file.scanStatus === "clean" && file.trashedAt === null
}

/** One safe path segment: no separators, control characters, "." or "..". */
function segment(name: string): string {
  const safe = name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim()
  return safe === "" || safe === "." || safe === ".." ? "_" : safe
}

function folderPath(
  folderId: string | null,
  folders: ReadonlyMap<string, Folder>
): string[] {
  const parts: string[] = []
  const seen = new Set<string>()
  let id = folderId
  // `seen` stops a broken parent loop.
  while (id && !seen.has(id)) {
    seen.add(id)
    const folder = folders.get(id)
    if (!folder) break
    parts.unshift(segment(folder.name))
    id = folder.parentId
  }
  return parts
}

/**
 * Gives each file its path inside the ZIP. Names that clash, ignoring case, get
 * a number, as in "notes (2).txt".
 */
export function zipPaths(
  files: readonly FileRecord[],
  folders: readonly Folder[]
): Map<string, string> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const wanted = files.map((file) => ({
    id: file.id,
    parts: folderPath(file.folderId, byId),
    name: segment(file.name),
  }))
  // A file may not take the name of a folder beside it.
  const taken = new Set<string>()
  for (const { parts } of wanted) {
    for (let i = 1; i <= parts.length; i++) {
      taken.add(parts.slice(0, i).join("/").toLowerCase())
    }
  }

  const paths = new Map<string, string>()
  for (const { id, parts, name } of wanted) {
    const dot = name.lastIndexOf(".")
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ""
    let path = [...parts, name].join("/")
    for (let n = 2; taken.has(path.toLowerCase()); n++) {
      path = [...parts, `${stem} (${n})${ext}`].join("/")
    }
    taken.add(path.toLowerCase())
    paths.set(id, path)
  }
  return paths
}
