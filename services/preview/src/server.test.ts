// Runs the real server with a small shell script standing in for LibreOffice.

import assert from "node:assert/strict"
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"

import { createPreviewServer } from "./server.js"

// What it does depends on a word inside the file it is given.
const FAKE_SOFFICE = `#!/bin/sh
for last; do :; done
dir=$(dirname "$last")
if grep -q SLOW "$last"; then sleep 30; fi
if grep -q CRASH "$last"; then exit 1; fi
if grep -q EMPTY "$last"; then exit 0; fi
if grep -q SECRETS "$last"; then env > "$dir/env"; printf '%%PDF-' > "$dir/input.pdf"; cat "$dir/env" >> "$dir/input.pdf"; exit 0; fi
printf '%%PDF-1.7 made from %s' "$(basename "$last")" > "$dir/input.pdf"
`

let folder: string
let base: string
let server: ReturnType<typeof createPreviewServer>

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "fake-office-"))
  const command = join(folder, "soffice")
  await writeFile(command, FAKE_SOFFICE)
  await chmod(command, 0o755)
  server = createPreviewServer({ command, timeoutMs: 1000, maxBytes: 100 })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  base = `http://localhost:${(server.address() as AddressInfo).port}`
})

after(async () => {
  server.close()
  await rm(folder, { recursive: true, force: true })
})

const office = (text: string) =>
  new Uint8Array(
    Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text)])
  )

const convert = (type: string, body: Uint8Array<ArrayBuffer>) =>
  fetch(`${base}/convert?type=${type}`, { method: "POST", body })

const workFolders = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith("preview-"))

test("converts each supported type", async () => {
  for (const type of ["docx", "xlsx", "pptx"]) {
    const response = await convert(type, office("hello"))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), "application/pdf")
    assert.equal(await response.text(), `%PDF-1.7 made from input.${type}`)
  }
})

test("refuses other types and files that are not Office packages", async () => {
  assert.equal((await convert("exe", office("x"))).status, 415)
  assert.equal(
    (await convert("docx", new Uint8Array(Buffer.from("plain")))).status,
    415
  )
})

test("refuses a file over the size limit", async () => {
  assert.equal((await convert("docx", office("x".repeat(200)))).status, 413)
})

test("reports failures and timeouts, and leaves no folder behind", async (t) => {
  t.mock.method(console, "error", () => {})
  const earlier = await workFolders()

  assert.equal((await convert("docx", office("CRASH"))).status, 422)
  assert.equal((await convert("docx", office("EMPTY"))).status, 422)
  assert.equal((await convert("docx", office("SLOW"))).status, 504)

  assert.deepEqual(await workFolders(), earlier)
})

test("does not hand its own settings to the converter", async () => {
  process.env.PREVIEW_TEST_SECRET = "keep-me-private"
  const seen = await (await convert("docx", office("SECRETS"))).text()
  delete process.env.PREVIEW_TEST_SECRET

  assert.match(seen, /HOME=/)
  assert.doesNotMatch(seen, /keep-me-private/)
})

test("answers the health check and nothing else", async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200)
  assert.equal((await fetch(`${base}/other`)).status, 404)
  assert.equal((await fetch(`${base}/convert?type=docx`)).status, 404)
})
