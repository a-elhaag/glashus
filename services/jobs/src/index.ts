import { pathToFileURL } from "node:url"
import { Storage } from "@google-cloud/storage"
import { getApps, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { runVersionCleanupJob, type CleanupFirestore } from "./version-cleanup.js"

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

  const summary = await runVersionCleanupJob({
    db: db as unknown as CleanupFirestore,
    bucket,
  })
  console.log(JSON.stringify({ job: "version-cleanup", ...summary }))
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  main().catch((error) => {
    console.error("Version cleanup job failed:", error)
    process.exitCode = 1
  })
}
