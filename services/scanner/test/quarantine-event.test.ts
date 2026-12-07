import assert from "node:assert/strict"
import { test } from "node:test"
import { writeFile, access } from "node:fs/promises"
import { createHash } from "node:crypto"
import {
  inspectQuarantineEvent,
  parseQuarantineEvent,
  type QuarantineScanServices,
} from "../src/quarantine-event.js"

const type = "google.cloud.storage.object.v1.finalized"
const data = {
  bucket: "quarantine",
  name: "users/user1/quarantine/file1",
  generation: "1234567890123456789",
}
const event = parseQuarantineEvent(type, data, "quarantine")!

test("accepts only finalized events in quarantine and recognizes version uploads", () => {
  assert.equal(event.fileId, "file1")
  assert.equal(event.generation, data.generation)
  assert.equal(
    parseQuarantineEvent(
      type,
      { ...data, name: `${data.name}-next` },
      "quarantine"
    )?.versionUpload,
    true
  )
  assert.equal(
    parseQuarantineEvent(type, { ...data, bucket: "clean" }, "quarantine"),
    null
  )
  assert.equal(
    parseQuarantineEvent(
      type,
      { ...data, name: "users/user1/files/file1" },
      "quarantine"
    ),
    null
  )
  assert.equal(parseQuarantineEvent("other", data, "quarantine"), null)
  assert.throws(() =>
    parseQuarantineEvent(type, { ...data, generation: 1 }, "quarantine")
  )
})

const bytes = Buffer.from("A harmless test file.")
function services(
  overrides: Partial<QuarantineScanServices> = {}
): QuarantineScanServices {
  return {
    metadata: async () => ({ size: bytes.length }),
    download: async (target, path) => {
      assert.equal(target.generation, event.generation)
      await writeFile(path, bytes)
    },
    scanFile: async () => ({ status: "clean" }),
    scanText: async () => [],
    ...overrides,
  }
}

test("clean object gets full digest, DLP and commit before temporary cleanup", async () => {
  let downloadedPath = ""
  await inspectQuarantineEvent(
    event,
    bytes.length,
    services(),
    async (result, path) => {
      assert.deepEqual(result, {
        status: "clean",
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        findings: [],
      })
      assert.ok(path)
      downloadedPath = path
      await access(path)
    }
  )
  await assert.rejects(access(downloadedPath))
})

test("blocked object never runs DLP or returns a clean result", async () => {
  await inspectQuarantineEvent(
    event,
    bytes.length,
    services({
      scanFile: async () => ({ status: "blocked", signature: "test verdict" }),
      scanText: async () => {
        throw new Error("DLP must not run")
      },
    }),
    async (result, path) => {
      assert.deepEqual(result, { status: "blocked", reason: "malware" })
      assert.equal(path, undefined)
    }
  )
})

test("oversized uploads are rejected before download", async () => {
  await inspectQuarantineEvent(
    event,
    1,
    services({
      download: async () => {
        throw new Error("must not download")
      },
    }),
    async (result) => {
      assert.deepEqual(result, { status: "blocked", reason: "size" })
    }
  )
})

test("incomplete scans do not commit a result", async () => {
  await assert.rejects(
    inspectQuarantineEvent(
      event,
      bytes.length,
      services({
        scanText: async () => {
          throw new Error("inspection failed")
        },
      }),
      async () => {
        assert.fail("must not commit")
      }
    ),
    /inspection failed/
  )
})
