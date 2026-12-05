import { createHash } from "node:crypto"
import { Storage } from "@google-cloud/storage"
import { GoogleAuth, Impersonated } from "google-auth-library"
import { SIGNED_URL_TTL_SECONDS } from "@workspace/schema"
import { getEnv } from "./env.js"

let cachedStoragePromise: Promise<Storage> | null = null

async function createStorageClient(): Promise<Storage> {
  const env = getEnv()
  const auth = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  })
  const sourceClient = await auth.getClient()
  const credentials = await auth.getCredentials().catch(() => null)
  const hasSigningEmail = Boolean(credentials?.client_email)

  if (!hasSigningEmail && env.GCS_SIGNER_EMAIL) {
    const impersonatedClient = new Impersonated({
      sourceClient,
      targetPrincipal: env.GCS_SIGNER_EMAIL,
      lifetime: 300,
      delegates: [],
      targetScopes: ["https://www.googleapis.com/auth/devstorage.read_write"],
    })
    return new Storage({
      projectId: env.GCP_PROJECT_ID,
      authClient: impersonatedClient,
    })
  }

  return new Storage({ projectId: env.GCP_PROJECT_ID })
}

export async function getStorage(): Promise<Storage> {
  if (!cachedStoragePromise) {
    cachedStoragePromise = createStorageClient().catch((err) => {
      cachedStoragePromise = null
      throw err
    })
  }
  return cachedStoragePromise
}

export function getQuarantinePath(uid: string, fileId: string): string {
  return `users/${uid}/quarantine/${fileId}`
}

export function getVersionQuarantinePath(uid: string, fileId: string): string {
  return `users/${uid}/quarantine/${fileId}-next`
}

export function getCleanPath(uid: string, fileId: string): string {
  return `users/${uid}/files/${fileId}`
}

export function getRedactedPath(uid: string, fileId: string): string {
  return `users/${uid}/redacted/${fileId}`
}

/** Everything under here is a PDF preview of one file, one per version. */
export function getPreviewPrefix(uid: string, fileId: string): string {
  return `users/${uid}/previews/${fileId}/`
}

export function getPreviewPath(
  uid: string,
  fileId: string,
  version: number
): string {
  return `${getPreviewPrefix(uid, fileId)}${version}.pdf`
}

export function getChunkPath(uid: string, hash: string): string {
  return `users/${uid}/chunks/${hash}`
}

export async function createUploadSignedUrlAtPath(
  objectPath: string,
  contentType: string
): Promise<string> {
  const env = getEnv()
  const storage = await getStorage()
  const [url] = await storage
    .bucket(env.GCS_QUARANTINE_BUCKET)
    .file(objectPath)
    .getSignedUrl({
      version: "v4",
      action: "write",
      expires: Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
      contentType: contentType || "application/octet-stream",
    })
  return url
}

export function createUploadSignedUrl(
  uid: string,
  fileId: string,
  contentType: string
): Promise<string> {
  return createUploadSignedUrlAtPath(getQuarantinePath(uid, fileId), contentType)
}

export async function createDownloadSignedUrl(
  objectPath: string,
  filename: string,
  inline = false
): Promise<string> {
  const env = getEnv()
  const storage = await getStorage()
  const safeName = filename.replace(/["\r\n]/g, "_")
  const disposition = inline
    ? `inline; filename="${safeName}"`
    : `attachment; filename="${safeName}"`
  const [url] = await storage
    .bucket(env.GCS_CLEAN_BUCKET)
    .file(objectPath)
    .getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
      responseDisposition: disposition,
    })
  return url
}

export async function inspectQuarantineObjectAtPath(
  objectPath: string,
  maxBytes = 2 * 1024 * 1024
): Promise<{ size: number; sample: Buffer; sha256: string; contentType: string }> {
  const env = getEnv()
  const storage = await getStorage()
  const file = storage.bucket(env.GCS_QUARANTINE_BUCKET).file(objectPath)
  const [metadata] = await file.getMetadata()
  const totalSize = Number(metadata.size ?? 0)
  const contentType =
    typeof metadata.contentType === "string"
      ? metadata.contentType
      : "application/octet-stream"

  const readEnd = Math.max(0, Math.min(totalSize, maxBytes) - 1)
  const [sample] =
    totalSize > 0
      ? await file.download({ start: 0, end: readEnd })
      : [Buffer.alloc(0)]

  const sha256 = createHash("sha256").update(sample).digest("hex")
  return { size: totalSize, sample, sha256, contentType }
}

export function inspectQuarantineObject(
  uid: string,
  fileId: string,
  maxBytes = 2 * 1024 * 1024
): Promise<{ size: number; sample: Buffer; sha256: string; contentType: string }> {
  return inspectQuarantineObjectAtPath(getQuarantinePath(uid, fileId), maxBytes)
}

export async function promoteObjectToClean(
  quarantinePath: string,
  uid: string,
  fileId: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  const src = storage.bucket(env.GCS_QUARANTINE_BUCKET).file(quarantinePath)
  const dst = storage.bucket(env.GCS_CLEAN_BUCKET).file(getCleanPath(uid, fileId))

  await src.copy(dst)
  await src.delete({ ignoreNotFound: true })
}

export function promoteToClean(uid: string, fileId: string): Promise<void> {
  return promoteObjectToClean(getQuarantinePath(uid, fileId), uid, fileId)
}

export async function deleteQuarantineObjectAtPath(
  objectPath: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  await storage
    .bucket(env.GCS_QUARANTINE_BUCKET)
    .file(objectPath)
    .delete({ ignoreNotFound: true })
}

export function deleteQuarantineObject(
  uid: string,
  fileId: string
): Promise<void> {
  return deleteQuarantineObjectAtPath(getQuarantinePath(uid, fileId))
}

export async function copyCleanToChunk(
  uid: string,
  fileId: string,
  hash: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  const bucket = storage.bucket(env.GCS_CLEAN_BUCKET)
  const chunkFile = bucket.file(getChunkPath(uid, hash))
  const [exists] = await chunkFile.exists()
  if (exists) return
  await bucket.file(getCleanPath(uid, fileId)).copy(chunkFile)
}

export async function copyChunkToClean(
  uid: string,
  hash: string,
  fileId: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  const bucket = storage.bucket(env.GCS_CLEAN_BUCKET)
  await bucket.file(getChunkPath(uid, hash)).copy(bucket.file(getCleanPath(uid, fileId)))
}

export async function deleteChunkObject(
  uid: string,
  hash: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  await storage
    .bucket(env.GCS_CLEAN_BUCKET)
    .file(getChunkPath(uid, hash))
    .delete({ ignoreNotFound: true })
}

export async function readCleanSample(
  uid: string,
  fileId: string,
  maxBytes = 512 * 1024
): Promise<{ sample: Buffer; contentType: string }> {
  const env = getEnv()
  const storage = await getStorage()
  const file = storage
    .bucket(env.GCS_CLEAN_BUCKET)
    .file(getCleanPath(uid, fileId))
  const [metadata] = await file.getMetadata()
  const totalSize = Number(metadata.size ?? 0)
  const contentType =
    typeof metadata.contentType === "string"
      ? metadata.contentType
      : "application/octet-stream"
  const readEnd = Math.max(0, Math.min(totalSize, maxBytes) - 1)
  const [sample] =
    totalSize > 0
      ? await file.download({ start: 0, end: readEnd })
      : [Buffer.alloc(0)]
  return { sample, contentType }
}

/** For files the API writes itself, which never pass through quarantine. */
export async function writeFileToClean(
  uid: string,
  fileId: string,
  content: Buffer,
  contentType: string
): Promise<void> {
  const storage = await getStorage()
  await storage
    .bucket(getEnv().GCS_CLEAN_BUCKET)
    .file(getCleanPath(uid, fileId))
    .save(content, { contentType, resumable: false })
}

export async function writeRedactedToClean(
  uid: string,
  fileId: string,
  content: Buffer | string,
  contentType: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  const dst = storage
    .bucket(env.GCS_CLEAN_BUCKET)
    .file(getRedactedPath(uid, fileId))
  await dst.save(content, {
    contentType: contentType || "text/plain; charset=utf-8",
    resumable: false,
  })
}

export async function readCleanFile(
  uid: string,
  fileId: string
): Promise<Buffer> {
  const storage = await getStorage()
  const [content] = await storage
    .bucket(getEnv().GCS_CLEAN_BUCKET)
    .file(getCleanPath(uid, fileId))
    .download()
  return content
}

export async function previewExists(path: string): Promise<boolean> {
  const storage = await getStorage()
  const [exists] = await storage
    .bucket(getEnv().GCS_CLEAN_BUCKET)
    .file(path)
    .exists()
  return exists
}

export async function writePreview(path: string, pdf: Buffer): Promise<void> {
  const storage = await getStorage()
  await storage
    .bucket(getEnv().GCS_CLEAN_BUCKET)
    .file(path)
    .save(pdf, { contentType: "application/pdf", resumable: false })
}

export async function deletePreviews(
  uid: string,
  fileId: string
): Promise<void> {
  const storage = await getStorage()
  await storage
    .bucket(getEnv().GCS_CLEAN_BUCKET)
    .deleteFiles({ prefix: getPreviewPrefix(uid, fileId) })
}

export async function deleteFileObjects(
  uid: string,
  fileId: string
): Promise<void> {
  const env = getEnv()
  const storage = await getStorage()
  await Promise.all([
    deletePreviews(uid, fileId),
    storage
      .bucket(env.GCS_QUARANTINE_BUCKET)
      .file(getQuarantinePath(uid, fileId))
      .delete({ ignoreNotFound: true }),
    storage
      .bucket(env.GCS_QUARANTINE_BUCKET)
      .file(getVersionQuarantinePath(uid, fileId))
      .delete({ ignoreNotFound: true }),
    storage
      .bucket(env.GCS_CLEAN_BUCKET)
      .file(getCleanPath(uid, fileId))
      .delete({ ignoreNotFound: true }),
    storage
      .bucket(env.GCS_CLEAN_BUCKET)
      .file(getRedactedPath(uid, fileId))
      .delete({ ignoreNotFound: true }),
  ])
}
