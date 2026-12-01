import assert from "node:assert/strict"
import { test } from "node:test"
import { EMBEDDING_DIMENSIONS } from "@workspace/schema"
import {
  embeddingDocumentId,
  splitEmbeddingChunks,
  contentHash,
} from "./embeddings.js"
import {
  parseEmbedding,
  parseGeneration,
  redactVertexText,
  truncateUtf8,
  vertexEndpoint,
  MAX_CONTEXT_BYTES,
} from "./vertex.js"

test("Vertex embedding response must contain exactly 768 finite, non-zero dimensions", () => {
  const values = Array.from(
    { length: EMBEDDING_DIMENSIONS },
    (_, i) => i / EMBEDDING_DIMENSIONS
  )
  assert.deepEqual(
    parseEmbedding({
      predictions: [
        { embeddings: { values, statistics: { truncated: false } } },
      ],
    }),
    values
  )
  for (const invalid of [
    values.slice(1),
    [...values.slice(1), NaN],
    Array(EMBEDDING_DIMENSIONS).fill(0),
  ]) {
    assert.throws(() =>
      parseEmbedding({ predictions: [{ embeddings: { values: invalid } }] })
    )
  }
  assert.throws(() =>
    parseEmbedding({
      predictions: [
        { embeddings: { values, statistics: { truncated: true } } },
      ],
    })
  )
})

test("generation returns only a completed answer, never internal thought text or a fabricated fallback", () => {
  assert.equal(
    parseGeneration({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [
              { text: "internal", thought: true },
              { text: "Answer [1]" },
            ],
          },
        },
      ],
    }),
    "Answer [1]"
  )
  for (const result of [
    {},
    { candidates: [{ finishReason: "SAFETY" }] },
    {
      candidates: [
        {
          finishReason: "MAX_TOKENS",
          content: { parts: [{ text: "partial" }] },
        },
      ],
    },
  ])
    assert.throws(() => parseGeneration(result))
})

test("masking merges DLP byte ranges and local findings without retaining raw values", () => {
  const text = "Café. Name: Example Person, email example@example.test."
  const start = Buffer.byteLength("Café. Name: ")
  const end = start + Buffer.byteLength("Example Person")
  const result = redactVertexText(text, [{ start, end }])
  assert.equal(result.maskedCount, 2)
  assert.equal(result.text, "Café. Name: [REDACTED], email [REDACTED].")
  assert.throws(() => redactVertexText(text, [{ start: -1, end: 5 }]))
})

test("UTF-8 bounds never cut a multi-byte code point", () => {
  assert.equal(truncateUtf8("a😀b", 4), "a")
  assert.equal(truncateUtf8("a😀b", 5), "a😀")
})

test("pre-existing redaction markers do not inflate the actual detector count", () => {
  const result = redactVertexText("[REDACTED] example@example.test", [])
  assert.equal(result.maskedCount, 1)
  assert.deepEqual(result.redactionSpans, [{ start: 11, end: 21 }])
})

test("embedding chunks are bounded, deterministic and reference actual redacted spans", () => {
  const text = "محتوى 😀 ".repeat(600)
  const excerpt = truncateUtf8(text, MAX_CONTEXT_BYTES)
  const chunks = splitEmbeddingChunks(text)
  assert.ok(chunks.length > 1 && chunks.length <= 4)
  assert.equal(chunks.map((chunk) => chunk.text).join(""), excerpt)
  for (const chunk of chunks) {
    assert.ok(Buffer.byteLength(chunk.text) <= 1600)
    assert.equal(excerpt.slice(chunk.start, chunk.end), chunk.text)
    assert.equal(chunk.hash, contentHash(chunk.text))
  }
  assert.deepEqual(splitEmbeddingChunks(text), chunks)
})

test("embedding document IDs are deterministic and scoped to the owner, file and chunk", () => {
  const id = embeddingDocumentId("owner-a", "file", 0)
  assert.equal(id, embeddingDocumentId("owner-a", "file", 0))
  assert.notEqual(id, embeddingDocumentId("owner-b", "file", 0))
  assert.notEqual(id, embeddingDocumentId("owner-a", "file", 1))
})

test("Vertex endpoints use the correct regional and multi-region host", () => {
  assert.equal(
    vertexEndpoint("project", "us-central1", "gemini-embedding-001", "predict"),
    "https://us-central1-aiplatform.googleapis.com/v1/projects/project/locations/us-central1/publishers/google/models/gemini-embedding-001:predict"
  )
  assert.equal(
    vertexEndpoint("project", "us", "gemini-3.5-flash", "generateContent"),
    "https://aiplatform.us.rep.googleapis.com/v1/projects/project/locations/us/publishers/google/models/gemini-3.5-flash:generateContent"
  )
})
