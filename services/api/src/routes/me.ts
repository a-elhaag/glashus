import { createRoute, type OpenAPIHono } from "@hono/zod-openapi"
import {
  ErrorResponseSchema,
  ExportManifestResponseSchema,
  ExposureSummaryResponseSchema,
  FREE_MONTHLY_DOWNLOAD_CAP_BYTES,
  MeResponseSchema,
  UpdateMeRequestSchema,
  UserProfileSchema,
} from "@workspace/schema"
import { requireAuth, userCollection, type AuthVariables } from "../core/auth.js"
import { appendAuditEvent, writeAuditEvent } from "../core/audit.js"
import { rememberDevice, requestDevice } from "../core/devices.js"
import { getAdminDb } from "../core/firebase.js"
import {
  toFileRecord,
  toFolder,
  toShareRecord,
  toUserProfile,
} from "../core/serializers.js"
import { calculateExposure } from "../core/exposure.js"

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

export function registerMeRoutes(app: ApiApp): void {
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
