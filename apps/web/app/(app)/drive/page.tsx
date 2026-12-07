"use client"

import * as React from "react"
import Link from "next/link"
import {
  Button,
  Chip,
  FileTile,
  PageHead,
  Seg,
} from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { DriveOverview } from "@/components/drive-overview"
import { useUploader } from "@/components/use-uploader"
import { useAuth } from "@/components/providers"
import {
  exposureToUi,
  extractExt,
  formatBytes,
  formatShortDate,
} from "@/lib/format"
import { useFiles, useMe } from "@/lib/queries"

export default function DriveHomePage() {
  const { user } = useAuth()
  const meQuery = useMe()
  const filesQuery = useFiles({ trashed: false })

  const [filter, setFilter] = React.useState<"All" | "Shared" | "Flagged">("All")
  const [search, setSearch] = React.useState("")
  const { upload, panel: uploadPanel } = useUploader()
  const [dropping, setDropping] = React.useState(false)

  const displayName =
    meQuery.data?.user.name ||
    user?.displayName ||
    user?.email?.split("@")[0] ||
    "there"
  const files = React.useMemo(() => filesQuery.data ?? [], [filesQuery.data])
  const filteredFiles = React.useMemo(() => {
    const query = search.trim().toLowerCase()
    return files.filter((f) => {
      const isShared = f.exposure !== "private"
      const isFlagged = f.findingCount > 0 || f.scanStatus === "blocked"
      if (filter === "Shared" && !isShared) return false
      if (filter === "Flagged" && !isFlagged) return false
      if (query) {
        const hay = `${f.name} ${f.exposure} ${f.scanStatus}`.toLowerCase()
        if (!hay.includes(query)) return false
      }
      return true
    })
  }, [files, filter, search])

  return (
    <div
      className="app"
      style={{ minHeight: 900 }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDropping(false)
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDropping(false)
        void upload(Array.from(e.dataTransfer.files), null)
      }}
    >
      <AppSidebar active="drive" />
      <main className="main">
        <PageHead
          title={`Welcome, ${displayName}`}
          sub="Here is who can see your files right now."
          cta="Upload"
          ctaIcon="upload"
          ctaHref="/drive/upload"
          searchValue={search}
          onSearchChange={setSearch}
        />

        <DriveOverview />

        <section aria-label="Files" className="col" style={{ gap: 12 }}>
          <div className="row wrap between">
            <h2 className="h2">Recent files</h2>
            <Seg
              options="All|Shared|Flagged"
              value={filter}
              onChange={(val) => {
                if (val === "All" || val === "Shared" || val === "Flagged") {
                  setFilter(val)
                }
              }}
              aria-label="Filter recent files"
            />
          </div>

          <div
            className="glass"
            style={{ overflowX: "auto", borderRadius: 20 }}
          >
            <div style={{ minWidth: 760 }}>
              <div
                className="thead"
                style={{
                  gridTemplateColumns: "2.4fr 1.3fr 1.6fr 1fr 0.7fr 40px",
                }}
              >
                <span>Name</span>
                <span>Visibility</span>
                <span>Findings</span>
                <span>Modified</span>
                <span>Size</span>
                <span />
              </div>

              {filesQuery.isLoading ? (
                <div className="col center muted" style={{ padding: "36px 20px" }}>
                  <span className="sm">Loading your files…</span>
                </div>
              ) : filesQuery.isError ? (
                <div
                  role="alert"
                  className="col center"
                  style={{ padding: "36px 20px", gap: 10 }}
                >
                  <span className="sm">
                    {filesQuery.error instanceof Error
                      ? filesQuery.error.message
                      : "Could not load your files."}
                  </span>
                  <Button
                    label="Retry"
                    size="sm"
                    onClick={() => void filesQuery.refetch()}
                  />
                </div>
              ) : filteredFiles.length > 0 ? (
                filteredFiles.map((f) => {
                  const vis = exposureToUi(f.exposure)
                  const flagged = f.findingCount > 0 || f.scanStatus === "blocked"
                  const findingsText =
                    f.scanStatus === "blocked"
                      ? "Virus found"
                      : f.scanStatus === "quarantined"
                        ? "Scanning…"
                        : f.findingCount > 0
                          ? `${f.findingCount} masked finding${f.findingCount === 1 ? "" : "s"}`
                          : "None"

                  return (
                    <div
                      key={f.id}
                      className="trow"
                      style={{
                        gridTemplateColumns:
                          "2.4fr 1.3fr 1.6fr 1fr 0.7fr 40px",
                      }}
                    >
                      <div className="row" style={{ minWidth: 0 }}>
                        <FileTile
                          ext={extractExt(f.name)}
                          tone={vis.tileTone}
                          size={36}
                        />
                        <Link
                          href={`/viewer?fileId=${encodeURIComponent(f.id)}`}
                          className="ell m"
                        >
                          {f.name}
                        </Link>
                      </div>
                      <div>
                        <Chip label={vis.label} tone={vis.visTone} />
                      </div>
                      <span
                        className="sm"
                        style={{
                          color: flagged ? "var(--accent)" : "var(--ink3)",
                          fontWeight: flagged ? 500 : 400,
                        }}
                      >
                        {findingsText}
                      </span>
                      <span className="sm muted">
                        {formatShortDate(f.updatedAt)}
                      </span>
                      <span className="sm muted">{formatBytes(f.size)}</span>
                      <Button
                        label="Share"
                        variant="ghost"
                        size="sm"
                        icon="share"
                        iconOnly
                        href={`/sharing/share?fileId=${encodeURIComponent(f.id)}`}
                      />
                    </div>
                  )
                })
              ) : (
                <div
                  className="col center muted"
                  style={{ padding: "40px 20px", gap: 10 }}
                >
                  <span className="sm m">
                    {files.length === 0
                      ? "No files in your drive yet."
                      : "No files match this filter."}
                  </span>
                  <span className="xs muted">
                    {files.length === 0
                      ? "Every upload is checked for viruses and sensitive data."
                      : "Switch tabs or clear the search box to see all files."}
                  </span>
                  {files.length === 0 ? (
                    <Button
                      label="Upload your first file"
                      variant="primary"
                      size="sm"
                      icon="upload"
                      href="/drive/upload"
                    />
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </section>

        {dropping ? (
          <div className="drop-hint">Drop to upload to your Drive</div>
        ) : null}
        {uploadPanel}

      </main>
    </div>
  )
}
