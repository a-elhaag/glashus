import { extname } from "node:path"

const MAX_SUGGESTIONS = 3
const MAX_NAME_LENGTH = 120

/** Sanitizes a suggested filename and preserves the original extension. */
export function normalizeSuggestedName(
  candidate: string,
  currentName: string
): string | null {
  const ext = extname(currentName)
  const cleaned = candidate
    .trim()
    .replace(/^[-*•\d.)\s]+/, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[/\\:*?"<>|\0]/g, "-")
    .replace(/^[-.\s]+/, "")
    .replace(/\s+/g, " ")
    .trim()

  if (!cleaned) return null
  const withExt =
    ext && !cleaned.toLowerCase().endsWith(ext.toLowerCase())
      ? `${cleaned}${ext}`
      : cleaned
  const trimmed = withExt.slice(0, MAX_NAME_LENGTH).trim()
  if (!trimmed || trimmed === "." || trimmed === "..") return null
  return trimmed
}

/** Parses up to 3 unique filename suggestions from a model response. */
export function parseSuggestedNames(
  raw: string,
  currentName: string
): string[] {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")

  let items: string[] = []
  try {
    const parsed: unknown = JSON.parse(text)
    if (Array.isArray(parsed)) {
      items = parsed.filter((v): v is string => typeof v === "string")
    }
  } catch {
    items = text.split(/\r?\n/)
  }

  const seen = new Set<string>([currentName.toLowerCase()])
  const results: string[] = []
  for (const item of items) {
    const normalized = normalizeSuggestedName(item, currentName)
    if (!normalized) continue
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    results.push(normalized)
    if (results.length >= MAX_SUGGESTIONS) break
  }
  return results
}
