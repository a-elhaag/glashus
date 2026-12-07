"use client"

import {
  Button,
  Chip,
  FileTile,
  PageHead,
} from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { FlaggedFiles } from "@/components/flagged-files"
import { extractExt, formatBytes } from "@/lib/format"
import { useFiles } from "@/lib/queries"

export default function ScanPage() {
  const { data: files = [], isLoading, error } = useFiles({ trashed: false })
  const clean = files.filter((f) => f.scanStatus === "clean")
  const flagged = files.filter((f) => f.scanStatus !== "clean")

  return (
    <div className="app">
      <AppSidebar active="scan" />
      <main className="main">
        <PageHead
          title="Virus scan"
          sub="Files with a virus or in quarantine first, then safe files"
          cta="none"
        />

        {error ? (
          <div role="alert" className="card sm glass">
            {error.message}
          </div>
        ) : null}
        {isLoading ? (
          <div className="card sm muted glass">Loading scan results…</div>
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
            <div className="card pad0 col glass" style={{ gap: 0 }}>
              {clean.map((f) => (
                <div key={f.id} className="row wrap" style={{ padding: 12 }}>
                  <FileTile ext={extractExt(f.name)} size={32} />
                  <div className="col grow" style={{ gap: 2 }}>
                    <span className="sm m ell">{f.name}</span>
                    <span className="xs muted">{formatBytes(f.size)}</span>
                  </div>
                  <Chip label="Clean" tone="clear" icon="check" />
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
          <div className="card sm muted glass">No files yet</div>
        ) : null}
      </main>
    </div>
  )
}
