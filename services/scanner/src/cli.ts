// Scans one local file. Exit code: 0 clean, 1 blocked, 2 could not scan.
import { scanFile } from "./clamd.js"

const path = process.argv[2]

if (!path) {
  console.error("usage: scan <file>")
  process.exitCode = 2
} else {
  try {
    const verdict = await scanFile(path)
    if (verdict.status === "clean") {
      console.log(`clean    ${path}`)
    } else {
      console.log(`blocked  ${path}  (${verdict.signature})`)
      process.exitCode = 1
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`error    ${path}  ${message}`)
    process.exitCode = 2
  }
}
