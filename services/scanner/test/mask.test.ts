import assert from "node:assert/strict"
import { test } from "node:test"

import { maskValue, type SensitiveKind } from "../src/mask.js"

// All values below are made up.

test("keeps the start and end of an IBAN, ignoring spaces", () => {
  assert.equal(
    maskValue("iban", "DE89 3704 0044 0532 0130 00"),
    "DE89 •••• 3000"
  )
})

test("keeps only the end of a national ID or card number", () => {
  assert.equal(maskValue("national-id", "29901011234567"), "•••• 4567")
  assert.equal(maskValue("credit-card", "4111-1111-1111-1111"), "•••• 1111")
})

test("keeps the start and end of an API key", () => {
  assert.equal(
    maskValue("api-key", "AIzaFAKEfakeFAKEfake1234"),
    "AIza •••• 1234"
  )
})

test("hides a secret completely", () => {
  assert.equal(maskValue("secret", "correct-horse-battery-staple"), "••••")
})

test("hides short values completely", () => {
  const kinds: SensitiveKind[] = [
    "iban",
    "national-id",
    "credit-card",
    "api-key",
    "secret",
  ]
  for (const kind of kinds) {
    assert.equal(maskValue(kind, "12345678"), "••••")
    assert.equal(maskValue(kind, ""), "••••")
  }
})
