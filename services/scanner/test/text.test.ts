import assert from "node:assert/strict"
import { test } from "node:test"

import { decodeText, lineLocator, splitText } from "../src/text.js"

test("reads UTF-8 and UTF-16 text", () => {
  assert.equal(decodeText(Buffer.from("name,رقم\n")), "name,رقم\n")
  const utf16 = Buffer.from("﻿hello", "utf16le")
  assert.equal(decodeText(utf16), "hello")
  assert.equal(decodeText(Buffer.from(utf16).swap16()), "hello")
})

test("rejects binary content", () => {
  assert.equal(decodeText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), null)
  assert.equal(decodeText(Buffer.from([0xc3, 0x28])), null)
})

test("keeps short text in one chunk and empty text in none", () => {
  assert.deepEqual(splitText("hello"), [{ text: "hello", byteOffset: 0 }])
  assert.deepEqual(splitText(""), [])
})

test("chunks cover the whole text and never break a character", () => {
  const text = "سطر فيه كلام 😀 and some English\n".repeat(40)
  const bytes = Buffer.from(text)
  const chunks = splitText(text, 64, 16)
  let covered = 0

  for (const chunk of chunks) {
    const length = Buffer.byteLength(chunk.text)
    assert.ok(length <= 64)
    assert.ok(chunk.byteOffset <= covered, "no gap between chunks")
    assert.equal(
      bytes.toString("utf8", chunk.byteOffset, chunk.byteOffset + length),
      chunk.text
    )
    assert.ok(!chunk.text.includes("�"))
    covered = chunk.byteOffset + length
  }
  assert.equal(covered, bytes.length)
})

test("a value on a boundary is whole in one chunk", () => {
  const value = "29901011234567"
  for (let before = 0; before < 200; before += 1) {
    const text = `${"a".repeat(before)} ${value} ${"b".repeat(100)}`
    const chunks = splitText(text, 64, 16)
    assert.ok(chunks.some((chunk) => chunk.text.includes(value)))
  }
})

test("prefers to cut after a line break", () => {
  const text = `${"a".repeat(40)}\n${"b".repeat(60)}`
  assert.equal(splitText(text, 64, 16)[0]?.text, `${"a".repeat(40)}\n`)
})

test("refuses sizes that could not move forward", () => {
  assert.throws(() => splitText("hello", 64, 32), RangeError)
})

test("finds the line of a byte offset, also after Arabic text", () => {
  const text = "الاسم\r\n\nid 29901011234567"
  const lineAt = lineLocator(text)
  const offset = Buffer.byteLength(text.slice(0, text.indexOf("299")))

  assert.equal(lineAt(0), 1)
  assert.equal(lineAt(offset), 3)
})
