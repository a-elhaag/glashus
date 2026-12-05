import assert from "node:assert/strict"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { test } from "node:test"

import {
  chunkBuffer,
  decryptBytes,
  encryptBytes,
  generateDataKey,
  sha256Hex,
  unwrapDataKey,
  wrapDataKey,
  type KmsClient,
} from "../src/index.js"

function fakeKms(): KmsClient {
  const masterKey = randomBytes(32)
  return {
    async encrypt(_keyName, plaintext) {
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", masterKey, iv)
      const ct = Buffer.concat([cipher.update(plaintext), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), ct])
    },
    async decrypt(_keyName, ciphertext) {
      const buf = Buffer.from(ciphertext)
      const iv = buf.subarray(0, 12)
      const tag = buf.subarray(12, 28)
      const ct = buf.subarray(28)
      const decipher = createDecipheriv("aes-256-gcm", masterKey, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(ct), decipher.final()])
    },
  }
}

test("wraps and unwraps a 256-bit data key via KMS", async () => {
  const kms = fakeKms()
  const keyName =
    "projects/glashus-dev/locations/us-central1/keyRings/glashus-dev/cryptoKeys/master-kek"
  const dek = generateDataKey()

  const wrapped = await wrapDataKey(kms, keyName, dek)
  const unwrapped = await unwrapDataKey(kms, keyName, wrapped)

  assert.ok(unwrapped.equals(dek))
})

test("rejects invalid data key lengths", async () => {
  const kms = fakeKms()
  await assert.rejects(() => wrapDataKey(kms, "k", Buffer.alloc(16)), RangeError)
  assert.throws(
    () => encryptBytes(Buffer.alloc(16), Buffer.from("hello")),
    RangeError
  )
})

test("encrypts and decrypts bytes with optional AAD", () => {
  const dek = generateDataKey()
  const aad = Buffer.from("users/u1/files/f1")
  const plaintext = Buffer.from("sensitive document bytes")

  const encrypted = encryptBytes(dek, plaintext, aad)
  const decrypted = decryptBytes(dek, encrypted, aad)

  assert.ok(decrypted.equals(plaintext))
  assert.throws(() => decryptBytes(dek, encrypted, Buffer.from("wrong-aad")))
  assert.throws(() => decryptBytes(generateDataKey(), encrypted, aad))
})

test("chunks buffers and computes deterministic SHA-256 hashes", () => {
  const data = Buffer.from("abcdefghij")
  const chunks = chunkBuffer(data, 4)

  assert.equal(chunks.length, 3)
  assert.equal(Buffer.from(chunks[0]!.bytes).toString(), "abcd")
  assert.equal(Buffer.from(chunks[1]!.bytes).toString(), "efgh")
  assert.equal(Buffer.from(chunks[2]!.bytes).toString(), "ij")
  assert.equal(chunks[0]!.hash, sha256Hex(Buffer.from("abcd")))
  assert.deepEqual(chunkBuffer(Buffer.alloc(0), 4), [])
})
