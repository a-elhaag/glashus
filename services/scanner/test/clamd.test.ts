// Protocol tests against a fake clamd. Detection itself is covered by the
// container selftest, which needs the real ClamAV.
import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type AddressInfo, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"

import { parseReply, ScanError, scanFile, scanStream } from "../src/clamd.js"

const COMMAND = "zINSTREAM\0"

/** Returns the streamed bytes once the terminating zero length has arrived. */
function decode(data: Buffer): Buffer | null {
  if (data.length < COMMAND.length) return null
  assert.equal(data.subarray(0, COMMAND.length).toString(), COMMAND)
  const chunks: Buffer[] = []
  let offset = COMMAND.length
  while (offset + 4 <= data.length) {
    const length = data.readUInt32BE(offset)
    offset += 4
    if (length === 0) return Buffer.concat(chunks)
    if (offset + length > data.length) return null
    chunks.push(data.subarray(offset, offset + length))
    offset += length
  }
  return null
}

async function fakeClamd(
  t: TestContext,
  respond: (socket: Socket, body: Buffer) => void
) {
  const server = createServer((socket) => {
    const received: Buffer[] = []
    let answered = false
    socket.on("error", () => {})
    socket.on("data", (data) => {
      received.push(data)
      const body = decode(Buffer.concat(received))
      if (body && !answered) {
        answered = true
        respond(socket, body)
      }
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  return { host: "127.0.0.1", port }
}

test("parseReply reads clean and blocked replies", () => {
  assert.deepEqual(parseReply("stream: OK\0"), { status: "clean" })
  assert.deepEqual(parseReply("stream: Eicar-Signature FOUND\0"), {
    status: "blocked",
    signature: "Eicar-Signature",
  })
})

test("parseReply never calls an unknown reply clean", () => {
  for (const reply of [
    "",
    "OK",
    "stream: OK extra",
    "INSTREAM size limit exceeded. ERROR\0",
  ]) {
    assert.throws(() => parseReply(reply), ScanError)
  }
})

test("scanFile streams the whole file", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "scanner-test-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const content = Buffer.alloc(300_000, "glashus")
  const path = join(directory, "big.bin")
  await writeFile(path, content)

  let streamed: Buffer | undefined
  const address = await fakeClamd(t, (socket, body) => {
    streamed = body
    socket.end("stream: OK\0")
  })

  assert.deepEqual(await scanFile(path, address), { status: "clean" })
  assert.ok(streamed?.equals(content))
})

test("empty chunks do not end the stream early", async (t) => {
  let streamed = ""
  const address = await fakeClamd(t, (socket, body) => {
    streamed = body.toString()
    socket.end("stream: OK\0")
  })

  await scanStream(
    [Buffer.from("ab"), Buffer.alloc(0), Buffer.from("cd")],
    address
  )
  assert.equal(streamed, "abcd")
})

test("a detection is reported as blocked", async (t) => {
  const address = await fakeClamd(t, (socket) => {
    socket.end("stream: Test.Signature FOUND\0")
  })

  assert.deepEqual(await scanStream([Buffer.from("x")], address), {
    status: "blocked",
    signature: "Test.Signature",
  })
})

test("a connection closed without a reply fails", async (t) => {
  const address = await fakeClamd(t, (socket) => socket.end())

  await assert.rejects(scanStream([Buffer.from("x")], address), ScanError)
})

test("a silent clamd times out", async (t) => {
  let open: Socket | undefined
  const address = await fakeClamd(t, (socket) => {
    open = socket
  })
  t.after(() => open?.destroy())

  await assert.rejects(
    scanStream([Buffer.from("x")], address, 100),
    /timed out/
  )
})

test("an unreachable clamd fails", async () => {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, "close")

  await assert.rejects(
    scanStream([Buffer.from("x")], { host: "127.0.0.1", port })
  )
})

test("a file that cannot be read fails", async (t) => {
  const address = await fakeClamd(t, (socket) => socket.end("stream: OK\0"))

  await assert.rejects(
    scanFile(join(tmpdir(), "glashus-no-such-file"), address),
    /ENOENT/
  )
})
