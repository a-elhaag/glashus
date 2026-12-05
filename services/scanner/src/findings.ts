// Inspects a whole text and builds the findings to store. Matched values are cut
// out here, masked at once and never returned.

import { createHash } from "node:crypto"

import { inspectText, type Detection, type SendRequest } from "./dlp.js"
import { maskValue, type SensitiveKind } from "./mask.js"
import { lineLocator, splitText, type Chunk } from "./text.js"

/** Matches `FindingSchema` in packages/schema. */
export interface Finding {
  id: string
  type: string
  location: string
  maskedValue: string
  detector: "dlp"
  safe: boolean
}

const TYPE_NAMES: Record<string, string> = {
  IBAN_CODE: "IBAN",
  CREDIT_CARD_NUMBER: "Credit card number",
  EGYPT_NATIONAL_ID: "National ID",
  US_SOCIAL_SECURITY_NUMBER: "US social security number",
  GCP_API_KEY: "Google API key",
  OPENAI_API_KEY: "OpenAI API key",
  GEMINI_API_KEY: "Gemini API key",
  ANTHROPIC_API_KEY: "Anthropic API key",
  AWS_CREDENTIALS: "AWS credentials",
  GCP_CREDENTIALS: "Google Cloud credentials",
  AUTH_TOKEN: "Authentication token",
  JSON_WEB_TOKEN: "JSON Web Token",
  OAUTH_CLIENT_SECRET: "OAuth client secret",
  PASSWORD: "Password",
  ENCRYPTION_KEY: "Encryption key",
  BASIC_AUTH_HEADER: "Basic auth header",
  HTTP_COOKIE: "HTTP cookie",
  STORAGE_SIGNED_URL: "Signed storage URL",
}

/** When one value is detected as several kinds, the first of these wins. */
const PRIORITY: SensitiveKind[] = [
  "iban",
  "national-id",
  "credit-card",
  "api-key",
  "secret",
]

/**
 * Moves detections from chunk to text offsets. A match touching a cut edge may
 * be only part of a value, so it is dropped when the neighbouring chunk sees
 * past that edge.
 */
function placeDetections(chunks: Chunk[], perChunk: Detection[][]) {
  const ends = chunks.map(
    (chunk) => chunk.byteOffset + Buffer.byteLength(chunk.text, "utf8")
  )
  return perChunk.flatMap((detections, i) => {
    const chunkStart = chunks[i]!.byteOffset
    const chunkEnd = ends[i]!
    const nextStart = chunks[i + 1]?.byteOffset
    const previousEnd = ends[i - 1]

    return detections
      .map((d) => ({
        ...d,
        start: d.start + chunkStart,
        end: d.end + chunkStart,
      }))
      .filter((d) => {
        const cutAtEnd =
          nextStart !== undefined && d.end === chunkEnd && d.start > nextStart
        const cutAtStart =
          previousEnd !== undefined &&
          d.start === chunkStart &&
          d.end < previousEnd
        return !cutAtEnd && !cutAtStart
      })
  })
}

/** Joins overlapping matches of one type and keeps one type per exact range. */
function removeDuplicates(detections: Detection[]): Detection[] {
  const joined: Detection[] = []
  const lastOfType = new Map<string, Detection>()
  for (const detection of [...detections].sort((a, b) => a.start - b.start)) {
    const last = lastOfType.get(detection.infoType)
    if (last && detection.start < last.end) {
      last.end = Math.max(last.end, detection.end)
    } else {
      const copy = { ...detection }
      joined.push(copy)
      lastOfType.set(copy.infoType, copy)
    }
  }

  const byRange = new Map<string, Detection>()
  for (const detection of joined) {
    const range = `${detection.start}:${detection.end}`
    const kept = byRange.get(range)
    if (
      !kept ||
      PRIORITY.indexOf(detection.kind) < PRIORITY.indexOf(kept.kind)
    ) {
      byRange.set(range, detection)
    }
  }
  return [...byRange.values()].sort(
    (a, b) => a.start - b.start || a.end - b.end
  )
}

/** The same text gives the same ids, so a rescan overwrites its findings. */
function findingId({ infoType, start, end }: Detection): string {
  const hash = createHash("sha256").update(`${infoType}:${start}:${end}`)
  return `fnd_${hash.digest("hex").slice(0, 24)}`
}

function buildFindings(text: string, detections: Detection[]): Finding[] {
  const bytes = Buffer.from(text, "utf8")
  const lineAt = lineLocator(text)
  const unique = removeDuplicates(detections)
  const secrets = unique.filter((d) => d.kind === "secret")

  return unique.map((detection) => {
    const { infoType, kind, start, end } = detection
    // Showing part of this value must not show part of an overlapping secret.
    const insideSecret = secrets.some(
      (s) => s !== detection && s.start < end && start < s.end
    )
    return {
      id: findingId(detection),
      type: TYPE_NAMES[infoType] ?? infoType,
      location: `Line ${lineAt(start)}`,
      maskedValue: maskValue(
        insideSecret ? "secret" : kind,
        bytes.toString("utf8", start, end)
      ),
      detector: "dlp",
      safe: false,
    }
  })
}

export interface ScanTextOptions {
  send?: SendRequest
  chunkBytes?: number
  overlapBytes?: number
}

/** Fails if any part of the text could not be inspected. */
export async function scanText(
  text: string,
  projectId: string,
  { send, chunkBytes, overlapBytes }: ScanTextOptions = {}
): Promise<Finding[]> {
  const chunks = splitText(text, chunkBytes, overlapBytes)
  const perChunk: Detection[][] = []
  for (const chunk of chunks) {
    perChunk.push(await inspectText(chunk.text, projectId, send))
  }
  return buildFindings(text, placeDetections(chunks, perChunk))
}
