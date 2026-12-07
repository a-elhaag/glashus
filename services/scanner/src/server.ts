// HTTP CloudEvent / Eventarc server for scanning new quarantine objects.
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdtemp, rm, stat } from "node:fs/promises"
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
} from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { FieldValue, Firestore } from "@google-cloud/firestore"
import { Storage } from "@google-cloud/storage"

import { scanFile } from "./clamd.js"
import { scanText } from "./findings.js"
import { firestoreStore } from "./firestore-store.js"
import { runScan, type ScanServices } from "./scan.js"

const MAX_EVENT_BODY_BYTES = 1024 * 1024
const FINALIZED_EVENT_TYPES = new Set([
  "google.cloud.storage.object.v1.finalized",
  "OBJECT_FINALIZE",
])

export interface StorageEvent {
  bucket: string
  name: string
}

export type ParseEventResult =
  | { kind: "event"; event: StorageEvent }
  | { kind: "ignore"; reason: string }
  | { kind: "invalid"; reason: string }

export interface QuarantineTarget {
  uid: string
  fileId: string
  isVersionUpload: boolean
}

export interface FileMeta {
  name: string
  currentVersion: number
}

export interface QuarantineStorage {
  downloadToFile(
    bucket: string,
    objectName: string,
    destinationPath: string
  ): Promise<"ok" | "not_found">
  deleteObject(bucket: string, objectName: string): Promise<void>
  promoteToClean(
    sourceBucket: string,
    sourceObject: string,
    cleanBucket: string,
    uid: string,
    fileId: string,
    sha256: string
  ): Promise<void>
}

export interface FileStatusStore {
  getFile(uid: string, fileId: string): Promise<FileMeta | null>
  markBlocked(input: {
    uid: string
    fileId: string
    isVersionUpload: boolean
    size: number
    sha256: string
    signature?: string
    fileName: string
    now: string
  }): Promise<void>
  markClean(input: {
    uid: string
    fileId: string
    isVersionUpload: boolean
    version: number
    size: number
    sha256: string
    findingCount?: number
    fileName: string
    now: string
  }): Promise<void>
}

export interface ScannerServerDeps {
  quarantineBucket?: string
  cleanBucket?: string
  storage: QuarantineStorage
  fileStore: FileStatusStore
  scanServices: ScanServices
  now?: () => string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function headerValue(
  headers: IncomingHttpHeaders,
  name: string
): string | undefined {
  const value = headers[name.toLowerCase()]
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value[0]
  return undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function isNotFoundError(error: unknown): boolean {
  if (!isRecord(error)) return false
  return error.code === 404 || error.code === "ENOENT"
}

export function parseQuarantinePath(
  objectName: string
): QuarantineTarget | null {
  const match = /^users\/([^/]+)\/quarantine\/([^/]+)$/.exec(objectName)
  if (!match) return null
  const [, uid, rawId] = match
  if (
    !uid ||
    !rawId ||
    uid === "." ||
    uid === ".." ||
    rawId === "." ||
    rawId === ".."
  ) {
    return null
  }
  const isVersionUpload = rawId.endsWith("-next") && rawId.length > 5
  const fileId = isVersionUpload ? rawId.slice(0, -5) : rawId
  return { uid, fileId, isVersionUpload }
}

export function parseStorageEvent(
  headers: IncomingHttpHeaders,
  rawBody: Buffer
): ParseEventResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody.toString("utf8"))
  } catch {
    return { kind: "invalid", reason: "Invalid JSON payload." }
  }
  if (!isRecord(parsed)) {
    return { kind: "invalid", reason: "Payload must be a JSON object." }
  }

  let eventType = headerValue(headers, "ce-type")
  let payload: Record<string, unknown> = parsed

  // Pub/Sub push wrapper: { message: { data: base64, attributes?: { ... } } }
  if (isRecord(parsed.message)) {
    const encoded = nonEmptyString(parsed.message.data)
    if (!encoded) {
      return { kind: "invalid", reason: "Missing Pub/Sub message.data." }
    }
    const attrs = isRecord(parsed.message.attributes)
      ? parsed.message.attributes
      : undefined
    eventType =
      nonEmptyString(attrs?.["ce-type"]) ??
      nonEmptyString(attrs?.eventType) ??
      eventType

    let decoded: unknown
    try {
      decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))
    } catch {
      return { kind: "invalid", reason: "Invalid Pub/Sub message.data JSON." }
    }
    if (!isRecord(decoded)) {
      return {
        kind: "invalid",
        reason: "Decoded Pub/Sub message must be a JSON object.",
      }
    }
    payload = decoded
  }

  // Structured CloudEvent: { specversion, type, data: { bucket, name, ... } }
  if (isRecord(payload.data) && nonEmptyString(payload.type)) {
    eventType = nonEmptyString(payload.type) ?? eventType
    payload = payload.data
  }

  if (eventType && !FINALIZED_EVENT_TYPES.has(eventType)) {
    return { kind: "ignore", reason: `Ignoring event type ${eventType}.` }
  }

  const bucket = nonEmptyString(payload.bucket)
  const name = nonEmptyString(payload.name)
  if (!bucket || !name) {
    return { kind: "invalid", reason: "Missing storage bucket or object name." }
  }

  return { kind: "event", event: { bucket, name } }
}

async function readBody(
  request: IncomingMessage,
  limit: number
): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buf = chunk as Buffer
    size += buf.length
    if (size <= limit) chunks.push(buf)
  }
  return size > limit ? null : Buffer.concat(chunks)
}

async function fileDigest(path: string): Promise<{ size: number; sha256: string }> {
  const { size } = await stat(path)
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer)
  }
  return { size, sha256: hash.digest("hex") }
}

export function gcsQuarantineStorage(
  storage: Storage = new Storage()
): QuarantineStorage {
  return {
    async downloadToFile(bucket, objectName, destinationPath) {
      try {
        await storage
          .bucket(bucket)
          .file(objectName)
          .download({ destination: destinationPath })
        return "ok"
      } catch (error) {
        if (isNotFoundError(error)) return "not_found"
        throw error
      }
    },

    async deleteObject(bucket, objectName) {
      await storage
        .bucket(bucket)
        .file(objectName)
        .delete({ ignoreNotFound: true })
    },

    async promoteToClean(
      sourceBucket,
      sourceObject,
      cleanBucket,
      uid,
      fileId,
      sha256
    ) {
      const src = storage.bucket(sourceBucket).file(sourceObject)
      const clean = storage.bucket(cleanBucket)
      const cleanFile = clean.file(`users/${uid}/files/${fileId}`)
      await src.copy(cleanFile)

      const chunkFile = clean.file(`users/${uid}/chunks/${sha256}`)
      const [chunkExists] = await chunkFile.exists()
      if (!chunkExists) {
        await cleanFile.copy(chunkFile)
      }
      await src.delete({ ignoreNotFound: true })
    },
  }
}

export function firestoreFileStatusStore(
  db: Firestore = new Firestore()
): FileStatusStore {
  return {
    async getFile(uid, fileId) {
      const snap = await db.doc(`users/${uid}/files/${fileId}`).get()
      if (!snap.exists) return null
      const data = snap.data() ?? {}
      return {
        name: typeof data.name === "string" ? data.name : fileId,
        currentVersion:
          typeof data.currentVersion === "number" ? data.currentVersion : 1,
      }
    },

    async markBlocked({
      uid,
      fileId,
      isVersionUpload,
      size,
      sha256,
      signature,
      fileName,
      now,
    }) {
      const fileRef = db.doc(`users/${uid}/files/${fileId}`)
      const auditRef = db.collection("audit").doc(uid).collection("events").doc()
      const batch = db.batch()

      if (isVersionUpload) {
        batch.update(fileRef, {
          pendingVersionUpload: FieldValue.delete(),
          updatedAt: now,
        })
      } else {
        batch.update(fileRef, {
          scanStatus: "blocked",
          size,
          sha256,
          updatedAt: now,
        })
      }

      batch.create(auditRef, {
        id: auditRef.id,
        action: "scan.blocked",
        category: "security",
        title: isVersionUpload
          ? `Blocked version upload for ${fileName}`
          : `Blocked ${fileName}`,
        detail: signature
          ? `Malware detected in quarantine (${signature}).`
          : "Malware detected in quarantine.",
        target: fileId,
        actor: uid,
        device: null,
        ip: null,
        time: now,
      })

      await batch.commit()
    },

    async markClean({
      uid,
      fileId,
      isVersionUpload,
      version,
      size,
      sha256,
      findingCount,
      fileName,
      now,
    }) {
      const fileRef = db.doc(`users/${uid}/files/${fileId}`)
      const versionRef = db.doc(`files/${fileId}/versions/${version}`)
      const chunkRef = db.doc(`users/${uid}/chunks/${sha256}`)
      const userRef = db.doc(`users/${uid}`)
      const auditRef = db.collection("audit").doc(uid).collection("events").doc()

      await db.runTransaction(async (tx) => {
        const chunkSnap = await tx.get(chunkRef)
        const currentCount =
          chunkSnap.exists && typeof chunkSnap.data()?.refCount === "number"
            ? (chunkSnap.data()!.refCount as number)
            : 0

        tx.set(versionRef, {
          version,
          chunkHashes: [sha256],
          size,
          createdAt: now,
          author: uid,
        })

        if (isVersionUpload) {
          tx.update(fileRef, {
            currentVersion: version,
            scanStatus: "clean",
            size,
            sha256,
            pendingVersionUpload: FieldValue.delete(),
            updatedAt: now,
          })
        } else {
          tx.update(fileRef, {
            scanStatus: "clean",
            size,
            sha256,
            updatedAt: now,
          })
        }

        tx.set(chunkRef, {
          hash: sha256,
          refCount: currentCount + 1,
          packId: null,
          offset: 0,
          length: Math.max(1, size),
        })

        tx.set(
          userRef,
          { bytesUsed: FieldValue.increment(size) },
          { merge: true }
        )

        tx.create(auditRef, {
          id: auditRef.id,
          action: isVersionUpload ? "file.version" : "file.upload",
          category: "files",
          title: isVersionUpload
            ? `Uploaded new version of ${fileName}`
            : `Uploaded ${fileName}`,
          detail:
            findingCount && findingCount > 0
              ? `Clean · ${findingCount} sensitive finding(s) masked`
              : "Clean after quarantine scan",
          target: fileId,
          actor: uid,
          device: null,
          ip: null,
          time: now,
        })
      })
    },
  }
}

export function createDefaultDeps(): ScannerServerDeps {
  const projectId = process.env.GCP_PROJECT_ID
  const db = new Firestore(projectId ? { projectId } : undefined)
  const storage = new Storage(projectId ? { projectId } : undefined)

  return {
    quarantineBucket: process.env.GCS_QUARANTINE_BUCKET,
    cleanBucket: process.env.GCS_CLEAN_BUCKET,
    storage: gcsQuarantineStorage(storage),
    fileStore: firestoreFileStatusStore(db),
    scanServices: {
      scanFile,
      scanText: (text) => {
        if (!projectId) {
          throw new Error("GCP_PROJECT_ID is required for sensitive data scan")
        }
        return scanText(text, projectId)
      },
      store: () => firestoreStore(db),
    },
  }
}

export function createScannerServer(deps: ScannerServerDeps): Server {
  const now = deps.now ?? (() => new Date().toISOString())

  return createServer(async (request, response) => {
    const send = (status: number, body: Record<string, unknown>) => {
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify(body))
    }

    try {
      const url = new URL(request.url ?? "/", "http://scanner")
      if (request.method === "GET" && url.pathname === "/health") {
        return send(200, { status: "ok" })
      }
      if (request.method !== "POST" || url.pathname !== "/") {
        return send(404, { message: "Not found." })
      }

      const rawBody = await readBody(request, MAX_EVENT_BODY_BYTES)
      if (!rawBody) {
        return send(413, { message: "Event payload too large." })
      }

      const parsed = parseStorageEvent(request.headers, rawBody)
      if (parsed.kind === "invalid") {
        return send(400, { message: parsed.reason })
      }
      if (parsed.kind === "ignore") {
        return send(200, { status: "ignored", reason: parsed.reason })
      }

      const { bucket, name } = parsed.event
      if (deps.quarantineBucket && bucket !== deps.quarantineBucket) {
        return send(200, { status: "ignored", reason: "Unexpected bucket." })
      }

      const target = parseQuarantinePath(name)
      if (!target) {
        return send(200, {
          status: "ignored",
          reason: "Not a quarantine object.",
        })
      }

      const { uid, fileId, isVersionUpload } = target
      const fileMeta = await deps.fileStore.getFile(uid, fileId)
      if (!fileMeta) {
        return send(200, {
          status: "ignored",
          reason: "File record not found.",
        })
      }

      const workDir = await mkdtemp(join(tmpdir(), "scanner-event-"))
      let reply: { status: number; body: Record<string, unknown> }
      try {
        const localPath = join(workDir, "payload")
        const downloadResult = await deps.storage.downloadToFile(
          bucket,
          name,
          localPath
        )
        if (downloadResult === "not_found") {
          reply = {
            status: 200,
            body: {
              status: "ignored",
              reason: "Quarantine object already removed.",
            },
          }
        } else {
          const { size, sha256 } = await fileDigest(localPath)
          const report = await runScan(
            localPath,
            { uid, fileId },
            deps.scanServices
          )

          if (report.exitCode === 2) {
            console.error(`Scan failed for ${name}: ${report.message}`)
            reply = {
              status: 500,
              body: { status: "error", message: report.message },
            }
          } else {
            const timestamp = now()
            if (report.exitCode === 1) {
              await deps.storage.deleteObject(bucket, name)
              await deps.fileStore.markBlocked({
                uid,
                fileId,
                isVersionUpload,
                size,
                sha256,
                signature: report.signature,
                fileName: fileMeta.name,
                now: timestamp,
              })
              reply = {
                status: 200,
                body: {
                  status: "blocked",
                  uid,
                  fileId,
                  signature: report.signature ?? null,
                },
              }
            } else {
              if (!deps.cleanBucket) {
                throw new Error(
                  "GCS_CLEAN_BUCKET is required to promote clean files"
                )
              }

              const version = isVersionUpload ? fileMeta.currentVersion + 1 : 1
              await deps.storage.promoteToClean(
                bucket,
                name,
                deps.cleanBucket,
                uid,
                fileId,
                sha256
              )
              await deps.fileStore.markClean({
                uid,
                fileId,
                isVersionUpload,
                version,
                size,
                sha256,
                findingCount: report.findingCount,
                fileName: fileMeta.name,
                now: timestamp,
              })

              reply = {
                status: 200,
                body: {
                  status: "clean",
                  uid,
                  fileId,
                  version,
                  sha256,
                  size,
                },
              }
            }
          }
        }
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
      return send(reply.status, reply.body)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error("Scanner server error:", message)
      if (response.headersSent) return response.destroy()
      return send(500, { status: "error", message })
    }
  })
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const port = Number(process.env.PORT ?? 8080)
  createScannerServer(createDefaultDeps()).listen(port, () => {
    console.log(`Scanner service listening on ${port}`)
  })
}
