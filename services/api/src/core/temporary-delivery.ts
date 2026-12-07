import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { Bucket } from "@google-cloud/storage"
import { SIGNED_URL_TTL_SECONDS } from "@workspace/schema"
import { scheduleDeliveryDeletion, type DeliveryDeletion } from "./delivery-tasks.js"

const PREFIX = "delivery/"
// This is a cleanup deadline, not the duration of URL authorization.
export const DELIVERY_RETENTION_MS = 5 * 60 * 1000

/** Caller must authorize the exact file version and reserve quota before calling.
 * The source must emit authenticated plaintext from encrypted storage.
 */
export async function createTemporaryDelivery(
  bucket: Bucket,
  content: AsyncIterable<Uint8Array>,
  filename: string,
  mime: string,
  inline = false,
  revalidate?: () => Promise<void>,
  schedule: (task: DeliveryDeletion) => Promise<void> = scheduleDeliveryDeletion
): Promise<string> {
  const object = bucket.file(`${PREFIX}${randomUUID()}`)
  const expiresAt = Date.now() + DELIVERY_RETENTION_MS
  const safeName = filename.replace(/[\x00-\x1f\x7f"\\]/g, "_")
  const safeMime = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(mime)
    ? mime
    : "application/octet-stream"
  // Active content is always an attachment, even when the caller requests inline.
  const safeInline = inline && /^(application\/pdf|image\/(png|jpeg|gif|webp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+)$/i.test(safeMime)
  const disposition = `${safeInline ? "inline" : "attachment"}; filename="${safeName.replace(/[^\x20-\x7e]/g, "_")}"`
  try {
    await pipeline(Readable.from(content), object.createWriteStream({
      resumable: false,
      preconditionOpts: { ifGenerationMatch: 0 },
      metadata: {
        contentType: safeMime,
        contentDisposition: disposition,
        cacheControl: "private, no-store, max-age=0",
        metadata: { deliveryExpiresAt: new Date(expiresAt).toISOString() },
      },
    }))
    await revalidate?.()
    const [metadata] = await object.getMetadata()
    const generation = String(metadata.generation ?? "")
    if (!/^[1-9][0-9]*$/.test(generation) || !Number.isSafeInteger(Number(generation))) throw new Error("Invalid delivery generation")
    // Never issue a link if its deletion cannot be scheduled.
    await schedule({ name: object.name, generation, expiresAt })
    const linkExpiresAt = Date.now() + SIGNED_URL_TTL_SECONDS * 1000
    if (linkExpiresAt >= expiresAt) throw new Error("Temporary delivery expired during preparation")
    const [url] = await object.getSignedUrl({
      action: "read",
      version: "v4",
      expires: linkExpiresAt,
      responseDisposition: disposition,
    })
    return url
  } catch (error) {
    // No URL is issued for partial or failed content. Bucket lifecycle is the fallback.
    await object.delete({ ignoreNotFound: true }).catch(() => undefined)
    throw error
  }
}
