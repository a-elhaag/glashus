import { inflateRawSync, inflateSync } from "node:zlib"

const OFFICE_EXTENSIONS = new Set([
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
])

const OFFICE_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/rtf",
  "text/rtf",
])

export function isPdfFile(filename: string, mime: string): boolean {
  return (
    mime.toLowerCase() === "application/pdf" ||
    filename.toLowerCase().endsWith(".pdf")
  )
}

export function isOfficeDocumentFile(filename: string, mime: string): boolean {
  const lowerMime = mime.toLowerCase().split(";")[0]?.trim() ?? ""
  if (OFFICE_MIMES.has(lowerMime)) return true
  const ext = filename.split(".").pop()?.toLowerCase() ?? ""
  return OFFICE_EXTENSIONS.has(ext)
}

export function isSupportedDocumentFile(
  filename: string,
  mime: string
): boolean {
  return isPdfFile(filename, mime) || isOfficeDocumentFile(filename, mime)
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

  chunks.push(...extractPdfOperators(latin))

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
      // Not a zlib/FlateDecode stream; skip.
    }
  }

  return chunks.join(" ").replace(/\s+/g, " ").trim()
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number(dec))
    )
}

function stripXmlToText(xml: string): string {
  return decodeXmlEntities(
    xml
      .replace(/<\/(w:p|text:p|p|tr|row|si)>/g, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
}

const OFFICE_XML_ENTRY =
  /^(word\/document\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml|ppt\/slides\/slide\d+\.xml|content\.xml)$/i

/** Reads ZIP local file headers to extract Office/ODF XML text without external deps. */
export function extractZipDocumentText(buffer: Buffer): string {
  const texts: string[] = []
  let offset = 0
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break
    const method = buffer.readUInt16LE(offset + 8)
    const compressedSize = buffer.readUInt32LE(offset + 18)
    const nameLen = buffer.readUInt16LE(offset + 26)
    const extraLen = buffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLen + extraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) break

    const entryName = buffer.toString("utf8", nameStart, nameStart + nameLen)
    if (OFFICE_XML_ENTRY.test(entryName) && compressedSize > 0) {
      const slice = buffer.subarray(dataStart, dataEnd)
      try {
        const xml =
          method === 0
            ? slice.toString("utf8")
            : method === 8
              ? inflateRawSync(slice).toString("utf8")
              : ""
        const extracted = stripXmlToText(xml)
        if (extracted) texts.push(extracted)
      } catch {
        // Ignore malformed entry.
      }
    }
    offset = dataEnd
  }
  return texts.join("\n\n").trim()
}

/** Strips RTF control words to extract plain text. */
export function extractRtfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1")
  return raw
    .replace(/\{\\\*\\[^}]*\}/g, " ")
    .replace(/\\par\b/g, "\n")
    .replace(/\\'[0-9a-fA-F]{2}/g, " ")
    .replace(/\\[a-zA-Z]+-?\d* ?/g, "")
    .replace(/[{}]/g, "")
    .replace(/\r?\n\s*/g, "\n")
    .trim()
}

/** Extracts UTF-8 text from text files, PDFs, Office (DOCX/XLSX/PPTX/ODF), or RTF. */
export function extractAiText(
  filename: string,
  mime: string,
  sample: Buffer
): string {
  if (isPdfFile(filename, mime)) {
    const extracted = extractPdfText(sample)
    return extracted.length > 0
      ? extracted
      : `PDF document: ${filename} (${sample.length} bytes sampled).`
  }

  const ext = filename.split(".").pop()?.toLowerCase() ?? ""
  if (ext === "rtf" || mime.toLowerCase().includes("rtf")) {
    const extracted = extractRtfText(sample)
    return extracted.length > 0 ? extracted : `RTF document: ${filename}.`
  }

  if (isOfficeDocumentFile(filename, mime)) {
    const extracted = extractZipDocumentText(sample)
    return extracted.length > 0
      ? extracted
      : `Office document: ${filename} (${sample.length} bytes sampled).`
  }

  return sample.toString("utf8")
}
