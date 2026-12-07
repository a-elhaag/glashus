import { createReadStream } from "node:fs"
import { createHash } from "node:crypto"
import { Firestore, FieldValue } from "@google-cloud/firestore"
import { Storage } from "@google-cloud/storage"
import { createGoogleKmsClient, generateDataKey, wrapDataKey, unwrapDataKey, encryptBytes, decryptBytes, sha256Hex } from "@workspace/crypto"
import { cloudQuarantineServices, inspectQuarantineEvent, type QuarantineEvent } from "./quarantine-event.js"

const LIMIT = 10 * 1024 ** 3
const CHUNK_BYTES = 4 * 1024 ** 2

/** Process a finalized object with a generation-specific manifest. The existing
 * chunk-reference cleanup jobs can use these opaque chunk IDs unchanged. */
export async function processEncryptedUpload(event: QuarantineEvent, config: { projectId: string; cleanBucket: string; keyName: string }) {
  const db = new Firestore({ projectId: config.projectId })
  const storage = new Storage({ projectId: config.projectId })
  const user = db.doc(`users/${event.uid}`)
  const file = user.collection("files").doc(event.fileId)
  const versions = db.collection("files").doc(event.fileId).collection("versions")
  const findings = db.collection("files").doc(event.fileId).collection("findings")
  const object = storage.bucket(event.bucket).file(event.name, { generation: Number(event.generation) })
  if (!Number.isSafeInteger(Number(event.generation))) throw new Error("Invalid storage generation")
  const initial = (await file.get()).data()
  const removeObject = () => object.delete({ ignoreNotFound: true, ifGenerationMatch: Number(event.generation) })
  if (!initial || initial.lastScanGeneration === event.generation || initial.trashedAt || (!event.versionUpload && initial.scanStatus !== "quarantined")) {
    await removeObject()
    return
  }
  if (!event.versionUpload && initial.scanPipeline !== "eventarc") return
  const pending = event.versionUpload ? initial.pendingVersionUpload : initial
  if (!pending || typeof pending.size !== "number" || (event.versionUpload && initial.scanStatus !== "clean")) {
    await removeObject()
    return
  }
  if (event.versionUpload && (!event.uploadId || pending.uploadId !== event.uploadId)) {
    await removeObject()
    return
  }
  const currentRequest = pending.requestedAt ?? initial.createdAt
  // An event for an older version request must not complete a newer request.
  const [meta] = await object.getMetadata()
  if (!meta.timeCreated || Date.parse(meta.timeCreated) < Date.parse(String(currentRequest))) {
    await removeObject()
    return
  }
  await inspectQuarantineEvent(event, pending.size, cloudQuarantineServices(config.projectId, storage), async (result, path) => {
    const chunkIds: string[] = []
    const lengths: number[] = []
    if (result.status === "clean" && path) {
      const kms = createGoogleKmsClient()
      const candidate = generateDataKey()
      let key: Buffer | undefined
      try {
        const existing = (await user.get()).data()?.wrappedDataKey
        const wrapped = typeof existing === "string" ? existing : await wrapDataKey(kms, config.keyName, candidate)
        const canonical = await db.runTransaction(async tx => {
          const snap = await tx.get(user)
          const current = snap.data()?.wrappedDataKey
          if (typeof current === "string") return current
          tx.set(user, { wrappedDataKey: wrapped }, { merge: true })
          return wrapped
        })
        key = await unwrapDataKey(kms, config.keyName, canonical)
        const prefix = createHash("sha256").update(`${event.fileId}:${event.generation}`).digest("hex")
        const bucket = storage.bucket(config.cleanBucket)
        for await (const data of createReadStream(path, { highWaterMark: CHUNK_BYTES })) {
          const bytes = Buffer.from(data)
          const id = `enc-${prefix}-${chunkIds.length}-${sha256Hex(bytes)}`
          const dst = bucket.file(`users/${event.uid}/chunks/${id}`)
          const aad = Buffer.from(`${event.uid}/${id}`)
          try {
            await dst.save(JSON.stringify(encryptBytes(key, bytes, aad)), { resumable: false, contentType: "application/json", preconditionOpts: { ifGenerationMatch: 0 } })
          } catch (err) {
            if ((err as { code?: number }).code !== 412) throw err
            const [saved] = await dst.download()
            if (!decryptBytes(key, JSON.parse(saved.toString("utf8")), aad).equals(bytes)) throw new Error("Existing encrypted chunk mismatch")
          }
          chunkIds.push(id)
          lengths.push(bytes.length)
        }
      } finally {
        candidate.fill(0)
        key?.fill(0)
      }
    }
    await db.runTransaction(async tx => {
      const [fileSnap, userSnap, oldFindings] = await Promise.all([tx.get(file), tx.get(user), tx.get(findings)])
      const data = fileSnap.data()
      if (!data || data.trashedAt || data.lastScanGeneration === event.generation) return
      if (event.versionUpload ? data.pendingVersionUpload?.uploadId !== event.uploadId : data.scanStatus !== "quarantined") return
      const previous = event.versionUpload ? Number(data.size) : 0
      const bytesUsed = Number(userSnap.data()?.bytesUsed ?? 0)
      const blocked = result.status === "blocked" || bytesUsed - previous + result.size > LIMIT
      const now = new Date().toISOString()
      const reason = result.status === "blocked" ? result.reason === "malware" ? "Malware detected" : "Upload size exceeds limit" : blocked ? "Storage quota exceeded" : null
      const audit = db.collection("audit").doc(event.uid).collection("events").doc()
      tx.create(audit, { id: audit.id, action: blocked ? "scan.blocked" : "file.upload", category: blocked ? "security" : "files", title: blocked ? "Upload blocked" : "Upload scanned and encrypted", detail: reason ?? "ClamAV scan passed", target: event.fileId, actor: event.uid, device: null, ip: null, time: now })
      const status = { lastScanGeneration: event.generation, lastScanReason: reason, updatedAt: now, ...(event.versionUpload ? { pendingVersionUpload: FieldValue.delete() } : {}) }
      if (blocked || result.status !== "clean") {
        tx.update(file, { ...status, ...(event.versionUpload ? {} : { scanStatus: "blocked" }) })
        return
      }
      const version = event.versionUpload ? Number(data.currentVersion) + 1 : 1
      // A large findings set must fail closed rather than exceed write limits.
      if (chunkIds.length + oldFindings.size + (result.findings?.length ?? 0) > 450) throw new Error("Too many records in scan transaction")
      for (let i = 0; i < chunkIds.length; i++) tx.create(user.collection("chunks").doc(chunkIds[i]!), { hash: chunkIds[i], refCount: 1, packId: null, offset: 0, length: lengths[i] })
      for (const finding of oldFindings.docs) tx.delete(finding.ref)
      for (const {id, ...fields} of result.findings ?? []) tx.set(findings.doc(id), fields)
      const mime = String(pending.mime ?? data.mime ?? "application/octet-stream")
      tx.create(versions.doc(String(version)), { version, chunkHashes: chunkIds, size: result.size, sha256: result.sha256, encrypted: true, mime, findings: result.findings ?? [], createdAt: now, author: event.uid })
      tx.update(file, { ...status, currentVersion: version, scanStatus: "clean", encrypted: true, mime, size: result.size, sha256: result.sha256, findingCount: result.findings?.length ?? 0, updatedAt: now })
      tx.set(user, { bytesUsed: Math.max(0, bytesUsed - previous + result.size) }, { merge: true })
    })
    await removeObject()
  })
}
