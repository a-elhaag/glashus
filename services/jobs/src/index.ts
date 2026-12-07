import { pathToFileURL } from "node:url"
import { Storage } from "@google-cloud/storage"
import { getApps, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { runChunkGcJob } from "./chunk-gc.js"
import { runTrashPurgeJob, type PurgeFirestore } from "./trash-purge.js"
import { runVersionCleanupJob, type CleanupFirestore } from "./version-cleanup.js"
import { serveDeliveryCleanup } from "./delivery-server.js"

export {
  collectUserChunks,
  isZeroRefChunk,
  runChunkGcJob,
  type CollectUserChunksParams,
  type CollectUserChunksResult,
  type RunChunkGcJobParams,
  type RunChunkGcJobResult,
} from "./chunk-gc.js"

export {
  findExpiredTrashFiles,
  isExpiredTrash,
  purgeTrashFile,
  runTrashPurgeJob,
  type ExpiredTrashFile,
  type FindExpiredTrashFilesParams,
  type PurgeCleanBucket,
  type PurgeFirestore,
  type PurgeTrashFileParams,
  type RunTrashPurgeJobParams,
  type RunTrashPurgeJobResult,
} from "./trash-purge.js"

export {
  getChunkObjectPath,
  pruneFileVersions,
  runVersionCleanupJob,
  selectVersionsToPrune,
  type CleanupBucket,
  type CleanupBucketFile,
  type CleanupCollectionRef,
  type CleanupDocRef,
  type CleanupDocSnapshot,
  type CleanupFirestore,
  type CleanupQuerySnapshot,
  type CleanupTransaction,
  type PruneFileVersionsParams,
  type PruneFileVersionsResult,
  type RunVersionCleanupJobParams,
  type RunVersionCleanupJobResult,
  type VersionSummary,
} from "./version-cleanup.js"

async function main(): Promise<void> {
  const cleanBucket = process.env.GCS_CLEAN_BUCKET
  if (!cleanBucket) {
    throw new Error("GCS_CLEAN_BUCKET environment variable is required.")
  }
  const quarantineBucket = process.env.GCS_QUARANTINE_BUCKET
  if (!quarantineBucket) {
    throw new Error("GCS_QUARANTINE_BUCKET environment variable is required.")
  }

  const projectId = process.env.GCP_PROJECT_ID
  if (getApps().length === 0) {
    if (projectId) {
      initializeApp({ projectId })
    } else {
      initializeApp()
    }
  }

  const db = getFirestore()
  const storage = projectId ? new Storage({ projectId }) : new Storage()
  const bucket = storage.bucket(cleanBucket)

  if (process.argv[2] === "delivery-cleanup") {
    const deliveryBucket = process.env.GCS_DELIVERY_BUCKET
    if (!deliveryBucket || deliveryBucket === cleanBucket || deliveryBucket === quarantineBucket) {
      throw new Error("Delivery bucket must be distinct from persistent storage.")
    }
    serveDeliveryCleanup(storage.bucket(deliveryBucket), Number(process.env.PORT ?? 8080))
    return
  }

  const summary = await runVersionCleanupJob({
    db: db as unknown as CleanupFirestore,
    bucket,
  })
  console.log(JSON.stringify({ job: "version-cleanup", ...summary }))

  const purge = await runTrashPurgeJob({
    db: db as unknown as PurgeFirestore,
    cleanBucket: bucket,
    quarantineBucket: storage.bucket(quarantineBucket),
  })
  console.log(JSON.stringify({ job: "trash-purge", ...purge }))

  const chunkGc = await runChunkGcJob({
    db: db as unknown as CleanupFirestore,
    bucket,
  })
  console.log(JSON.stringify({ job: "chunk-gc", ...chunkGc }))

  // Report the run as failed so that it is noticed; the next run retries.
  if (purge.filesFailed > 0 || chunkGc.chunksFailed > 0) {
    process.exitCode = 1
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  main().catch((error) => {
    console.error("Scheduled jobs failed:", error)
    process.exitCode = 1
  })
}
