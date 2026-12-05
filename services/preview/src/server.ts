import { createServer, type IncomingMessage, type Server } from "node:http"
import { PREVIEW_MAX_SOURCE_BYTES } from "@workspace/schema"
import {
  ConversionError,
  convertToPdf,
  isOfficeType,
  looksLikeOfficeFile,
  type ConvertOptions,
} from "./convert.js"

/** The request body, or null once it grows past the limit. */
async function readBody(
  request: IncomingMessage,
  limit: number
): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    // The rest is read and dropped, so that the caller still gets an answer.
    if (size <= limit) chunks.push(chunk as Buffer)
  }
  return size > limit ? null : Buffer.concat(chunks)
}

export type PreviewServerOptions = ConvertOptions & { maxBytes?: number }

/**
 * `POST /convert?type=docx` with the file as the body answers with a PDF. The
 * service holds no credentials; Cloud Run lets only the API call it.
 */
export function createPreviewServer(
  options: PreviewServerOptions = {}
): Server {
  const { maxBytes = PREVIEW_MAX_SOURCE_BYTES } = options

  return createServer(async (request, response) => {
    const send = (status: number, message: string) => {
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify({ message }))
    }
    try {
      const url = new URL(request.url ?? "/", "http://preview")
      if (request.method === "GET" && url.pathname === "/health") {
        return send(200, "ok")
      }
      if (request.method !== "POST" || url.pathname !== "/convert") {
        return send(404, "Not found.")
      }
      const type = url.searchParams.get("type") ?? ""
      if (!isOfficeType(type)) return send(415, "Unsupported file type.")

      const content = await readBody(request, maxBytes)
      if (!content) return send(413, "File is too large to preview.")
      if (!looksLikeOfficeFile(content)) {
        return send(415, "This is not an Office file.")
      }

      const pdf = await convertToPdf(content, type, options)
      response.writeHead(200, {
        "content-type": "application/pdf",
        "content-length": pdf.length,
      })
      response.end(pdf)
    } catch (error) {
      const timeout =
        error instanceof ConversionError && error.reason === "timeout"
      // The message only: never any of the file's content.
      console.error(
        "Conversion failed:",
        error instanceof Error ? error.message : "unknown error"
      )
      if (response.headersSent) return response.destroy()
      if (timeout) return send(504, "Conversion took too long.")
      send(422, "This file could not be converted.")
    }
  })
}
