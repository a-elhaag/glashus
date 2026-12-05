// End-to-end check against the real clamd: writes files, scans them, compares.
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

import { scanFile } from "./clamd.js"

// Built from two halves so that antivirus tools do not flag this source file.
const eicar = Buffer.from(
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-" + "ANTIVIRUS-TEST-FILE!$H+H*"
)

const cases = [
  {
    name: "hello.txt",
    content: Buffer.from("Hello from Glashus\n"),
    expected: "clean",
  },
  { name: "eicar.com", content: eicar, expected: "blocked" },
  // Only a real scanner finds this: the test string is compressed.
  { name: "eicar.com.gz", content: gzipSync(eicar), expected: "blocked" },
] as const

const directory = await mkdtemp(join(tmpdir(), "selftest-"))
let failed = 0

try {
  for (const { name, content, expected } of cases) {
    const path = join(directory, name)
    await writeFile(path, content)
    const verdict = await scanFile(path)
    const passed =
      verdict.status === expected &&
      (verdict.status === "clean" || /eicar/i.test(verdict.signature))
    if (!passed) failed += 1
    const detail = verdict.status === "blocked" ? ` (${verdict.signature})` : ""
    console.log(
      `${passed ? "PASS" : "FAIL"}  ${name}: expected ${expected}, got ${verdict.status}${detail}`
    )
  }
} catch (error) {
  failed += 1
  console.error(error)
} finally {
  await rm(directory, { recursive: true, force: true })
}

console.log(failed === 0 ? "selftest passed" : "selftest FAILED")
process.exitCode = failed === 0 ? 0 : 1
