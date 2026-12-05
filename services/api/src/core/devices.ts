// Recognises the device behind a request and remembers when it was first seen.
// A device is a browser (User-Agent) on a network. Both can be forged or can
// change, so this is a hint for alerts and never a way to authenticate.

import { createHash } from "node:crypto"
import { isIPv4, isIPv6 } from "node:net"
import type { Firestore } from "firebase-admin/firestore"

import { userCollection } from "./auth.js"

export interface Device {
  id: string
  /** Readable name, such as "Chrome on Windows". */
  label: string
}

export interface RequestHeaders {
  userAgent: string | undefined
  forwardedFor: string | undefined
}

/**
 * Cloud Run appends the address it saw to X-Forwarded-For. Earlier entries come
 * from the client and cannot be trusted.
 */
export function clientIp(forwardedFor: string | undefined): string | null {
  const last = forwardedFor?.split(",").at(-1)?.trim() ?? ""
  return isIPv4(last) || isIPv6(last) ? last : null
}

/** The network part of an address, so a new lease is not a new device. */
export function networkOf(ip: string | null): string {
  if (!ip) return ""
  if (isIPv4(ip)) return ip.split(".").slice(0, 3).join(".")
  // The first three groups of an IPv6 address, with "::" written out.
  const [head = "", tail] = ip.toLowerCase().split("::")
  const left = head ? head.split(":") : []
  const right = tail ? tail.split(":") : []
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length
  return [...left, ...Array<string>(Math.max(0, zeros)).fill("0"), ...right]
    .slice(0, 3)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":")
}

function describe(userAgent: string): string {
  // Order matters: Edge also says Chrome, and Chrome also says Safari.
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\//.test(userAgent)
      ? "Firefox"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : "Unknown browser"
  const system = /Windows/.test(userAgent)
    ? "Windows"
    : /Android/.test(userAgent)
      ? "Android"
      : /iPhone|iPad/.test(userAgent)
        ? "iOS"
        : /Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "unknown system"
  return `${browser} on ${system}`
}

export function identifyDevice({
  userAgent = "",
  forwardedFor,
}: RequestHeaders): Device {
  const network = networkOf(clientIp(forwardedFor))
  const hash = createHash("sha256").update(`${userAgent}\n${network}`)
  return {
    id: `dev_${hash.digest("hex").slice(0, 24)}`,
    label: describe(userAgent),
  }
}

/** Reads the device from a request, given a way to get its headers. */
export function requestDevice(
  header: (name: string) => string | undefined
): Device {
  return identifyDevice({
    userAgent: header("user-agent"),
    forwardedFor: header("x-forwarded-for"),
  })
}

/**
 * Stores a device the first time it appears and returns when that was, for
 * `detectMassChange`. An account's first device is returned as long known (0),
 * so a new user is not flagged for tidying up.
 */
export async function rememberDevice(
  db: Firestore,
  uid: string,
  device: Device,
  now: number
): Promise<number> {
  const devices = userCollection(db, uid, "devices")
  const ref = devices.doc(device.id)

  return db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data()
    if (stored) return stored.firstDevice ? 0 : (stored.firstSeen as number)

    const firstDevice = (await tx.get(devices.limit(1))).empty
    tx.create(ref, { label: device.label, firstSeen: now, firstDevice })
    return firstDevice ? 0 : now
  })
}
