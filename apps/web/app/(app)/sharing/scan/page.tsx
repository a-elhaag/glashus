"use client"

import * as React from "react"
import {
  Button,
  Chip,
  FileTile,
  PageHead,
} from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { FlaggedFiles } from "@/components/flagged-files"
import { glashusApi } from "@/lib/api"
import { extractExt, formatBytes } from "@/lib/format"
import { unwrapApi, useFiles, useInvalidateDrive } from "@/lib/queries"

export default function ScanPage() {
  const { data: files = [], isLoading, error } = useFiles({ trashed: false })
  const invalidate = useInvalidateDrive()
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)

  const clean = files
    .filter((f) => f.scanStatus === "clean")
    .sort((a, b) => a.findingCount - b.findingCount)
  const flagged = files.filter((f) => f.scanStatus !== "clean")

  // The API stores "safe" per finding, so this marks each one of the file.
  const markSafe = async (id: string) => {
    setBusyId(id)
    setFailure(null)
    try {
      const { findings } = unwrapApi(
        await glashusApi.GET("/v1/files/{id}/findings", {
          params: { path: { id } },
        })
      )
      for (const finding of findings.filter((f) => !f.safe)) {
        unwrapApi(
          await glashusApi.PATCH("/v1/files/{id}/findings/{findingId}", {
            params: { path: { id, findingId: finding.id } },
            body: { safe: true },
          })
        )
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "Could not mark safe.")
    } finally {
      invalidate()
      setBusyId(null)
    }
  }

  return (
    <div className="app">
      <AppSidebar active="scan" />
      <main className="main">
        <PageHead
          title="Virus scan"
          sub="Files with a virus or in quarantine first, then safe files"
          cta="none"
        />

        {failure || error ? (
          <div role="alert" className="glass card sm">
            {failure ?? error?.message}
          </div>
        ) : null}
        {isLoading ? (
          <div className="glass card sm muted">Loading scan results…</div>
        ) : null}

        {flagged.length > 0 ? (
          <section className="col">
            <h2 className="h2">Needs attention ({flagged.length})</h2>
            <FlaggedFiles files={flagged} />
          </section>
        ) : null}

        {clean.length > 0 ? (
          <section className="col">
            <h2 className="h2">Safe files ({clean.length})</h2>
            <div className="glass card pad0 col" style={{ gap: 0 }}>
              {clean.map((f) => (
                <div key={f.id} className="row wrap" style={{ padding: 12 }}>
                  <FileTile ext={extractExt(f.name)} size={32} />
                  <div className="col grow" style={{ gap: 2 }}>
                    <span className="sm m ell">{f.name}</span>
                    <span className="xs muted">{formatBytes(f.size)}</span>
                  </div>
                  {f.findingCount > 0 ? (
                    <>
                      <Chip
                        label={`No virus · ${f.findingCount} sensitive`}
                        tone="accent"
                      />
                      <Button
                        label={busyId === f.id ? "Marking…" : "Mark safe"}
                        size="sm"
                        icon="check"
                        disabled={busyId !== null}
                        onClick={() => void markSafe(f.id)}
                      />
                    </>
                  ) : (
                    <Chip label="Clean" tone="clear" icon="check" />
                  )}
                  <Button
                    label="View"
                    size="sm"
                    href={`/viewer?fileId=${encodeURIComponent(f.id)}`}
                  />
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {!isLoading && !error && files.length === 0 ? (
          <div className="glass card sm muted">No files yet</div>
        ) : null}
      </main>
    </div>
  )
}
