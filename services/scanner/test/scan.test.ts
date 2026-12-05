import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"

import type { Verdict } from "../src/clamd.js"
import { DlpError } from "../src/dlp.js"
import type { Finding } from "../src/findings.js"
import { runScan, type ScanServices } from "../src/scan.js"

const TARGET = { uid: "u1", fileId: "f1" }

const FINDING: Finding = {
  id: "fnd_1",
  type: "IBAN",
  location: "Line 1",
  maskedValue: "DE89 •••• 3000",
  detector: "dlp",
  safe: false,
}

async function fileWith(t: TestContext, content: string | Buffer) {
  const directory = await mkdtemp(join(tmpdir(), "scanner-scan-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, "upload")
  await writeFile(path, content)
  return path
}

function services(overrides: Partial<ScanServices> = {}) {
  const inspected: string[] = []
  const saved: Finding[][] = []
  const all: ScanServices = {
    scanFile: async () => ({ status: "clean" }),
    scanText: async (text) => {
      inspected.push(text)
      return [FINDING]
    },
    store: () => ({
      async update(_uid, _fileId, change) {
        saved.push(change([]).write)
      },
    }),
    ...overrides,
  }
  return { all, inspected, saved }
}

test("saves the findings of a clean text file", async (t) => {
  const { all, inspected, saved } = services()
  const report = await runScan(await fileWith(t, "hello"), TARGET, all)

  assert.equal(report.exitCode, 0)
  assert.match(report.message, /^clean .*1 sensitive finding\(s\) saved/)
  assert.deepEqual(inspected, ["hello"])
  assert.deepEqual(saved, [[FINDING]])
})

test("does not inspect a blocked file", async (t) => {
  const blocked: Verdict = { status: "blocked", signature: "Eicar" }
  const { all, inspected, saved } = services({ scanFile: async () => blocked })
  const report = await runScan(await fileWith(t, "x"), TARGET, all)

  assert.equal(report.exitCode, 1)
  assert.deepEqual([inspected, saved], [[], []])
})

test("without a target only malware is checked", async (t) => {
  const { all, inspected } = services()
  const report = await runScan(await fileWith(t, "x"), undefined, all)

  assert.equal(report.exitCode, 0)
  assert.deepEqual(inspected, [])
})

test("says so when a file cannot be inspected", async (t) => {
  const large = Buffer.alloc(10 * 1024 * 1024 + 1, "a")
  for (const content of [Buffer.from([0, 1, 2]), large]) {
    const { all, inspected, saved } = services()
    const report = await runScan(await fileWith(t, content), TARGET, all)

    assert.match(report.message, /sensitive data NOT checked/)
    assert.deepEqual([inspected, saved], [[], []])
  }
})

test("a failed inspection is an error and saves nothing", async (t) => {
  const { all, saved } = services({
    scanText: async () => {
      throw new DlpError("Sensitive data inspection is unavailable")
    },
  })
  const report = await runScan(await fileWith(t, "x"), TARGET, all)

  assert.equal(report.exitCode, 2)
  assert.doesNotMatch(report.message, /clean/)
  assert.deepEqual(saved, [])
})

test("a failed save is an error", async (t) => {
  const { all } = services({
    store: () => ({
      async update() {
        throw new Error("File record not found")
      },
    }),
  })
  const report = await runScan(await fileWith(t, "x"), TARGET, all)

  assert.equal(report.exitCode, 2)
})
