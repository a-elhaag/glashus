import { createRoute, z } from "@hono/zod-openapi"
import { HTTPException } from "hono/http-exception"
import {
  ErrorResponseSchema,
  PREVIEW_MAX_SOURCE_BYTES,
  PreviewPdfResponseSchema,
  SIGNED_URL_TTL_SECONDS,
  type FileRecord,
} from "@workspace/schema"
import { writeAuditEvent } from "../core/audit.js"
import { requireAuth, userCollection } from "../core/auth.js"
import { checkCanaryOpen } from "../core/canary.js"
import { sessionSource } from "../core/canary-source.js"
import { getAdminDb } from "../core/firebase.js"
import { convertWithService, inVault, previewType } from "../core/preview.js"
import { toFileRecord, toFolder } from "../core/serializers.js"
import {
  createDownloadSignedUrl,
  deletePreviews,
  getPreviewPath,
  previewExists,
  readCleanFile,
  writePreview,
} from "../core/storage.js"
import type { ApiApp } from "./me.js"

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorResponseSchema } },
})

const fileParams = z.object({
  id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .openapi({ param: { name: "id", in: "path" } }),
})

const previewPdfRoute = createRoute({
  method: "post",
  path: "/v1/files/{id}/preview-pdf",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { params: fileParams },
  responses: {
    200: {
      description: "Short-lived URL of the PDF made from an Office file",
      content: { "application/json": { schema: PreviewPdfResponseSchema } },
    },
    401: errorResponse("Unauthorized"),
    403: errorResponse("File is not clean, is in Trash or is in a Vault"),
    404: errorResponse("File not found"),
    409: errorResponse("File changed while it was being converted"),
    413: errorResponse("File is too large to preview"),
    415: errorResponse("File cannot be converted"),
    503: errorResponse("The preview service is not available"),
  },
})

function assertPreviewable(file: FileRecord): void {
  if (file.scanStatus !== "clean" || file.trashedAt !== null) {
    throw new HTTPException(403, {
      message: "Preview is only available for clean files outside Trash.",
    })
  }
}

export function registerPreviewRoutes(app: ApiApp): void {
  app.openapi(previewPdfRoute, async (c) => {
    const uid = c.get("uid")
    const { id } = c.req.valid("param")
    const db = getAdminDb()
    const ref = userCollection(db, uid, "files").doc(id)
    const read = async () => {
      const data = (await ref.get()).data()
      return data ? toFileRecord(id, data) : null
    }

    const file = await read()
    if (!file) throw new HTTPException(404, { message: "File not found." })
    assertPreviewable(file)
    const folders = await userCollection(db, uid, "folders").get()
    if (
      inVault(
        file.folderId,
        folders.docs.map((d) => toFolder(d.id, d.data()))
      )
    ) {
      throw new HTTPException(403, { message: "Vault files have no preview." })
    }
    const type = previewType(file.name)
    if (!type) {
      throw new HTTPException(415, { message: "This file cannot be previewed." })
    }
    if (file.size > PREVIEW_MAX_SOURCE_BYTES) {
      throw new HTTPException(413, { message: "File is too large to preview." })
    }

    const version = file.currentVersion
    const path = getPreviewPath(uid, id, version)
    if (!(await previewExists(path))) {
      const pdf = await convertWithService(await readCleanFile(uid, id), type)
      // A new version may have replaced the content while it was being read.
      if ((await read())?.currentVersion !== version) {
        throw new HTTPException(409, {
          message: "The file changed. Open the preview again.",
        })
      }
      await writePreview(path, pdf)
      // Deleted meanwhile: do not leave a copy behind.
      if (!(await read())) {
        await deletePreviews(uid, id)
        throw new HTTPException(404, { message: "File not found." })
      }
    }

    const previewUrl = await createDownloadSignedUrl(
      path,
      `${file.name}.pdf`,
      true
    )
    await writeAuditEvent(db, uid, {
      action: "file.preview",
      category: "files",
      title: `Preview requested for ${file.name}`,
      detail: "Temporary PDF preview URL issued",
      target: id,
    })
    await checkCanaryOpen(db, uid, id, () =>
      sessionSource(db, uid, (name) => c.req.header(name), "preview")
    )

    return c.json(
      {
        fileId: id,
        version,
        previewUrl,
        expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      },
      200
    )
  })
}
