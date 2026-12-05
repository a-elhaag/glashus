// Prepares a file's bytes for inspection: decides whether they are text, cuts
// long text into pieces and turns byte offsets into line numbers.

const NEWLINE = 0x0a

/** DLP accepts 0.5 MB per request; the rest is room for the configuration. */
const MAX_CHUNK_BYTES = 400_000

/** A value up to this long is whole in at least one chunk. */
const OVERLAP_BYTES = 4_000

/** Returns null for content that is not text, which cannot be inspected here. */
export function decodeText(content: Buffer): string | null {
  const encoding =
    content[0] === 0xff && content[1] === 0xfe
      ? "utf-16le"
      : content[0] === 0xfe && content[1] === 0xff
        ? "utf-16be"
        : "utf-8"
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(content)
    return text.includes("\0") ? null : text
  } catch {
    return null
  }
}

export interface Chunk {
  text: string
  /** Where the chunk starts in the UTF-8 form of the whole text. */
  byteOffset: number
}

/** Moves an index back to the first byte of the character it falls in. */
function characterStart(bytes: Buffer, index: number): number {
  let start = index
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start -= 1
  return start
}

export function splitText(
  text: string,
  maxBytes = MAX_CHUNK_BYTES,
  overlapBytes = OVERLAP_BYTES
): Chunk[] {
  // Smaller chunks could fail to move forward.
  if (maxBytes < 16 || overlapBytes < 0 || overlapBytes > maxBytes / 4) {
    throw new RangeError("Invalid chunk size or overlap")
  }
  const bytes = Buffer.from(text, "utf8")
  const chunks: Chunk[] = []
  let start = 0

  while (start < bytes.length) {
    let end = bytes.length
    if (end - start > maxBytes) {
      end = characterStart(bytes, start + maxBytes)
      // Cut after a line break if there is one in the second half.
      const lineEnd = bytes.lastIndexOf(NEWLINE, end - 1) + 1
      if (lineEnd > start + maxBytes / 2) end = lineEnd
    }
    chunks.push({
      text: bytes.toString("utf8", start, end),
      byteOffset: start,
    })
    if (end === bytes.length) break
    start = characterStart(bytes, end - overlapBytes)
  }
  return chunks
}

/** Returns a function giving the line, counted from 1, of a byte offset. */
export function lineLocator(text: string): (byteOffset: number) => number {
  const bytes = Buffer.from(text, "utf8")
  const lineStarts = [0]
  for (let i = bytes.indexOf(NEWLINE); i !== -1;) {
    lineStarts.push(i + 1)
    i = bytes.indexOf(NEWLINE, i + 1)
  }

  return (byteOffset) => {
    // Count the lines that start at or before the offset.
    let low = 0
    let high = lineStarts.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (lineStarts[middle]! <= byteOffset) low = middle + 1
      else high = middle
    }
    return low
  }
}
