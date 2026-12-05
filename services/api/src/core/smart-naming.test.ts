import assert from "node:assert/strict"
import { test } from "node:test"
import { normalizeSuggestedName, parseSuggestedNames } from "./smart-naming.js"

test("parses JSON filename suggestions and preserves extension", () => {
  const raw = '["q4-revenue-report", "annual-budget-2026.txt", "notes/draft"]'
  assert.deepEqual(parseSuggestedNames(raw, "scan001.txt"), [
    "q4-revenue-report.txt",
    "annual-budget-2026.txt",
    "notes-draft.txt",
  ])
})

test("deduplicates, skips current name, and caps at 3", () => {
  const raw = JSON.stringify([
    "scan001.pdf",
    "Invoice 2026",
    "invoice 2026.pdf",
    "Tax Summary",
    "Receipt Q1",
    "Extra Name",
  ])
  assert.deepEqual(parseSuggestedNames(raw, "scan001.pdf"), [
    "Invoice 2026.pdf",
    "Tax Summary.pdf",
    "Receipt Q1.pdf",
  ])
})

test("sanitizes path separators and markdown fences", () => {
  const raw = "```json\n[\"../secret/plan\", \"Project_Roadmap\"]\n```"
  assert.deepEqual(parseSuggestedNames(raw, "doc.md"), [
    "secret-plan.md",
    "Project_Roadmap.md",
  ])
  assert.equal(normalizeSuggestedName("   ", "a.txt"), null)
})
