import { randomBytes } from "node:crypto"
import { createRoute } from "@hono/zod-openapi"
import { HTTPException } from "hono/http-exception"
import {
  ErrorResponseSchema,
  RestoreExportRequestSchema,
  RestoreExportResponseSchema,
  SafeExportRequestSchema,
  SafeExportResponseSchema,
  z,
} from "@workspace/schema"
import type { Firestore } from "firebase-admin/firestore"
import { requireAuth, userCollection } from "../core/auth.js"
import { appendAuditEvent, writeAuditEvent } from "../core/audit.js"
import { checkCanaryOpen } from "../core/canary.js"
import { sessionSource } from "../core/canary-source.js"
import { inspectExportText } from "../core/export-dlp.js"
import { getAdminDb } from "../core/firebase.js"
import {
  decodeText,
  describeSource,
  MAX_EXPORT_BYTES,
  MAX_EXPORT_FILE_BYTES,
  MAX_EXPORT_TOKENS,
  MAX_RESTORE_BYTES,
  requestedTokens,
  restoreTokenizedText,
  tokenizeDocument,
  type ExportSource,
  type TokenReference,
} from "../core/safe-export.js"
import { isTextInspectable, sensitiveByteRanges } from "../core/scanner.js"
import { toFileRecord } from "../core/serializers.js"
import { readCleanSample } from "../core/storage.js"
import type { ApiApp } from "./me.js"

const errors = {
  400: {
    description: "Invalid selection or restore text",
    content: { "application/json": { schema: ErrorResponseSchema } },
  },
  401: {
    description: "Unauthorized",
    content: { "application/json": { schema: ErrorResponseSchema } },
  },
  404: {
    description: "Source or export unavailable",
    content: { "application/json": { schema: ErrorResponseSchema } },
  },
  503: {
    description: "Inspection or storage unavailable",
    content: { "application/json": { schema: ErrorResponseSchema } },
  },
} as const
const createExportRoute = createRoute({
  method: "post",
  path: "/v1/ai-safe-export",
  tags: ["Privacy"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: SafeExportRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Tokenized copies with no private source metadata",
      content: { "application/json": { schema: SafeExportResponseSchema } },
    },
    ...errors,
  },
})
const restoreExportRoute = createRoute({
  method: "post",
  path: "/v1/ai-safe-export/restore",
  tags: ["Privacy"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: RestoreExportRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Privately restored text using the owner's original files",
      content: { "application/json": { schema: RestoreExportResponseSchema } },
    },
    ...errors,
  },
})

const MapSchema = z.object({
  sources: z
    .array(
      z.object({
        fileId: z.string().regex(/^[A-Za-z0-9_-]+$/),
        size: z.number().int().nonnegative().max(MAX_EXPORT_FILE_BYTES),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
    )
    .max(8),
  references: z
    .array(
      z.object({
        token: z.string().regex(/^\[GLASHUS_[a-f0-9]{24}_\d+\]$/),
        fileId: z.string().regex(/^[A-Za-z0-9_-]+$/),
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
      })
    )
    .max(MAX_EXPORT_TOKENS),
})

async function loadSource(
  db: Firestore,
  uid: string,
  id: string
): Promise<Buffer> {
  const snap = await userCollection(db, uid, "files").doc(id).get()
  if (!snap.exists)
    throw new HTTPException(404, {
      message: "A selected source is unavailable.",
    })
  const file = toFileRecord(id, snap.data()!)
  if (file.folderId !== null) {
    const folder = await userCollection(db, uid, "folders")
      .doc(file.folderId)
      .get()
    if (!folder.exists || folder.data()?.vault)
      throw new HTTPException(400, {
        message: "Vault and unavailable folders cannot be exported.",
      })
  }
  if (
    file.trashedAt !== null ||
    file.scanStatus !== "clean" ||
    !isTextInspectable(file.name, file.mime) ||
    file.size > MAX_EXPORT_FILE_BYTES
  ) {
    throw new HTTPException(400, {
      message:
        "Only clean, non-Vault UTF-8 text files up to 64 KiB can be exported.",
    })
  }
  let bytes: Buffer
  try {
    bytes = (await readCleanSample(uid, id, MAX_EXPORT_FILE_BYTES + 1)).sample
  } catch {
    throw new HTTPException(503, {
      message: "A source could not be read from storage.",
    })
  }
  if (bytes.length !== file.size || bytes.length > MAX_EXPORT_FILE_BYTES)
    throw new HTTPException(400, {
      message: "A source changed or exceeds the export limit.",
    })
  try {
    decodeText(bytes)
  } catch {
    throw new HTTPException(400, {
      message: "A selected file is not supported UTF-8 text.",
    })
  }
  return bytes
}

export function registerSafeExportRoutes(app: ApiApp): void {
  app.openapi(createExportRoute, async (c) => {
    c.header("Cache-Control", "no-store")
    const uid = c.get("uid")
    const { fileIds } = c.req.valid("json")
    if (new Set(fileIds).size !== fileIds.length)
      throw new HTTPException(400, { message: "Select each file only once." })
    const db = getAdminDb()
    const sources: ExportSource[] = []
    const references: TokenReference[] = []
    const documents: { label: string; text: string }[] = []
    const namespace = randomBytes(12).toString("hex")
    let totalBytes = 0
    // Validate and load all selected sources before starting inspection.
    const content = new Map<string, Buffer>()
    for (const id of fileIds) {
      const bytes = await loadSource(db, uid, id)
      totalBytes += bytes.length
      if (totalBytes > MAX_EXPORT_BYTES)
        throw new HTTPException(400, {
          message: "Selection exceeds the 256 KiB export limit.",
        })
      content.set(id, bytes)
    }
    for (const [index, id] of fileIds.entries()) {
      const bytes = content.get(id)!
      const text = decodeText(bytes)
      const detected = await inspectExportText(text)
      let tokenized
      try {
        tokenized = tokenizeDocument({
          fileId: id,
          data: bytes,
          ranges: [...detected, ...sensitiveByteRanges(text)],
          namespace,
          firstToken: references.length + 1,
        })
      } catch {
        throw new HTTPException(400, {
          message:
            "Inspection findings could not be safely tokenized. No export was created.",
        })
      }
      sources.push(describeSource(id, bytes))
      references.push(...tokenized.references)
      documents.push({ label: `Document ${index + 1}`, text: tokenized.text })
    }
    // No raw values, document text, names, or emails are persisted here.
    const ref = db
      .collection("safeExports")
      .doc(uid)
      .collection("exports")
      .doc()
    const batch = db.batch()
    batch.create(ref, {
      sources,
      references,
      createdAt: new Date().toISOString(),
    })
    appendAuditEvent(db, batch, uid, {
      action: "safe_export.create",
      category: "security",
      title: "Created tokenized export",
      detail: `${documents.length} file(s); ${references.length} value(s) tokenized`,
      target: ref.id,
    })
    await batch.commit()
    // The text of every selected file leaves the drive with this response.
    for (const id of fileIds) {
      await checkCanaryOpen(db, uid, id, () =>
        sessionSource(db, uid, (name) => c.req.header(name), "AI-safe export")
      )
    }
    return c.json(
      { exportId: ref.id, documents, maskedCount: references.length },
      200
    )
  })
  app.openapi(restoreExportRoute, async (c) => {
    c.header("Cache-Control", "no-store")
    const uid = c.get("uid")
    const { exportId, text } = c.req.valid("json")
    if (Buffer.byteLength(text) > MAX_RESTORE_BYTES)
      throw new HTTPException(400, {
        message: "Restore text exceeds the size limit.",
      })
    const db = getAdminDb()
    const snap = await db
      .collection("safeExports")
      .doc(uid)
      .collection("exports")
      .doc(exportId)
      .get()
    if (!snap.exists)
      throw new HTTPException(404, { message: "Export map not found." })
    const record = MapSchema.safeParse(snap.data())
    if (!record.success)
      throw new HTTPException(400, { message: "Export map is invalid." })
    const requested = requestedTokens(text)
    if (requested.length === 0 || requested.length > MAX_EXPORT_TOKENS)
      throw new HTTPException(400, {
        message: "Provide text containing tokens from this export.",
      })
    const byToken = new Map(
      record.data.references.map((ref) => [ref.token, ref])
    )
    const ids = new Set<string>()
    for (const token of requested) {
      const ref = byToken.get(token)
      if (!ref)
        throw new HTTPException(400, {
          message: "The text contains a token from another export.",
        })
      ids.add(ref.fileId)
    }
    const content = new Map<string, Buffer>()
    for (const id of ids) content.set(id, await loadSource(db, uid, id))
    let restored
    try {
      restored = restoreTokenizedText(
        text,
        record.data.references,
        record.data.sources,
        content
      )
    } catch {
      throw new HTTPException(400, {
        message:
          "Cannot restore: the original source changed, is unavailable, or the output exceeds the size limit.",
      })
    }
    await writeAuditEvent(db, uid, {
      action: "safe_export.restore",
      category: "security",
      title: "Restored export tokens",
      detail: `${restored.restoredCount} token occurrence(s) restored`,
      target: exportId,
    })
    return c.json(restored, 200)
  })
}
