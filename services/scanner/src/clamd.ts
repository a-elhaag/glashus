import { createReadStream } from "node:fs"
import { connect, type NetConnectOpts, type Socket } from "node:net"

export const DEFAULT_CLAMD_ADDRESS: NetConnectOpts = {
  path: "/tmp/clamd.sock",
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000

export type Verdict =
  { status: "clean" } | { status: "blocked"; signature: string }

/** The file could not be scanned. It must never be treated as clean. */
export class ScanError extends Error {
  override name = "ScanError"
}

export function parseReply(reply: string): Verdict {
  const text = reply.replace(/\0+$/, "").trim()
  if (text === "stream: OK") return { status: "clean" }
  const signature = /^stream: (.+) FOUND$/.exec(text)?.[1]
  if (signature) return { status: "blocked", signature }
  throw new ScanError(`Unexpected reply from clamd: ${JSON.stringify(text)}`)
}

function write(socket: Socket, data: string | Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(data, (error) => (error ? reject(error) : resolve()))
  })
}

function lengthPrefix(length: number): Buffer {
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(length)
  return prefix
}

/**
 * Sends bytes to clamd with the INSTREAM command: each chunk is preceded by its
 * length, and a zero length ends the stream.
 */
export function scanStream(
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  address: NetConnectOpts = DEFAULT_CLAMD_ADDRESS,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<Verdict> {
  return new Promise((resolve, reject) => {
    const socket = connect(address)
    const received: Buffer[] = []
    let sentEverything = false
    let failure: unknown

    async function send() {
      await write(socket, "zINSTREAM\0")
      for await (const chunk of source) {
        // An empty chunk would end the stream before the file does.
        if (chunk.length === 0) continue
        await write(socket, lengthPrefix(chunk.length))
        await write(socket, chunk)
      }
      await write(socket, lengthPrefix(0))
      sentEverything = true
    }

    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new ScanError("clamd timed out"))
    })
    socket.on("data", (data) => received.push(data))
    socket.on("error", (error) => {
      failure ??= error
    })
    socket.once("connect", () => {
      send().catch((error: unknown) => {
        failure ??= error
        socket.destroy()
      })
    })
    socket.once("close", () => {
      const reply = Buffer.concat(received).toString("utf8")
      try {
        if (!reply.endsWith("\0")) {
          throw failure ?? new ScanError("clamd closed without a full reply")
        }
        const verdict = parseReply(reply)
        if (verdict.status === "clean" && !sentEverything) {
          throw failure ?? new ScanError("The file was not sent completely")
        }
        resolve(verdict)
      } catch (error) {
        reject(error)
      }
    })
  })
}

export function scanFile(
  path: string,
  address?: NetConnectOpts,
  timeoutMs?: number
): Promise<Verdict> {
  // The file is opened only when the stream is read, so a failed connection
  // leaves no open handle behind.
  async function* contents() {
    yield* createReadStream(path) as AsyncIterable<Buffer>
  }
  return scanStream(contents(), address, timeoutMs)
}
