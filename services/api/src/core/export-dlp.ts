import { GoogleAuth } from "google-auth-library"
import { HTTPException } from "hono/http-exception"
import { getEnv } from "./env.js"
import type { ByteRange } from "./safe-export.js"

const INFO_TYPES = [
  "PERSON_NAME",
  "EMAIL_ADDRESS",
  "PHONE_NUMBER",
  "STREET_ADDRESS",
  "DATE_OF_BIRTH",
  "CREDIT_CARD_NUMBER",
  "IBAN_CODE",
  "US_SOCIAL_SECURITY_NUMBER",
  "IP_ADDRESS",
  "AUTH_TOKEN",
  "AWS_CREDENTIALS",
  "GCP_API_KEY",
  "GCP_CREDENTIALS",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OAUTH_CLIENT_SECRET",
  "JSON_WEB_TOKEN",
  "PASSWORD",
  "ENCRYPTION_KEY",
  "BASIC_AUTH_HEADER",
  "HTTP_COOKIE",
  "STORAGE_SIGNED_URL",
]

type Finding = {
  location?: { byteRange?: { start?: string | number; end?: string | number } }
}

export function parseInspection(data: unknown): ByteRange[] {
  if (
    !data ||
    typeof data !== "object" ||
    !("result" in data) ||
    !data.result ||
    typeof data.result !== "object" ||
    Array.isArray(data.result)
  )
    throw new Error("Missing inspection result")
  const result = data.result as {
    findings?: Finding[]
    findingsTruncated?: boolean
  }
  if (
    result.findingsTruncated ||
    (result.findings !== undefined && !Array.isArray(result.findings))
  )
    throw new Error("Incomplete inspection result")
  return (result.findings ?? []).map((finding) => {
    const range = finding.location?.byteRange
    if (!range || range.end === undefined)
      throw new Error("Missing inspection range")
    const start = Number(range.start ?? 0)
    const end = Number(range.end)
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start
    )
      throw new Error("Invalid inspection range")
    return { start, end }
  })
}

/** Fail closed: never return unchecked content on detector error or truncation. */
export async function inspectSensitiveText(text: string, failureMessage: string): Promise<ByteRange[]> {
  try {
    const auth = new GoogleAuth({
      scopes: ["https://www.googleapis.com/auth/cloud-platform"],
    })
    const client = await auth.getClient()
    const project = encodeURIComponent(getEnv().GCP_PROJECT_ID)
    const { data } = await client.request<unknown>({
      url: `https://dlp.googleapis.com/v2/projects/${project}/locations/us-central1/content:inspect`,
      method: "POST",
      timeout: 30000,
      data: {
        item: { value: text },
        inspectConfig: {
          infoTypes: INFO_TYPES.map((name) => ({ name })),
          minLikelihood: "POSSIBLE",
          includeQuote: false,
        },
      },
    })
    return parseInspection(data)
  } catch {
    // The HTTP client's error may contain the raw request body. Never log or return it.
    throw new HTTPException(503, {
      message: failureMessage,
    })
  }
}

export function inspectExportText(text: string): Promise<ByteRange[]> {
  return inspectSensitiveText(text, "Sensitive data inspection is unavailable or incomplete. No export was created.")
}
