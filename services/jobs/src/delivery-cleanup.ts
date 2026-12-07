import type { Bucket } from "@google-cloud/storage"

export type DeliveryDeletion = { name: string; generation: string; expiresAt: number }

export function parseDeliveryDeletion(input: unknown): DeliveryDeletion {
  if (!input || typeof input !== "object") throw new Error("Invalid delivery task")
  const { name, generation, expiresAt } = input as Partial<DeliveryDeletion>
  if (typeof name !== "string" || !/^delivery\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(name) || typeof generation !== "string" || !/^[1-9][0-9]*$/.test(generation) || !Number.isSafeInteger(Number(generation)) || typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw new Error("Invalid delivery task")
  return { name, generation, expiresAt }
}

/** Authenticated task deletes one expired generation without listing the bucket. */
export async function deleteExpiredDelivery(bucket: Bucket, task: DeliveryDeletion, now = Date.now()) {
  if (task.expiresAt > now) throw new Error("Delivery not expired")
  const generation = Number(task.generation)
  const file = bucket.file(task.name, { generation })
  try {
    const [metadata] = await file.getMetadata()
    if (String(metadata.generation) !== task.generation) return
    const expiry = Date.parse(String(metadata.metadata?.deliveryExpiresAt ?? ""))
    if (!Number.isFinite(expiry) || expiry !== task.expiresAt || expiry > now) throw new Error("Delivery expiry mismatch")
    await file.delete({ ifGenerationMatch: generation, ignoreNotFound: true })
  } catch (error) {
    // Task retries and lifecycle deletion are safe; never delete a newer generation.
    if ([404, 412].includes(Number((error as { code?: number }).code))) return
    throw error
  }
}
