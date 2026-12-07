"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { PREVIEW_PDF_EXTENSIONS } from "@workspace/schema"
import {
  Button,
  Chip,
  FileTile,
  Icon,
  PageHead,
  Seg,
} from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { AiConsentPrompt, useAiConsentRequest } from "@/components/ai-consent-prompt"
import { AiSourceList, type AiCitation } from "@/components/ai-source-list"
import { glashusApi } from "@/lib/api"
import { extractExt, formatBytes, formatShortDate } from "@/lib/format"
import {
  type FileData,
  type FindingData,
  restoreFileVersion,
  unwrapApi,
  uploadNewFileVersion,
  useFiles,
  useFileVersions,
  useFolders,
  useInvalidateDrive,
  useShares,
} from "@/lib/queries"

type InspectorTab = "Details" | "Access" | "Versions" | "Ask"

type PreviewKind = "image" | "pdf" | "video" | "audio" | "csv" | "text" | "office" | "other"

const OFFICE_EXTS = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp", "rtf"])

function detectPreviewKind(file: FileData): PreviewKind {
  const mime = file.mime.toLowerCase()
  const ext = extractExt(file.name).toLowerCase()
  if (mime.startsWith("image/")) return "image"
  if (mime === "application/pdf" || ext === "pdf") return "pdf"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  if (mime === "text/csv" || ext === "csv") return "csv"
  if (
    OFFICE_EXTS.has(ext) ||
    mime.includes("wordprocessingml") ||
    mime.includes("spreadsheetml") ||
    mime.includes("presentationml") ||
    mime.includes("opendocument") ||
    mime.includes("rtf")
  ) {
    return "office"
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    ["txt", "md", "json", "ts", "tsx", "js", "jsx", "env", "log", "yaml", "yml", "xml", "html", "htm"].includes(
      ext
    )
  ) {
    return "text"
  }
  return "other"
}

function parseCsvRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(0, 40)
    .map((line) => line.split(",").map((cell) => cell.trim()))
}

function ViewerInner() {
  const router = useRouter()
  const params = useSearchParams()
  const paramFileId = params.get("fileId")

  const { data: files = [], isLoading: filesLoading } = useFiles({
    trashed: false,
  })
  const { data: folders = [] } = useFolders()
  const { data: shares = [] } = useShares()
  const invalidate = useInvalidateDrive()
  const { ask: askWithConsent, suggestName: suggestNameWithConsent, pending: pendingConsent, decide: decideConsent } = useAiConsentRequest()

  const [selectedId, setSelectedId] = React.useState<string>(paramFileId ?? "")
  React.useEffect(() => {
    if (paramFileId) setSelectedId(paramFileId)
  }, [paramFileId])

  // Never picked for the user: a preview counts as opening the file, and would
  // set off a canary the user did not choose to open.
  const file = React.useMemo(
    () => files.find((f) => f.id === selectedId) ?? null,
    [files, selectedId]
  )

  const folderName = React.useMemo(() => {
    if (!file?.folderId) return "Drive"
    return folders.find((fld) => fld.id === file.folderId)?.name ?? "Drive"
  }, [file, folders])

  const fileShares = React.useMemo(
    () =>
      file
        ? shares.filter((s) => s.fileId === file.id && !s.revokedAt)
        : [],
    [file, shares]
  )

  const [tab, setTab] = React.useState<InspectorTab>("Details")
  const [zoom, setZoom] = React.useState(100)
  const [rotation, setRotation] = React.useState(0)
  const [fullScreen, setFullScreen] = React.useState(false)
  const [railFilter, setRailFilter] = React.useState("")

  const [inlineUrl, setInlineUrl] = React.useState<string | null>(null)
  const [urlLoading, setUrlLoading] = React.useState(false)
  const [urlError, setUrlError] = React.useState<string | null>(null)
  const [textContent, setTextContent] = React.useState<string | null>(null)
  const [textError, setTextError] = React.useState<string | null>(null)
  // Set when an Office file is being shown as the PDF made from it.
  const [isOfficePdf, setIsOfficePdf] = React.useState(false)
  // A conversion can take a while; only the latest request may update the screen.
  const previewRequestRef = React.useRef(0)

  const [findings, setFindings] = React.useState<FindingData[]>([])
  const [askInput, setAskInput] = React.useState("")
  const [asking, setAsking] = React.useState(false)
  const [suggestingName, setSuggestingName] = React.useState(false)
  const [nameSuggestions, setNameSuggestions] = React.useState<string[]>([])
  const [askHistory, setAskHistory] = React.useState<
    Array<{
      id: string
      role: "user" | "assistant"
      text: string
      consentBlocked?: boolean
      citations?: AiCitation[]
      coverage?: { eligibleFiles: number; searchedFiles: number }
    }>
  >([])

  const [busyAction, setBusyAction] = React.useState<string | null>(null)
  const [toast, setToast] = React.useState<string | null>(null)
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const versionInputRef = React.useRef<HTMLInputElement | null>(null)
  const [versionUploadStage, setVersionUploadStage] = React.useState<
    "idle" | "uploading" | "scanning"
  >("idle")
  const [versionUploadProgress, setVersionUploadProgress] = React.useState(0)
  const [versionError, setVersionError] = React.useState<string | null>(null)

  const {
    data: versions = [],
    isLoading: versionsLoading,
    error: versionsError,
  } = useFileVersions(file?.id ?? null)

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const notify = React.useCallback((msg: string) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    setToast(msg)
    timerRef.current = setTimeout(() => setToast(null), 3200)
  }, [])

  const loadSignedPreview = React.useCallback(async (target: FileData) => {
    const request = ++previewRequestRef.current
    const isStale = () => previewRequestRef.current !== request
    setIsOfficePdf(false)
    if (target.scanStatus !== "clean") {
      setInlineUrl(null)
      setUrlError(
        target.scanStatus === "blocked"
          ? "Preview disabled: file is blocked in quarantine."
          : "File is still scanning in quarantine."
      )
      return
    }
    setUrlLoading(true)
    setUrlError(null)
    setTextContent(null)
    setTextError(null)
    try {
      const ext = extractExt(target.name).toLowerCase()
      if (PREVIEW_PDF_EXTENSIONS.some((type) => type === ext)) {
        // Asked first, so a PDF preview does not also fetch the original.
        const pdf = await glashusApi
          .POST("/v1/files/{id}/preview-pdf", {
            params: { path: { id: target.id } },
          })
          .catch(() => null)
        if (isStale()) return
        if (pdf?.data) {
          setIsOfficePdf(true)
          setInlineUrl(pdf.data.previewUrl)
          return
        }
        // Otherwise carry on to the text preview below.
      }
      const res = unwrapApi(
        await glashusApi.POST("/v1/files/{id}/download-url", {
          params: { path: { id: target.id }, query: { inline: "true" } },
        })
      )
      if (isStale()) return
      setInlineUrl(res.downloadUrl)

      const kind = detectPreviewKind(target)
      if (kind === "office") {
        try {
          const preview = unwrapApi(
            await glashusApi.GET("/v1/files/{id}/preview-text", {
              params: { path: { id: target.id } },
            })
          )
          if (isStale()) return
          setTextContent(
            preview.truncated
              ? `${preview.text}\n\n… [Truncated document preview]`
              : preview.text
          )
        } catch {
          setTextError("Could not extract document preview; download the file to view.")
        }
      } else if (kind === "text" || kind === "csv") {
        try {
          const resp = await fetch(res.downloadUrl)
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status}`)
          }
          const raw = await resp.text()
          setTextContent(
            raw.length > 120000
              ? `${raw.slice(0, 120000)}\n\n… [Truncated inline preview at 120 KB]`
              : raw
          )
        } catch {
          setTextError(
            "Inline text fetch blocked by CORS or unavailable; open the signed URL directly."
          )
        }
      }
    } catch (err) {
      if (isStale()) return
      setInlineUrl(null)
      setUrlError(
        err instanceof Error ? err.message : "Could not obtain signed preview URL."
      )
    } finally {
      if (!isStale()) setUrlLoading(false)
    }
  }, [])

  React.useEffect(() => {
    if (!file) {
      setInlineUrl(null)
      setFindings([])
      return
    }
    setZoom(100)
    setRotation(0)
    setAskHistory([])
    setVersionError(null)
    void loadSignedPreview(file)

    let cancelled = false
    glashusApi
      .GET("/v1/files/{id}/findings", {
        params: { path: { id: file.id } },
      })
      .then((res) => {
        if (!cancelled) setFindings(unwrapApi(res).findings)
      })
      .catch(() => {
        if (!cancelled) setFindings([])
      })
    return () => {
      cancelled = true
    }
  }, [file, loadSignedPreview])

  const handleDownload = async () => {
    if (!file) return
    setBusyAction("download")
    try {
      const res = unwrapApi(
        await glashusApi.POST("/v1/files/{id}/download-url", {
          params: { path: { id: file.id }, query: { inline: "false" } },
        })
      )
      window.open(res.downloadUrl, "_blank", "noopener,noreferrer")
      notify(`Opened 60 s signed download link for ${file.name}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : "Download failed.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleTrash = async () => {
    if (!file) return
    setBusyAction("trash")
    try {
      unwrapApi(
        await glashusApi.PATCH("/v1/files/{id}", {
          params: { path: { id: file.id } },
          body: { trashed: true },
        })
      )
      invalidate()
      notify(`Moved ${file.name} to Trash`)
      router.push("/drive")
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not trash file.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleRevokeShare = async (shareId: string) => {
    setBusyAction(shareId)
    try {
      unwrapApi(
        await glashusApi.DELETE("/v1/shares/{id}", {
          params: { path: { id: shareId } },
        })
      )
      invalidate()
      notify("Revoked share link")
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not revoke link.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleUploadVersion = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const selected = e.target.files?.[0]
    e.target.value = ""
    if (!file || !selected || file.trashedAt) return

    setVersionError(null)
    setVersionUploadProgress(0)
    setVersionUploadStage("uploading")
    try {
      const res = await uploadNewFileVersion(file.id, selected, {
        onStage: setVersionUploadStage,
        onProgress: setVersionUploadProgress,
      })
      if (res.blockedReason) {
        setVersionError(res.blockedReason)
        notify("New version blocked by quarantine scan")
        return
      }
      invalidate()
      void loadSignedPreview(res.file)
      notify(`Uploaded v${res.file.currentVersion} of ${file.name}`)
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not upload new version."
      setVersionError(msg)
      notify(msg)
    } finally {
      setVersionUploadStage("idle")
    }
  }

  const handleRestoreVersion = async (version: number) => {
    if (!file) return
    setBusyAction(`restore-${version}`)
    setVersionError(null)
    try {
      const restored = await restoreFileVersion(file.id, version)
      invalidate()
      void loadSignedPreview(restored)
      notify(`Restored v${version} as v${restored.currentVersion}`)
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not restore version."
      setVersionError(msg)
      notify(msg)
    } finally {
      setBusyAction(null)
    }
  }

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file || !askInput.trim() || asking) return
    if (!file.folderId) {
      notify("Move this file into a folder with AI consent before asking AI.")
      return
    }
    const q = askInput.trim()
    setAskInput("")
    const msgId = `u-${Date.now()}`
    setAskHistory((prev) => [...prev, { id: msgId, role: "user", text: q }])
    setAsking(true)
    try {
      const res = await askWithConsent(q, file.folderId)
      if (!res) {
        setAskHistory((prev) => [...prev, { id: `c-${Date.now()}`, role: "assistant", text: "Request cancelled. No files were sent to AI." }])
        return
      }
      setAskHistory((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: res.consentBlocked
            ? res.consentMessage || res.answer
            : res.answer,
          consentBlocked: res.consentBlocked,
          citations: res.citations,
          coverage: res.coverage,
        },
      ])
    } catch (err) {
      setAskHistory((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          text: err instanceof Error ? err.message : "Could not ask AI.",
        },
      ])
    } finally {
      invalidate()
      setAsking(false)
    }
  }

  React.useEffect(() => {
    setNameSuggestions([])
  }, [file?.id])

  const handleSuggestName = async () => {
    if (!file || suggestingName) return
    if (!file.folderId) {
      notify("Move this file into a folder with AI consent before suggesting names.")
      return
    }
    setSuggestingName(true)
    setNameSuggestions([])
    try {
      const res = await suggestNameWithConsent(file.id, file.name)
      if (!res) {
        notify("Name suggestion cancelled.")
        return
      }
      if (res.consentBlocked) {
        notify(res.consentMessage ?? "AI consent is required for this folder.")
        return
      }
      if (res.suggestions.length === 0) {
        notify("No alternative filename suggestions were found.")
        return
      }
      setNameSuggestions(res.suggestions)
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not suggest names.")
    } finally {
      invalidate()
      setSuggestingName(false)
    }
  }

  const handleApplySuggestedName = async (newName: string) => {
    if (!file || busyAction !== null) return
    setBusyAction("rename")
    try {
      unwrapApi(
        await glashusApi.PATCH("/v1/files/{id}", {
          params: { path: { id: file.id } },
          body: { name: newName },
        })
      )
      setNameSuggestions([])
      invalidate()
      notify(`Renamed file to ${newName}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not rename file.")
    } finally {
      setBusyAction(null)
    }
  }

  const kind = !file ? "other" : isOfficePdf ? "pdf" : detectPreviewKind(file)
  const activeFindings = findings.filter((f) => !f.safe)
  const railFiles = React.useMemo(() => {
    const q = railFilter.trim().toLowerCase()
    return q ? files.filter((item) => item.name.toLowerCase().includes(q)) : files
  }, [files, railFilter])

  return (
    <div className="app" style={{ minHeight: 900 }}>
      <AppSidebar active="drive" />
      <main className="main" style={{ gap: 14 }}>
        <header
          className="glass row wrap between"
          style={{ borderRadius: 16, padding: "10px 14px", gap: 12 }}
        >
          <div className="row" style={{ gap: 10, minWidth: 0, flex: "1 1 240px" }}>
            <Button
              label="Back to folders"
              variant="ghost"
              size="md"
              icon="chevL"
              iconOnly
              href="/drive/folders"
            />
            {file ? (
              <>
                <FileTile
                  ext={extractExt(file.name)}
                  tone={activeFindings.length > 0 ? 2 : 0}
                  size={34}
                />
                <div className="col" style={{ gap: 1, minWidth: 0 }}>
                  <span className="m ell">{file.name}</span>
                  <span className="xs muted ell">
                    {folderName} · {formatBytes(file.size)} · v{file.currentVersion}
                  </span>
                </div>
                {activeFindings.length > 0 ? (
                  <Chip label={`${activeFindings.length} findings`} tone="accent" />
                ) : file.scanStatus === "clean" ? (
                  <Chip label="Clean" tone="clear" icon="check" />
                ) : null}
              </>
            ) : (
              <div className="col" style={{ gap: 1, minWidth: 0 }}>
                <span className="m">File viewer</span>
                <span className="xs muted">Inspect clean files via 60 s signed URLs</span>
              </div>
            )}
          </div>

          {file ? (
            <div className="row wrap" style={{ gap: 6 }}>
              {kind === "image" ? (
                <>
                  <Button
                    label="Zoom out"
                    variant="ghost"
                    icon="zoomOut"
                    iconOnly
                    size="md"
                    onClick={() => setZoom((z) => Math.max(40, z - 20))}
                  />
                  <span className="sm m" style={{ width: 42, textAlign: "center" }}>
                    {zoom}%
                  </span>
                  <Button
                    label="Zoom in"
                    variant="ghost"
                    icon="zoomIn"
                    iconOnly
                    size="md"
                    onClick={() => setZoom((z) => Math.min(200, z + 20))}
                  />
                  <Button
                    label="Rotate"
                    variant="ghost"
                    icon="rotate"
                    iconOnly
                    size="md"
                    onClick={() => setRotation((r) => (r + 90) % 360)}
                  />
                </>
              ) : null}
              <Button
                label={fullScreen ? "Exit full screen" : "Full screen"}
                variant="ghost"
                icon="maximize"
                iconOnly
                size="md"
                onClick={() => setFullScreen((v) => !v)}
              />
              <span
                style={{
                  width: 1,
                  height: 20,
                  background: "rgba(17,17,17,0.1)",
                  margin: "0 4px",
                }}
              />
              <Button
                label={suggestingName ? "Suggesting…" : "Suggest name"}
                variant="ghost"
                icon="sparkle"
                size="md"
                disabled={suggestingName || busyAction !== null || file.scanStatus !== "clean"}
                onClick={() => void handleSuggestName()}
              />
              <Button
                label={urlLoading ? "Refreshing…" : "Refresh link"}
                variant="ghost"
                icon="rotate"
                size="md"
                onClick={() => void loadSignedPreview(file)}
              />
              <Button
                label={busyAction === "download" ? "Preparing…" : "Download"}
                variant="secondary"
                icon="download"
                size="md"
                disabled={busyAction !== null || file.scanStatus !== "clean"}
                onClick={() => void handleDownload()}
              />
              <Button
                label="Share"
                variant="primary"
                icon="share"
                size="md"
                href={`/sharing/share?fileId=${encodeURIComponent(file.id)}`}
              />
            </div>
          ) : null}
        </header>

        {nameSuggestions.length > 0 ? (
          <div className="glass-soft row wrap" style={{ padding: "8px 14px", borderRadius: 14, gap: 8 }}>
            <span className="xs muted">Suggested names:</span>
            {nameSuggestions.map((suggestion) => (
              <Button
                key={suggestion}
                label={suggestion}
                size="sm"
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() => void handleApplySuggestedName(suggestion)}
              />
            ))}
          </div>
        ) : null}

        {filesLoading ? (
          <div className="glass card" style={{ padding: 24 }}>
            <span className="sm muted">Loading files…</span>
          </div>
        ) : files.length === 0 ? (
          <div className="glass card col center" style={{ padding: 40, gap: 10 }}>
            <span className="h2">No files in Drive yet</span>
            <p className="p muted" style={{ margin: 0 }}>
              Upload a file to inspect it in the viewer.
            </p>
            <Button
              label="Upload a file"
              variant="primary"
              icon="upload"
              href="/drive/upload"
            />
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: fullScreen
                ? "minmax(0, 1fr)"
                : "240px minmax(0, 1fr) 340px",
              gap: 14,
              alignItems: "stretch",
              flex: 1,
            }}
          >
            {!fullScreen ? (
              <aside
                className="glass col"
                style={{
                  borderRadius: 20,
                  padding: 12,
                  gap: 6,
                  maxHeight: 720,
                  overflowY: "auto",
                }}
                aria-label="Files"
              >
                <span className="navlabel" style={{ paddingTop: 2 }}>
                  Drive files
                </span>
                <input
                  className="input"
                  value={railFilter}
                  onChange={(e) => setRailFilter(e.target.value)}
                  placeholder="Filter files…"
                  aria-label="Filter files"
                  style={{ height: 32, fontSize: 12.5 }}
                />
                <div className="col" style={{ gap: 2, marginTop: 2 }}>
                  {railFiles.map((item) => {
                    const active = item.id === file?.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(item.id)
                          router.replace(`/viewer?fileId=${encodeURIComponent(item.id)}`)
                        }}
                        className={active ? "glass-soft row" : "row"}
                        style={{
                          border: active
                            ? "1px solid rgba(15,118,110,0.28)"
                            : "1px solid transparent",
                          background: active ? undefined : "transparent",
                          borderRadius: 12,
                          padding: "7px 8px",
                          gap: 8,
                          width: "100%",
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <FileTile
                          ext={extractExt(item.name)}
                          tone={item.findingCount > 0 ? 2 : 0}
                          size={28}
                        />
                        <div className="col" style={{ minWidth: 0, flex: 1 }}>
                          <span className="sm m ell">{item.name}</span>
                          <span className="xs muted">{formatBytes(item.size)}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </aside>
            ) : null}

            <section
              className="glass col center"
              style={{
                minHeight: 620,
                borderRadius: 20,
                padding: 24,
                overflow: "auto",
                background: "rgba(255,255,255,0.35)",
                gap: 12,
              }}
              aria-label="Preview"
            >
              {!file ? (
                <div className="col center" style={{ gap: 10, padding: 40, textAlign: "center" }}>
                  <div className="tile" style={{ width: 56, height: 56, borderRadius: 16 }}>
                    <Icon glyph="file" size={24} />
                  </div>
                  <span className="h2">Choose a file to view</span>
                  <span className="sm muted" style={{ maxWidth: 320 }}>
                    Pick a file from the left rail to open a 60 s signed preview.
                  </span>
                </div>
              ) : urlLoading ? (
                  <div className="col center" style={{ gap: 6 }}>
                    <span className="m">Generating 60 s signed preview…</span>
                    <span className="xs muted">{file.mime}</span>
                  </div>
                ) : urlError || !inlineUrl ? (
                  <div className="col center" style={{ gap: 8, textAlign: "center" }}>
                    <div className="tile">
                      <Icon glyph="warn" size={20} />
                    </div>
                    <span className="m">Preview unavailable</span>
                    <span className="sm muted">
                      {urlError ?? "Signed URL unavailable."}
                    </span>
                  </div>
                ) : kind === "image" ? (
                  <div
                    style={{
                      width: "100%",
                      maxHeight: 540,
                      overflow: "auto",
                      display: "flex",
                      justifyContent: "center",
                      alignItems: "center",
                      padding: 12,
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={inlineUrl}
                      alt={file.name}
                      style={{
                        maxWidth: "100%",
                        maxHeight: 500,
                        borderRadius: 12,
                        transform: `scale(${zoom / 100}) rotate(${rotation}deg)`,
                        transition: "transform 160ms ease",
                      }}
                    />
                  </div>
                ) : kind === "pdf" ? (
                  <div className="col" style={{ width: "100%", height: "100%", gap: 10 }}>
                    <div className="row between" style={{ padding: "0 4px" }}>
                      <Chip label="PDF · 60 s signed stream" tone="neutral" />
                      <Button
                        label="Open in new tab"
                        variant="ghost"
                        size="sm"
                        icon="external"
                        href={inlineUrl}
                      />
                    </div>
                    <iframe
                      src={inlineUrl}
                      title={file.name}
                      style={{
                        width: "100%",
                        height: 600,
                        border: "1px solid var(--line)",
                        borderRadius: 14,
                        background: "#fff",
                        boxShadow: "0 12px 32px rgba(30,32,45,0.12)",
                      }}
                    />
                  </div>
                ) : kind === "video" ? (
                  <video
                    controls
                    src={inlineUrl}
                    style={{
                      width: "100%",
                      maxHeight: 480,
                      borderRadius: 12,
                      background: "#111",
                    }}
                  />
                ) : kind === "audio" ? (
                  <div className="col center" style={{ width: "100%", gap: 14, padding: 24 }}>
                    <div className="tile">
                      <Icon glyph="music" size={22} />
                    </div>
                    <span className="m">{file.name}</span>
                    <audio controls src={inlineUrl} style={{ width: "100%", maxWidth: 420 }} />
                  </div>
                ) : kind === "csv" && textContent !== null ? (
                  <div style={{ width: "100%", overflowX: "auto", maxHeight: 500 }}>
                    <table
                      style={{
                        width: "100%",
                        borderCollapse: "collapse",
                        fontSize: 13,
                      }}
                    >
                      <tbody>
                        {parseCsvRows(textContent).map((row, rIdx) => (
                          <tr
                            key={rIdx}
                            style={{
                              borderBottom: "1px solid var(--line)",
                              fontWeight: rIdx === 0 ? 600 : 400,
                            }}
                          >
                            {row.map((cell, cIdx) => (
                              <td key={cIdx} style={{ padding: "8px 10px" }}>
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (kind === "text" || kind === "csv" || kind === "office") && textContent !== null ? (
                  <pre
                    style={{
                      width: "100%",
                      maxWidth: 780,
                      maxHeight: 560,
                      overflow: "auto",
                      margin: 0,
                      padding: "22px 26px",
                      borderRadius: 12,
                      background: "rgba(255,255,255,0.86)",
                      boxShadow: "0 10px 30px rgba(30,32,45,0.08)",
                      fontFamily: "ui-monospace, monospace",
                      fontSize: 13,
                      lineHeight: 1.6,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {textContent}
                  </pre>
                ) : (
                  <div className="col center" style={{ gap: 10, padding: 24, textAlign: "center" }}>
                    <FileTile ext={extractExt(file.name)} tone={0} size={52} />
                    <span className="m">{file.name}</span>
                    <span className="sm muted">
                      {textError ??
                        `${file.mime} · Inline preview is not rendered for this binary format.`}
                    </span>
                    <Button
                      label="Open signed URL"
                      variant="primary"
                      icon="download"
                      onClick={() => void handleDownload()}
                    />
                  </div>
                )}
              </section>

              {!fullScreen && file ? (
                <aside className="glass col" style={{ borderRadius: 20, padding: 14, gap: 14 }} aria-label="Details">
                <Seg
                  options="Details|Access|Versions|Ask"
                  value={tab}
                  onChange={(val) => {
                    if (
                      val === "Details" ||
                      val === "Access" ||
                      val === "Versions" ||
                      val === "Ask"
                    ) {
                      setTab(val)
                    }
                  }}
                  aria-label="Viewer inspector tabs"
                />

                {tab === "Details" ? (
                  <div className="col" style={{ gap: 12 }}>
                    <div className="row between sm">
                      <span className="muted">Status</span>
                      <Chip
                        label={
                          activeFindings.length > 0
                            ? `${activeFindings.length} finding(s)`
                            : file.scanStatus
                        }
                        tone={activeFindings.length > 0 ? "accent" : "clear"}
                      />
                    </div>
                    <div className="row between sm">
                      <span className="muted">Type</span>
                      <span className="m">{file.mime}</span>
                    </div>
                    <div className="row between sm">
                      <span className="muted">Size</span>
                      <span className="m">{formatBytes(file.size)}</span>
                    </div>
                    <div className="row between sm">
                      <span className="muted">Folder</span>
                      <span className="m">{folderName}</span>
                    </div>
                    <div className="row between sm">
                      <span className="muted">Modified</span>
                      <span className="m">{formatShortDate(file.updatedAt)}</span>
                    </div>
                    {file.sha256 ? (
                      <div className="row between sm">
                        <span className="muted">SHA-256</span>
                        <span
                          className="xs"
                          style={{ fontFamily: "ui-monospace, monospace" }}
                        >
                          {file.sha256.slice(0, 12)}…
                        </span>
                      </div>
                    ) : null}

                    <hr className="hr" />
                    <div className="col" style={{ gap: 8 }}>
                      <Button
                        label="Share safely"
                        variant="primary"
                        icon="share"
                        href={`/sharing/share?fileId=${encodeURIComponent(file.id)}`}
                      />
                      <Button
                        label="Open scan report"
                        variant="secondary"
                        icon="shield"
                        href={`/sharing/scan?fileId=${encodeURIComponent(file.id)}`}
                      />
                      <Button
                        label={
                          busyAction === "trash" ? "Moving…" : "Move to trash"
                        }
                        variant="danger"
                        icon="trash"
                        disabled={busyAction !== null}
                        onClick={() => void handleTrash()}
                      />
                    </div>
                  </div>
                ) : tab === "Access" ? (
                  <div className="col" style={{ gap: 10 }}>
                    <div className="row between">
                      <span className="sm m">
                        Active shares ({fileShares.length})
                      </span>
                      <Link
                        href={`/sharing/share?fileId=${encodeURIComponent(file.id)}`}
                        className="xs m"
                        style={{ color: "var(--accent)" }}
                      >
                        + Share
                      </Link>
                    </div>
                    {fileShares.length === 0 ? (
                      <span className="sm muted">
                        Private. Only you can access this file.
                      </span>
                    ) : (
                      fileShares.map((s) => (
                        <div
                          key={s.id}
                          className="glass-soft col"
                          style={{ padding: 10, borderRadius: 12, gap: 6 }}
                        >
                          <div className="row between">
                            <Chip
                              label={
                                s.audience === "anyone"
                                  ? "Anyone with link"
                                  : s.recipientEmail || "Specific person"
                              }
                              tone={
                                s.audience === "anyone" ? "accent" : "neutral"
                              }
                            />
                            <Button
                              label={busyAction === s.id ? "…" : "Revoke"}
                              size="sm"
                              variant="danger"
                              disabled={busyAction !== null}
                              onClick={() => void handleRevokeShare(s.id)}
                            />
                          </div>
                          <span className="xs muted">
                            {s.downloads} download{s.downloads === 1 ? "" : "s"}
                            {s.hasPin ? " · PIN locked" : ""}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                ) : tab === "Versions" ? (
                  <div className="col" style={{ gap: 10 }}>
                    <div className="row between">
                      <span className="sm m">
                        Versions ({versions.length})
                      </span>
                      {!file.trashedAt ? (
                        <>
                          <input
                            ref={versionInputRef}
                            type="file"
                            aria-label="Upload new version"
                            style={{ display: "none" }}
                            onChange={(e) => void handleUploadVersion(e)}
                          />
                          <Button
                            label={
                              versionUploadStage === "uploading"
                                ? `Uploading ${versionUploadProgress}%`
                                : versionUploadStage === "scanning"
                                  ? "Scanning…"
                                  : "Upload new version"
                            }
                            icon="upload"
                            size="sm"
                            variant="primary"
                            disabled={
                              versionUploadStage !== "idle" ||
                              busyAction !== null
                            }
                            onClick={() => versionInputRef.current?.click()}
                          />
                        </>
                      ) : null}
                    </div>

                    {versionUploadStage !== "idle" ? (
                      <div
                        className="glass-soft col"
                        style={{ padding: 10, borderRadius: 12, gap: 6 }}
                      >
                        <div className="row between xs muted">
                          <span>
                            {versionUploadStage === "uploading"
                              ? "Uploading to quarantine…"
                              : "Scanning for malware & sensitive data…"}
                          </span>
                          <span>
                            {versionUploadStage === "uploading"
                              ? `${versionUploadProgress}%`
                              : "Scanning"}
                          </span>
                        </div>
                        <div
                          style={{
                            height: 4,
                            borderRadius: 999,
                            background: "var(--line)",
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              width: `${
                                versionUploadStage === "scanning"
                                  ? 100
                                  : versionUploadProgress
                              }%`,
                              height: "100%",
                              background: "var(--accent)",
                              transition: "width 140ms ease",
                            }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {versionError ? (
                      <div
                        className="glass-soft col"
                        style={{
                          padding: 10,
                          borderRadius: 12,
                          gap: 4,
                          borderColor: "rgba(217,119,6,0.4)",
                        }}
                      >
                        <span className="xs m">Upload / scan blocked</span>
                        <span className="xs muted">{versionError}</span>
                      </div>
                    ) : null}

                    {versionsLoading ? (
                      <span className="sm muted">Loading versions…</span>
                    ) : versionsError ? (
                      <span className="sm muted">
                        Could not load version history.
                      </span>
                    ) : versions.length === 0 ? (
                      <span className="sm muted">
                        No versions recorded yet.
                      </span>
                    ) : (
                      <div
                        className="col"
                        style={{ gap: 8, maxHeight: 360, overflowY: "auto" }}
                      >
                        {[...versions]
                          .sort((a, b) => b.version - a.version)
                          .map((v) => {
                            const isCurrent =
                              v.version === file.currentVersion
                            const restoring =
                              busyAction === `restore-${v.version}`
                            return (
                              <div
                                key={v.version}
                                className="glass-soft col"
                                style={{
                                  padding: 10,
                                  borderRadius: 12,
                                  gap: 6,
                                }}
                              >
                                <div className="row between">
                                  <div className="row" style={{ gap: 8 }}>
                                    <span className="sm m">v{v.version}</span>
                                    {isCurrent ? (
                                      <Chip label="Current" tone="clear" />
                                    ) : null}
                                  </div>
                                  {!isCurrent && !file.trashedAt ? (
                                    <Button
                                      label={
                                        restoring ? "Restoring…" : "Restore"
                                      }
                                      size="sm"
                                      variant="secondary"
                                      icon="undo"
                                      disabled={
                                        busyAction !== null ||
                                        versionUploadStage !== "idle"
                                      }
                                      onClick={() =>
                                        void handleRestoreVersion(v.version)
                                      }
                                    />
                                  ) : null}
                                </div>
                                <span className="xs muted">
                                  {formatBytes(v.size)} ·{" "}
                                  {formatShortDate(v.createdAt)}
                                </span>
                              </div>
                            )
                          })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="col" style={{ gap: 12, flex: 1 }}>
                    <div
                      className="glass-soft row"
                      style={{ borderRadius: 12, padding: "10px 12px", gap: 8, alignItems: "flex-start" }}
                    >
                      <span style={{ color: "var(--accent)" }}>
                        <Icon glyph="shield" size={16} />
                      </span>
                      <span className="xs muted" style={{ lineHeight: 1.5 }}>
                        Gemini sees files in {folderName}. Sensitive tokens are
                        masked and every read is logged.
                      </span>
                    </div>
                    <div className="col" style={{ gap: 10, maxHeight: 340, overflowY: "auto", flex: 1 }}>
                      {askHistory.length === 0 ? (
                        <span className="sm muted">
                          Ask a question about this document below.
                        </span>
                      ) : (
                        askHistory.map((m) => (
                          <div
                            key={m.id}
                            className={m.role === "user" ? "col" : "glass-soft col"}
                            style={{
                              alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                              maxWidth: m.role === "user" ? "85%" : "94%",
                              padding: "10px 12px",
                              borderRadius:
                                m.role === "user"
                                  ? "14px 14px 4px 14px"
                                  : "14px 14px 14px 4px",
                              background: m.role === "user" ? "var(--ink)" : undefined,
                              color: m.role === "user" ? "#fff" : undefined,
                              gap: 4,
                              borderColor: m.consentBlocked
                                ? "rgba(217,119,6,0.4)"
                                : undefined,
                            }}
                          >
                            <span className="sm" style={{ lineHeight: 1.5 }}>{m.text}</span>
                            {m.coverage ? (
                              <span className="xs muted">
                                Searched {m.coverage.searchedFiles} of {m.coverage.eligibleFiles} eligible files.
                              </span>
                            ) : null}
                            {m.citations ? <AiSourceList citations={m.citations} /> : null}
                            {m.consentBlocked ? (
                              <Link
                                href="/drive/settings#ai-consent"
                                className="xs m"
                                style={{ color: "var(--accent)" }}
                              >
                                Allow AI in Settings
                              </Link>
                            ) : null}
                          </div>
                        ))
                      )}
                    </div>
                    <form onSubmit={handleAsk} className="row" style={{ gap: 8 }}>
                      <input
                        className="input grow"
                        aria-label="Ask about files in this folder"
                        value={askInput}
                        onChange={(e) => setAskInput(e.target.value)}
                        placeholder="Ask about files in this folder…"
                      />
                      <Button
                        label={asking ? "…" : "Send"}
                        icon="send"
                        iconOnly
                        size="md"
                        variant="primary"
                        type="submit"
                        disabled={asking}
                      />
                    </form>
                  </div>
                )}
              </aside>
              ) : null}
            </div>
        )}

        {toast ? (
          <div role="status" aria-live="polite" className="toast">
            <Icon glyph="check" size={14} /> {toast}
          </div>
        ) : null}
        {pendingConsent ? <AiConsentPrompt pending={pendingConsent} onDecision={decideConsent} /> : null}
      </main>
    </div>
  )
}

export default function ViewerPage() {
  return (
    <React.Suspense
      fallback={
        <div className="app" style={{ minHeight: 900 }}>
          <AppSidebar active="drive" />
          <main className="main">
            <div className="glass card" style={{ padding: 24 }}>
              <span className="sm muted">Loading file viewer…</span>
            </div>
          </main>
        </div>
      }
    >
      <ViewerInner />
    </React.Suspense>
  )
}
