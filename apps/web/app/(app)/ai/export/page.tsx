"use client"

import * as React from "react"
import {
  Button,
  Chip,
  Icon,
  PageHead,
  Seg,
} from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { glashusApi } from "@/lib/api"
import { formatBytes } from "@/lib/format"
import {
  unwrapApi,
  useFiles,
  useFolders,
  useInvalidateDrive,
} from "@/lib/queries"
import type { components } from "@workspace/sdk"
import {
  MAX_EXPORT_FILES as MAX_FILES,
  MAX_EXPORT_FILE_BYTES as MAX_FILE_BYTES,
  MAX_EXPORT_BYTES as MAX_TOTAL_BYTES,
} from "@workspace/schema"

type ExportResult = components["schemas"]["SafeExportResponse"]
type RestoreResult = components["schemas"]["RestoreExportResponse"]
const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "csv",
  "json",
  "env",
  "log",
  "yaml",
  "yml",
  "xml",
  "ts",
  "tsx",
  "js",
  "jsx",
  "py",
  "sql",
  "html",
  "css",
])

function isTextFile(name: string, mime: string) {
  return (
    [
      "text/",
      "application/json",
      "application/xml",
      "application/javascript",
      "application/x-sh",
      "application/csv",
    ].some((prefix) => mime.toLowerCase().startsWith(prefix)) ||
    TEXT_EXTENSIONS.has(name.split(".").pop()?.toLowerCase() ?? "")
  )
}

function download(text: string, filename: string, mime: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: `${mime};charset=utf-8` })
  )
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export default function ExportPage() {
  const filesQuery = useFiles({ trashed: false })
  const foldersQuery = useFolders()
  const invalidate = useInvalidateDrive()
  const [scope, setScope] = React.useState("")
  const [selected, setSelected] = React.useState<string[]>([])
  const [result, setResult] = React.useState<ExportResult | null>(null)
  const [format, setFormat] = React.useState<"JSON" | "Text">("Text")
  const [restoreId, setRestoreId] = React.useState("")
  const [restoreInput, setRestoreInput] = React.useState("")
  const [restored, setRestored] = React.useState<RestoreResult | null>(null)
  const [busy, setBusy] = React.useState<"export" | "restore" | null>(null)
  const [notice, setNotice] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const folders = foldersQuery.data ?? []
  const files = filesQuery.data ?? []
  const folderMap = new Map(folders.map((folder) => [folder.id, folder]))
  const scopedFiles = files.filter((file) => !scope || file.folderId === scope)
  const eligible = scopedFiles.filter(
    (file) =>
      file.scanStatus === "clean" &&
      file.size <= MAX_FILE_BYTES &&
      isTextFile(file.name, file.mime) &&
      (file.folderId === null ||
        (folderMap.has(file.folderId) && !folderMap.get(file.folderId)?.vault))
  )
  const chosen = eligible.filter((file) => selected.includes(file.id))
  const selectedBytes = chosen.reduce((total, file) => total + file.size, 0)
  const ready =
    !filesQuery.isPending &&
    !foldersQuery.isPending &&
    !filesQuery.isError &&
    !foldersQuery.isError
  const canExport =
    ready &&
    chosen.length > 0 &&
    chosen.length === selected.length &&
    chosen.length <= MAX_FILES &&
    selectedBytes <= MAX_TOTAL_BYTES &&
    busy === null

  const toggle = (id: string) => {
    setResult(null)
    setNotice(null)
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  const create = async () => {
    if (!canExport) return
    setBusy("export")
    setError(null)
    setNotice(null)
    setResult(null)
    setRestored(null)
    try {
      const response = unwrapApi(
        await glashusApi.POST("/v1/ai-safe-export", {
          body: { fileIds: chosen.map((file) => file.id) },
        })
      )
      setResult(response)
      setRestoreId(response.exportId)
      invalidate()
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Export failed. No unchecked content was returned."
      )
    } finally {
      setBusy(null)
    }
  }

  const safeText = result
    ? format === "JSON"
      ? JSON.stringify(
          { exportId: result.exportId, documents: result.documents },
          null,
          2
        )
      : `Glashus tokenized export ${result.exportId}\n\n${result.documents.map((doc) => `--- ${doc.label} ---\n${doc.text}`).join("\n\n")}`
    : ""

  const restore = async () => {
    if (!restoreId.trim() || !restoreInput.trim() || busy) return
    setBusy("restore")
    setError(null)
    setNotice(null)
    setRestored(null)
    try {
      const response = unwrapApi(
        await glashusApi.POST("/v1/ai-safe-export/restore", {
          body: { exportId: restoreId.trim(), text: restoreInput },
        })
      )
      setRestored(response)
      invalidate()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Restore failed.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="app" style={{ minHeight: 900 }}>
      <AppSidebar active="export" />
      <main className="main">
        <PageHead
          title="AI-safe export"
          sub="Create a tokenized copy for external AI tools, then restore detected values privately."
          cta="Settings"
          ctaIcon="sliders"
          ctaHref="/drive/settings"
        />
        <div className="card glass" style={{ padding: 16 }}>
          <p className="p muted" style={{ margin: 0 }}>
            Selected text is inspected by Google Cloud Sensitive Data
            Protection. No Gemini call is made. Detection can miss sensitive
            information; always review the tokenized copy before sharing it.
            Original filenames and file metadata are not exported.
          </p>
        </div>
        {error ? (
          <div className="card glass" role="alert">
            <Icon glyph="warn" size={16} /> {error}
          </div>
        ) : null}
        {notice ? (
          <div className="card glass" role="status">
            {notice}
          </div>
        ) : null}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
            gap: 16,
            alignItems: "start",
          }}
        >
          <section className="card col glass" style={{ gap: 14 }}>
            <h2 className="h2">Choose what to export</h2>
            <label className="xs muted" htmlFor="export-scope">
              Folder scope
            </label>
            <select
              id="export-scope"
              className="input"
              value={scope}
              disabled={busy !== null}
              onChange={(event) => {
                setScope(event.target.value)
                setSelected([])
                setResult(null)
              }}
            >
              <option value="">All Drive</option>
              {folders
                .filter((folder) => !folder.vault)
                .map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
            </select>
            <p className="xs muted">
              Choose up to 8 clean UTF-8 text files, 64 KiB each and 256 KiB
              total. Vault, binary, Office and PDF files are not supported by
              this export.
            </p>
            {!ready ? (
              <p className="sm muted">
                {filesQuery.isError || foldersQuery.isError
                  ? "Could not load eligible files."
                  : "Loading files…"}
              </p>
            ) : eligible.length === 0 ? (
              <p className="sm muted">No eligible files in this scope.</p>
            ) : (
              <div
                className="col"
                style={{ gap: 6, maxHeight: 250, overflow: "auto" }}
              >
                {eligible.map((file) => (
                  <label
                    key={file.id}
                    className="row between glass-soft"
                    style={{ padding: 10, borderRadius: 10, gap: 8 }}
                  >
                    <span className="row" style={{ minWidth: 0, gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={selected.includes(file.id)}
                        disabled={busy !== null}
                        onChange={() => toggle(file.id)}
                      />
                      <span className="sm ell">{file.name}</span>
                    </span>
                    <span className="xs muted">{formatBytes(file.size)}</span>
                  </label>
                ))}
              </div>
            )}
            {ready ? (
              <div className="row wrap" style={{ gap: 8 }}>
                <Chip label={`${chosen.length} selected`} tone="clear" />
                <Chip label={formatBytes(selectedBytes)} tone="neutral" />
                <Chip
                  label={`${scopedFiles.length - eligible.length} excluded`}
                  tone="neutral"
                />
              </div>
            ) : null}
            {chosen.length > MAX_FILES || selectedBytes > MAX_TOTAL_BYTES ? (
              <span className="sm" role="alert">
                Selection exceeds the export limit. Remove some files.
              </span>
            ) : null}
            <Button
              label={busy === "export" ? "Inspecting…" : "Inspect and tokenize"}
              variant="primary"
              icon="shield"
              disabled={!canExport}
              onClick={() => void create()}
            />
          </section>
          <section className="card col glass" style={{ gap: 12 }}>
            <div className="row between wrap">
              <h2 className="h2">Tokenized preview</h2>
              {result ? (
                <Chip
                  label={`${result.maskedCount} values tokenized`}
                  tone="clear"
                />
              ) : null}
            </div>
            {result ? (
              <>
                <Seg
                  options="Text|JSON"
                  value={format}
                  onChange={(value) => {
                    if (value === "Text" || value === "JSON") setFormat(value)
                  }}
                  aria-label="Export format"
                />
                <pre
                  className="glass-soft"
                  style={{
                    padding: 14,
                    margin: 0,
                    maxHeight: 400,
                    overflow: "auto",
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                  }}
                >
                  {safeText}
                </pre>
                <p className="xs muted">
                  Export ID: {result.exportId}. Keep it to restore tokens later.
                  The private references stay in Glashus; restoration requires
                  unchanged, accessible original files.
                </p>
                <div className="row wrap" style={{ gap: 8 }}>
                  <Button
                    label="Download tokenized copy"
                    variant="primary"
                    icon="download"
                    onClick={() =>
                      download(
                        safeText,
                        `glashus-tokenized.${format === "JSON" ? "json" : "txt"}`,
                        format === "JSON" ? "application/json" : "text/plain"
                      )
                    }
                  />
                  <Button
                    label="Copy tokenized text"
                    icon="copy"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(safeText)
                        setNotice("Tokenized copy copied.")
                      } catch {
                        setError("Clipboard is unavailable.")
                      }
                    }}
                  />
                </div>
              </>
            ) : (
              <p className="sm muted">
                Select files and run inspection. Only the inspected tokenized
                text appears here.
              </p>
            )}
          </section>
        </div>
        <section className="card col glass" style={{ gap: 12 }}>
          <h2 className="h2">Restore from token map</h2>
          <p className="p muted">
            Paste token-bearing plain text returned by an external tool and the
            export ID. Restored text contains original sensitive values; keep it
            private.
          </p>
          <label htmlFor="restore-id" className="xs muted">
            Export ID
          </label>
          <input
            id="restore-id"
            className="input"
            value={restoreId}
            disabled={busy !== null}
            onChange={(event) => {
              setRestoreId(event.target.value)
              setRestored(null)
            }}
          />
          <label htmlFor="restore-text" className="xs muted">
            Tokenized text
          </label>
          <textarea
            id="restore-text"
            className="input"
            rows={6}
            value={restoreInput}
            disabled={busy !== null}
            onChange={(event) => {
              setRestoreInput(event.target.value)
              setRestored(null)
            }}
          />
          <div className="row wrap" style={{ gap: 8 }}>
            <Button
              label={busy === "restore" ? "Restoring…" : "Restore privately"}
              variant="primary"
              disabled={
                busy !== null || !restoreId.trim() || !restoreInput.trim()
              }
              onClick={() => void restore()}
            />
            <Button
              label="Clear restore data"
              disabled={busy !== null}
              onClick={() => {
                setRestoreInput("")
                setRestored(null)
              }}
            />
          </div>
          {restored ? (
            <>
              <Chip
                label={`${restored.restoredCount} occurrences restored`}
                tone="accent"
              />
              <pre
                className="glass-soft"
                style={{
                  padding: 14,
                  maxHeight: 300,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {restored.text}
              </pre>
              <Button
                label="Download private restored text"
                icon="download"
                onClick={() =>
                  download(
                    restored.text,
                    "glashus-restored-private.txt",
                    "text/plain"
                  )
                }
              />
            </>
          ) : null}
        </section>
      </main>
    </div>
  )
}
