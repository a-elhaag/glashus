import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi"
import { HTTPException } from "hono/http-exception"
import {
  ErrorResponseSchema,
  ExportManifestResponseSchema,
  ExposureSummaryResponseSchema,
  FREE_MONTHLY_DOWNLOAD_CAP_BYTES,
  MeResponseSchema,
  UpdateMeRequestSchema,
  UserProfileSchema,
  ZIP_EXPORT_TTL_SECONDS,
  ZipExportFileRequestSchema,
  ZipExportFileResponseSchema,
  ZipExportResponseSchema,
} from "@workspace/schema"
import { requireAuth, userCollection, type AuthVariables } from "../core/auth.js"
import {
  appendAuditEvent,
  incrementMonthlyDownloadBytes,
  writeAuditEvent,
} from "../core/audit.js"
import { checkCanaryOpen, withoutBaitFiles } from "../core/canary.js"
import { sessionSource } from "../core/canary-source.js"
import { rememberDevice, requestDevice } from "../core/devices.js"
import { getAdminDb } from "../core/firebase.js"
import {
  toFileRecord,
  toFolder,
  toShareRecord,
  toUserProfile,
} from "../core/serializers.js"
import { calculateExposure } from "../core/exposure.js"
import { createDownloadSignedUrl, getCleanPath } from "../core/storage.js"
import { isExportable, zipPaths } from "../core/zip-export.js"

export type ApiApp = OpenAPIHono<{ Variables: AuthVariables }>

const getMeRoute = createRoute({
  method: "get",
  path: "/v1/me",
  tags: ["Account"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "Current user profile and monthly usage summary",
      content: { "application/json": { schema: MeResponseSchema } },
    },
    401: {
      description: "Missing or invalid Firebase JWT",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const updateMeRoute = createRoute({
  method: "patch",
  path: "/v1/me",
  tags: ["Account"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: UpdateMeRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Updated user profile",
      content: { "application/json": { schema: UserProfileSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const getExposureRoute = createRoute({
  method: "get",
  path: "/v1/exposure",
  tags: ["Exposure"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "Live exposure score and actionable exposure risks",
      content: { "application/json": { schema: ExposureSummaryResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const exportAllRoute = createRoute({
  method: "get",
  path: "/v1/export",
  tags: ["Account"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "JSON export manifest of all user Drive metadata",
      content: { "application/json": { schema: ExportManifestResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorResponseSchema } },
})

const startZipExportRoute = createRoute({
  method: "post",
  path: "/v1/export/files",
  tags: ["Account"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "Files to put in the ZIP; their total size is now counted",
      content: { "application/json": { schema: ZipExportResponseSchema } },
    },
    401: errorResponse("Unauthorized"),
    429: errorResponse("The files do not fit in this month's download cap"),
  },
})

const zipExportFileRoute = createRoute({
  method: "post",
  path: "/v1/export/files/{exportId}/url",
  tags: ["Account"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: z.object({
      exportId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/)
        .openapi({ param: { name: "exportId", in: "path" } }),
    }),
    body: {
      required: true,
      content: { "application/json": { schema: ZipExportFileRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Short-lived URL for one file of the export",
      content: { "application/json": { schema: ZipExportFileResponseSchema } },
    },
    401: errorResponse("Unauthorized"),
    404: errorResponse("Export not found or expired"),
    409: errorResponse("File already fetched, changed or no longer available"),
  },
})

export function registerMeRoutes(app: ApiApp): void {
  app.openapi(startZipExportRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const [foldersSnap, filesSnap] = await Promise.all([
      userCollection(db, uid, "folders").get(),
      userCollection(db, uid, "files").get(),
    ])
    const all = filesSnap.docs.map((d) => toFileRecord(d.id, d.data()))
    const nonBait = await withoutBaitFiles(db, uid, all)
    const files = nonBait.filter(isExportable)
    const paths = zipPaths(
      files,
      foldersSnap.docs.map((d) => toFolder(d.id, d.data()))
    )
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    // Refused here, before anything is fetched, if it does not all fit.
    await incrementMonthlyDownloadBytes(db, uid, totalBytes)

    const ref = userCollection(db, uid, "exports").doc()
    const expiresAt = new Date(
      Date.now() + ZIP_EXPORT_TTL_SECONDS * 1000
    ).toISOString()
    // Files still owed to this export, with the size that was counted.
    await ref.set({
      expiresAt,
      pending: Object.fromEntries(files.map((file) => [file.id, file.size])),
    })
    await writeAuditEvent(db, uid, {
      action: "account.export_files",
      category: "security",
      title: "Started a ZIP export of Drive files",
      detail: `${files.length} files, ${totalBytes} bytes`,
      target: ref.id,
    })

    return c.json(
      {
        exportId: ref.id,
        expiresAt,
        totalBytes,
        files: files.map((file) => ({
          fileId: file.id,
          path: paths.get(file.id)!,
          size: file.size,
        })),
        skippedCount: nonBait.filter(
          (file) => file.trashedAt === null && !isExportable(file)
        ).length,
      },
      200
    )
  })

  app.openapi(zipExportFileRoute, async (c) => {
    const uid = c.get("uid")
    const { exportId } = c.req.valid("param")
    const { fileId } = c.req.valid("json")
    const db = getAdminDb()
    const exportRef = userCollection(db, uid, "exports").doc(exportId)
    const fileRef = userCollection(db, uid, "files").doc(fileId)

    // Each file was counted once, so it can be fetched once.
    await db.runTransaction(async (tx) => {
      const record = (await tx.get(exportRef)).data()
      if (!record || Date.parse(record.expiresAt) <= Date.now()) {
        throw new HTTPException(404, { message: "Export not found or expired." })
      }
      const data = (await tx.get(fileRef)).data()
      const { [fileId]: counted, ...rest } = record.pending as Record<
        string,
        number
      >
      const file = data ? toFileRecord(fileId, data) : null
      if (!file || !isExportable(file) || file.size !== counted) {
        throw new HTTPException(409, {
          message: "This file is no longer available in this export.",
        })
      }
      tx.update(exportRef, { pending: rest })
    })

    const name = String((await fileRef.get()).data()?.name ?? fileId)
    const downloadUrl = await createDownloadSignedUrl(
      getCleanPath(uid, fileId),
      name
    )
    // An export is a download, so bait files still raise their alert.
    await checkCanaryOpen(db, uid, fileId, () =>
      sessionSource(db, uid, (header) => c.req.header(header), "download")
    )
    return c.json({ downloadUrl }, 200)
  })

  app.openapi(getMeRoute, async (c) => {
    const uid = c.get("uid")
    const email = c.get("email") ?? ""
    const name = c.get("name") ?? ""
    const db = getAdminDb()

    const now = new Date()
    const month = now.toISOString().slice(0, 7)
    const userRef = db.collection("users").doc(uid)
    const usageRef = db.collection("usage").doc(uid).collection("months").doc(month)

    const [userSnap, usageSnap] = await Promise.all([userRef.get(), usageRef.get()])
    let userData = userSnap.data()

    if (!userSnap.exists || !userData) {
      userData = {
        name,
        email,
        alertEmail: email,
        plan: "free",
        bytesUsed: 0,
        aiMode: "off",
        massAlerts: true,
        canaryAlerts: true,
        weeklySummary: false,
        requirePinOnPublic: true,
        defaultExpiryDays: 7,
        vaultHint: "",
        createdAt: now.toISOString(),
      }
      await userRef.set(userData, { merge: true })
    }

    // Registered when the app opens, so the owner's device is known before any
    // delete or move. Failing here must not stop the app from loading.
    try {
      const device = requestDevice((name) => c.req.header(name))
      await rememberDevice(db, uid, device, now.getTime())
    } catch {
      console.error("Could not record the device")
    }

    const usageData = usageSnap.data()

    return c.json(
      {
        user: toUserProfile(uid, userData, email, name),
        usage: {
          month,
          downloadBytes:
            typeof usageData?.downloadBytes === "number"
              ? usageData.downloadBytes
              : 0,
          downloadCapBytes: FREE_MONTHLY_DOWNLOAD_CAP_BYTES,
          aiReads:
            typeof usageData?.aiReads === "number" ? usageData.aiReads : 0,
        },
      },
      200
    )
  })

  app.openapi(updateMeRoute, async (c) => {
    const uid = c.get("uid")
    const email = c.get("email") ?? ""
    const fallbackName = c.get("name") ?? ""
    const body = c.req.valid("json")
    const db = getAdminDb()
    const userRef = db.collection("users").doc(uid)

    const updates: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(body)) {
      if (val !== undefined) updates[key] = val
    }

    if (Object.keys(updates).length > 0) {
      const batch = db.batch()
      batch.set(userRef, updates, { merge: true })
      appendAuditEvent(db, batch, uid, {
        action: "settings.update",
        category: "security",
        title: "Account settings updated",
        detail: Object.keys(updates).join(", "),
        target: uid,
      })
      await batch.commit()
    }

    const updatedSnap = await userRef.get()
    return c.json(
      toUserProfile(uid, updatedSnap.data(), email, fallbackName),
      200
    )
  })

  app.openapi(getExposureRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()

    const [filesSnap, sharesSnap, canariesSnap, foldersSnap, userSnap] =
      await Promise.all([
        userCollection(db, uid, "files").get(),
        db.collection("shares").where("ownerUid", "==", uid).get(),
        db.collection("canaries").where("ownerUid", "==", uid).get(),
        userCollection(db, uid, "folders").get(),
        db.collection("users").doc(uid).get(),
      ])
    const rawMode = userSnap.data()?.aiMode
    return c.json(
      calculateExposure({
        files: filesSnap.docs.map((doc) => toFileRecord(doc.id, doc.data())),
        shares: sharesSnap.docs.map((doc) => toShareRecord(doc.id, doc.data())),
        folders: foldersSnap.docs.map((doc) => toFolder(doc.id, doc.data())),
        aiMode: rawMode === "allow" || rawMode === "ask" ? rawMode : "off",
        armedCanaries: canariesSnap.docs.filter((doc) => doc.data().status === "armed").length,
        now: Date.now(),
      }),
      200
    )
  })

  app.openapi(exportAllRoute, async (c) => {
    const uid = c.get("uid")
    const email = c.get("email") ?? ""
    const name = c.get("name") ?? ""
    const db = getAdminDb()

    const [userSnap, foldersSnap, filesSnap, sharesSnap, auditSnap, aiSnap] =
      await Promise.all([
        db.collection("users").doc(uid).get(),
        userCollection(db, uid, "folders").get(),
        userCollection(db, uid, "files").get(),
        db.collection("shares").where("ownerUid", "==", uid).get(),
        db.collection("audit").doc(uid).collection("events").get(),
        db.collection("aiLog").doc(uid).collection("reads").get(),
      ])

    await writeAuditEvent(db, uid, {
      action: "account.export",
      category: "security",
      title: "Exported account metadata snapshot",
      detail: `${filesSnap.size} files, ${foldersSnap.size} folders`,
      target: uid,
    })

    return c.json(
      {
        exportedAt: new Date().toISOString(),
        user: toUserProfile(uid, userSnap.data(), email, name),
        folders: foldersSnap.docs.map((d) => toFolder(d.id, d.data())),
        files: filesSnap.docs.map((d) => toFileRecord(d.id, d.data())),
        shares: sharesSnap.docs.map((d) => toShareRecord(d.id, d.data())),
        auditCount: auditSnap.size,
        aiReadCount: aiSnap.size,
      },
      200
    )
  })
}
