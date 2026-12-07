"use client"

import * as React from "react"
import { Button, Chip, Icon, PageHead } from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { glashusApi } from "@/lib/api"
import { formatBytes } from "@/lib/format"
import type { components } from "@workspace/sdk"
import {
  unwrapApi,
  useCleanup,
  useFiles,
  useInvalidateDrive,
  useMe,
} from "@/lib/queries"

type CleanupSuggestion = components["schemas"]["CleanupSuggestion"]

export default function CleanupPage() {
  const meQuery = useMe()
  const filesQuery = useFiles({ trashed: false })
  const cleanupQuery = useCleanup()
  const files = React.useMemo(() => filesQuery.data ?? [], [filesQuery.data])
  const invalidate = useInvalidateDrive()

  const [dismissedIds, setDismissedIds] = React.useState<string[]>([])
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [toast, setToast] = React.useState<{
    message: string
    undoFileId?: string
  } | null>(null)
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const notify = React.useCallback((msg: string, undoFileId?: string) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    setToast({ message: msg, undoFileId })
    timerRef.current = setTimeout(() => setToast(null), 5000)
  }, [])

  const breakdown = React.useMemo(() => {
    let video = 0
    let images = 0
    let docs = 0
    let other = 0
    for (const f of files) {
      if (f.scanStatus !== "clean") continue
      const m = f.mime.toLowerCase()
      if (m.startsWith("video/")) video += f.size
      else if (m.startsWith("image/")) images += f.size
      else if (
        m.includes("pdf") ||
        m.startsWith("text/") ||
        m.includes("document") ||
        m.includes("sheet")
      ) {
        docs += f.size
      } else {
        other += f.size
      }
    }
    const total = Math.max(1, video + images + docs + other)
    return {
      videoPct: Math.round((video / total) * 100),
      imagesPct: Math.round((images / total) * 100),
      docsPct: Math.round((docs / total) * 100),
      otherPct: Math.round((other / total) * 100),
    }
  }, [files])

  const suggestions = (cleanupQuery.data?.suggestions ?? []).filter(
    (item) => !dismissedIds.includes(item.id)
  )

  const reclaimableBytes = suggestions.reduce(
    (sum, item) => sum + item.reclaimBytes,
    0
  )

  const handleApply = async (item: CleanupSuggestion) => {
    if (busyId !== null) return
    if (
      item.shareId &&
      !window.confirm(
        "Revoke this sharing link? The old link cannot be restored."
      )
    )
      return
    setBusyId(item.id)
    try {
      const latest = await cleanupQuery.refetch({ throwOnError: true })
      if (
        !latest.data?.suggestions.some(
          (candidate) =>
            candidate.id === item.id &&
            candidate.reason === item.reason &&
            candidate.reclaimBytes === item.reclaimBytes &&
            candidate.fileId === item.fileId &&
            candidate.shareId === item.shareId
        )
      ) {
        notify(
          "This suggestion changed. Review the refreshed results before applying it."
        )
        return
      }
      if (item.fileId) {
        unwrapApi(
          await glashusApi.PATCH("/v1/files/{id}", {
            params: { path: { id: item.fileId } },
            body: { trashed: true },
          })
        )
        notify("Moved file to Trash", item.fileId)
      } else if (item.shareId) {
        unwrapApi(
          await glashusApi.DELETE("/v1/shares/{id}", {
            params: { path: { id: item.shareId } },
          })
        )
        notify(`Revoked permanent share link`)
      }
      invalidate()
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.")
    } finally {
      setBusyId(null)
    }
  }

  const handleUndo = async (fileId: string) => {
    if (busyId !== null) return
    setBusyId(fileId)
    try {
      unwrapApi(
        await glashusApi.POST("/v1/files/{id}/restore", {
          params: { path: { id: fileId } },
        })
      )
      notify("Restored file from Trash")
      invalidate()
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "Could not restore file. Open Trash to try again."
      )
    } finally {
      setBusyId(null)
    }
  }

  const user = meQuery.data?.user
  const isLoading =
    cleanupQuery.isPending || meQuery.isPending || filesQuery.isPending
  const error = cleanupQuery.error ?? meQuery.error ?? filesQuery.error

  return (
    <div className="app" style={{ minHeight: 900, position: "relative" }}>
      <AppSidebar active="cleanup" />
      <main className="main">
        <PageHead
          title="Cleanup"
          sub="Review duplicate and stale files, blocked uploads, and permanent share links. Nothing is removed automatically."
          cta="Trash"
          ctaIcon="trash"
          ctaHref="/drive/trash"
        />

        <div className="card col glass" style={{ gap: 14 }}>
          <div className="row between wrap" style={{ gap: 8 }}>
            <h2 className="h2">
              {user
                ? `${formatBytes(user.bytesUsed)} of ${formatBytes(user.storageQuotaBytes)} used`
                : "Storage usage unavailable"}
            </h2>
            <span className="sm muted">
              {cleanupQuery.data && !cleanupQuery.isError
                ? `${formatBytes(reclaimableBytes)} potentially reclaimable after permanent removal`
                : "Cleanup estimates pending"}
            </span>
          </div>
          {filesQuery.data && !filesQuery.isError ? (
            <>
              <div className="bar" style={{ height: 12, display: "flex" }}>
                <i
                  style={{
                    width: `${breakdown.videoPct}%`,
                    background: "var(--ink)",
                    display: "block",
                    height: "100%",
                  }}
                />
                <i
                  style={{
                    width: `${breakdown.imagesPct}%`,
                    background: "var(--accent)",
                    display: "block",
                    height: "100%",
                  }}
                />
                <i
                  style={{
                    width: `${breakdown.docsPct}%`,
                    background: "rgba(17,17,17,0.45)",
                    display: "block",
                    height: "100%",
                  }}
                />
                <i
                  style={{
                    width: `${breakdown.otherPct}%`,
                    background: "rgba(17,17,17,0.18)",
                    display: "block",
                    height: "100%",
                  }}
                />
              </div>
              <div className="row wrap xs muted" style={{ gap: 18 }}>
                <span>Active clean files:</span>
                <span>Video {breakdown.videoPct}%</span>
                <span>Images {breakdown.imagesPct}%</span>
                <span>Documents {breakdown.docsPct}%</span>
                <span>Other {breakdown.otherPct}%</span>
              </div>
            </>
          ) : (
            <span className="xs muted">Storage breakdown unavailable.</span>
          )}
        </div>

        {cleanupQuery.data &&
        cleanupQuery.data.unverifiedCandidates > 0 &&
        !cleanupQuery.isError ? (
          <div
            className="card row wrap glass"
            role="status"
            style={{ gap: 10 }}
          >
            <Icon glyph="warn" size={18} />
            <span className="sm muted">
              {cleanupQuery.data.unverifiedCandidates} potential duplicate
              file(s) could not be verified against storage. They are not
              recommended as duplicates.
            </span>
          </div>
        ) : null}

        {error ? (
          <div
            className="card col glass"
            role="alert"
            style={{ padding: 24, gap: 12 }}
          >
            <span>{error.message}</span>
            <Button
              label="Retry"
              size="sm"
              onClick={() => {
                void cleanupQuery.refetch()
                void filesQuery.refetch()
                void meQuery.refetch()
              }}
            />
          </div>
        ) : isLoading ? (
          <div className="card glass" style={{ padding: 24 }}>
            <span className="sm muted">Analyzing Drive usage…</span>
          </div>
        ) : suggestions.length === 0 ? (
          <div
            className="card col center glass"
            style={{ padding: "36px 24px", gap: 10 }}
          >
            <div className="tile n">
              <Icon glyph="check" size={20} />
            </div>
            <span className="m">Your Drive looks tidy</span>
            <span className="sm muted">
              No undismissed cleanup suggestions based on the available records.
            </span>
            {dismissedIds.length > 0 ? (
              <Button
                label="Show dismissed items"
                variant="secondary"
                size="sm"
                icon="rotate"
                onClick={() => setDismissedIds([])}
              />
            ) : null}
          </div>
        ) : (
          <div className="col" style={{ gap: 12 }}>
            {suggestions.map((item) => (
              <div
                key={item.id}
                className="card row wrap between glass"
                style={{ gap: 14 }}
              >
                <div className="col" style={{ gap: 4, flex: "1 1 280px" }}>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <span className="m">{item.title}</span>
                    {item.reclaimBytes > 0 ? (
                      <Chip
                        label={formatBytes(item.reclaimBytes)}
                        tone="clear"
                      />
                    ) : (
                      <Chip
                        label={
                          item.kind === "blocked"
                            ? "No counted storage"
                            : "Exposure hygiene"
                        }
                        tone="accent"
                      />
                    )}
                  </div>
                  <span className="sm muted">{item.reason}</span>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <Button
                    label="Dismiss"
                    size="sm"
                    variant="ghost"
                    disabled={busyId !== null}
                    onClick={() =>
                      setDismissedIds((prev) => [...prev, item.id])
                    }
                  />
                  <Button
                    label={busyId === item.id ? "Applying…" : item.actionLabel}
                    size="sm"
                    variant={item.kind === "duplicate" ? "secondary" : "danger"}
                    disabled={busyId !== null}
                    onClick={() => void handleApply(item)}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {toast ? (
          <div role="status" aria-live="polite" className="toast">
            <span>{toast.message}</span>
            {toast.undoFileId ? (
              <Button
                label="Undo"
                size="sm"
                disabled={busyId !== null}
                onClick={() => void handleUndo(toast.undoFileId!)}
              />
            ) : null}
          </div>
        ) : null}
      </main>
    </div>
  )
}
