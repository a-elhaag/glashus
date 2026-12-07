import { createRoute } from "@hono/zod-openapi"
import { FieldValue } from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"
import {
  AuditEventSchema,
  AuditListResponseSchema,
  CanaryListResponseSchema,
  CanarySchema,
  CanaryTriggerSchema,
  CreateCanaryRequestSchema,
  ErrorResponseSchema,
  UpdateCanaryRequestSchema,
  z,
  type AuditEvent,
  type Canary,
  type CanaryTrigger,
} from "@workspace/schema"
import { assertOwnership, requireAuth, userCollection } from "../core/auth.js"
import { newBaitFile } from "../core/canary-file.js"
import { appendAuditEvent, writeAuditEvent } from "../core/audit.js"
import { getAdminDb } from "../core/firebase.js"
import { writeFileToClean } from "../core/storage.js"
import type { ApiApp } from "./me.js"

const IdParamSchema = z.object({
  id: z.string().min(1).openapi({ param: { name: "id", in: "path" } }),
})

const listAuditRoute = createRoute({
  method: "get",
  path: "/v1/audit",
  tags: ["Activity"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "Audit events for the authenticated user",
      content: { "application/json": { schema: AuditListResponseSchema } },
    },
  },
})

const listCanariesRoute = createRoute({
  method: "get",
  path: "/v1/canaries",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "Canary bait files and trigger history",
      content: { "application/json": { schema: CanaryListResponseSchema } },
    },
  },
})

const createCanaryRoute = createRoute({
  method: "post",
  path: "/v1/canaries",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CreateCanaryRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Canary created",
      content: { "application/json": { schema: CanarySchema } },
    },
    404: {
      description: "Folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const updateCanaryRoute = createRoute({
  method: "patch",
  path: "/v1/canaries/{id}",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: IdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: UpdateCanaryRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Canary updated",
      content: { "application/json": { schema: CanarySchema } },
    },
  },
})

const testCanaryRoute = createRoute({
  method: "post",
  path: "/v1/canaries/{id}/test",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Simulated test trigger logged",
      content: { "application/json": { schema: CanaryTriggerSchema } },
    },
    400: {
      description: "Canary is paused",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

function toCanary(id: string, data: FirebaseFirestore.DocumentData): Canary {
  const now = new Date().toISOString()
  return {
    id,
    ownerUid: String(data.ownerUid ?? ""),
    fileId: String(data.fileId ?? id),
    name: String(data.name ?? "canary-file"),
    folderId: typeof data.folderId === "string" ? data.folderId : null,
    folderName: String(data.folderName ?? "Drive"),
    status:
      data.status === "triggered" || data.status === "paused"
        ? data.status
        : "armed",
    channel:
      data.channel === "email" || data.channel === "push"
        ? data.channel
        : "both",
    detail: String(data.detail ?? "Never opened. Checked every request."),
    lastTriggeredAt:
      typeof data.lastTriggeredAt === "string" ? data.lastTriggeredAt : null,
    createdAt: typeof data.createdAt === "string" ? data.createdAt : now,
  }
}

export function registerSecurityRoutes(app: ApiApp): void {
  app.openapi(listAuditRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const snap = await db
      .collection("audit")
      .doc(uid)
      .collection("events")
      .get()
    const events: AuditEvent[] = snap.docs
      .map((doc) => AuditEventSchema.parse({ ...doc.data(), id: doc.id }))
      .sort((a, b) => b.time.localeCompare(a.time) || a.id.localeCompare(b.id))

    return c.json({ events }, 200)
  })

  app.openapi(listCanariesRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const [canSnap, histSnap] = await Promise.all([
      db.collection("canaries").where("ownerUid", "==", uid).get(),
      db.collection("canaryHistory").doc(uid).collection("triggers").get(),
    ])

    const canaries = canSnap.docs
      .map((d) => toCanary(d.id, d.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    const history: CanaryTrigger[] = histSnap.docs
      .map((doc) => {
        const d = doc.data()
        return {
          id: doc.id,
          canaryId: String(d.canaryId ?? ""),
          canaryName: String(d.canaryName ?? "canary"),
          when: String(d.when ?? new Date().toISOString()),
          source: String(d.source ?? "Test check"),
          result:
            d.result === "alert_sent"
              ? ("alert_sent" as const)
              : ("ignored" as const),
        }
      })
      .sort((a, b) => b.when.localeCompare(a.when))

    return c.json({ canaries, history }, 200)
  })

  app.openapi(createCanaryRoute, async (c) => {
    const uid = c.get("uid")
    const body = c.req.valid("json")
    const db = getAdminDb()

    let folderName = "Drive"
    if (body.folderId) {
      const fSnap = await userCollection(db, uid, "folders")
        .doc(body.folderId)
        .get()
      if (!fSnap.exists) {
        throw new HTTPException(404, { message: "Folder not found." })
      }
      folderName = String(fSnap.data()?.name ?? folderName)
    }

    const now = new Date().toISOString()
    const ref = db.collection("canaries").doc()
    const fileRef = userCollection(db, uid, "files").doc()
    const bait = newBaitFile(body.name, body.folderId, now)
    // Stored first, so a file record never points to a missing object.
    await writeFileToClean(uid, fileRef.id, bait.content, bait.record.mime)
    const record = {
      ownerUid: uid,
      fileId: fileRef.id,
      name: body.name,
      folderId: body.folderId,
      folderName,
      status: "armed" as const,
      channel: body.channel,
      detail: "Never opened. Checked every request.",
      lastTriggeredAt: null,
      createdAt: now,
    }
    const batch = db.batch()
    batch.set(fileRef, bait.record)
    batch.set(ref, record)
    // Counted like any file, because deleting it for good subtracts its size.
    batch.set(
      db.collection("users").doc(uid),
      { bytesUsed: FieldValue.increment(bait.content.length) },
      { merge: true }
    )
    appendAuditEvent(db, batch, uid, {
      action: "canary.create",
      category: "security",
      title: `Armed canary ${body.name}`,
      detail: `Folder: ${folderName} · Channel: ${body.channel}`,
      target: ref.id,
    })
    await batch.commit()

    return c.json(toCanary(ref.id, record), 201)
  })

  app.openapi(updateCanaryRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const body = c.req.valid("json")
    const db = getAdminDb()

    const ref = db.collection("canaries").doc(id)
    const snap = await ref.get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "Canary not found." })
    }
    assertOwnership(String(snap.data()!.ownerUid ?? ""), uid)

    const updates: Record<string, unknown> = {}
    if (body.status !== undefined) {
      updates.status = body.status
      updates.detail =
        body.status === "armed"
          ? "Armed. Checked every request."
          : "Paused. Opens will not alert until armed."
    }
    if (body.channel !== undefined) updates.channel = body.channel

    if (Object.keys(updates).length > 0) {
      const batch = db.batch()
      batch.set(ref, updates, { merge: true })
      appendAuditEvent(db, batch, uid, {
        action: "canary.update",
        category: "security",
        title: "Updated canary settings",
        detail: Object.keys(updates)
          .filter((key) => key !== "detail")
          .join(", "),
        target: id,
      })
      await batch.commit()
    }
    const updated = await ref.get()
    return c.json(toCanary(id, updated.data()!), 200)
  })

  app.openapi(testCanaryRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()

    const ref = db.collection("canaries").doc(id)
    const snap = await ref.get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "Canary not found." })
    }
    const canary = toCanary(id, snap.data()!)
    assertOwnership(canary.ownerUid, uid)

    if (canary.status === "paused") {
      throw new HTTPException(400, {
        message: "Canary is paused. Arm it before testing triggers.",
      })
    }

    const now = new Date().toISOString()
    const triggerRef = db
      .collection("canaryHistory")
      .doc(uid)
      .collection("triggers")
      .doc()
    const trigger = {
      canaryId: canary.id,
      canaryName: canary.name,
      when: now,
      source: `Your own account · test (${canary.channel})`,
      result: "ignored" as const,
    }
    await triggerRef.set(trigger)
    await ref.set({ lastTriggeredAt: now }, { merge: true })
    await writeAuditEvent(db, uid, {
      action: "canary.test",
      category: "security",
      title: `Tested canary ${canary.name}`,
      detail: `Channel: ${canary.channel}`,
      target: id,
    })

    return c.json({ id: triggerRef.id, ...trigger }, 200)
  })
}
