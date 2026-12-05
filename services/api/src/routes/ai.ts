import { createRoute } from "@hono/zod-openapi"
import { FieldValue } from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"
import {
  AiLogListResponseSchema,
  AskFilesRequestSchema,
  AskFilesResponseSchema,
  AuditEventSchema,
  AuditListResponseSchema,
  CanaryListResponseSchema,
  CanarySchema,
  CanaryTriggerSchema,
  CreateCanaryRequestSchema,
  ErrorResponseSchema,
  SuggestFileNameRequestSchema,
  SuggestFileNameResponseSchema,
  UpdateCanaryRequestSchema,
  z,
  type AiLogEntry,
  type AskCitation,
  type AuditEvent,
  type Canary,
  type CanaryTrigger,
} from "@workspace/schema"
import { assertOwnership, requireAuth, userCollection } from "../core/auth.js"
import { withoutBaitFiles } from "../core/canary.js"
import { newBaitFile } from "../core/canary-file.js"
import { appendAuditEvent, writeAuditEvent } from "../core/audit.js"
import { planAiRead, effectiveAiConsent, isAiEligibleFile, type PendingAiRead } from "../core/consent.js"
import {
  AiConsentChangedError,
  commitAiReadTelemetry,
  verifyAiReadScope,
} from "../core/ai-telemetry.js"
import { rankEvidence, evidenceReads, resolveCitations, type RetrievalCandidate } from "../core/ask-retrieval.js"
import { indexMaskedExcerpt } from "../core/embeddings.js"
import { getEnv } from "../core/env.js"
import { extractAiText, isSupportedDocumentFile } from "../core/extract-text.js"
import {
  generateMaskedAnswer,
  generateSuggestedFileNames,
  embedMaskedText,
  maskForVertex,
  truncateUtf8,
  MAX_CONTEXT_BYTES,
} from "../core/vertex.js"
import { getAdminDb } from "../core/firebase.js"
import {
  stripPromptInjection,
} from "../core/scanner.js"
import { toFileRecord, toFolder } from "../core/serializers.js"
import { readCleanSample, writeFileToClean } from "../core/storage.js"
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

const listAiLogRoute = createRoute({
  method: "get",
  path: "/v1/ai/log",
  tags: ["AI"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "AI access log entries for the authenticated user",
      content: { "application/json": { schema: AiLogListResponseSchema } },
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

const askFilesRoute = createRoute({
  method: "post",
  path: "/v1/ai/ask",
  tags: ["AI"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: AskFilesRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Consent-gated grounded response across consented Drive files",
      content: { "application/json": { schema: AskFilesResponseSchema } },
    },
    503: {
      description: "Sensitive-data inspection or Vertex AI unavailable",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const suggestFileNameRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/suggest-name",
  tags: ["AI"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: IdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: SuggestFileNameRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Consent-gated filename suggestions for the file",
      content: { "application/json": { schema: SuggestFileNameResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    503: {
      description: "Sensitive-data inspection or Vertex AI unavailable",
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

export function registerAiRoutes(app: ApiApp): void {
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

  app.openapi(listAiLogRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const snap = await db.collection("aiLog").doc(uid).collection("reads").get()
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000

    const reads: AiLogEntry[] = snap.docs
      .map((doc) => {
        const d = doc.data()
        return {
          id: doc.id,
          fileId: String(d.fileId ?? ""),
          fileName: String(d.fileName ?? "file"),
          folderName: String(d.folderName ?? "Drive"),
          consentMode: String(d.consentMode ?? "ask"),
          purpose: String(d.purpose ?? "ask_my_files"),
          sentSummary: String(d.sentSummary ?? ""),
          maskedCount: typeof d.maskedCount === "number" ? d.maskedCount : 0,
          model: String(d.model ?? "Unknown model"),
          time: String(d.time ?? new Date().toISOString()),
        }
      })
      .sort((a, b) => b.time.localeCompare(a.time))

    const weeklyReads = reads.filter(
      (r) => new Date(r.time).getTime() >= weekAgo
    ).length
    const totalMasked = reads.reduce((acc, r) => acc + r.maskedCount, 0)

    return c.json({ reads, weeklyReads, totalMasked }, 200)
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
      detail: `Simulated trigger (${canary.channel})`,
      target: canary.id,
    })

    return c.json({ id: triggerRef.id, ...trigger }, 200)
  })

  app.openapi(askFilesRoute, async (c) => {
    const uid = c.get("uid")
    const { question, folderId, confirmedFolderIds } = c.req.valid("json")
    const db = getAdminDb()

    const [userSnap, foldersSnap, filesSnap] = await Promise.all([
      db.collection("users").doc(uid).get(),
      userCollection(db, uid, "folders").get(),
      userCollection(db, uid, "files").get(),
    ])

    const folders = foldersSnap.docs.map((d) => toFolder(d.id, d.data()))
    const files = await withoutBaitFiles(
      db,
      uid,
      filesSnap.docs.map((d) => toFileRecord(d.id, d.data()))
    )
    const accountMode = userSnap.data()?.aiMode
    const folderMap = new Map(folders.map((folder) => [folder.id, folder]))
    const eligibleFiles = files.filter((file) => file.folderId && (!folderId || file.folderId === folderId) && isAiEligibleFile(file) && effectiveAiConsent(accountMode, folderMap.get(file.folderId)) !== "off").length
    const plan = planAiRead({
      accountMode,
      folders,
      files,
      folderId,
      confirmedFolderIds,
    })
    if (plan.blockedReason) {
      return c.json(
        {
          answer: "",
          citations: [],
          maskedCount: 0,
          ignoredCount: 0,
          consentBlocked: true,
          consentMessage: plan.blockedReason,
          confirmationFolders: plan.confirmationFolders,
        },
        200
      )
    }

    if (plan.candidates.length === 0) {
      return c.json(
        {
          answer:
            "No consented readable files matched this scope yet. Upload a PDF, Office doc (DOCX/XLSX/PPTX/ODT), RTF, text, markdown, CSV, or JSON file in a consented folder first.",
          citations: [],
          maskedCount: 0,
          ignoredCount: 0,
          consentBlocked: false,
          consentMessage: null,
          confirmationFolders: [],
        },
        200
      )
    }

    const contexts: Array<{
      fileId: string
      fileName: string
      folderName: string
      text: string
      redactionSpans: { start: number; end: number }[]
    }> = []
    const pendingReads: PendingAiRead[] = []
    let totalMasked = 0
    let totalIgnored = 0
    for (const { file, folder } of plan.candidates) {
      let sample: Buffer
      try {
        const sampleBytes = isSupportedDocumentFile(file.name, file.mime)
          ? 512 * 1024
          : 32 * 1024
        sample = (await readCleanSample(uid, file.id, sampleBytes)).sample
      } catch {
        continue
      }
      const { cleanText, strippedCount } = stripPromptInjection(
        extractAiText(file.name, file.mime, sample)
      )
      // DLP failure must fail closed, not silently fall back to unchecked text.
      const masked = await maskForVertex(cleanText)
      const text = truncateUtf8(masked.text, MAX_CONTEXT_BYTES)
      if (!text.trim()) continue
      const redactionSpans = masked.redactionSpans.filter((span) => span.start < text.length)
      const maskedCount = redactionSpans.length
      totalMasked += maskedCount
      totalIgnored += strippedCount
      pendingReads.push({
        fileId: file.id, fileName: file.name, folderId: folder.id,
        maskedCount, sentChars: text.length,
        sourceVersion: file.currentVersion, sourceUpdatedAt: file.updatedAt,
      })
      contexts.push({ fileId: file.id, fileName: file.name, folderName: folder.name, text, redactionSpans })
    }

    let answer = "Could not read any consented files for this question."
    let resolvedCitations: AskCitation[] = []
    if (contexts.length > 0) {
      const scope = { uid, folderId, confirmedFolderIds }
      const maskedQuestion = await maskForVertex(question)
      totalMasked += maskedQuestion.maskedCount
      try {
        // The current request is the explicit trigger for bounded lazy indexing.
        // Each uncached embedding operation uses its own final consent/log transaction.
        const candidates: RetrievalCandidate[] = []
        for (const [index, context] of contexts.entries()) {
          const records = await indexMaskedExcerpt(
            db, scope, pendingReads[index]!, context.text, context.redactionSpans
          )
          candidates.push(...records.map((record) => ({ ...record, read: pendingReads[index]!, folderName: context.folderName, redactionSpans: context.redactionSpans })))
        }
        if (!await verifyAiReadScope(db, scope, pendingReads)) throw new AiConsentChangedError()
        const query = await embedMaskedText(maskedQuestion.text, "RETRIEVAL_QUERY")
        const selected = rankEvidence(query, candidates)
        const reads = evidenceReads(selected)
        const committed = await commitAiReadTelemetry(
          db, scope, reads, getEnv().VERTEX_GENERATION_MODEL, "Ask files"
        )
        if (!committed) throw new AiConsentChangedError()
        const generated = await generateMaskedAnswer(maskedQuestion.text, selected.map((item) => ({ text: item.chunk.text })))
        // Reject the entire result if scope changed during model execution.
        if (!await verifyAiReadScope(db, scope, reads)) throw new AiConsentChangedError()
        try {
          const resolved = resolveCitations(generated, selected)
          answer = resolved.answer
          resolvedCitations = resolved.citations
        } catch (error) {
          console.error("Invalid AI source citations", error)
          throw new HTTPException(503, { message: "The AI answer did not include valid source citations. Please try again." })
        }
      } catch (error) {
        if (!(error instanceof AiConsentChangedError)) throw error
        return c.json(
          {
            answer: "",
            citations: [],
            maskedCount: 0,
            ignoredCount: 0,
            consentBlocked: true,
            consentMessage: "AI consent or folder scope changed during this request. Submit the question again.",
            confirmationFolders: [],
          },
          200
        )
      }
    }

      return c.json(
      {
        answer,
        citations: resolvedCitations,
        maskedCount: totalMasked,
        ignoredCount: totalIgnored,
        consentBlocked: false,
        consentMessage: null,
        confirmationFolders: [],
        coverage: { eligibleFiles, searchedFiles: contexts.length },
      },
      200
    )
  })

  app.openapi(suggestFileNameRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const { confirmedFolderIds } = c.req.valid("json")
    const db = getAdminDb()

    const [userSnap, fileSnap, foldersSnap] = await Promise.all([
      db.collection("users").doc(uid).get(),
      userCollection(db, uid, "files").doc(id).get(),
      userCollection(db, uid, "folders").get(),
    ])
    if (!fileSnap.exists) {
      throw new HTTPException(404, { message: "File not found." })
    }

    const file = toFileRecord(fileSnap.id, fileSnap.data()!)
    const nonBait = await withoutBaitFiles(db, uid, [file])
    if (nonBait.length === 0) {
      return c.json(
        {
          suggestions: [],
          maskedCount: 0,
          consentBlocked: true,
          consentMessage: "This file cannot be read by AI.",
          confirmationFolders: [],
        },
        200
      )
    }

    const folders = foldersSnap.docs.map((d) => toFolder(d.id, d.data()))
    const plan = planAiRead({
      accountMode: userSnap.data()?.aiMode,
      folders,
      files: nonBait,
      folderId: file.folderId,
      confirmedFolderIds,
    })
    if (plan.blockedReason || !plan.candidates.some((item) => item.file.id === file.id)) {
      return c.json(
        {
          suggestions: [],
          maskedCount: 0,
          consentBlocked: true,
          consentMessage:
            plan.blockedReason ??
            "This file is not eligible for AI reading. Move it to a consented folder.",
          confirmationFolders: plan.confirmationFolders,
        },
        200
      )
    }

    const { sample } = await readCleanSample(uid, file.id)
    const { cleanText } = stripPromptInjection(
      extractAiText(file.name, file.mime, sample)
    )
    const masked = await maskForVertex(cleanText)
    const excerpt = truncateUtf8(masked.text, MAX_CONTEXT_BYTES)
    if (!excerpt.trim()) {
      return c.json(
        {
          suggestions: [],
          maskedCount: 0,
          consentBlocked: false,
          consentMessage: null,
          confirmationFolders: [],
        },
        200
      )
    }

    const redactionSpans = masked.redactionSpans.filter((span) => span.start < excerpt.length)
    const pendingRead: PendingAiRead = {
      fileId: file.id,
      fileName: file.name,
      folderId: file.folderId!,
      maskedCount: redactionSpans.length,
      sentChars: excerpt.length,
      sourceVersion: file.currentVersion,
      sourceUpdatedAt: file.updatedAt,
    }
    const scope = { uid, folderId: file.folderId, confirmedFolderIds }

    const committed = await commitAiReadTelemetry(
      db,
      scope,
      [pendingRead],
      getEnv().VERTEX_GENERATION_MODEL,
      "Suggest file name"
    )
    if (!committed) {
      return c.json(
        {
          suggestions: [],
          maskedCount: 0,
          consentBlocked: true,
          consentMessage:
            "AI consent or file state changed during this request. Try again.",
          confirmationFolders: [],
        },
        200
      )
    }

    const suggestions = await generateSuggestedFileNames(file.name, excerpt)
    if (!(await verifyAiReadScope(db, scope, [pendingRead]))) {
      return c.json(
        {
          suggestions: [],
          maskedCount: 0,
          consentBlocked: true,
          consentMessage:
            "AI consent or file state changed during this request. Try again.",
          confirmationFolders: [],
        },
        200
      )
    }

    return c.json(
      {
        suggestions,
        maskedCount: redactionSpans.length,
        consentBlocked: false,
        consentMessage: null,
        confirmationFolders: [],
      },
      200
    )
  })
}
