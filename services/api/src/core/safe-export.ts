import { createHash } from "node:crypto"
import { MAX_RESTORE_BYTES } from "@workspace/schema"

export {
  MAX_EXPORT_FILES,
  MAX_EXPORT_FILE_BYTES,
  MAX_EXPORT_BYTES,
  MAX_RESTORE_BYTES,
} from "@workspace/schema"
export const MAX_EXPORT_TOKENS = 1000

export type ByteRange = { start: number; end: number }
export type TokenReference = ByteRange & { token: string; fileId: string }
export type ExportSource = { fileId: string; size: number; sha256: string }
const TOKEN_PATTERN = /\[GLASHUS_[a-f0-9]{24}_\d+\]/g

export function decodeText(data: Buffer): string {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(data)
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text))
    throw new Error("Binary content is not supported")
  return text
}

export function describeSource(fileId: string, bytes: Buffer): ExportSource {
  return {
    fileId,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }
}

/** Validate all offsets and merge overlapping detector findings before replacement. */
export function mergeRanges(data: Buffer, ranges: ByteRange[]): ByteRange[] {
  const sorted = ranges
    .map(({ start, end }) => {
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start ||
        end > data.length
      )
        throw new Error("Invalid detector range")
      // The detector operates on UTF-8 bytes; a range must start/end on a character boundary.
      if (
        (data[start]! & 0xc0) === 0x80 ||
        (end < data.length && (data[end]! & 0xc0) === 0x80)
      )
        throw new Error("Invalid UTF-8 range")
      return { start, end }
    })
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: ByteRange[] = []
  for (const range of sorted) {
    const previous = merged[merged.length - 1]
    if (previous && range.start < previous.end)
      previous.end = Math.max(previous.end, range.end)
    else merged.push(range)
  }
  return merged
}

export function tokenizeDocument(input: {
  fileId: string
  data: Buffer
  ranges: ByteRange[]
  namespace: string
  firstToken: number
}): { text: string; references: TokenReference[] } {
  if (!/^[a-f0-9]{24}$/.test(input.namespace))
    throw new Error("Invalid token namespace")
  if (decodeText(input.data).includes(`[GLASHUS_${input.namespace}_`))
    throw new Error("Token namespace collision")
  const parts: Buffer[] = []
  const references: TokenReference[] = []
  let cursor = 0
  for (const range of mergeRanges(input.data, input.ranges)) {
    const index = input.firstToken + references.length
    if (index > MAX_EXPORT_TOKENS)
      throw new Error("Too many sensitive findings")
    const token = `[GLASHUS_${input.namespace}_${index}]`
    parts.push(input.data.subarray(cursor, range.start), Buffer.from(token))
    references.push({ ...range, token, fileId: input.fileId })
    cursor = range.end
  }
  parts.push(input.data.subarray(cursor))
  return { text: decodeText(Buffer.concat(parts)), references }
}

export function requestedTokens(text: string): string[] {
  return [...new Set(text.match(TOKEN_PATTERN) ?? [])]
}

/** The map holds references, not raw secrets. Verify sources before restoration. */
export function restoreTokenizedText(
  text: string,
  references: TokenReference[],
  sources: ExportSource[],
  content: Map<string, Buffer>
): { text: string; restoredCount: number } {
  const byToken = new Map(references.map((ref) => [ref.token, ref]))
  const bySource = new Map(sources.map((source) => [source.fileId, source]))
  const replacements = new Map<string, string>()
  for (const token of requestedTokens(text)) {
    const ref = byToken.get(token)
    if (!ref) throw new Error("Token does not belong to this export")
    const expected = bySource.get(ref.fileId)
    const bytes = content.get(ref.fileId)
    if (!expected || !bytes) throw new Error("Source file unavailable")
    const actual = describeSource(ref.fileId, bytes)
    if (actual.size !== expected.size || actual.sha256 !== expected.sha256)
      throw new Error("Source file changed")
    mergeRanges(bytes, [ref])
    replacements.set(token, decodeText(bytes.subarray(ref.start, ref.end)))
  }
  if (replacements.size === 0) throw new Error("No export tokens found")
  let outputBytes = Buffer.byteLength(text)
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    outputBytes +=
      Buffer.byteLength(replacements.get(match[0])!) -
      Buffer.byteLength(match[0])
    if (outputBytes > MAX_RESTORE_BYTES)
      throw new Error("Restored content is too large")
  }
  let restoredCount = 0
  const restored = text.replace(TOKEN_PATTERN, (token) => {
    restoredCount++
    return replacements.get(token)!
  })
  if (Buffer.byteLength(restored) > MAX_RESTORE_BYTES)
    throw new Error("Restored content is too large")
  return { text: restored, restoredCount }
}
