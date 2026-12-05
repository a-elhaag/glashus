import assert from "node:assert/strict"
import { test } from "node:test"
import { deflateRawSync, deflateSync } from "node:zlib"
import {
  extractAiText,
  extractPdfText,
  isOfficeDocumentFile,
  isPdfFile,
} from "./extract-text.js"

function buildSingleEntryZip(name: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(name, "utf8")
  const compressed = deflateRawSync(content)
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(8, 8)
  header.writeUInt32LE(compressed.length, 18)
  header.writeUInt32LE(content.length, 22)
  header.writeUInt16LE(nameBuf.length, 26)
  return Buffer.concat([header, nameBuf, compressed])
}

test("detects PDF and Office files by mime or extension", () => {
  assert.equal(isPdfFile("report.PDF", "application/octet-stream"), true)
  assert.equal(isPdfFile("doc", "application/pdf"), true)
  assert.equal(isOfficeDocumentFile("sheet.xlsx", "application/octet-stream"), true)
  assert.equal(isOfficeDocumentFile("deck.pptx", "application/octet-stream"), true)
  assert.equal(isOfficeDocumentFile("notes.txt", "text/plain"), false)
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

  assert.match(extractPdfText(pdf), /Bonus Assignment Q1/)
})

test("extracts text from DOCX and XLSX XML entries", () => {
  const docx = buildSingleEntryZip(
    "word/document.xml",
    Buffer.from("<w:document><w:body><w:p><w:t>Project Proposal &amp; Plan</w:t></w:p></w:body></w:document>")
  )
  assert.equal(
    extractAiText("proposal.docx", "application/octet-stream", docx),
    "Project Proposal & Plan"
  )

  const xlsx = buildSingleEntryZip(
    "xl/sharedStrings.xml",
    Buffer.from("<sst><si><t>Revenue</t></si><si><t>2026</t></si></sst>")
  )
  assert.match(
    extractAiText("budget.xlsx", "application/octet-stream", xlsx),
    /Revenue\s+2026/
  )
})

test("extracts text from RTF documents", () => {
  const rtf = Buffer.from("{\\rtf1\\ansi Hello \\b World\\b0\\par Next line}")
  assert.equal(extractAiText("note.rtf", "application/rtf", rtf), "Hello World\nNext line")
})
