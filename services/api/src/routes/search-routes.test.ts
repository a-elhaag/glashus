// Calls the real search route, with sign-in and Firestore replaced by
// stand-ins. Needs --experimental-test-module-mocks.

import assert from "node:assert/strict"
import { mock, test } from "node:test"

type Data = Record<string, unknown>

const file = (name: string) => ({
  name,
  folderId: null,
  mime: "application/pdf",
  size: 1,
  scanStatus: "clean",
  trashedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
})

// Two users with files of the same name.
const collections: Record<string, [string, Data][]> = {
  "users/sara/files": [["s1", file("tax.pdf")]],
  "users/omar/files": [["o1", file("tax.pdf")]],
}
const paths: string[] = []

const collection = (path: string) => ({
  doc: (id: string) => ({
    collection: (name: string) => collection(`${path}/${id}/${name}`),
  }),
  get: async () => {
    paths.push(path)
    return {
      docs: (collections[path] ?? []).map(([id, data]) => ({
        id,
        data: () => data,
      })),
    }
  },
})

// Held in a variable, as TypeScript rejects a literal ".ts" import path.
const firebase: string = "../core/firebase.ts"
const real = await import(firebase)
mock.module(new URL(firebase, import.meta.url).href, {
  namedExports: {
    ...real,
    getAdminDb: () => ({ collection }),
    // The token is the user's id; "forged" fails as a bad token would.
    getAdminAuth: () => ({
      verifyIdToken: async (token: string) => {
        if (token === "forged") throw new Error("bad token")
        return { uid: token }
      },
    }),
  },
})
const { app } = await import("../app.js")

const get = (query: string, token?: string) =>
  app.request(`/v1/search${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })

async function ids(query: string, token: string) {
  const response = await get(query, token)
  assert.equal(response.status, 200)
  const body = (await response.json()) as { files: { id: string }[] }
  return body.files.map((f) => f.id)
}

test("each user finds only their own files", async () => {
  paths.length = 0
  assert.deepEqual(await ids("?q=tax", "sara"), ["s1"])
  assert.deepEqual(paths.sort(), ["users/sara/files", "users/sara/folders"])
  assert.deepEqual(await ids("?q=tax", "omar"), ["o1"])
})

test("a user id in the query changes nothing", async () => {
  assert.deepEqual(await ids("?q=tax&uid=omar", "sara"), ["s1"])
})

test("refuses a caller who is not signed in", async () => {
  paths.length = 0
  assert.equal((await get("?q=tax")).status, 401)
  assert.equal((await get("?q=tax", "forged")).status, 401)
  assert.deepEqual(paths, [])
})

test("rejects bad input", async () => {
  for (const query of [
    "",
    "?q=%20%20",
    `?q=${"a".repeat(101)}`,
    "?q=tax&limit=0",
    "?q=tax&limit=51",
    "?q=tax&type=exe",
    "?q=tax&exposure=secret",
    "?q=tax&updatedAfter=yesterday",
  ]) {
    assert.equal((await get(query, "sara")).status, 400, query)
  }
})
