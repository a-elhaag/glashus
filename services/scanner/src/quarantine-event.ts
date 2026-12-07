import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Storage } from "@google-cloud/storage"
import { scanFile } from "./clamd.js"
import { scanText } from "./findings.js"
import type { Verdict } from "./clamd.js"
import type { Finding } from "./findings.js"
import { decodeText } from "./text.js"

const MAX_SCAN_BYTES = 512 * 1024 * 1024
const MAX_DLP_BYTES = 10 * 1024 * 1024

export interface QuarantineEvent {
  bucket: string
  name: string
  generation: string
  uid: string
  fileId: string
  versionUpload: boolean
  uploadId?: string
}

/** Only accept object-finalized events for the configured quarantine bucket. */
export function parseQuarantineEvent(
  type: string,
  data: unknown,
  bucket: string
): QuarantineEvent | null {
  if (type !== "google.cloud.storage.object.v1.finalized") return null
  if (!data || typeof data !== "object")
    throw new Error("Invalid storage event")
  const value = data as Record<string, unknown>
  if (value.bucket !== bucket) return null
  if (
    typeof value.name !== "string" ||
    typeof value.generation !== "string" ||
    !/^[1-9][0-9]*$/.test(value.generation)
  ) {
    throw new Error("Invalid object identity")
  }
  const match = /^users\/([^/]+)\/quarantine\/([A-Za-z0-9]+)(-next(?:-([a-f0-9-]{36}))?)?$/.exec(
    value.name
  )
  if (!match || match[1] === "." || match[1] === "..") return null
  return {
    bucket,
    name: value.name,
    generation: value.generation,
    uid: match[1]!,
    fileId: match[2]!,
    versionUpload: Boolean(match[3]),
    ...(match[4] ? { uploadId: match[4] } : {}),
  }
}

export interface QuarantineScanServices {
  /** Must read the precise event generation, not the latest object. */
  download: (event: QuarantineEvent, destination: string) => Promise<void>
  metadata: (event: QuarantineEvent) => Promise<{ size: number }>
  scanFile: (path: string) => Promise<Verdict>
  scanText: (text: string) => Promise<Finding[]>
}

export function cloudQuarantineServices(
  projectId: string,
  storage = new Storage({ projectId })
): QuarantineScanServices {
  const object = (event: QuarantineEvent) => {
    // The storage client converts generation strings to numbers internally.
    const generation = Number(event.generation)
    if (!Number.isSafeInteger(generation) || generation <= 0)
      throw new Error("Unsupported object generation")
    return storage.bucket(event.bucket).file(event.name, { generation })
  }
  return {
    async metadata(event) {
      const [metadata] = await object(event).getMetadata()
      if (String(metadata.generation) !== event.generation)
        throw new Error("Unexpected object generation")
      return { size: Number(metadata.size) }
    },
    async download(event, destination) {
      await object(event).download({ destination, decompress: false })
    },
    scanFile,
    scanText: (text) => scanText(text, projectId),
  }
}

export type QuarantineScanResult =
  | { status: "blocked"; reason: "malware" | "size" }
  | {
      status: "clean"
      size: number
      sha256: string
      findings: Finding[] | null
    }

/** Scan one immutable object. Errors propagate and never produce a clean verdict.
 * The consumer must commit results before acknowledging the CloudEvent.
 */
export async function inspectQuarantineEvent(
  event: QuarantineEvent,
  declaredSize: number,
  services: QuarantineScanServices,
  commit: (result: QuarantineScanResult, path?: string) => Promise<void>
): Promise<void> {
  const { size } = await services.metadata(event)
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    !Number.isSafeInteger(declaredSize) ||
    declaredSize < 0
  ) {
    throw new Error("Invalid upload size")
  }
  if (size > declaredSize || size > MAX_SCAN_BYTES) {
    await commit({ status: "blocked", reason: "size" })
    return
  }
  const directory = await mkdtemp(join(tmpdir(), "glashus-scan-"))
  const path = join(directory, "object")
  try {
    await services.download(event, path)
    if ((await stat(path)).size !== size)
      throw new Error("Downloaded size differs from metadata")
    const verdict = await services.scanFile(path)
    if (verdict.status === "blocked") {
      await commit({ status: "blocked", reason: "malware" })
      return
    }
    const digest = createHash("sha256")
    for await (const chunk of createReadStream(path)) digest.update(chunk)
    const decoded =
      size <= MAX_DLP_BYTES ? decodeText(await readFile(path)) : null
    const findings = decoded === null ? null : await services.scanText(decoded)
    await commit(
      { status: "clean", size, sha256: digest.digest("hex"), findings },
      path
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
