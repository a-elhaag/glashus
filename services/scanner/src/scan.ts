// One scan from start to end: ClamAV first, then, for a clean file that has a
// record, sensitive data findings.

import { readFile, stat } from "node:fs/promises"

import type { Verdict } from "./clamd.js"
import type { Finding } from "./findings.js"
import { saveFindings, type FindingsStore } from "./save-findings.js"
import { decodeText } from "./text.js"

/** Keeps memory use and the number of DLP requests bounded. */
const MAX_INSPECTED_BYTES = 10 * 1024 * 1024

/** The Firestore record that findings belong to. */
export interface Target {
  uid: string
  fileId: string
}

export interface ScanServices {
  scanFile: (path: string) => Promise<Verdict>
  scanText: (text: string) => Promise<Finding[]>
  store: () => FindingsStore
}

export interface ScanReport {
  /** 0 clean, 1 blocked, 2 could not scan. */
  exitCode: 0 | 1 | 2
  message: string
  /** Set when exitCode is 1. */
  signature?: string
  /** Set when sensitive data inspection ran and saved findings. */
  findingCount?: number
}

async function findSensitiveData(
  path: string,
  { uid, fileId }: Target,
  services: ScanServices
): Promise<{ outcome: string; findingCount?: number }> {
  // Stored findings are left alone when the file cannot be inspected.
  if ((await stat(path)).size > MAX_INSPECTED_BYTES) {
    return { outcome: "sensitive data NOT checked: file too large" }
  }
  const text = decodeText(await readFile(path))
  if (text === null) {
    return { outcome: "sensitive data NOT checked: not a text file" }
  }
  const findings = await services.scanText(text)
  await saveFindings(services.store(), uid, fileId, findings)
  return {
    outcome: `${findings.length} sensitive finding(s) saved`,
    findingCount: findings.length,
  }
}

export async function runScan(
  path: string,
  target: Target | undefined,
  services: ScanServices
): Promise<ScanReport> {
  try {
    const verdict = await services.scanFile(path)
    if (verdict.status === "blocked") {
      return {
        exitCode: 1,
        message: `blocked  ${path}  (${verdict.signature})`,
        signature: verdict.signature,
      }
    }
    if (!target) return { exitCode: 0, message: `clean    ${path}` }

    const { outcome, findingCount } = await findSensitiveData(
      path,
      target,
      services
    )
    return {
      exitCode: 0,
      message: `clean    ${path}  (${outcome})`,
      ...(findingCount !== undefined && { findingCount }),
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { exitCode: 2, message: `error    ${path}  ${reason}` }
  }
}
