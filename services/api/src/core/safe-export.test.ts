import assert from "node:assert/strict"
import { test } from "node:test"
import {
  SafeExportRequestSchema,
  RestoreExportRequestSchema,
} from "@workspace/schema"
import { app } from "../app.js"
import { parseInspection } from "./export-dlp.js"
import {
  decodeText,
  describeSource,
  mergeRanges,
  requestedTokens,
  restoreTokenizedText,
  tokenizeDocument,
} from "./safe-export.js"
import { sensitiveByteRanges } from "./scanner.js"

const namespace = "abcdef012345abcdef012345"
const input = "Hello, café. Email example@example.test."
const data = Buffer.from(input)
const start = Buffer.byteLength("Hello, café. Email ")
const end = start + Buffer.byteLength("example@example.test")
const result = tokenizeDocument({
  fileId: "source",
  data,
  ranges: [{ start, end }],
  namespace,
  firstToken: 1,
})

test("tokenization respects UTF-8 byte offsets and never stores raw values in references", () => {
  assert.equal(result.text, `Hello, café. Email [GLASHUS_${namespace}_1].`)
  assert.equal(result.text.includes("example@example.test"), false)
  assert.equal(
    JSON.stringify(result.references).includes("example@example.test"),
    false
  )
  assert.deepEqual(result.references[0], {
    start,
    end,
    token: `[GLASHUS_${namespace}_1]`,
    fileId: "source",
  })
})

test("overlapping DLP and local ranges are merged; invalid and split-byte ranges fail closed", () => {
  assert.deepEqual(
    mergeRanges(data, [
      { start, end: end - 2 },
      { start: start + 2, end },
    ]),
    [{ start, end }]
  )
  assert.throws(() => mergeRanges(data, [{ start: -1, end: 4 }]))
  assert.throws(() => mergeRanges(Buffer.from("é"), [{ start: 1, end: 2 }]))
})

test("restoration only replaces original export tokens and preserves edited text", () => {
  const token = result.references[0]!.token
  const restored = restoreTokenizedText(
    `Contact ${token} or ${token}.`,
    result.references,
    [describeSource("source", data)],
    new Map([["source", data]])
  )
  assert.equal(
    restored.text,
    "Contact example@example.test or example@example.test."
  )
  assert.equal(restored.restoredCount, 2)
})

test("foreign tokens, missing originals and changed originals cannot be restored", () => {
  const source = describeSource("source", data)
  assert.throws(() =>
    restoreTokenizedText(
      "[GLASHUS_000000000000000000000000_1]",
      result.references,
      [source],
      new Map([["source", data]])
    )
  )
  assert.throws(() =>
    restoreTokenizedText(result.text, result.references, [source], new Map())
  )
  assert.throws(() =>
    restoreTokenizedText(
      result.text,
      result.references,
      [source],
      new Map([["source", Buffer.from(input + " changed")]])
    )
  )
  assert.equal(requestedTokens(result.text).length, 1)
})

test("the output is bounded before repeated token expansion", () => {
  const value = Buffer.from("a".repeat(60_000))
  const single = tokenizeDocument({
    fileId: "large",
    data: value,
    namespace,
    firstToken: 1,
    ranges: [{ start: 0, end: value.length }],
  })
  assert.throws(
    () =>
      restoreTokenizedText(
        single.text.repeat(10),
        single.references,
        [describeSource("large", value)],
        new Map([["large", value]])
      ),
    /too large/
  )
})

test("binary or invalid UTF-8 input is rejected", () => {
  assert.throws(() => decodeText(Buffer.from([0, 255])))
  assert.throws(() => decodeText(Buffer.from([0])))
})

test("local sensitive ranges use the same byte coordinate system", () => {
  const ranges = sensitiveByteRanges(input)
  assert.ok(ranges.some((range) => range.start === start && range.end === end))
})

test("DLP parsing fails closed on truncation, malformed results and missing offsets", () => {
  assert.deepEqual(
    parseInspection({
      result: { findings: [{ location: { byteRange: { end: "4" } } }] },
    }),
    [{ start: 0, end: 4 }]
  )
  assert.deepEqual(parseInspection({ result: {} }), [])
  assert.throws(() => parseInspection({ result: { findingsTruncated: true } }))
  assert.throws(() => parseInspection({ result: [{ findings: [] }] }))
  assert.throws(() => parseInspection({ result: { findings: [{}] } }))
})

test("request schemas reject invalid source IDs and oversized selections", () => {
  assert.equal(
    SafeExportRequestSchema.safeParse({ fileIds: ["a/b"] }).success,
    false
  )
  assert.equal(
    SafeExportRequestSchema.safeParse({
      fileIds: Array.from({ length: 9 }, (_, i) => String(i)),
    }).success,
    false
  )
  assert.equal(
    RestoreExportRequestSchema.safeParse({ exportId: "a/b", text: result.text })
      .success,
    false
  )
})

test("export and restore routes require authentication", async () => {
  for (const [path, body] of [
    ["/v1/ai-safe-export", { fileIds: ["source"] }],
    ["/v1/ai-safe-export/restore", { exportId: "export", text: result.text }],
  ] as const) {
    assert.equal(
      (
        await app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status,
      401
    )
  }
})
