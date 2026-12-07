import { createServer } from "node:http"
import { parseQuarantineEvent } from "./quarantine-event.js"
import { processEncryptedUpload } from "./encrypted-upload.js"

const projectId = process.env.GCP_PROJECT_ID
const cleanBucket = process.env.GCS_CLEAN_BUCKET
const quarantine = process.env.GCS_QUARANTINE_BUCKET
const keyName = process.env.KMS_KEY_NAME
if (!projectId || !cleanBucket || !quarantine || !keyName || cleanBucket === quarantine) throw new Error("Scanner environment is incomplete")
const config = { projectId, cleanBucket, keyName }

// Cloud Run must require authenticated invocation by the Eventarc identity.
createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/") { response.writeHead(405).end(); return }
  try {
    let length = 0
    const parts: Buffer[] = []
    for await (const part of request) {
      const bytes = Buffer.from(part)
      length += bytes.length
      if (length > 64 * 1024) { response.writeHead(413).end(); return }
      parts.push(bytes)
    }
    const event = parseQuarantineEvent(String(request.headers["ce-type"] ?? ""), JSON.parse(Buffer.concat(parts).toString("utf8")), quarantine)
    if (event) await processEncryptedUpload(event, config)
    response.writeHead(204).end()
  } catch (error) {
    console.error("Scanner event failed", error instanceof Error ? error.name : "UnknownError")
    response.writeHead(503).end()
  }
}).listen(Number(process.env.PORT ?? 8080), "0.0.0.0")
