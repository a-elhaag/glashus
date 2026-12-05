// Asks Sensitive Data Protection what is sensitive in a text and where. It
// returns positions only, never the matched values.

import { GoogleAuth } from "google-auth-library"

import type { SensitiveKind } from "./mask.js"

const EGYPT_NATIONAL_ID = "EGYPT_NATIONAL_ID"

const BUILT_IN_KINDS: Record<string, SensitiveKind> = {
  IBAN_CODE: "iban",
  CREDIT_CARD_NUMBER: "credit-card",
  US_SOCIAL_SECURITY_NUMBER: "national-id",
  GCP_API_KEY: "api-key",
  OPENAI_API_KEY: "api-key",
  GEMINI_API_KEY: "api-key",
  ANTHROPIC_API_KEY: "api-key",
  AWS_CREDENTIALS: "secret",
  GCP_CREDENTIALS: "secret",
  AUTH_TOKEN: "secret",
  JSON_WEB_TOKEN: "secret",
  OAUTH_CLIENT_SECRET: "secret",
  PASSWORD: "secret",
  ENCRYPTION_KEY: "secret",
  BASIC_AUTH_HEADER: "secret",
  HTTP_COOKIE: "secret",
  STORAGE_SIGNED_URL: "secret",
}

const KINDS = new Map<string, SensitiveKind>([
  ...Object.entries(BUILT_IN_KINDS),
  [EGYPT_NATIONAL_ID, "national-id"],
])

const INSPECT_CONFIG = {
  infoTypes: Object.keys(BUILT_IN_KINDS).map((name) => ({ name })),
  customInfoTypes: [
    {
      infoType: { name: EGYPT_NATIONAL_ID },
      // 14 digits, the first one giving the century of birth.
      regex: { pattern: "\\b[23]\\d{13}\\b" },
      likelihood: "LIKELY",
    },
  ],
  minLikelihood: "POSSIBLE",
  includeQuote: false,
}

export interface Detection {
  infoType: string
  kind: SensitiveKind
  /** Byte offsets into the UTF-8 form of the inspected text. */
  start: number
  end: number
}

export interface DlpRequest {
  url: string
  method: "POST"
  timeout: number
  data: {
    item: { value: string }
    inspectConfig: typeof INSPECT_CONFIG
  }
}

export type SendRequest = (request: DlpRequest) => Promise<unknown>

/**
 * The text could not be fully inspected. It carries no cause on purpose: the
 * HTTP client's error contains the request body, which is the file's text.
 */
export class DlpError extends Error {
  override name = "DlpError"
}

interface RawFinding {
  infoType?: { name?: string }
  location?: { byteRange?: { start?: string | number; end?: string | number } }
}

function parseFinding(finding: RawFinding, byteLength: number): Detection {
  const infoType = finding.infoType?.name ?? ""
  const kind = KINDS.get(infoType)
  const range = finding.location?.byteRange
  // The API leaves out a start of zero.
  const start = Number(range?.start ?? 0)
  const end = Number(range?.end)

  if (
    !kind ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > byteLength
  ) {
    throw new DlpError("Sensitive data inspection returned an unusable finding")
  }
  return { infoType, kind, start, end }
}

export function parseResponse(body: unknown, byteLength: number): Detection[] {
  const result = (body as { result?: unknown } | null | undefined)?.result
  if (!result || typeof result !== "object") {
    throw new DlpError("Sensitive data inspection returned no result")
  }
  const { findings = [], findingsTruncated } = result as {
    findings?: RawFinding[]
    findingsTruncated?: boolean
  }
  if (findingsTruncated || !Array.isArray(findings)) {
    throw new DlpError("Sensitive data inspection was incomplete")
  }
  return findings.map((finding) => parseFinding(finding, byteLength))
}

const sendWithGoogleAuth: SendRequest = async (request) => {
  const auth = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  })
  const client = await auth.getClient()
  const { data } = await client.request<unknown>(request)
  return data
}

export async function inspectText(
  text: string,
  projectId: string,
  send: SendRequest = sendWithGoogleAuth,
  location: string = process.env.DLP_LOCATION ?? "us-central1"
): Promise<Detection[]> {
  let body: unknown
  try {
    body = await send({
      url: `https://dlp.googleapis.com/v2/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}/content:inspect`,
      method: "POST",
      timeout: 30000,
      data: { item: { value: text }, inspectConfig: INSPECT_CONFIG },
    })
  } catch {
    throw new DlpError("Sensitive data inspection is unavailable")
  }
  return parseResponse(body, Buffer.byteLength(text, "utf8"))
}
