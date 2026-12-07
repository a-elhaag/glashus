import { createRoute } from "@hono/zod-openapi"
import { randomUUID } from "node:crypto"
import { FieldValue } from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"
import {
  CompleteUploadResponseSchema,
  CreateFolderRequestSchema,
  DownloadUrlResponseSchema,
  EmptyTrashResponseSchema,
  TRASH_RETENTION_DAYS,
  ErrorResponseSchema,
  FileFindingsResponseSchema,
  FileListResponseSchema,
  FilePreviewTextResponseSchema,
  FileRecordSchema,
  FileVersionListResponseSchema,
  FindingSchema,
  FolderListResponseSchema,
  FolderSchema,
  FREE_STORAGE_QUOTA_BYTES,
  OkResponseSchema,
  RequestUploadUrlRequestSchema,
  RequestUploadUrlResponseSchema,
  RequestVersionUploadRequestSchema,
  SIGNED_URL_TTL_SECONDS,
  UpdateFileRequestSchema,
  UpdateFindingRequestSchema,
  UpdateFolderRequestSchema,
  z,
} from "@workspace/schema"
import { requireAuth, userCollection } from "../core/auth.js"
import { checkCanaryOpen } from "../core/canary.js"
import { sessionSource } from "../core/canary-source.js"
import { destructiveChange, fileUpdateAction } from "../core/change-log.js"
import { checkForMassChange } from "../core/mass-change-alert.js"
import { extractAiText } from "../core/extract-text.js"
import { countFilesInTree } from "../core/folder-count.js"
import {
  appendAuditEvent,
  incrementMonthlyDownloadBytes,
  writeAuditEvent,
} from "../core/audit.js"
import { getAdminDb } from "../core/firebase.js"
import { assertFolderExists, assertValidMove } from "../core/folders.js"
import {
  isTextInspectable,
  maskAndRedactText,
  scanBuffer,
} from "../core/scanner.js"
import {
  toFileRecord,
  toFinding,
  toFolder,
} from "../core/serializers.js"
import {
  copyChunkToClean,
  copyCleanToChunk,
  createDownloadSignedUrl,
  createUploadSignedUrl,
  createUploadSignedUrlAtPath,
  deleteChunkObject,
  deleteFileObjects,
  deleteQuarantineObject,
  deleteQuarantineObjectAtPath,
  getCleanPath,
  getVersionQuarantinePath,
  inspectQuarantineObject,
  inspectQuarantineObjectAtPath,
  promoteObjectToClean,
  promoteToClean,
  readCleanSample,
  writeRedactedToClean,
} from "../core/storage.js"
import { assertInTrash, updateUnlessPurging } from "../core/trash.js"
import {
  adjustBytesUsed,
  computeNextVersion,
  decrementChunkRefs,
  incrementChunkRefInTx,
  isWholeFileDuplicate,
  selectVersionsOverCap,
  toFileVersion,
} from "../core/versions.js"
import type { ApiApp } from "./me.js"

const IdParamSchema = z.object({
  id: z.string().min(1).openapi({ param: { name: "id", in: "path" } }),
})

const FindingParamSchema = z.object({
  id: z.string().min(1).openapi({ param: { name: "id", in: "path" } }),
  findingId: z
    .string()
    .min(1)
    .openapi({ param: { name: "findingId", in: "path" } }),
})

const VersionParamSchema = z.object({
  id: z.string().min(1).openapi({ param: { name: "id", in: "path" } }),
  n: z.coerce
    .number()
    .int()
    .positive()
    .openapi({ param: { name: "n", in: "path" }, example: 2 }),
})

const listFoldersRoute = createRoute({
  method: "get",
  path: "/v1/folders",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "Folders owned by the authenticated user",
      content: { "application/json": { schema: FolderListResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const getFolderRoute = createRoute({
  method: "get",
  path: "/v1/folders/{id}",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Folder owned by the authenticated user",
      content: { "application/json": { schema: FolderSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "Folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const createFolderRoute = createRoute({
  method: "post",
  path: "/v1/folders",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CreateFolderRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Folder created",
      content: { "application/json": { schema: FolderSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "Parent folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const updateFolderRoute = createRoute({
  method: "patch",
  path: "/v1/folders/{id}",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: IdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: UpdateFolderRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Folder updated",
      content: { "application/json": { schema: FolderSchema } },
    },
    400: {
      description: "Invalid input or folder move",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "Folder or parent folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const deleteFolderRoute = createRoute({
  method: "delete",
  path: "/v1/folders/{id}",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Folder deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    404: {
      description: "Folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const listFilesQuerySchema = z.object({
  folderId: z
    .string()
    .optional()
    .openapi({ param: { name: "folderId", in: "query" } }),
  trashed: z
    .enum(["true", "false"])
    .optional()
    .openapi({ param: { name: "trashed", in: "query" } }),
})

const listFilesRoute = createRoute({
  method: "get",
  path: "/v1/files",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { query: listFilesQuerySchema },
  responses: {
    200: {
      description: "Files owned by the authenticated user",
      content: { "application/json": { schema: FileListResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const getFileRoute = createRoute({
  method: "get",
  path: "/v1/files/{id}",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "File owned by the authenticated user, including if trashed",
      content: { "application/json": { schema: FileRecordSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const requestUploadUrlRoute = createRoute({
  method: "post",
  path: "/v1/files/upload-url",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: RequestUploadUrlRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "60-second signed upload URL targeting quarantine bucket",
      content: {
        "application/json": { schema: RequestUploadUrlResponseSchema },
      },
    },
    400: {
      description: "Storage quota exceeded or invalid input",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "Folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const completeUploadRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/complete-upload",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Quarantine scan finished and file promoted or blocked",
      content: {
        "application/json": { schema: CompleteUploadResponseSchema },
      },
    },
    404: {
      description: "File record or uploaded object not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const updateFileRoute = createRoute({
  method: "patch",
  path: "/v1/files/{id}",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: IdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: UpdateFileRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "File updated",
      content: { "application/json": { schema: FileRecordSchema } },
    },
    404: {
      description: "File or target folder not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    409: {
      description: "File is being permanently deleted",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const restoreFileRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/restore",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "File restored from trash",
      content: { "application/json": { schema: FileRecordSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    409: {
      description: "File is being permanently deleted",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const deleteFileRoute = createRoute({
  method: "delete",
  path: "/v1/files/{id}",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "File permanently deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    409: {
      description: "File must be in Trash before deleting forever",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const emptyTrashRoute = createRoute({
  method: "post",
  path: "/v1/trash/empty",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: "All trashed files permanently removed",
      content: { "application/json": { schema: EmptyTrashResponseSchema } },
    },
  },
})

const downloadQuerySchema = z.object({
  inline: z
    .enum(["true", "false"])
    .optional()
    .openapi({ param: { name: "inline", in: "query" } }),
})

const requestDownloadUrlRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/download-url",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema, query: downloadQuerySchema },
  responses: {
    200: {
      description: "60-second signed download URL for clean file",
      content: { "application/json": { schema: DownloadUrlResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    429: {
      description: "Monthly download cap reached",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const getFindingsRoute = createRoute({
  method: "get",
  path: "/v1/files/{id}/findings",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Masked sensitive findings for a file",
      content: { "application/json": { schema: FileFindingsResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const updateFindingRoute = createRoute({
  method: "patch",
  path: "/v1/files/{id}/findings/{findingId}",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: FindingParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: UpdateFindingRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Finding updated",
      content: { "application/json": { schema: FindingSchema } },
    },
    404: {
      description: "File or finding not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const rescanFileRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/rescan",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Re-ran deterministic scanner on file",
      content: { "application/json": { schema: FileFindingsResponseSchema } },
    },
  },
})

const createRedactedCopyRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/redacted-copy",
  tags: ["Security"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Generated redacted copy in clean bucket",
      content: { "application/json": { schema: FileRecordSchema } },
    },
  },
})

const listVersionsRoute = createRoute({
  method: "get",
  path: "/v1/files/{id}/versions",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Versions of a file owned by the authenticated user",
      content: { "application/json": { schema: FileVersionListResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const requestVersionUploadRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/versions/upload-url",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: {
    params: IdParamSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: RequestVersionUploadRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "60-second signed upload URL for a new version",
      content: { "application/json": { schema: RequestUploadUrlResponseSchema } },
    },
    400: {
      description: "Storage quota exceeded or invalid input",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const completeVersionUploadRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/versions/complete-upload",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Scan finished; a blocked upload leaves the current version unchanged",
      content: { "application/json": { schema: CompleteUploadResponseSchema } },
    },
    400: {
      description: "Uploaded size exceeds the declared size or storage quota",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "File or uploaded object not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const restoreVersionRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/versions/{n}/restore",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: VersionParamSchema },
  responses: {
    200: {
      description: "Content of the chosen version saved as a new current version",
      content: { "application/json": { schema: FileRecordSchema } },
    },
    400: {
      description: "Invalid version number",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "File or version not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

const previewFileTextRoute = createRoute({
  method: "get",
  path: "/v1/files/{id}/preview-text",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: {
      description: "Extracted readable text preview for clean documents",
      content: { "application/json": { schema: FilePreviewTextResponseSchema } },
    },
    403: {
      description: "File is not clean",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "File not found",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

async function permanentlyDeleteFile(uid: string, fileId: string): Promise<number> {
  const db = getAdminDb()
  const fileRef = userCollection(db, uid, "files").doc(fileId)
  const fileSnap = await fileRef.get()
  if (!fileSnap.exists || !fileSnap.data()) {
    throw new HTTPException(404, { message: "File not found." })
  }
  const fileData = fileSnap.data()!
  const fileSize = typeof fileData.size === "number" ? fileData.size : 0
  const countedBytes = fileData.scanStatus === "clean" ? fileSize : 0

  await deleteFileObjects(uid, fileId)

  const [findingsSnap, versionsSnap, sharesSnap] = await Promise.all([
    db.collection("files").doc(fileId).collection("findings").get(),
    db.collection("files").doc(fileId).collection("versions").get(),
    db.collection("shares").where("fileId", "==", fileId).get(),
  ])

  const chunkHashesToRelease: string[] = []
  const batch = db.batch()
  for (const doc of findingsSnap.docs) {
    batch.delete(doc.ref)
  }
  for (const doc of versionsSnap.docs) {
    const version = toFileVersion(doc.id, doc.data())
    chunkHashesToRelease.push(...version.chunkHashes)
    batch.delete(doc.ref)
  }
  const now = new Date().toISOString()
  for (const doc of sharesSnap.docs) {
    if (doc.data().ownerUid === uid && !doc.data().revokedAt) {
      batch.set(doc.ref, { revokedAt: now }, { merge: true })
    }
  }
  batch.delete(fileRef)
  await batch.commit()

  await decrementChunkRefs(db, uid, chunkHashesToRelease, deleteChunkObject)

  if (countedBytes > 0) {
    const userRef = db.collection("users").doc(uid)
    await db.runTransaction(async (tx) => {
      const userSnap = await tx.get(userRef)
      const current =
        typeof userSnap.data()?.bytesUsed === "number"
          ? userSnap.data()!.bytesUsed
          : 0
      tx.set(
        userRef,
        { bytesUsed: Math.max(0, current - countedBytes) },
        { merge: true }
      )
    })
  }

  return countedBytes
}

export function registerDriveRoutes(app: ApiApp): void {
  app.openapi(listVersionsRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const fileSnap = await userCollection(db, uid, "files").doc(id).get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }

    const versionsSnap = await db
      .collection("files")
      .doc(id)
      .collection("versions")
      .get()
    const versions = versionsSnap.docs
      .map((doc) => toFileVersion(doc.id, doc.data()))
      .sort((a, b) => b.version - a.version)

    return c.json({ versions }, 200)
  })

  app.openapi(requestVersionUploadRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const body = c.req.valid("json")
    const db = getAdminDb()

    const fileRef = userCollection(db, uid, "files").doc(id)
    const [fileSnap, userSnap] = await Promise.all([
      fileRef.get(),
      db.collection("users").doc(uid).get(),
    ])
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    const fileData = fileSnap.data()!
    if (fileData.trashedAt) {
      throw new HTTPException(400, {
        message: "Cannot upload a new version to a trashed file.",
      })
    }

    const bytesUsed =
      typeof userSnap.data()?.bytesUsed === "number"
        ? userSnap.data()!.bytesUsed
        : 0
    const previousSize =
      fileData.scanStatus === "clean" && typeof fileData.size === "number"
        ? fileData.size
        : 0
    if (bytesUsed - previousSize + body.size > FREE_STORAGE_QUOTA_BYTES) {
      throw new HTTPException(400, {
        message: "Storage quota exceeded (10 GiB free limit).",
      })
    }

    const mime = body.mime || "application/octet-stream"
    const now = new Date().toISOString()
    const eventarc = process.env.SCANNER_EVENTARC_ENABLED === "true"
    if (fileData.encrypted && !eventarc) throw new HTTPException(503, { message: "Encrypted version upload is temporarily unavailable." })
    const uploadId = eventarc ? randomUUID() : undefined
    await fileRef.set(
      {
        pendingVersionUpload: {
          mime,
          size: body.size,
          requestedAt: now,
          ...(uploadId ? { uploadId } : {}),
        },
        updatedAt: now,
      },
      { merge: true }
    )

    const uploadUrl = await createUploadSignedUrlAtPath(
      getVersionQuarantinePath(uid, id, uploadId),
      mime
    )

    return c.json(
      {
        fileId: id,
        uploadUrl,
        expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      },
      200
    )
  })

  app.openapi(completeVersionUploadRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const fileRef = userCollection(db, uid, "files").doc(id)
    const fileSnap = await fileRef.get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }

    const fileData = fileSnap.data()!
    if (process.env.SCANNER_EVENTARC_ENABLED === "true" || fileData.encrypted || fileData.pendingVersionUpload?.uploadId) {
      const waiting = Boolean(fileData.pendingVersionUpload)
      const findings = waiting ? [] : (await db.collection("files").doc(id).collection("findings").get()).docs.map(doc => toFinding(doc.id, doc.data()))
      return c.json({ file: { ...toFileRecord(id, fileData), ...(waiting ? { scanStatus: "quarantined" as const } : {}) }, findings, blockedReason: waiting ? null : fileData.lastScanReason ?? null }, 200)
    }
    const pending = fileData.pendingVersionUpload as
      | { mime?: string; size?: number }
      | undefined
    if (!pending || typeof pending.size !== "number") {
      throw new HTTPException(404, {
        message: "No pending version upload found.",
      })
    }

    const quarantinePath = getVersionQuarantinePath(uid, id)
    let inspected: Awaited<ReturnType<typeof inspectQuarantineObject>>
    try {
      inspected = await inspectQuarantineObjectAtPath(quarantinePath)
    } catch {
      throw new HTTPException(404, {
        message: "Uploaded object not found in quarantine.",
      })
    }

    const filename = String(fileData.name ?? "file")
    const mime = String(pending.mime ?? fileData.mime ?? inspected.contentType)
    const userSnap = await db.collection("users").doc(uid).get()
    const bytesUsed =
      typeof userSnap.data()?.bytesUsed === "number"
        ? userSnap.data()!.bytesUsed
        : 0
    const previousSize =
      fileData.scanStatus === "clean" && typeof fileData.size === "number"
        ? fileData.size
        : 0

    if (
      inspected.size > pending.size ||
      bytesUsed - previousSize + inspected.size > FREE_STORAGE_QUOTA_BYTES
    ) {
      await deleteQuarantineObjectAtPath(quarantinePath)
      await fileRef.set(
        { pendingVersionUpload: FieldValue.delete() },
        { merge: true }
      )
      await writeAuditEvent(db, uid, {
        action: "file.upload_rejected",
        category: "security",
        title: `Rejected version upload for ${filename}`,
        detail: "Uploaded object size exceeded declared size or storage quota.",
        target: id,
      })
      throw new HTTPException(400, {
        message: "Uploaded object exceeds declared size or storage quota.",
      })
    }

    const scanResult = await scanBuffer(filename, mime, inspected.sample)
    const now = new Date().toISOString()

    if (scanResult.malware) {
      await deleteQuarantineObjectAtPath(quarantinePath)
      await fileRef.set(
        {
          pendingVersionUpload: FieldValue.delete(),
          updatedAt: now,
        },
        { merge: true }
      )
      await writeAuditEvent(db, uid, {
        action: "scan.blocked",
        category: "security",
        title: `Blocked version upload for ${filename}`,
        detail: scanResult.blockedReason ?? "Malware detected in quarantine.",
        target: id,
      })

      const unchangedSnap = await fileRef.get()
      return c.json(
        {
          file: toFileRecord(id, unchangedSnap.data()!),
          findings: [],
          blockedReason: scanResult.blockedReason,
        },
        200
      )
    }

    const currentFile = toFileRecord(id, fileData)
    if (isWholeFileDuplicate(currentFile.sha256, inspected.sha256)) {
      await deleteQuarantineObjectAtPath(quarantinePath)
      await fileRef.set(
        {
          pendingVersionUpload: FieldValue.delete(),
          updatedAt: now,
        },
        { merge: true }
      )
      const existingFindings = await db
        .collection("files")
        .doc(id)
        .collection("findings")
        .get()
      const updatedSnap = await fileRef.get()
      return c.json(
        {
          file: toFileRecord(id, updatedSnap.data()!),
          findings: existingFindings.docs.map((doc) =>
            toFinding(doc.id, doc.data())
          ),
          blockedReason: null,
        },
        200
      )
    }

    const existingChunkSnap = await userCollection(db, uid, "chunks")
      .doc(inspected.sha256)
      .get()
    if (existingChunkSnap.exists) {
      await deleteQuarantineObjectAtPath(quarantinePath)
      await copyChunkToClean(uid, inspected.sha256, id)
    } else {
      await promoteObjectToClean(quarantinePath, uid, id)
      await copyCleanToChunk(uid, id, inspected.sha256)
    }

    const nextVersion = computeNextVersion(currentFile.currentVersion)
    const findingsCol = db.collection("files").doc(id).collection("findings")
    const versionsCol = db.collection("files").doc(id).collection("versions")
    const [existingFindings, existingVersions] = await Promise.all([
      findingsCol.get(),
      versionsCol.get(),
    ])

    await db.runTransaction(async (tx) => {
      await incrementChunkRefInTx(tx, db, uid, inspected.sha256, inspected.size)
      const userDoc = await tx.get(db.collection("users").doc(uid))
      const currentBytes =
        typeof userDoc.data()?.bytesUsed === "number"
          ? userDoc.data()!.bytesUsed
          : 0
      tx.set(
        db.collection("users").doc(uid),
        {
          bytesUsed: adjustBytesUsed(currentBytes, previousSize, inspected.size),
        },
        { merge: true }
      )
      tx.set(versionsCol.doc(String(nextVersion)), {
        version: nextVersion,
        chunkHashes: [inspected.sha256],
        size: inspected.size,
        createdAt: now,
        author: uid,
      })
      tx.set(
        fileRef,
        {
          currentVersion: nextVersion,
          scanStatus: "clean",
          mime,
          size: inspected.size,
          sha256: inspected.sha256,
          findingCount: scanResult.findings.length,
          pendingVersionUpload: FieldValue.delete(),
          updatedAt: now,
        },
        { merge: true }
      )
    })

    const batch = db.batch()
    for (const oldDoc of existingFindings.docs) {
      batch.delete(oldDoc.ref)
    }
    for (const finding of scanResult.findings) {
      batch.set(findingsCol.doc(finding.id), {
        type: finding.type,
        location: finding.location,
        maskedValue: finding.maskedValue,
        detector: finding.detector,
        safe: false,
      })
    }
    const allVersions = [
      ...existingVersions.docs.map((doc) => toFileVersion(doc.id, doc.data())),
      {
        version: nextVersion,
        chunkHashes: [inspected.sha256],
        size: inspected.size,
        createdAt: now,
        author: uid,
      },
    ]
    const overCap = selectVersionsOverCap(allVersions, nextVersion)
    const releaseHashes: string[] = []
    for (const oldVersion of overCap) {
      batch.delete(versionsCol.doc(String(oldVersion.version)))
      releaseHashes.push(...oldVersion.chunkHashes)
    }
    await batch.commit()

    await decrementChunkRefs(db, uid, releaseHashes, deleteChunkObject)

    await writeAuditEvent(db, uid, {
      action: "file.version_created",
      category: "files",
      title: `Uploaded v${nextVersion} of ${filename}`,
      detail:
        scanResult.findings.length > 0
          ? `Clean · ${scanResult.findings.length} sensitive finding(s) masked`
          : "Clean after quarantine scan",
      target: id,
    })

    const updatedSnap = await fileRef.get()
    return c.json(
      {
        file: toFileRecord(id, updatedSnap.data()!),
        findings: scanResult.findings,
        blockedReason: null,
      },
      200
    )
  })

  app.openapi(restoreVersionRoute, async (c) => {
    const uid = c.get("uid")
    const { id, n } = c.req.valid("param")
    const db = getAdminDb()

    const fileRef = userCollection(db, uid, "files").doc(id)
    const versionsCol = db.collection("files").doc(id).collection("versions")
    const [fileSnap, targetVersionSnap] = await Promise.all([
      fileRef.get(),
      versionsCol.doc(String(n)).get(),
    ])
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    if (!targetVersionSnap.exists || !targetVersionSnap.data()) {
      throw new HTTPException(404, { message: "Version not found." })
    }

    const currentFile = toFileRecord(id, fileSnap.data()!)
    const targetVersion = toFileVersion(
      targetVersionSnap.id,
      targetVersionSnap.data()!
    )
    const targetData = targetVersionSnap.data()!
    if (targetData.encrypted === true) {
      const manifestHashes = targetVersion.chunkHashes
      const nextVersion = computeNextVersion(currentFile.currentVersion)
      const previousSize = currentFile.scanStatus === "clean" ? currentFile.size : 0
      const now = new Date().toISOString()
      const userRef = db.collection("users").doc(uid)
      const findingsCol = db.collection("files").doc(id).collection("findings")
      await db.runTransaction(async tx => {
        const refs = manifestHashes.map(hash => userCollection(db, uid, "chunks").doc(hash))
        const [latest, userDoc, oldFindings, ...chunks] = await Promise.all([tx.get(fileRef), tx.get(userRef), tx.get(findingsCol), ...refs.map(ref => tx.get(ref))])
        if (!latest.exists || latest.data()?.currentVersion !== currentFile.currentVersion || latest.data()?.trashedAt || latest.data()?.pendingVersionUpload) throw new HTTPException(409, { message: "File changed during restore." })
        if (targetData.author !== uid || chunks.some(chunk => !chunk.exists)) throw new HTTPException(404, { message: "Version content unavailable." })
        const bytes = adjustBytesUsed(Number(userDoc.data()?.bytesUsed ?? 0), previousSize, targetVersion.size)
        if (bytes > FREE_STORAGE_QUOTA_BYTES) throw new HTTPException(400, { message: "Storage quota exceeded." })
        for (let index = 0; index < refs.length; index++) tx.update(refs[index]!, { refCount: FieldValue.increment(1) })
        const restoredFindings = Array.isArray(targetData.findings) ? targetData.findings : []
        if (refs.length + oldFindings.size + restoredFindings.length > 450) throw new HTTPException(409, { message: "Version has too many findings to restore atomically." })
        for (const doc of oldFindings.docs) tx.delete(doc.ref)
        for (const finding of restoredFindings) { const { id: findingId, ...fields } = finding; tx.set(findingsCol.doc(findingId), fields) }
        tx.create(versionsCol.doc(String(nextVersion)), { ...targetData, version: nextVersion, createdAt: now, author: uid })
        tx.update(fileRef, { currentVersion: nextVersion, encrypted: true, size: targetVersion.size, sha256: targetData.sha256, mime: targetData.mime, scanStatus: "clean", findingCount: restoredFindings.length, updatedAt: now })
        tx.set(userRef, { bytesUsed: bytes }, { merge: true })
        appendAuditEvent(db, tx, uid, { action: "file.version_restored", category: "files", title: "Restored encrypted version", detail: `Restored version ${n}`, target: id })
      })
      return c.json(toFileRecord(id, (await fileRef.get()).data()!), 200)
    }
    const targetHash = targetVersion.chunkHashes[0]
    if (!targetHash) {
      throw new HTTPException(404, {
        message: "Version content is unavailable.",
      })
    }

    if (targetHash !== currentFile.sha256) {
      await copyChunkToClean(uid, targetHash, id)
    }

    const now = new Date().toISOString()
    const nextVersion = computeNextVersion(currentFile.currentVersion)
    const previousSize =
      currentFile.scanStatus === "clean" ? currentFile.size : 0
    const existingVersions = await versionsCol.get()

    await db.runTransaction(async (tx) => {
      await incrementChunkRefInTx(tx, db, uid, targetHash, targetVersion.size)
      const userDoc = await tx.get(db.collection("users").doc(uid))
      const currentBytes =
        typeof userDoc.data()?.bytesUsed === "number"
          ? userDoc.data()!.bytesUsed
          : 0
      tx.set(
        db.collection("users").doc(uid),
        {
          bytesUsed: adjustBytesUsed(
            currentBytes,
            previousSize,
            targetVersion.size
          ),
        },
        { merge: true }
      )
      tx.set(versionsCol.doc(String(nextVersion)), {
        version: nextVersion,
        chunkHashes: targetVersion.chunkHashes,
        size: targetVersion.size,
        createdAt: now,
        author: uid,
      })
      tx.set(
        fileRef,
        {
          currentVersion: nextVersion,
          encrypted: false,
          size: targetVersion.size,
          sha256: targetHash,
          scanStatus: "clean",
          updatedAt: now,
        },
        { merge: true }
      )
    })

    const allVersions = [
      ...existingVersions.docs.map((doc) => toFileVersion(doc.id, doc.data())),
      {
        version: nextVersion,
        chunkHashes: targetVersion.chunkHashes,
        size: targetVersion.size,
        createdAt: now,
        author: uid,
      },
    ]
    const overCap = selectVersionsOverCap(allVersions, nextVersion)
    if (overCap.length > 0) {
      const batch = db.batch()
      const releaseHashes: string[] = []
      for (const oldVersion of overCap) {
        batch.delete(versionsCol.doc(String(oldVersion.version)))
        releaseHashes.push(...oldVersion.chunkHashes)
      }
      await batch.commit()
      await decrementChunkRefs(db, uid, releaseHashes, deleteChunkObject)
    }

    await writeAuditEvent(db, uid, {
      action: "file.version_restored",
      category: "files",
      title: `Restored ${currentFile.name} to v${n} (saved as v${nextVersion})`,
      detail: `Saved content from version ${n} as v${nextVersion}`,
      target: id,
    })

    const updatedSnap = await fileRef.get()
    return c.json(toFileRecord(id, updatedSnap.data()!), 200)
  })

  app.openapi(listFoldersRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "folders").get()
    const folders = snap.docs
      .map((doc) => toFolder(doc.id, doc.data()))
      .sort((a, b) => a.name.localeCompare(b.name))
    return c.json({ folders }, 200)
  })

  app.openapi(getFolderRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "folders").doc(id).get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "Folder not found." })
    }
    return c.json(toFolder(id, snap.data()!), 200)
  })

  app.openapi(createFolderRoute, async (c) => {
    const uid = c.get("uid")
    const body = c.req.valid("json")
    const db = getAdminDb()
    await assertFolderExists(
      userCollection(db, uid, "folders"),
      body.parentId,
      "Parent folder not found."
    )
    const now = new Date().toISOString()
    const ref = userCollection(db, uid, "folders").doc()
    const record = {
      name: body.name,
      parentId: body.parentId,
      aiConsent: body.vault ? ("off" as const) : body.aiConsent,
      vault: body.vault,
      createdAt: now,
      updatedAt: now,
    }
    const batch = db.batch()
    batch.set(ref, record)
    appendAuditEvent(db, batch, uid, {
      action: "folder.create",
      category: "files",
      title: `Created folder ${body.name}`,
      detail: `AI consent: ${record.aiConsent}`,
      target: ref.id,
    })
    await batch.commit()
    return c.json({ id: ref.id, ...record }, 201)
  })

  app.openapi(updateFolderRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const body = c.req.valid("json")
    const db = getAdminDb()
    const folders = userCollection(db, uid, "folders")
    const ref = folders.doc(id)

    // Counted before the move, so a failure here leaves the folder in place.
    const before = await ref.get()
    const moved =
      before.exists &&
      body.parentId !== undefined &&
      body.parentId !== (before.data()!.parentId ?? null)
    const movedFiles = moved
      ? await countFilesInTree(folders, userCollection(db, uid, "files"), id)
      : 0

    // One transaction, so two simultaneous moves cannot create a loop.
    const updates = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (!snap.exists || !snap.data()) {
        throw new HTTPException(404, { message: "Folder not found." })
      }

      if (body.parentId !== undefined && body.parentId !== null) {
        const all = await tx.get(folders)
        const parents = new Map(
          all.docs.map((doc) => [doc.id, toFolder(doc.id, doc.data()).parentId])
        )
        assertValidMove(parents, id, body.parentId)
      }

      const changes: Record<string, unknown> = {
        updatedAt: new Date().toISOString(),
      }
      if (body.name !== undefined) changes.name = body.name
      if (body.parentId !== undefined) changes.parentId = body.parentId
      if (body.aiConsent !== undefined) changes.aiConsent = body.aiConsent
      if (body.vault !== undefined) changes.vault = body.vault
      // A Vault cannot retain permission that would silently reactivate later.
      const wasVault = Boolean(snap.data()!.vault)
      if ((body.vault ?? wasVault) || (wasVault && body.aiConsent === undefined)) {
        changes.aiConsent = "off"
      }

      tx.set(ref, changes, { merge: true })
      return changes
    })
    const updated = await ref.get()
    const folder = toFolder(id, updated.data()!)

    await writeAuditEvent(db, uid, {
      action: moved ? "folder.move" : "folder.update",
      ...(moved && destructiveChange((name) => c.req.header(name), movedFiles)),
      category: updates.aiConsent !== undefined ? "ai" : "files",
      title: `${moved ? "Moved" : "Updated"} folder ${folder.name}`,
      detail:
        updates.aiConsent !== undefined
          ? `AI consent set to ${folder.aiConsent}`
          : moved
            ? `${movedFiles} file(s) moved with it`
            : "Folder details changed",
      target: id,
    })

    if (moved) {
      await checkForMassChange(db, uid, (name) => c.req.header(name))
    }

    return c.json(folder, 200)
  })

  app.openapi(deleteFolderRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const ref = userCollection(db, uid, "folders").doc(id)
    const snap = await ref.get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "Folder not found." })
    }
    const folderName = String(snap.data()!.name ?? "folder")

    const [filesSnap, subfoldersSnap] = await Promise.all([
      userCollection(db, uid, "files").where("folderId", "==", id).get(),
      userCollection(db, uid, "folders").where("parentId", "==", id).get(),
    ])
    // Everything under the folder leaves its place, not only its direct files.
    const movedFiles = await countFilesInTree(
      userCollection(db, uid, "folders"),
      userCollection(db, uid, "files"),
      id
    )
    const batch = db.batch()
    for (const fileDoc of filesSnap.docs) {
      batch.set(fileDoc.ref, { folderId: null }, { merge: true })
    }
    // Root, not the deleted folder's parent: a move must not widen AI consent.
    for (const folderDoc of subfoldersSnap.docs) {
      batch.set(folderDoc.ref, { parentId: null }, { merge: true })
    }
    batch.delete(ref)
    appendAuditEvent(db, batch, uid, {
      action: "folder.delete",
      ...destructiveChange((name) => c.req.header(name), movedFiles),
      category: "files",
      title: `Deleted folder ${folderName}`,
      detail: `${filesSnap.size + subfoldersSnap.size} item(s) moved to Drive root`,
      target: id,
    })
    await batch.commit()
    await checkForMassChange(db, uid, (name) => c.req.header(name))

    return c.json({ ok: true as const }, 200)
  })

  app.openapi(listFilesRoute, async (c) => {
    const uid = c.get("uid")
    const { folderId, trashed } = c.req.valid("query")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "files").get()

    const wantTrashed = trashed === "true"
    const files = snap.docs
      .map((doc) => toFileRecord(doc.id, doc.data()))
      .filter((f) => {
        const isTrashed = f.trashedAt !== null
        if (trashed !== undefined && isTrashed !== wantTrashed) return false
        if (trashed === undefined && isTrashed) return false
        if (folderId !== undefined) {
          if (folderId === "root") return f.folderId === null
          if (f.folderId !== folderId) return false
        }
        return true
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    return c.json({ files }, 200)
  })

  app.openapi(getFileRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "files").doc(id).get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    return c.json(toFileRecord(id, snap.data()!), 200)
  })

  app.openapi(requestUploadUrlRoute, async (c) => {
    const uid = c.get("uid")
    const body = c.req.valid("json")
    const db = getAdminDb()
    await assertFolderExists(
      userCollection(db, uid, "folders"),
      body.folderId
    )

    const userSnap = await db.collection("users").doc(uid).get()
    const bytesUsed =
      typeof userSnap.data()?.bytesUsed === "number"
        ? userSnap.data()!.bytesUsed
        : 0

    if (bytesUsed + body.size > FREE_STORAGE_QUOTA_BYTES) {
      throw new HTTPException(400, {
        message: "Storage quota exceeded (10 GB free plan limit).",
      })
    }

    const now = new Date().toISOString()
    const fileRef = userCollection(db, uid, "files").doc()
    await fileRef.set({
      name: body.name,
      folderId: body.folderId,
      mime: body.mime || "application/octet-stream",
      size: body.size,
      currentVersion: 1,
      scanStatus: "quarantined",
      ...(process.env.SCANNER_EVENTARC_ENABLED === "true" ? { scanPipeline: "eventarc" } : {}),
      exposure: "private",
      findingCount: 0,
      originalBlocked: false,
      hasRedactedCopy: false,
      trashedAt: null,
      purgeAt: null,
      sha256: null,
      createdAt: now,
      updatedAt: now,
    })

    const uploadUrl = await createUploadSignedUrl(
      uid,
      fileRef.id,
      body.mime || "application/octet-stream"
    )

    return c.json(
      {
        fileId: fileRef.id,
        uploadUrl,
        expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      },
      200
    )
  })

  app.openapi(completeUploadRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const fileRef = userCollection(db, uid, "files").doc(id)
    const fileSnap = await fileRef.get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File record not found." })
    }

    const fileData = fileSnap.data()!
    if (process.env.SCANNER_EVENTARC_ENABLED === "true" || fileData.scanPipeline === "eventarc" || fileData.encrypted || fileData.lastScanGeneration) {
      const record = toFileRecord(id, fileData)
      const findings = record.scanStatus === "clean" ? (await db.collection("files").doc(id).collection("findings").get()).docs.map(doc => toFinding(doc.id, doc.data())) : []
      return c.json({ file: record, findings, blockedReason: fileData.lastScanReason ?? null }, 200)
    }
    const filename = String(fileData.name ?? "untitled")
    const mime = String(fileData.mime ?? "application/octet-stream")

    let inspected
    try {
      inspected = await inspectQuarantineObject(uid, id)
    } catch {
      throw new HTTPException(404, {
        message: "Uploaded object not found in quarantine.",
      })
    }

    // Signed URLs don't bind size: enforce declared size and quota here.
    const declaredSize = Number(fileData.size ?? 0)
    const userSnap = await db.collection("users").doc(uid).get()
    const bytesUsed = Number(userSnap.data()?.bytesUsed ?? 0)
    if (
      inspected.size > declaredSize ||
      bytesUsed + inspected.size > FREE_STORAGE_QUOTA_BYTES
    ) {
      await deleteQuarantineObject(uid, id)
      const batch = db.batch()
      batch.delete(fileRef)
      appendAuditEvent(db, batch, uid, {
        action: "file.upload_rejected",
        category: "security",
        title: "Upload rejected",
        detail: "Declared size or storage quota exceeded",
        target: id,
      })
      await batch.commit()
      throw new HTTPException(400, {
        message: "Uploaded size exceeds the declared size or storage quota.",
      })
    }

    const scanResult = scanBuffer(filename, mime, inspected.sample)
    const now = new Date().toISOString()

    if (scanResult.malware) {
      await deleteQuarantineObject(uid, id)
      await fileRef.set(
        {
          scanStatus: "blocked",
          size: inspected.size,
          sha256: inspected.sha256,
          updatedAt: now,
        },
        { merge: true }
      )
      await writeAuditEvent(db, uid, {
        action: "scan.blocked",
        category: "security",
        title: `Blocked ${filename}`,
        detail: scanResult.blockedReason ?? "Malware detected in quarantine.",
        target: id,
      })

      const updatedSnap = await fileRef.get()
      return c.json(
        {
          file: toFileRecord(id, updatedSnap.data()!),
          findings: [],
          blockedReason: scanResult.blockedReason,
        },
        200
      )
    }

    await promoteToClean(uid, id)
    await copyCleanToChunk(uid, id, inspected.sha256)

    const findingsCol = db.collection("files").doc(id).collection("findings")
    const versionsCol = db.collection("files").doc(id).collection("versions")
    const existingFindings = await findingsCol.get()
    const batch = db.batch()
    for (const oldDoc of existingFindings.docs) {
      batch.delete(oldDoc.ref)
    }
    for (const finding of scanResult.findings) {
      batch.set(findingsCol.doc(finding.id), {
        type: finding.type,
        location: finding.location,
        maskedValue: finding.maskedValue,
        detector: finding.detector,
        safe: false,
      })
    }
    batch.set(versionsCol.doc("1"), {
      version: 1,
      chunkHashes: [inspected.sha256],
      size: inspected.size,
      createdAt: now,
      author: uid,
    })
    batch.set(
      fileRef,
      {
        scanStatus: "clean",
        size: inspected.size,
        sha256: inspected.sha256,
        findingCount: scanResult.findings.length,
        updatedAt: now,
      },
      { merge: true }
    )
    await batch.commit()

    await db.runTransaction(async (tx) => {
      await incrementChunkRefInTx(tx, db, uid, inspected.sha256, inspected.size)
      tx.set(
        db.collection("users").doc(uid),
        { bytesUsed: FieldValue.increment(inspected.size) },
        { merge: true }
      )
    })

    await writeAuditEvent(db, uid, {
      action: "file.upload",
      category: "files",
      title: `Uploaded ${filename}`,
      detail:
        scanResult.findings.length > 0
          ? `Clean · ${scanResult.findings.length} sensitive finding(s) masked`
          : "Clean after quarantine scan",
      target: id,
    })

    const updatedSnap = await fileRef.get()
    return c.json(
      {
        file: toFileRecord(id, updatedSnap.data()!),
        findings: scanResult.findings,
        blockedReason: null,
      },
      200
    )
  })

  app.openapi(updateFileRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const body = c.req.valid("json")
    const db = getAdminDb()
    const ref = userCollection(db, uid, "files").doc(id)
    const snap = await ref.get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    if (body.folderId !== undefined) {
      await assertFolderExists(
        userCollection(db, uid, "folders"),
        body.folderId
      )
    }

    const now = new Date().toISOString()
    const updates: Record<string, unknown> = { updatedAt: now }
    if (body.name !== undefined) updates.name = body.name
    if (body.folderId !== undefined) updates.folderId = body.folderId
    if (body.originalBlocked !== undefined) {
      updates.originalBlocked = body.originalBlocked
    }
    if (body.trashed !== undefined) {
      if (body.trashed) {
        updates.trashedAt = now
        updates.purgeAt = new Date(
          Date.now() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000
        ).toISOString()
      } else {
        updates.trashedAt = null
        updates.purgeAt = null
      }
    }

    const action = fileUpdateAction(snap.data()!.folderId ?? null, body)
    await updateUnlessPurging(db, ref, updates)
    const updatedSnap = await ref.get()
    const file = toFileRecord(id, updatedSnap.data()!)

    await writeAuditEvent(db, uid, {
      action,
      ...(action !== "file.update" &&
        destructiveChange((name) => c.req.header(name), 1)),
      category: body.originalBlocked !== undefined ? "security" : "files",
      title:
        action === "file.trash"
          ? `Moved ${file.name} to trash`
          : action === "file.move"
            ? `Moved ${file.name}`
            : `Updated ${file.name}`,
      detail:
        body.originalBlocked !== undefined
          ? file.originalBlocked
            ? "Blocked sharing original"
            : "Allowed sharing original"
          : action === "file.trash"
            ? `${TRASH_RETENTION_DAYS}-day self-destruct timer started`
            : action === "file.move"
              ? "Moved to another folder"
              : "File metadata updated",
      target: id,
    })

    if (action !== "file.update") {
      await checkForMassChange(db, uid, (name) => c.req.header(name))
    }

    return c.json(file, 200)
  })

  app.openapi(restoreFileRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const ref = userCollection(db, uid, "files").doc(id)
    const snap = await ref.get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    await updateUnlessPurging(db, ref, {
      trashedAt: null,
      purgeAt: null,
      updatedAt: new Date().toISOString(),
    })
    const updated = await ref.get()
    const file = toFileRecord(id, updated.data()!)

    await writeAuditEvent(db, uid, {
      action: "file.restore",
      category: "files",
      title: `Restored ${file.name}`,
      detail: "Moved out of Trash",
      target: id,
    })

    return c.json(file, 200)
  })

  app.openapi(deleteFileRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "files").doc(id).get()
    assertInTrash(snap.data())
    const name = String(snap.data()?.name ?? id)
    await permanentlyDeleteFile(uid, id)

    await writeAuditEvent(db, uid, {
      action: "file.delete",
      ...destructiveChange((name) => c.req.header(name), 1),
      category: "files",
      title: `Permanently deleted ${name}`,
      detail: "Removed storage object and metadata",
      target: id,
    })

    await checkForMassChange(db, uid, (name) => c.req.header(name))

    return c.json({ ok: true as const }, 200)
  })

  app.openapi(emptyTrashRoute, async (c) => {
    const uid = c.get("uid")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "files").get()
    const trashedIds = snap.docs
      .filter((doc) => typeof doc.data().trashedAt === "string")
      .map((doc) => doc.id)

    for (const id of trashedIds) {
      await permanentlyDeleteFile(uid, id)
    }

    if (trashedIds.length > 0) {
      await writeAuditEvent(db, uid, {
        action: "trash.empty",
        ...destructiveChange((name) => c.req.header(name), trashedIds.length),
        category: "files",
        title: `Emptied ${trashedIds.length} trashed item(s)`,
        detail: "Permanent deletion completed",
        target: uid,
      })
      await checkForMassChange(db, uid, (name) => c.req.header(name))
    }

    return c.json({ deletedCount: trashedIds.length }, 200)
  })

  app.openapi(requestDownloadUrlRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const { inline } = c.req.valid("query")
    const db = getAdminDb()
    const snap = await userCollection(db, uid, "files").doc(id).get()
    if (!snap.exists || !snap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    const file = toFileRecord(id, snap.data()!)
    if (file.scanStatus !== "clean") {
      throw new HTTPException(403, {
        message: "Only clean files can be downloaded.",
      })
    }

    const isInline = inline === "true"
    await incrementMonthlyDownloadBytes(db, uid, file.size)

    const downloadUrl = await createDownloadSignedUrl(
      getCleanPath(uid, id),
      file.name,
      isInline
    )

    await writeAuditEvent(db, uid, {
      action: isInline ? "file.preview" : "file.download",
      category: "files",
      title: isInline
        ? `Preview requested for ${file.name}`
        : `Download requested for ${file.name}`,
      detail: "Temporary access URL issued",
      target: id,
    })

    await checkCanaryOpen(
      db,
      uid,
      id,
      () =>
        sessionSource(
          db,
          uid,
          (name) => c.req.header(name),
          isInline ? "preview" : "download"
        )
    )

    return c.json(
      {
        fileId: id,
        name: file.name,
        mime: file.mime,
        downloadUrl,
        expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      },
      200
    )
  })

  app.openapi(getFindingsRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const fileSnap = await userCollection(db, uid, "files").doc(id).get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    const findingsSnap = await db
      .collection("files")
      .doc(id)
      .collection("findings")
      .get()
    return c.json(
      {
        file: toFileRecord(id, fileSnap.data()!),
        findings: findingsSnap.docs.map((doc) => toFinding(doc.id, doc.data())),
      },
      200
    )
  })

  app.openapi(updateFindingRoute, async (c) => {
    const uid = c.get("uid")
    const { id, findingId } = c.req.valid("param")
    const { safe } = c.req.valid("json")
    const db = getAdminDb()

    const fileRef = userCollection(db, uid, "files").doc(id)
    const fileSnap = await fileRef.get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }

    const findingRef = db
      .collection("files")
      .doc(id)
      .collection("findings")
      .doc(findingId)
    await db.runTransaction(async (tx) => {
      const [currentFile, findingSnap, allFindings] = await Promise.all([
        tx.get(fileRef),
        tx.get(findingRef),
        tx.get(findingRef.parent),
      ])
      if (!currentFile.exists || !findingSnap.exists || !findingSnap.data()) {
        throw new HTTPException(404, { message: "File or finding not found." })
      }
      if (findingSnap.data()!.safe === safe) return
      const activeCount = allFindings.docs.filter((d) =>
        d.id === findingId ? !safe : !d.data().safe
      ).length
      tx.update(findingRef, { safe })
      tx.update(fileRef, {
        findingCount: activeCount,
        updatedAt: new Date().toISOString(),
      })
      appendAuditEvent(db, tx, uid, {
        action: "finding.update",
        category: "security",
        title: safe
          ? "Marked sensitive finding as safe"
          : "Reopened sensitive finding",
        detail: `Finding ID: ${findingId}`,
        target: id,
      })
    })

    const updated = await findingRef.get()
    return c.json(toFinding(findingId, updated.data()!), 200)
  })

  app.openapi(rescanFileRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const fileRef = userCollection(db, uid, "files").doc(id)
    const fileSnap = await fileRef.get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }

    const file = toFileRecord(id, fileSnap.data()!)
    if (file.scanStatus !== "clean") {
      return c.json({ file, findings: [] }, 200)
    }

    const { sample } = await readCleanSample(uid, id)
    const outcome = scanBuffer(file.name, file.mime, sample)
    const findingsCol = db.collection("files").doc(id).collection("findings")
    const oldDocs = await findingsCol.get()
    const batch = db.batch()
    for (const d of oldDocs.docs) batch.delete(d.ref)
    for (const fnd of outcome.findings) {
      batch.set(findingsCol.doc(fnd.id), {
        type: fnd.type,
        location: fnd.location,
        maskedValue: fnd.maskedValue,
        detector: fnd.detector,
        safe: false,
      })
    }
    const now = new Date().toISOString()
    batch.set(
      fileRef,
      { findingCount: outcome.findings.length, updatedAt: now },
      { merge: true }
    )
    await batch.commit()

    await writeAuditEvent(db, uid, {
      action: "scan.rescan",
      category: "security",
      title: `Rescanned ${file.name}`,
      detail: `${outcome.findings.length} finding(s) detected`,
      target: id,
    })

    const updatedSnap = await fileRef.get()
    return c.json(
      {
        file: toFileRecord(id, updatedSnap.data()!),
        findings: outcome.findings,
      },
      200
    )
  })

  app.openapi(createRedactedCopyRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const fileRef = userCollection(db, uid, "files").doc(id)
    const fileSnap = await fileRef.get()
    if (!fileSnap.exists || !fileSnap.data()) {
      throw new HTTPException(404, { message: "File not found." })
    }
    const file = toFileRecord(id, fileSnap.data()!)
    if (file.scanStatus !== "clean") {
      throw new HTTPException(400, {
        message: "Cannot create a redacted copy for an unclean file.",
      })
    }

    const { sample, contentType } = await readCleanSample(uid, id)
    if (isTextInspectable(file.name, file.mime)) {
      const { redactedText, maskedCount } = maskAndRedactText(
        sample.toString("utf8")
      )
      await writeRedactedToClean(uid, id, redactedText, contentType)
      await fileRef.set(
        { hasRedactedCopy: true, updatedAt: new Date().toISOString() },
        { merge: true }
      )
      await writeAuditEvent(db, uid, {
        action: "file.redact",
        category: "sharing",
        title: `Created redacted copy for ${file.name}`,
        detail: `${maskedCount} sensitive value(s) permanently masked`,
        target: id,
      })
    } else {
      await writeRedactedToClean(uid, id, sample, contentType)
      await fileRef.set(
        { hasRedactedCopy: true, updatedAt: new Date().toISOString() },
        { merge: true }
      )
      await writeAuditEvent(db, uid, {
        action: "file.redact",
        category: "sharing",
        title: `Prepared redacted share copy for ${file.name}`,
        detail: "Clean snapshot staged for sharing",
        target: id,
      })
    }

    const updatedSnap = await fileRef.get()
    return c.json(toFileRecord(id, updatedSnap.data()!), 200)
  })

  app.openapi(previewFileTextRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()

    const snap = await userCollection(db, uid, "files").doc(id).get()
    if (!snap.exists) {
      throw new HTTPException(404, { message: "File not found." })
    }
    const file = toFileRecord(id, snap.data()!)
    if (file.scanStatus !== "clean") {
      throw new HTTPException(403, {
        message: "Preview is only available for clean files.",
      })
    }

    const { sample } = await readCleanSample(uid, id, 512 * 1024)
    const extracted = extractAiText(file.name, file.mime, sample)
    const maxChars = 60_000
    const truncated = extracted.length > maxChars || file.size > 512 * 1024

    await checkCanaryOpen(db, uid, id, () =>
      sessionSource(db, uid, (name) => c.req.header(name), "preview")
    )

    return c.json(
      {
        fileId: id,
        text: extracted.slice(0, maxChars),
        truncated,
      },
      200
    )
  })
}
