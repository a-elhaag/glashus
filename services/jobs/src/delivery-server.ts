import { createServer } from "node:http"
import type { Bucket } from "@google-cloud/storage"
import { deleteExpiredDelivery, parseDeliveryDeletion } from "./delivery-cleanup.js"

/** This service must be private; Cloud Run IAM authenticates the Cloud Tasks identity. */
export function serveDeliveryCleanup(bucket: Bucket, port: number) {
  return createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/") { response.writeHead(405).end(); return }
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk)
        size += bytes.length
        if (size > 4096) { response.writeHead(413).end(); return }
        chunks.push(bytes)
      }
      let task
      try { task = parseDeliveryDeletion(JSON.parse(Buffer.concat(chunks).toString("utf8"))) }
      catch { response.writeHead(400).end(); return }
      await deleteExpiredDelivery(bucket, task)
      response.writeHead(204).end()
    } catch {
      console.error("Temporary delivery cleanup failed")
      response.writeHead(503).end()
    }
  }).listen(port, "0.0.0.0")
}
