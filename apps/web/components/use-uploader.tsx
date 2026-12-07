"use client"

import * as React from "react"
import { uploadFileToGlashus, useInvalidateDrive } from "@/lib/queries"

interface Upload {
  key: string
  name: string
  percent: number
  state: string
}

/** Uploads dropped files one by one and shows them bottom right. */
export function useUploader() {
  const invalidate = useInvalidateDrive()
  const [uploads, setUploads] = React.useState<Upload[]>([])

  const upload = React.useCallback(
    async (files: File[], folderId: string | null) => {
      const batch = files.map((file) => ({ file, key: crypto.randomUUID() }))
      const update = (key: string, percent: number, state: string) =>
        setUploads((list) =>
          list.map((u) => (u.key === key ? { ...u, percent, state } : u))
        )
      setUploads((list) => [
        ...list,
        ...batch.map(({ file, key }) => ({
          key,
          name: file.name,
          percent: 0,
          state: "Waiting",
        })),
      ])

      let clean = 0
      let blocked = 0
      for (const { file, key } of batch) {
        try {
          const res = await uploadFileToGlashus(file, folderId, {
            onProgress: (percent) => update(key, percent, "Uploading"),
            onStage: (stage) => {
              if (stage !== "scanning") return
              update(key, 100, "Scanning")
              invalidate()
            },
          })
          if (res.blockedReason) blocked += 1
          else clean += 1
          update(key, 100, res.blockedReason ? "Blocked" : "Done")
        } catch {
          blocked += 1
          update(key, 100, "Failed")
        }
      }
      invalidate()
      const keys = new Set(batch.map((item) => item.key))
      setTimeout(
        () => setUploads((list) => list.filter((u) => !keys.has(u.key))),
        6000
      )
      return { clean, blocked }
    },
    [invalidate]
  )

  const panel =
    uploads.length > 0 ? (
      <div className="uploads glass-menu col" role="status" aria-live="polite">
        <span className="sm m">Uploads</span>
        {uploads.map((u) => (
          <div key={u.key} className="col" style={{ gap: 4 }}>
            <div className="row between xs">
              <span className="ell">{u.name}</span>
              <span className="muted">
                {u.state === "Uploading" ? `${u.percent}%` : u.state}
              </span>
            </div>
            <div
              className={`bar acc${u.state === "Scanning" ? " busy" : ""}`}
            >
              <i style={{ width: `${u.percent}%` }} />
            </div>
          </div>
        ))}
      </div>
    ) : null

  return { upload, panel }
}
