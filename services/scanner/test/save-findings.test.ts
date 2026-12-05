import assert from "node:assert/strict"
import { test } from "node:test"

import type { Firestore } from "@google-cloud/firestore"

import type { Finding } from "../src/findings.js"
import { firestoreStore } from "../src/firestore-store.js"
import { saveFindings } from "../src/save-findings.js"

function finding(id: string, overrides: Partial<Finding> = {}): Finding {
  return {
    id,
    type: "National ID",
    location: "Line 1",
    maskedValue: "•••• 4567",
    detector: "dlp",
    safe: false,
    ...overrides,
  }
}

/** Just enough of Firestore for the store: documents kept by path. */
function memoryDb(initial: Record<string, object>) {
  const documents = new Map(Object.entries(initial))
  const reference = (path: string) => ({
    path,
    doc: (id: string) => reference(`${path}/${id}`),
  })
  type Reference = ReturnType<typeof reference>

  const transaction = {
    async get({ path }: Reference) {
      const children = [...documents].filter(
        ([key]) =>
          key.startsWith(`${path}/`) &&
          !key.slice(path.length + 1).includes("/")
      )
      return {
        exists: documents.has(path),
        docs: children.map(([key, data]) => ({
          id: key.slice(path.length + 1),
          data: () => data,
        })),
      }
    },
    set: ({ path }: Reference, data: object) => documents.set(path, data),
    update: ({ path }: Reference, data: object) =>
      documents.set(path, { ...documents.get(path), ...data }),
    delete: ({ path }: Reference) => documents.delete(path),
  }

  const db = {
    doc: reference,
    collection: reference,
    runTransaction: (run: (t: typeof transaction) => Promise<void>) =>
      run(transaction),
  } as unknown as Firestore

  return { store: firestoreStore(db), documents }
}

const FILE = "users/u1/files/f1"
const FINDINGS = "files/f1/findings"

function fields({ id: _id, ...rest }: Finding) {
  return rest
}

/** Compares only the named fields of a stored document. */
function assertHas(actual: object | undefined, expected: object) {
  const record = (actual ?? {}) as Record<string, unknown>
  const picked = Object.keys(expected).map((key) => [key, record[key]])
  assert.deepEqual(Object.fromEntries(picked), expected)
}

test("stores findings and counts them", async () => {
  const { store, documents } = memoryDb({ [FILE]: { name: "a.txt" } })
  await saveFindings(store, "u1", "f1", [finding("a"), finding("b")])

  assert.deepEqual(documents.get(`${FINDINGS}/a`), fields(finding("a")))
  assertHas(documents.get(FILE), {
    name: "a.txt",
    findingCount: 2,
  })
})

test("a rescan replaces old findings and keeps safe marks", async () => {
  const { store, documents } = memoryDb({
    [FILE]: {},
    [`${FINDINGS}/a`]: fields(finding("a", { safe: true })),
    [`${FINDINGS}/gone`]: fields(finding("gone")),
  })
  await saveFindings(store, "u1", "f1", [finding("a"), finding("b")])

  assert.deepEqual(
    [...documents.keys()].sort(),
    [`${FINDINGS}/a`, `${FINDINGS}/b`, FILE].sort()
  )
  assertHas(documents.get(`${FINDINGS}/a`), { safe: true })
  assertHas(documents.get(FILE), { findingCount: 1 })
})

test("a safe mark is dropped when the value may have changed", async () => {
  const hidden = { maskedValue: "••••" }
  const { store, documents } = memoryDb({
    [FILE]: {},
    [`${FINDINGS}/a`]: fields(finding("a", { safe: true })),
    [`${FINDINGS}/b`]: fields(finding("b", { ...hidden, safe: true })),
  })
  await saveFindings(store, "u1", "f1", [
    finding("a", { maskedValue: "•••• 9999" }),
    finding("b", hidden),
  ])

  assertHas(documents.get(FILE), { findingCount: 2 })
})

test("writes nothing for a file the user does not have", async () => {
  const { store, documents } = memoryDb({ [FILE]: {} })
  await assert.rejects(
    saveFindings(store, "someone-else", "f1", [finding("a")])
  )

  assert.deepEqual([...documents.keys()], [FILE])
})
