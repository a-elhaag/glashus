import * as functions from "@google-cloud/functions-framework"
import { Storage, type Bucket } from "@google-cloud/storage"

type DeliveryDeletion = {
  name: string
  generation: string
  expiresAt: number
}

function parseDeliveryDeletion(input: unknown): DeliveryDeletion {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid delivery task")
  }
  const { name, generation, expiresAt } = input as Partial<DeliveryDeletion>
  if (
    typeof name !== "string" ||
    !/^delivery\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      name
    ) ||
    typeof generation !== "string" ||
    !/^[1-9][0-9]*$/.test(generation) ||
    !Number.isSafeInteger(Number(generation)) ||
    typeof expiresAt !== "number" ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= 0
  ) {
    throw new Error("Invalid delivery task")
  }
  return { name, generation, expiresAt }
}

async function deleteExpiredDelivery(
  bucket: Bucket,
  task: DeliveryDeletion,
  now = Date.now()
): Promise<void> {
  if (task.expiresAt > now) throw new Error("Delivery not expired")
  const generation = Number(task.generation)
  const file = bucket.file(task.name, { generation })
  try {
    const [metadata] = await file.getMetadata()
    if (String(metadata.generation) !== task.generation) return
    const expiry = Date.parse(String(metadata.metadata?.deliveryExpiresAt ?? ""))
    if (!Number.isFinite(expiry) || expiry !== task.expiresAt || expiry > now) {
      throw new Error("Delivery expiry mismatch")
    }
    await file.delete({ ifGenerationMatch: generation, ignoreNotFound: true })
  } catch (error) {
    if ([404, 412].includes(Number((error as { code?: number }).code))) return
    throw error
  }
}

let cachedBucket: Bucket | null = null

function getDeliveryBucket(): Bucket {
  if (cachedBucket) return cachedBucket
  const projectId = process.env.GCP_PROJECT_ID
  const cleanBucket = process.env.GCS_CLEAN_BUCKET
  const quarantineBucket = process.env.GCS_QUARANTINE_BUCKET
  const deliveryBucket = process.env.GCS_DELIVERY_BUCKET
  if (
    !deliveryBucket ||
    deliveryBucket === cleanBucket ||
    deliveryBucket === quarantineBucket
  ) {
    throw new Error("Delivery bucket must be distinct from persistent storage.")
  }
  const storage = projectId ? new Storage({ projectId }) : new Storage()
  cachedBucket = storage.bucket(deliveryBucket)
  return cachedBucket
}

functions.http("deliveryCleanup", async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).end()
    return
  }
  try {
    const task = parseDeliveryDeletion(req.body)
    await deleteExpiredDelivery(getDeliveryBucket(), task)
    res.status(204).end()
  } catch (error) {
    console.error(
      "Delivery cleanup failed",
      error instanceof Error ? error.name : "UnknownError"
    )
    res.status(400).end()
  }
})
