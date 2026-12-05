// Talks to the preview service, which turns Office files into PDF.

import { GoogleAuth } from "google-auth-library"
import { HTTPException } from "hono/http-exception"
import {
  PREVIEW_CONVERT_TIMEOUT_SECONDS,
  PREVIEW_PDF_EXTENSIONS,
  type Folder,
} from "@workspace/schema"
import { getEnv } from "./env.js"

export type PreviewType = (typeof PREVIEW_PDF_EXTENSIONS)[number]

export function previewType(filename: string): PreviewType | null {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase()
  return PREVIEW_PDF_EXTENSIONS.find((type) => type === ext) ?? null
}

/** Whether a folder, or any folder above it, is a Vault. */
export function inVault(
  folderId: string | null,
  folders: readonly Folder[]
): boolean {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const seen = new Set<string>()
  let id = folderId
  while (id && !seen.has(id)) {
    seen.add(id)
    const folder = byId.get(id)
    if (folder?.vault) return true
    id = folder?.parentId ?? null
  }
  return false
}

const unavailable = () =>
  new HTTPException(503, { message: "PDF preview is not available right now." })

/** Cloud Run lets the API in with an identity token; a local service needs none. */
async function identityHeaders(url: URL): Promise<Record<string, string>> {
  if (url.protocol !== "https:") return {}
  const client = await new GoogleAuth().getIdTokenClient(url.origin)
  const headers = await client.getRequestHeaders(url.href)
  return { ...(headers as Record<string, string>) }
}

export async function convertWithService(
  content: Buffer,
  type: PreviewType
): Promise<Buffer> {
  const base = getEnv().PREVIEW_SERVICE_URL
  if (!base) throw unavailable()
  const url = new URL("/convert", base)
  url.searchParams.set("type", type)

  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        ...(await identityHeaders(url)),
        "content-type": "application/octet-stream",
      },
      body: new Uint8Array(content),
      // A little longer than the service allows itself.
      signal: AbortSignal.timeout(
        (PREVIEW_CONVERT_TIMEOUT_SECONDS + 15) * 1000
      ),
    })
  } catch {
    throw unavailable()
  }
  if (response.status === 413) {
    throw new HTTPException(413, { message: "File is too large to preview." })
  }
  if (response.status === 415 || response.status === 422) {
    throw new HTTPException(415, { message: "This file cannot be previewed." })
  }
  if (!response.ok) throw unavailable()
  return Buffer.from(await response.arrayBuffer())
}
