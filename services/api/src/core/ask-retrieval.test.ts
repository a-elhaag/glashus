import assert from "node:assert/strict"
import { test } from "node:test"
import { EMBEDDING_DIMENSIONS } from "@workspace/schema"
import {
  evidenceReads,
  rankEvidence,
  resolveCitations,
  type RetrievalCandidate,
} from "./ask-retrieval.js"
import { stripPromptInjection } from "./scanner.js"

function vector(first: number, second: number): number[] {
  return [first, second, ...Array<number>(EMBEDDING_DIMENSIONS - 2).fill(0)]
}
function candidate(
  fileId: string,
  index: number,
  values: number[],
  text: string
): RetrievalCandidate {
  return {
    chunk: {
      index,
      start: index * 20,
      end: index * 20 + text.length,
      text,
      hash: "test",
    },
    vector: values,
    read: {
      fileId,
      folderId: "folder",
      fileName: `${fileId}.txt`,
      maskedCount: 0,
      sentChars: text.length,
      sourceVersion: 1,
      sourceUpdatedAt: "2026-11-29T00:00:00Z",
    },
    folderName: "Notes",
    redactionSpans: [],
  }
}
const a = candidate("a", 0, vector(1, 0), "Project deadline Tuesday.")
const b = candidate("b", 0, vector(0, 1), "Meeting agenda.")

test("semantic retrieval ranks actual vectors, not file ordering", () => {
  assert.deepEqual(rankEvidence(vector(0, 1), [a, b], 1), [b])
  assert.deepEqual(rankEvidence(vector(1, 0), [b, a], 1), [a])
  assert.throws(() => rankEvidence([1], [a]))
})

test("retrieval ties use stable file and chunk identifiers", () => {
  const second = candidate("b", 1, vector(1, 0), "Second excerpt.")
  assert.deepEqual(rankEvidence(vector(1, 0), [second, a]), [a, second])
})

test("citations retain the actual source number and selected evidence", () => {
  const result = resolveCitations("The agenda is available [2]. [2]", [a, b])
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.sourceNumber, 2)
  assert.equal(result.citations[0]?.fileId, b.read.fileId)
  assert.equal(result.citations[0]?.excerpt, b.chunk.text)
})

test("unreferenced, missing and out-of-range source labels never fabricate citations", () => {
  assert.throws(() => resolveCitations("An answer without evidence.", [a]))
  assert.throws(() => resolveCitations("Claim [1] [2].", [a]))
  assert.throws(() => resolveCitations("Claim [0].", [a]))
  assert.throws(() => resolveCitations("Claim [1] [1,2].", [a, b]))
  assert.deepEqual(resolveCitations("INSUFFICIENT_EVIDENCE", [a]).citations, [])
})

test("generation telemetry counts selected chunks once per file", () => {
  const second = candidate("a", 1, vector(1, 0), "Other evidence.")
  const reads = evidenceReads([a, second, b])
  assert.equal(reads.length, 2)
  assert.equal(
    reads[0]?.sentChars,
    a.chunk.text.length + second.chunk.text.length
  )
  assert.equal(reads[0]?.sourceVersion, 1)
})

test("document screening preserves ordinary evidence", () => {
  const actual =
    "The meeting is Tuesday.\nThe notes contain a system prompt.\nThe remaining agenda is open."
  const result = stripPromptInjection(actual)
  assert.equal(result.strippedCount, 1)
  assert.equal(
    result.cleanText,
    "The meeting is Tuesday.\nThe remaining agenda is open."
  )
})
