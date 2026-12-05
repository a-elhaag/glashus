// Scans one local file. With a user id and file id it also saves sensitive data
// findings. Exit code: 0 clean, 1 blocked, 2 could not scan.
import { scanFile } from "./clamd.js"
import { scanText } from "./findings.js"
import { firestoreStore } from "./firestore-store.js"
import { runScan } from "./scan.js"

const [path, uid, fileId, ...extra] = process.argv.slice(2)
const projectId = process.env.GCP_PROJECT_ID
const target = uid && fileId ? { uid, fileId } : undefined

if (!path || (uid !== undefined && !target) || extra.length > 0) {
  console.error("usage: scan <file> [<uid> <fileId>]")
  process.exitCode = 2
} else if (target && !projectId) {
  console.error("scanner: GCP_PROJECT_ID is required to save findings")
  process.exitCode = 2
} else {
  const report = await runScan(path, target, {
    scanFile,
    scanText: (text) => scanText(text, projectId!),
    store: () => firestoreStore(),
  })
  const print = report.exitCode === 2 ? console.error : console.log
  print(report.message)
  process.exitCode = report.exitCode
}
