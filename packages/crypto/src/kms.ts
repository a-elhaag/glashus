import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { GoogleAuth } from "google-auth-library"

const DATA_KEY_BYTES = 32
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16

export interface KmsClient {
  encrypt(keyName: string, plaintext: Uint8Array): Promise<Buffer>
  decrypt(keyName: string, ciphertext: Uint8Array): Promise<Buffer>
}

export interface EncryptedPayload {
  /** Base64-encoded 12-byte GCM initialization vector. */
  iv: string
  /** Base64-encoded ciphertext. */
  ciphertext: string
  /** Base64-encoded 16-byte GCM authentication tag. */
  tag: string
}

/**
 * Creates a Cloud KMS client backed by Application Default Credentials.
 * Only Cloud Run service accounts with cryptoKeyEncrypterDecrypter can use it.
 */
export function createGoogleKmsClient(
  auth: GoogleAuth = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  })
): KmsClient {
  return {
    async encrypt(keyName: string, plaintext: Uint8Array): Promise<Buffer> {
      const client = await auth.getClient()
      const { data } = await client.request<{ ciphertext?: string }>({
        url: `https://cloudkms.googleapis.com/v1/${keyName}:encrypt`,
        method: "POST",
        data: { plaintext: Buffer.from(plaintext).toString("base64") },
      })
      if (!data.ciphertext) {
        throw new Error("Cloud KMS encrypt response did not include ciphertext")
      }
      return Buffer.from(data.ciphertext, "base64")
    },

    async decrypt(keyName: string, ciphertext: Uint8Array): Promise<Buffer> {
      const client = await auth.getClient()
      const { data } = await client.request<{ plaintext?: string }>({
        url: `https://cloudkms.googleapis.com/v1/${keyName}:decrypt`,
        method: "POST",
        data: { ciphertext: Buffer.from(ciphertext).toString("base64") },
      })
      if (!data.plaintext) {
        throw new Error("Cloud KMS decrypt response did not include plaintext")
      }
      return Buffer.from(data.plaintext, "base64")
    },
  }
}

/** Generates a fresh 256-bit per-user data encryption key (DEK). */
export function generateDataKey(): Buffer {
  return randomBytes(DATA_KEY_BYTES)
}

/** Wraps a 256-bit DEK with the Cloud KMS master key, returning base64. */
export async function wrapDataKey(
  kms: KmsClient,
  keyName: string,
  dataKey: Uint8Array
): Promise<string> {
  if (dataKey.byteLength !== DATA_KEY_BYTES) {
    throw new RangeError(`Data key must be ${DATA_KEY_BYTES} bytes`)
  }
  const wrapped = await kms.encrypt(keyName, dataKey)
  return wrapped.toString("base64")
}

/** Unwraps a base64 KMS-wrapped DEK and verifies its length. */
export async function unwrapDataKey(
  kms: KmsClient,
  keyName: string,
  wrappedKeyBase64: string
): Promise<Buffer> {
  const unwrapped = await kms.decrypt(
    keyName,
    Buffer.from(wrappedKeyBase64, "base64")
  )
  if (unwrapped.byteLength !== DATA_KEY_BYTES) {
    throw new Error("Unwrapped data key has invalid length")
  }
  return unwrapped
}

/** Encrypts bytes with AES-256-GCM using a 256-bit DEK. */
export function encryptBytes(
  dataKey: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array
): EncryptedPayload {
  if (dataKey.byteLength !== DATA_KEY_BYTES) {
    throw new RangeError(`Data key must be ${DATA_KEY_BYTES} bytes`)
  }
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", dataKey, iv, {
    authTagLength: AUTH_TAG_BYTES,
  })
  if (aad) cipher.setAAD(aad)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    iv: iv.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: tag.toString("base64"),
  }
}

/** Decrypts an AES-256-GCM payload using a 256-bit DEK. */
export function decryptBytes(
  dataKey: Uint8Array,
  payload: EncryptedPayload,
  aad?: Uint8Array
): Buffer {
  if (dataKey.byteLength !== DATA_KEY_BYTES) {
    throw new RangeError(`Data key must be ${DATA_KEY_BYTES} bytes`)
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    dataKey,
    Buffer.from(payload.iv, "base64"),
    { authTagLength: AUTH_TAG_BYTES }
  )
  if (aad) decipher.setAAD(aad)
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"))
  return Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, "base64")),
    decipher.final(),
  ])
}
