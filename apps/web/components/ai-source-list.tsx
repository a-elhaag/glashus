"use client"

import Link from "next/link"
import { Chip } from "@workspace/ui/components/glashus"
import type { components } from "@workspace/sdk"
import { extractExt } from "@/lib/format"

export type AiCitation = components["schemas"]["AskCitation"]

export function AiSourceList({ citations }: { citations: AiCitation[] }) {
  if (citations.length === 0) return null
  return (
    <div className="col" style={{ gap: 6, marginTop: 2 }}>
      <span className="xs muted">SOURCES</span>
      {citations.map((citation) => (
        <Link
          key={`${citation.fileId}-${citation.sourceNumber}`}
          href={`/viewer?fileId=${encodeURIComponent(citation.fileId)}`}
          className="row between glass-soft"
          style={{ padding: "8px 12px", borderRadius: 12, gap: 10 }}
        >
          <div className="col" style={{ minWidth: 0, gap: 2 }}>
            <span className="sm m ell">
              [{citation.sourceNumber}] {citation.fileName}
            </span>
            <span className="xs muted ell">{citation.detail}</span>
            <span
              className="xs muted"
              style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            >
              {citation.excerpt}
            </span>
          </div>
          <Chip label={extractExt(citation.fileName)} tone="neutral" />
        </Link>
      ))}
    </div>
  )
}
