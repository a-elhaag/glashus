"use client"

import * as React from "react"
import { Button, Icon } from "@workspace/ui/components/glashus"
import { glashusApi } from "@/lib/api"
import { formatTimeOrDate } from "@/lib/format"
import { type FileData, unwrapApi, useInvalidateDrive } from "@/lib/queries"

/** Files the virus scan has not cleared. The only thing to do is trash them. */
export function FlaggedFiles({ files }: { files: FileData[] }) {
  const invalidate = useInvalidateDrive()
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)

  const trash = async (id: string) => {
    setBusyId(id)
    setFailure(null)
    try {
      unwrapApi(
        await glashusApi.PATCH("/v1/files/{id}", {
          params: { path: { id } },
          body: { trashed: true },
        })
      )
      invalidate()
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "Could not trash file.")
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      {failure ? (
        <div role="alert" className="glass card sm">
          {failure}
        </div>
      ) : null}
      {files.map((f) => (
        <div key={f.id} className="glass card row wrap between">
          <div className="row grow">
            <Icon glyph="warn" size={18} />
            <div className="col grow" style={{ gap: 2 }}>
              <span className="sm m ell">{f.name}</span>
              <span className="xs muted">
                {f.scanStatus === "blocked"
                  ? "Virus found. This file cannot be opened or shared."
                  : "In quarantine. If it stays here, the upload did not finish: remove it and upload again."}{" "}
                {formatTimeOrDate(f.updatedAt)}
              </span>
            </div>
          </div>
          <Button
            label={busyId === f.id ? "Moving…" : "Move to Trash"}
            size="sm"
            icon="trash"
            disabled={busyId !== null}
            onClick={() => void trash(f.id)}
          />
        </div>
      ))}
    </>
  )
}
