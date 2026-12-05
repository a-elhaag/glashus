import type { AskCitation } from "@workspace/schema"
import type { EmbeddingChunk } from "./embeddings.js"
import type { PendingAiRead } from "./consent.js"
import { isEmbeddingVector } from "./vertex.js"

export type RetrievalCandidate = {
  chunk: EmbeddingChunk
  vector: number[]
  read: PendingAiRead
  folderName: string
  redactionSpans: { start: number; end: number }[]
}

export function rankEvidence(
  query: number[],
  candidates: RetrievalCandidate[],
  limit = 6
): RetrievalCandidate[] {
  if (!isEmbeddingVector(query)) throw new Error("Invalid query vector")
  const norm = Math.hypot(...query)
  if (norm === 0) throw new Error("Invalid query vector")
  return candidates
    .map((candidate) => {
      if (!isEmbeddingVector(candidate.vector))
        throw new Error("Invalid evidence vector")
      const denominator = norm * Math.hypot(...candidate.vector)
      const similarity =
        query.reduce(
          (sum, value, index) => sum + value * candidate.vector[index]!,
          0
        ) / denominator
      if (!Number.isFinite(similarity))
        throw new Error("Invalid vector similarity")
      return { candidate, similarity }
    })
    .sort(
      (a, b) =>
        b.similarity - a.similarity ||
        a.candidate.read.fileId.localeCompare(b.candidate.read.fileId) ||
        a.candidate.chunk.index - b.candidate.chunk.index
    )
    .slice(0, limit)
    .map(({ candidate }) => candidate)
}

/** Generation logs one real read per distinct file, with only the selected spans. */
export function evidenceReads(selected: RetrievalCandidate[]): PendingAiRead[] {
  const groups = new Map<string, { read: PendingAiRead; spans: Set<number> }>()
  for (const item of selected) {
    const group = groups.get(item.read.fileId) ?? {
      read: { ...item.read, sentChars: 0, maskedCount: 0 },
      spans: new Set<number>(),
    }
    group.read.sentChars += item.chunk.text.length
    for (const span of item.redactionSpans)
      if (span.start < item.chunk.end && span.end > item.chunk.start)
        group.spans.add(span.start)
    group.read.maskedCount = group.spans.size
    groups.set(item.read.fileId, group)
  }
  return [...groups.values()].map(({ read }) => read)
}

export const INSUFFICIENT_EVIDENCE = "INSUFFICIENT_EVIDENCE"

/** The model can reference only server-assigned source labels. Never fabricate citations. */
export function resolveCitations(
  answer: string,
  selected: RetrievalCandidate[]
): { answer: string; citations: AskCitation[] } {
  if (answer.trim() === INSUFFICIENT_EVIDENCE)
    return {
      answer:
        "I couldn't find enough evidence in the selected file excerpts to answer that question.",
      citations: [],
    }
  const markers = [...answer.matchAll(/\[(\s*\d[^\]\r\n]*)\]/g)]
  if (markers.some((match) => !/^[1-9]\d*$/.test(match[1]!))) {
    throw new Error("Invalid source label format")
  }
  const labels = markers.map((match) => Number(match[1]))
  if (
    labels.length === 0 ||
    labels.some(
      (label) =>
        !Number.isSafeInteger(label) || label < 1 || label > selected.length
    )
  )
    throw new Error("Missing or invalid source citations")
  const citations = [...new Set(labels)]
    .sort((a, b) => a - b)
    .map((sourceNumber) => {
      const item = selected[sourceNumber - 1]!
      return {
        sourceNumber,
        fileId: item.read.fileId,
        fileName: item.read.fileName,
        detail: `${item.folderName} · v${item.read.sourceVersion ?? "?"} · excerpt ${item.chunk.index + 1}`,
        excerpt: item.chunk.text,
      }
    })
  return { answer, citations }
}
