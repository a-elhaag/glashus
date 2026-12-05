import assert from "node:assert/strict"
import { test } from "node:test"
import { deflateSync } from "node:zlib"
import { extractAiText, extractPdfText, isPdfFile } from "./extract-text.js"

test("detects PDF files by mime or extension", () => {
  assert.equal(isPdfFile("report.PDF", "application/octet-stream"), true)
  assert.equal(isPdfFile("doc", "application/pdf"), true)
  assert.equal(isPdfFile("notes.txt", "text/plain"), false)
})

test("extracts text from uncompressed and FlateDecode PDF streams", () => {
  const compressed = deflateSync(
    Buffer.from("BT /F1 12 Tf (Bonus Assignment Q1) Tj ET", "latin1")
  )
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj\n<< /Length 99 >>\nstream\n", "latin1"),
    compressed,
    Buffer.from("\nendstream\nendobj\n", "latin1"),
  ])

  const text = extractPdfText(pdf)
  assert.match(text, /Bonus Assignment Q1/)
})

test("falls back to PDF metadata description when no text streams exist", () => {
  const emptyPdf = Buffer.from("%PDF-1.4\n%%EOF", "latin1")
  assert.equal(
    extractAiText("scan.pdf", "application/pdf", emptyPdf),
    "PDF document: scan.pdf (14 bytes sampled)."
  )
})
