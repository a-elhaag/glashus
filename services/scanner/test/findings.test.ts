import assert from "node:assert/strict"
import { test } from "node:test"

import { DlpError, type DlpRequest } from "../src/dlp.js"
import { scanText } from "../src/findings.js"

// All values below are made up.
const ID = "29901011234567"

/** A fake DLP that reports every match of each pattern, in byte offsets. */
function detecting(rules: Record<string, RegExp>) {
  return async ({ data }: DlpRequest) => {
    const text = data.item.value
    const findings = Object.entries(rules).flatMap(([name, pattern]) =>
      [...text.matchAll(new RegExp(pattern, "g"))].map((match) => {
        const start = Buffer.byteLength(text.slice(0, match.index))
        const end = start + Buffer.byteLength(match[0])
        return {
          infoType: { name },
          location: { byteRange: { start: String(start), end: String(end) } },
        }
      })
    )
    return { result: { findings } }
  }
}

test("builds masked findings with line numbers", async () => {
  const text = `الاسم\nid ${ID}\n`
  const send = detecting({ EGYPT_NATIONAL_ID: /\d{14}/ })
  const [finding, ...rest] = await scanText(text, "demo", { send })

  assert.equal(rest.length, 0)
  assert.ok(finding)
  assert.match(finding.id, /^fnd_[0-9a-f]{24}$/)
  assert.deepEqual(
    { ...finding, id: "" },
    {
      id: "",
      type: "National ID",
      location: "Line 2",
      maskedValue: "•••• 4567",
      detector: "dlp",
      safe: false,
    }
  )
  assert.ok(!JSON.stringify(finding).includes(ID))
})

test("a rescan gives the same ids", async () => {
  const send = detecting({ EGYPT_NATIONAL_ID: /\d{14}/ })
  const text = `${ID}\n${ID}`
  const first = await scanText(text, "demo", { send })
  const second = await scanText(text, "demo", { send })

  assert.deepEqual(first, second)
  assert.equal(new Set(first.map((f) => f.id)).size, 2)
})

test("a value on a chunk boundary is reported once and whole", async () => {
  // Also matches the parts of an ID left at a cut edge.
  const send = detecting({ EGYPT_NATIONAL_ID: /\d{4,14}/ })
  for (let before = 0; before < 150; before += 1) {
    const text = `${"a".repeat(before)} ${ID} ${"b".repeat(80)}`
    const findings = await scanText(text, "demo", {
      send,
      chunkBytes: 64,
      overlapBytes: 16,
    })
    assert.deepEqual(
      findings.map((f) => f.maskedValue),
      ["•••• 4567"],
      `with ${before} characters before the value`
    )
  }
})

test("a value longer than the overlap is joined into one finding", async () => {
  const text = `${"a".repeat(30)} ${"x".repeat(100)} end`
  const findings = await scanText(text, "demo", {
    send: detecting({ ENCRYPTION_KEY: /x+/ }),
    chunkBytes: 64,
    overlapBytes: 16,
  })
  assert.equal(findings.length, 1)
  assert.equal(findings[0]?.maskedValue, "••••")
})

test("one value detected as two types gives the specific one", async () => {
  const send = detecting({
    AUTH_TOKEN: /AIza\w+/,
    GCP_API_KEY: /AIza\w+/,
  })
  const findings = await scanText("AIzaFAKEfakeFAKEfake1234", "demo", { send })

  assert.deepEqual(
    findings.map((f) => [f.type, f.maskedValue]),
    [["Google API key", "AIza •••• 1234"]]
  )
})

test("a number inside a secret is not shown", async () => {
  const send = detecting({
    PASSWORD: /pw-\S+/,
    EGYPT_NATIONAL_ID: /\d{14}/,
  })
  const findings = await scanText(`pw-${ID}`, "demo", { send })

  assert.deepEqual(
    findings.map((f) => f.maskedValue),
    ["••••", "••••"]
  )
})

test("fails if any chunk cannot be inspected", async () => {
  let calls = 0
  const send = async () => {
    calls += 1
    if (calls === 2) throw new Error("offline")
    return { result: {} }
  }
  await assert.rejects(
    scanText("a".repeat(200), "demo", {
      send,
      chunkBytes: 64,
      overlapBytes: 8,
    }),
    DlpError
  )
})
