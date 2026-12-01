import { createRoute } from "@hono/zod-openapi"
import { CleanupResponseSchema, ErrorResponseSchema } from "@workspace/schema"
import { requireAuth, userCollection } from "../core/auth.js"
import {
  calculateCleanup,
  duplicateCandidates,
  STALE_MS,
  type CleanupFile,
} from "../core/cleanup.js"
import { getEnv } from "../core/env.js"
import { getAdminDb } from "../core/firebase.js"
import { toFileRecord, toShareRecord } from "../core/serializers.js"
import { getCleanPath, getStorage } from "../core/storage.js"
import type { ApiApp } from "./me.js"

const cleanupRoute = createRoute({
  method: "get",
  path: "/v1/cleanup",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description:
        "Explainable cleanup suggestions from actual file metadata, storage checksums and recent activity",
      content: { "application/json": { schema: CleanupResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

export function registerCleanupRoutes(app: ApiApp): void {
  app.openapi(cleanupRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const now = Date.now()
    const [filesSnap, foldersSnap, sharesSnap, activitySnap] =
      await Promise.all([
        userCollection(db, uid, "files").get(),
        userCollection(db, uid, "folders").get(),
        db.collection("shares").where("ownerUid", "==", uid).get(),
        db
          .collection("audit")
          .doc(uid)
          .collection("events")
          .where("time", ">=", new Date(now - STALE_MS).toISOString())
          .get(),
      ])
    const folders = new Map(foldersSnap.docs.map((doc) => [doc.id, doc.data()]))
    const files: CleanupFile[] = filesSnap.docs.map((doc) => {
      const file = toFileRecord(doc.id, doc.data())
      return {
        ...file,
        checksum: null,
        protected:
          file.folderId !== null &&
          (!folders.has(file.folderId) ||
            Boolean(folders.get(file.folderId)?.vault)),
      }
    })
    const candidates = duplicateCandidates(files)
    // Only inspect metadata for plausible matches, with bounded concurrency.
    // GCS reports whole-object MD5 and CRC32C, unlike the sampled upload hash.
    let unverifiedCandidates = 0
    if (candidates.length > 0) {
      const storage = await getStorage()
      const bucket = storage.bucket(getEnv().GCS_CLEAN_BUCKET)
      for (let index = 0; index < candidates.length; index += 8) {
        await Promise.all(
          candidates.slice(index, index + 8).map(async (file) => {
            try {
              const [metadata] = await bucket
                .file(getCleanPath(uid, file.id))
                .getMetadata()
              if (
                Number(metadata.size) === file.size &&
                metadata.md5Hash &&
                metadata.crc32c
              ) {
                file.checksum = `${metadata.md5Hash}:${metadata.crc32c}`
              } else {
                unverifiedCandidates++
              }
            } catch (error) {
              // A failed verification must never become a duplicate suggestion.
              console.warn(
                "Unable to verify cleanup candidate",
                file.id,
                error instanceof Error ? error.name : "UnknownError"
              )
              unverifiedCandidates++
            }
          })
        )
      }
    }
    const suggestions = calculateCleanup({
      files,
      shares: sharesSnap.docs.map((doc) => toShareRecord(doc.id, doc.data())),
      activity: activitySnap.docs.flatMap((doc) => {
        const data = doc.data()
        return typeof data.action === "string" &&
          typeof data.target === "string" &&
          typeof data.time === "string"
          ? [{ action: data.action, target: data.target, time: data.time }]
          : []
      }),
      now,
    })
    return c.json({ suggestions, unverifiedCandidates }, 200)
  })
}
