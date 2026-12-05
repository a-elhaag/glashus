import { downloadZip } from "client-zip"
import { glashusApi } from "@/lib/api"
import { unwrapApi } from "@/lib/queries"

type SaveFilePicker = (options: {
  suggestedName: string
}) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>> }>

export type ZipExportResult = { added: number; skipped: number }

/**
 * Builds a ZIP of the user's files in the browser, one file at a time. Where the
 * browser allows it, the ZIP streams straight to disk; elsewhere it is held in
 * memory until it is complete.
 */
export async function exportFilesAsZip(
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void
): Promise<ZipExportResult> {
  const filename = `glashus-files-${new Date().toISOString().slice(0, 10)}.zip`
  // Asked first: it needs the click, and cancelling here costs no download cap.
  const picker = (window as { showSaveFilePicker?: SaveFilePicker })
    .showSaveFilePicker
  const handle = picker ? await picker({ suggestedName: filename }) : null

  const plan = unwrapApi(
    await glashusApi.POST("/v1/export/files", { signal })
  )
  if (plan.files.length === 0) {
    return { added: 0, skipped: plan.skippedCount }
  }

  let added = 0
  let skipped = plan.skippedCount

  async function* entries() {
    for (const [index, file] of plan.files.entries()) {
      signal.throwIfAborted()
      onProgress(index, plan.files.length)
      // Asked for just in time, as the URL lasts about a minute.
      const res = await glashusApi.POST("/v1/export/files/{exportId}/url", {
        params: { path: { exportId: plan.exportId } },
        body: { fileId: file.fileId },
        signal,
      })
      // Trashed or changed since the export started.
      if (res.response.status === 409) {
        skipped += 1
        continue
      }
      const content = await fetch(unwrapApi(res).downloadUrl, { signal })
      if (!content.ok) {
        throw new Error(`Could not download ${file.path}`)
      }
      added += 1
      yield { name: file.path, input: content }
    }
  }

  const zip = downloadZip(entries())
  if (handle) {
    await zip.body!.pipeTo(await handle.createWritable(), { signal })
  } else {
    const url = URL.createObjectURL(await zip.blob())
    signal.throwIfAborted()
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = filename
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  return { added, skipped }
}
