import assert from "node:assert/strict"
import { test } from "node:test"
import { inspect } from "node:util"

import { DlpError, inspectText, type DlpRequest } from "../src/dlp.js"

// All values below are made up.
const TEXT = "id 29901011234567"

function replying(body: unknown) {
  return async () => body
}

function finding(name: string, start: string | undefined, end: string) {
  return { infoType: { name }, location: { byteRange: { start, end } } }
}

test("asks for positions only, including Egyptian national IDs", async () => {
  const requests: DlpRequest[] = []
  await inspectText(TEXT, "demo-project", async (request) => {
    requests.push(request)
    return { result: {} }
  })

  const [request] = requests
  assert.ok(request)
  assert.match(request.url, /projects\/demo-project\/.*content:inspect$/)
  assert.equal(request.data.item.value, TEXT)
  assert.equal(request.data.inspectConfig.includeQuote, false)
  const [custom] = request.data.inspectConfig.customInfoTypes
  assert.ok(custom)
  assert.match(TEXT, new RegExp(custom.regex.pattern))
})

test("returns the kind and position of each finding", async () => {
  const body = {
    result: {
      findings: [
        finding("EGYPT_NATIONAL_ID", "3", "17"),
        finding("PASSWORD", undefined, "2"),
      ],
    },
  }
  assert.deepEqual(await inspectText(TEXT, "demo-project", replying(body)), [
    { infoType: "EGYPT_NATIONAL_ID", kind: "national-id", start: 3, end: 17 },
    { infoType: "PASSWORD", kind: "secret", start: 0, end: 2 },
  ])
})

test("an empty result means nothing was found", async () => {
  const send = replying({ result: {} })
  assert.deepEqual(await inspectText(TEXT, "demo-project", send), [])
})

test("an incomplete or unusable response fails", async () => {
  const bodies = [
    undefined,
    {},
    { result: { findingsTruncated: true } },
    { result: { findings: "none" } },
    { result: { findings: [{ infoType: { name: "IBAN_CODE" } }] } },
    { result: { findings: [finding("UNKNOWN_TYPE", "0", "2")] } },
    { result: { findings: [finding("IBAN_CODE", "5", "5")] } },
    { result: { findings: [finding("IBAN_CODE", "0", "999")] } },
  ]
  for (const body of bodies) {
    await assert.rejects(
      inspectText(TEXT, "demo-project", replying(body)),
      DlpError
    )
  }
})

test("a request failure does not expose the text", async () => {
  const send = async (request: DlpRequest) => {
    throw new Error(`request failed: ${JSON.stringify(request.data)}`)
  }
  await assert.rejects(
    inspectText(TEXT, "demo-project", send),
    (error: unknown) => {
      assert.ok(error instanceof DlpError)
      assert.doesNotMatch(inspect(error), /29901011234567/)
      return true
    }
  )
})
