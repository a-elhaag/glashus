import { inflateSync } from "node:zlib"

export function isPdfFile(filename: string, mime: string): boolean {
  return (
    mime.toLowerCase() === "application/pdf" ||
    filename.toLowerCase().endsWith(".pdf")
  )
}

function unescapePdfLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\([()\\])/g, "$1")
    .replace(/\\([0-7]{1,3})/g, (_, oct: string) =>
      String.fromCharCode(parseInt(oct, 8))
    )
}

function extractPdfOperators(content: string): string[] {
  const parts: string[] = []
  // Match parenthesized PDF string literals used with Tj, ', ", or inside TJ arrays.
  const regex = /\(((?:\\.|[^\\()])*)\)/g
  for (const match of content.matchAll(regex)) {
    const decoded = unescapePdfLiteral(match[1] ?? "").trim()
    if (decoded && /[A-Za-z0-9]/.test(decoded)) {
      parts.push(decoded)
    }
  }
  return parts
}

/** Extracts readable text from PDF streams (including FlateDecode). */
export function extractPdfText(buffer: Buffer): string {
  const latin = buffer.toString("latin1")
  const chunks: string[] = []

  // First inspect any uncompressed text operators directly in the PDF.
  chunks.push(...extractPdfOperators(latin))

  // Then inflate FlateDecode streams and extract their text operators.
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  for (const match of latin.matchAll(streamRegex)) {
    const rawStream = match[1]
    if (!rawStream) continue
    try {
      const inflated = inflateSync(Buffer.from(rawStream, "latin1")).toString(
        "latin1"
      )
      chunks.push(...extractPdfOperators(inflated))
    } catch {
      // Not a zlib/FlateDecode stream (e.g. image or font binary); skip.
    }
  }

  return chunks.join(" ").replace(/\s+/g, " ").trim()
}

/** Extracts UTF-8 text from text files or PDFs for AI inspection. */
export function extractAiText(
  filename: string,
  mime: string,
  sample: Buffer
): string {
  if (!isPdfFile(filename, mime)) {
    return sample.toString("utf8")
  }
  const extracted = extractPdfText(sample)
  if (extracted.length > 0) {
    return extracted
  }
  return `PDF document: ${filename} (${sample.length} bytes sampled).`
}
