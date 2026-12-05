import assert from "node:assert/strict"
import { test } from "node:test"
import type { Firestore } from "firebase-admin/firestore"

import {
  clientIp,
  identifyDevice,
  networkOf,
  rememberDevice,
} from "./devices.js"

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"

function device(userAgent: string, forwardedFor: string) {
  return identifyDevice({ userAgent, forwardedFor })
}

test("trusts only the address added by Cloud Run", () => {
  assert.equal(clientIp("1.1.1.1, 203.0.113.9"), "203.0.113.9")
  assert.equal(clientIp("not-an-address"), null)
  assert.equal(clientIp(undefined), null)
})

test("keeps only the network part of an address", () => {
  assert.equal(networkOf("203.0.113.9"), "203.0.113")
  assert.equal(networkOf("2001:0DB8:1::5"), "2001:db8:1")
  assert.equal(networkOf("2001:db8::1"), "2001:db8:0")
})

test("the same browser on the same network is the same device", () => {
  const first = device(CHROME, "203.0.113.9")

  assert.equal(first.label, "Chrome on Windows")
  assert.deepEqual(device(CHROME, "203.0.113.200"), first)
  assert.notEqual(device(CHROME, "198.51.100.9").id, first.id)
  assert.notEqual(device("curl/8.0", "203.0.113.9").id, first.id)
})

test("a forged address does not change the device", () => {
  assert.deepEqual(
    device(CHROME, "10.0.0.1, 203.0.113.9"),
    device(CHROME, "203.0.113.9")
  )
})

/** Just enough of Firestore for the device records. */
function memoryDb() {
  const documents = new Map<string, Record<string, unknown>>()
  const collection = (path: string) => ({
    doc: (id: string) => ({
      path: `${path}/${id}`,
      collection: (name: string) => collection(`${path}/${id}/${name}`),
    }),
    limit: () => ({ prefix: `${path}/` }),
  })
  const transaction = {
    async get(target: { path?: string; prefix?: string }) {
      return {
        data: () => documents.get(target.path ?? ""),
        empty: ![...documents.keys()].some((key) =>
          key.startsWith(target.prefix ?? "")
        ),
      }
    },
    create: (ref: { path: string }, data: Record<string, unknown>) =>
      documents.set(ref.path, data),
  }
  const db = {
    collection,
    runTransaction: (run: (t: typeof transaction) => Promise<number>) =>
      run(transaction),
  } as unknown as Firestore
  return { db, documents }
}

test("remembers when each device was first seen", async () => {
  const { db, documents } = memoryDb()
  const laptop = device(CHROME, "203.0.113.9")
  const stranger = device("curl/8.0", "198.51.100.9")

  // The account's first device is treated as long known, now and later.
  assert.equal(await rememberDevice(db, "u1", laptop, 1000), 0)
  assert.equal(await rememberDevice(db, "u1", laptop, 2000), 0)
  assert.equal(await rememberDevice(db, "u1", stranger, 3000), 3000)
  assert.equal(await rememberDevice(db, "u1", stranger, 4000), 3000)
  assert.equal(documents.size, 2)
})

test("keeps no address in the stored record", async () => {
  const { db, documents } = memoryDb()
  await rememberDevice(db, "u1", device(CHROME, "203.0.113.9"), 1000)

  assert.doesNotMatch(JSON.stringify([...documents]), /203\.0\.113/)
})
