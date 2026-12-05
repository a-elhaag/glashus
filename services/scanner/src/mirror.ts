// usage: mirror <pull|seed|push> <bucket> <directory>
//   pull  download the database and fail if it is incomplete (before scanning)
//   seed  download whatever the mirror has, even nothing (before updating)
//   push  upload the database to the mirror (after updating)
import {
  assertCompleteDatabase,
  pullDatabase,
  pushDatabase,
} from "./db-mirror.js"
import { gcsStore } from "./gcs-store.js"

const [action, bucket, directory] = process.argv.slice(2)

if (!bucket || !directory || !["pull", "seed", "push"].includes(action ?? "")) {
  console.error("usage: mirror <pull|seed|push> <bucket> <directory>")
  process.exit(2)
}

const store = gcsStore(bucket)
const names =
  action === "push"
    ? await pushDatabase(store, directory)
    : await pullDatabase(store, directory)

if (action === "pull") assertCompleteDatabase(names)

console.error(`mirror ${action}: ${names.join(", ") || "no database files"}`)
