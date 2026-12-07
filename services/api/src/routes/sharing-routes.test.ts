// Calls the real sharing and upload routes with sign-in, Firestore,
// Storage and FieldValue replaced by in-memory stand-ins.
// Needs --experimental-test-module-mocks.

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { beforeEach, mock, test } from "node:test"
import { FREE_MONTHLY_DOWNLOAD_CAP_BYTES } from "@workspace/schema"

type Data = Record<string, unknown>

const documents = new Map<string, Data>()
let nextId = 0

type IncrementOp = { __op: "increment"; n: number }
type DeleteOp = { __op: "delete" }

function isIncrementOp(value: unknown): value is IncrementOp {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as IncrementOp).__op === "increment"
  )
}

function isDeleteOp(value: unknown): value is DeleteOp {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as DeleteOp).__op === "delete"
  )
}

function applyWrite(path: string, data: Data, merge: boolean): void {
  const base = merge ? { ...(documents.get(path) ?? {}) } : {}
  for (const [key, value] of Object.entries(data)) {
    if (isIncrementOp(value)) {
      const current = typeof base[key] === "number" ? (base[key] as number) : 0
      base[key] = current + value.n
    } else if (isDeleteOp(value)) {
      delete base[key]
    } else {
      base[key] = value
    }
  }
  documents.set(path, base)
}

type Ref = ReturnType<typeof document>

function snapshot(path: string) {
  return {
    id: path.split("/").at(-1)!,
    exists: documents.has(path),
    data: () => documents.get(path),
    ref: document(path),
  }
}

function query(path: string, keep: (data: Data) => boolean) {
  return {
    get: async () => {
      const docs = [...documents]
        .filter(
          ([key, data]) =>
            key.startsWith(`${path}/`) &&
            !key.slice(path.length + 1).includes("/") &&
            keep(data)
        )
        .map(([key]) => snapshot(key))
      return { docs, empty: docs.length === 0, size: docs.length }
    },
  }
}

function collection(path: string) {
  return {
    ...query(path, () => true),
    doc: (id = `auto${(nextId += 1)}`) => document(`${path}/${id}`),
    where: (field: string, operator: "==" | ">=", value: string) =>
      query(path, (data) =>
        operator === "==" ? data[field] === value : String(data[field]) >= value
      ),
    limit: () => query(path, () => true),
  }
}

function document(path: string) {
  return {
    id: path.split("/").at(-1)!,
    path,
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => snapshot(path),
    set: async (data: Data, options?: { merge?: boolean }) =>
      applyWrite(path, data, options?.merge === true),
    update: async (data: Data) => applyWrite(path, data, true),
    create: async (data: Data) => applyWrite(path, data, false),
  }
}

const writer = {
  get: (target: { get: () => Promise<unknown> }) => target.get(),
  set: (ref: Ref, data: Data, options?: { merge?: boolean }) =>
    applyWrite(ref.path, data, options?.merge === true),
  create: (ref: Ref, data: Data) => applyWrite(ref.path, data, false),
  update: (ref: Ref, data: Data) => applyWrite(ref.path, data, true),
  delete: (ref: Ref) => void documents.delete(ref.path),
  commit: async () => {},
}

const db = {
  collection,
  batch: () => writer,
  runTransaction: <T>(run: (tx: typeof writer) => Promise<T>) => run(writer),
}

const quarantineObjects = new Map<string, { content: Buffer; contentType: string }>()
const cleanObjects = new Map<string, { content: Buffer; contentType: string }>()
const redactedObjects = new Map<string, { content: Buffer; contentType: string }>()
const signedDownloadPaths: string[] = []

let tokenClaims: { uid: string; email?: string; email_verified?: boolean } = {
  uid: "owner-1",
  email: "owner@example.com",
  email_verified: true,
}

async function replace(specifier: string, exports: Data) {
  const real = await import(specifier)
  mock.module(new URL(specifier, import.meta.url).href, {
    namedExports: { ...real, ...exports },
  })
}

const realFirestore = await import("firebase-admin/firestore")
mock.module("firebase-admin/firestore", {
  namedExports: {
    ...realFirestore,
    FieldValue: {
      ...realFirestore.FieldValue,
      increment: (n: number) => ({ __op: "increment", n }),
      delete: () => ({ __op: "delete" }),
    },
  },
})

await replace("../core/firebase.ts", {
  getAdminDb: () => db,
  getAdminAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (token === "recipient-ok") {
        return {
          uid: "recipient-1",
          email: "invited@example.com",
          email_verified: true,
        }
      }
      if (token === "recipient-wrong") {
        return {
          uid: "recipient-2",
          email: "other@example.com",
          email_verified: true,
        }
      }
      if (token === "other-user") {
        return { uid: "other-user", email: "other@example.com", email_verified: true }
      }
      return tokenClaims
    },
  }),
})

await replace("../core/storage.ts", {
  createUploadSignedUrl: async (uid: string, fileId: string) =>
    `https://storage.invalid/quarantine/${uid}/${fileId}`,
  inspectQuarantineObject: async (uid: string, fileId: string) => {
    const obj = quarantineObjects.get(`${uid}/${fileId}`)
    if (!obj) throw new Error("Quarantine object not found")
    return {
      size: obj.content.length,
      sample: obj.content,
      sha256: createHash("sha256").update(obj.content).digest("hex"),
      contentType: obj.contentType,
    }
  },
  deleteQuarantineObject: async (uid: string, fileId: string) => {
    quarantineObjects.delete(`${uid}/${fileId}`)
  },
  promoteToClean: async (uid: string, fileId: string) => {
    const obj = quarantineObjects.get(`${uid}/${fileId}`)
    if (!obj) throw new Error("Quarantine object not found")
    cleanObjects.set(`${uid}/${fileId}`, obj)
    quarantineObjects.delete(`${uid}/${fileId}`)
  },
  copyCleanToChunk: async () => {},
  readCleanSample: async (uid: string, fileId: string) => {
    const obj = cleanObjects.get(`${uid}/${fileId}`)
    if (!obj) throw new Error("Clean object not found")
    return { sample: obj.content, contentType: obj.contentType }
  },
  writeRedactedToClean: async (
    uid: string,
    fileId: string,
    content: Buffer | string,
    contentType: string
  ) => {
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content
    redactedObjects.set(`${uid}/${fileId}`, { content: buf, contentType })
  },
  createDownloadSignedUrl: async (objectPath: string) => {
    signedDownloadPaths.push(objectPath)
    return `https://storage.invalid/${objectPath}`
  },
})

const { app } = await import("../app.js")

function req(
  method: string,
  path: string,
  options: { token?: string | null; body?: unknown } = {}
) {
  const headers: Record<string, string> = {}
  if (options.token !== null) {
    headers.authorization = `Bearer ${options.token ?? "owner-token"}`
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json"
  }
  return app.request(path, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })
}

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json()) as { error?: { message?: string } }
  return body.error?.message ?? ""
}

function seedCleanFile(
  fileId = "f1",
  overrides: Data = {},
  content = "Hello world"
) {
  const now = "2026-12-01T00:00:00.000Z"
  documents.set(`users/owner-1/files/${fileId}`, {
    name: "notes.txt",
    folderId: null,
    mime: "text/plain",
    size: Buffer.byteLength(content),
    currentVersion: 1,
    scanStatus: "clean",
    findingCount: 0,
    exposure: "private",
    originalBlocked: false,
    hasRedactedCopy: false,
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
  cleanObjects.set(`owner-1/${fileId}`, {
    content: Buffer.from(content, "utf8"),
    contentType: String(overrides.mime ?? "text/plain"),
  })
}

async function createShare(body: Data) {
  const res = await req("POST", "/v1/shares", {
    body: {
      fileId: "f1",
      audience: "anyone",
      expiryDays: 7,
      maxDownloads: null,
      requirePin: false,
      redacted: false,
      ...body,
    },
  })
  return res
}

beforeEach(() => {
  documents.clear()
  quarantineObjects.clear()
  cleanObjects.clear()
  redactedObjects.clear()
  signedDownloadPaths.length = 0
  nextId = 0
  tokenClaims = {
    uid: "owner-1",
    email: "owner@example.com",
    email_verified: true,
  }
  documents.set("users/owner-1", {
    name: "Owner One",
    email: "owner@example.com",
    bytesUsed: 0,
  })
})

test("expired link is flagged in metadata and rejected on unlock", async () => {
  seedCleanFile()
  const created = await createShare({ expiryDays: 1 })
  assert.equal(created.status, 201)
  const { share } = (await created.json()) as { share: { id: string } }

  // Force expiresAt into the past.
  documents.set(`shares/${share.id}`, {
    ...documents.get(`shares/${share.id}`)!,
    expiresAt: "2020-01-01T00:00:00.000Z",
  })

  const info = await req("GET", `/v1/public/shares/${share.id}`, { token: null })
  assert.equal(info.status, 200)
  const meta = (await info.json()) as { expired: boolean; revoked: boolean }
  assert.equal(meta.expired, true)
  assert.equal(meta.revoked, false)

  const unlock = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(unlock.status, 403)
  assert.match(await errorMessage(unlock), /expired/i)
  assert.equal(documents.get(`shares/${share.id}`)?.downloads, 0)
  assert.equal(signedDownloadPaths.length, 0)
})

test("wrong PIN increments failedAttempts and locks after 5 attempts", async () => {
  seedCleanFile()
  const created = await createShare({ requirePin: true })
  assert.equal(created.status, 201)
  const { share, pin } = (await created.json()) as {
    share: { id: string }
    pin: string
  }
  assert.ok(pin && pin.length === 4)

  const wrongPin = pin === "0000" ? "9999" : "0000"

  // Missing PIN also counts as wrong PIN.
  const missingRes = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(missingRes.status, 403)
  assert.equal(documents.get(`shares/${share.id}`)?.failedAttempts, 1)

  // 4 more wrong attempts -> total 5 failed attempts.
  for (let i = 0; i < 4; i++) {
    const res = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
      token: null,
      body: { pin: wrongPin },
    })
    assert.equal(res.status, 403)
  }
  assert.equal(documents.get(`shares/${share.id}`)?.failedAttempts, 5)

  // 6th attempt must be locked even with the correct PIN.
  const lockedRes = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: { pin },
  })
  assert.equal(lockedRes.status, 403)
  assert.match(await errorMessage(lockedRes), /locked/i)
  assert.equal(signedDownloadPaths.length, 0)
})

test("correct PIN before lockout resets failedAttempts and issues download URL", async () => {
  seedCleanFile()
  const created = await createShare({ requirePin: true })
  assert.equal(created.status, 201)
  const { share, pin } = (await created.json()) as {
    share: { id: string }
    pin: string
  }
  const wrongPin = pin === "0000" ? "9999" : "0000"

  const bad = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: { pin: wrongPin },
  })
  assert.equal(bad.status, 403)
  assert.equal(documents.get(`shares/${share.id}`)?.failedAttempts, 1)

  const ok = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: { pin },
  })
  assert.equal(ok.status, 200)
  const body = (await ok.json()) as { downloadUrl: string }
  assert.equal(body.downloadUrl, "https://storage.invalid/users/owner-1/files/f1")
  assert.equal(documents.get(`shares/${share.id}`)?.failedAttempts, 0)
  assert.equal(documents.get(`shares/${share.id}`)?.downloads, 1)
})

test("per-link maxDownloads cap blocks further downloads", async () => {
  seedCleanFile()
  const created = await createShare({ maxDownloads: 2 })
  assert.equal(created.status, 201)
  const { share } = (await created.json()) as { share: { id: string } }

  const first = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(first.status, 200)
  assert.equal(((await first.json()) as { downloadsRemaining: number }).downloadsRemaining, 1)

  const second = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(second.status, 200)
  assert.equal(((await second.json()) as { downloadsRemaining: number }).downloadsRemaining, 0)

  const info = await req("GET", `/v1/public/shares/${share.id}`, { token: null })
  assert.equal(info.status, 200)
  const meta = (await info.json()) as {
    limitReached: boolean
    downloadsRemaining: number
  }
  assert.equal(meta.limitReached, true)
  assert.equal(meta.downloadsRemaining, 0)

  const third = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(third.status, 403)
  assert.match(await errorMessage(third), /limit/i)
  assert.equal(documents.get(`shares/${share.id}`)?.downloads, 2)
})

test("owner monthly 10 GB download cap returns 429 and rolls back download count", async () => {
  seedCleanFile("f1", { size: 1024 }, "A".repeat(1024))
  const created = await createShare({ maxDownloads: 5 })
  assert.equal(created.status, 201)
  const { share } = (await created.json()) as { share: { id: string } }

  const month = new Date().toISOString().slice(0, 7)
  documents.set(`usage/owner-1/months/${month}`, {
    downloadBytes: FREE_MONTHLY_DOWNLOAD_CAP_BYTES - 512,
    aiReads: 0,
  })

  const res = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(res.status, 429)
  assert.equal(documents.get(`shares/${share.id}`)?.downloads, 0)
  assert.equal(signedDownloadPaths.length, 0)
})

test("revoked link immediately blocks unlock and resets file exposure", async () => {
  seedCleanFile()
  const created = await createShare({ audience: "anyone", expiryDays: null })
  assert.equal(created.status, 201)
  const { share } = (await created.json()) as { share: { id: string } }
  assert.equal(documents.get("users/owner-1/files/f1")?.exposure, "public")

  // Non-owner cannot revoke.
  const forbidden = await req("DELETE", `/v1/shares/${share.id}`, {
    token: "other-user",
  })
  assert.equal(forbidden.status, 403)

  const revoked = await req("DELETE", `/v1/shares/${share.id}`)
  assert.equal(revoked.status, 200)
  assert.equal(documents.get("users/owner-1/files/f1")?.exposure, "private")

  // Excluded from owner's active share list.
  const list = await req("GET", "/v1/shares")
  assert.equal(list.status, 200)
  assert.equal(((await list.json()) as { shares: unknown[] }).shares.length, 0)

  // Public metadata reports revoked: true.
  const info = await req("GET", `/v1/public/shares/${share.id}`, { token: null })
  assert.equal(info.status, 200)
  assert.equal(((await info.json()) as { revoked: boolean }).revoked, true)

  // Unlock fails with 403.
  const unlock = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(unlock.status, 403)
  assert.match(await errorMessage(unlock), /revoked/i)
})

test("revoke-public closes all anyone links while keeping specific_people links", async () => {
  seedCleanFile("f1")
  seedCleanFile("f2")

  const pubShare = await (
    await createShare({ fileId: "f1", audience: "anyone" })
  ).json() as { share: { id: string } }
  const privShare = await (
    await createShare({
      fileId: "f2",
      audience: "specific_people",
      recipientEmail: "invited@example.com",
    })
  ).json() as { share: { id: string } }

  const res = await req("POST", "/v1/shares/revoke-public", { body: {} })
  assert.equal(res.status, 200)
  assert.equal(((await res.json()) as { revokedCount: number }).revokedCount, 1)

  const pubUnlock = await req("POST", `/v1/public/shares/${pubShare.share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(pubUnlock.status, 403)

  const unauthPriv = await req("POST", `/v1/public/shares/${privShare.share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(unauthPriv.status, 403)

  const wrongEmailPriv = await req("POST", `/v1/public/shares/${privShare.share.id}/unlock`, {
    token: "recipient-wrong",
    body: {},
  })
  assert.equal(wrongEmailPriv.status, 403)

  const okPriv = await req("POST", `/v1/public/shares/${privShare.share.id}/unlock`, {
    token: "recipient-ok",
    body: {},
  })
  assert.equal(okPriv.status, 200)
})

test("EICAR upload is blocked by scanner and blocked/quarantined/trashed files cannot be shared", async () => {
  const eicar =
    "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
  const uploadUrlRes = await req("POST", "/v1/files/upload-url", {
    body: {
      name: "eicar.txt",
      mime: "text/plain",
      size: Buffer.byteLength(eicar),
      folderId: null,
    },
  })
  assert.equal(uploadUrlRes.status, 200)
  const { fileId } = (await uploadUrlRes.json()) as { fileId: string }

  quarantineObjects.set(`owner-1/${fileId}`, {
    content: Buffer.from(eicar, "utf8"),
    contentType: "text/plain",
  })

  const finalizeRes = await req("POST", `/v1/files/${fileId}/complete-upload`, {
    body: {},
  })
  assert.equal(finalizeRes.status, 200)
  const finalized = (await finalizeRes.json()) as {
    file: { scanStatus: string }
    blockedReason: string | null
  }
  assert.equal(finalized.file.scanStatus, "blocked")
  assert.ok(finalized.blockedReason)
  assert.equal(quarantineObjects.has(`owner-1/${fileId}`), false)

  // Attempting to share the blocked file fails with 400.
  const shareBlocked = await createShare({ fileId })
  assert.equal(shareBlocked.status, 400)
  assert.match(await errorMessage(shareBlocked), /clean/i)

  // Quarantined and trashed files are also rejected.
  seedCleanFile("f-quarantined", { scanStatus: "quarantined" })
  assert.equal((await createShare({ fileId: "f-quarantined" })).status, 400)

  seedCleanFile("f-trashed", { trashedAt: "2026-12-02T00:00:00.000Z" })
  assert.equal((await createShare({ fileId: "f-trashed" })).status, 400)
})

test("PII file masks findings, blocks original share when originalBlocked, and serves redacted copy", async () => {
  const piiText =
    "Contact alice.smith@example.com or IBAN DE89370400440532013000 with key sk-testsecretkey123456"
  const uploadUrlRes = await req("POST", "/v1/files/upload-url", {
    body: {
      name: "customers.txt",
      mime: "text/plain",
      size: Buffer.byteLength(piiText),
      folderId: null,
    },
  })
  assert.equal(uploadUrlRes.status, 200)
  const { fileId } = (await uploadUrlRes.json()) as { fileId: string }

  quarantineObjects.set(`owner-1/${fileId}`, {
    content: Buffer.from(piiText, "utf8"),
    contentType: "text/plain",
  })

  const finalizeRes = await req("POST", `/v1/files/${fileId}/complete-upload`, {
    body: {},
  })
  assert.equal(finalizeRes.status, 200)
  const finalized = (await finalizeRes.json()) as {
    file: { scanStatus: string; findingCount: number }
    findings: Array<{ maskedValue: string }>
  }
  assert.equal(finalized.file.scanStatus, "clean")
  assert.ok(finalized.file.findingCount >= 3)
  for (const f of finalized.findings) {
    assert.ok(!f.maskedValue.includes("alice.smith@example.com"))
    assert.ok(!f.maskedValue.includes("DE89370400440532013000"))
    assert.ok(!f.maskedValue.includes("sk-testsecretkey123456"))
  }

  // Mark originalBlocked on the file.
  const patchRes = await req("PATCH", `/v1/files/${fileId}`, {
    body: { originalBlocked: true },
  })
  assert.equal(patchRes.status, 200)

  // Sharing the original is blocked with 403.
  const origShare = await createShare({ fileId, redacted: false })
  assert.equal(origShare.status, 403)
  assert.match(await errorMessage(origShare), /redacted/i)

  // Sharing a redacted copy succeeds and writes redacted storage object.
  const redactedShare = await createShare({ fileId, redacted: true })
  assert.equal(redactedShare.status, 201)
  const { share } = (await redactedShare.json()) as { share: { id: string } }
  const storedRedacted = redactedObjects.get(`owner-1/${fileId}`)?.content.toString("utf8")
  assert.ok(storedRedacted)
  assert.ok(!storedRedacted.includes("alice.smith@example.com"))
  assert.ok(!storedRedacted.includes("DE89370400440532013000"))
  assert.ok(!storedRedacted.includes("sk-testsecretkey123456"))

  // Unlocking issues signed URL to the redacted object path, not the clean original.
  const unlock = await req("POST", `/v1/public/shares/${share.id}/unlock`, {
    token: null,
    body: {},
  })
  assert.equal(unlock.status, 200)
  const { downloadUrl } = (await unlock.json()) as { downloadUrl: string }
  assert.equal(downloadUrl, `https://storage.invalid/users/owner-1/redacted/${fileId}`)

  // Redacted share on non-text file is rejected with 400.
  seedCleanFile("img1", { name: "photo.png", mime: "image/png" }, "PNG")
  const nonTextRedacted = await createShare({ fileId: "img1", redacted: true })
  assert.equal(nonTextRedacted.status, 400)
  assert.match(await errorMessage(nonTextRedacted), /text files/i)
})

test("incoming shares lists active specific_people shares for the caller's verified email", async () => {
  seedCleanFile("f-inc", { name: "handoff.txt" })

  const active = await createShare({
    fileId: "f-inc",
    audience: "specific_people",
    recipientEmail: "Invited@Example.com",
  })
  assert.equal(active.status, 201)
  const { share: activeShare } = (await active.json()) as { share: { id: string } }

  const revoked = await createShare({
    fileId: "f-inc",
    audience: "specific_people",
    recipientEmail: "invited@example.com",
  })
  assert.equal(revoked.status, 201)
  const { share: revokedShare } = (await revoked.json()) as { share: { id: string } }
  await req("DELETE", `/v1/shares/${revokedShare.id}`)

  const other = await createShare({
    fileId: "f-inc",
    audience: "specific_people",
    recipientEmail: "bob@example.com",
  })
  assert.equal(other.status, 201)

  const invitedIncoming = await req("GET", "/v1/shares/incoming", {
    token: "recipient-ok",
  })
  assert.equal(invitedIncoming.status, 200)
  const body = (await invitedIncoming.json()) as { shares: Array<{ id: string }> }
  assert.deepEqual(
    body.shares.map((s) => s.id),
    [activeShare.id]
  )
})
