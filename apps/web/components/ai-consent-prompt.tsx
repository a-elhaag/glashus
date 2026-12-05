"use client"

import * as React from "react"
import { Button } from "@workspace/ui/components/glashus"
import { glashusApi } from "@/lib/api"
import { unwrapApi } from "@/lib/queries"

type Folder = { id: string; name: string }
type PendingConsent = { question: string; folders: Folder[] }

/** Confirmation is held only in this request, never persisted as folder consent. */
export function useAiConsentRequest() {
  const [pending, setPending] = React.useState<PendingConsent | null>(null)
  const resolveRef = React.useRef<((confirmed: boolean) => void) | null>(null)
  const inFlight = React.useRef(false)
  const mounted = React.useRef(false)

  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      resolveRef.current?.(false)
      resolveRef.current = null
    }
  }, [])

  const decide = React.useCallback((confirmed: boolean) => {
    const resolve = resolveRef.current
    resolveRef.current = null
    setPending(null)
    resolve?.(confirmed)
  }, [])

  const runWithConsent = React.useCallback(
    async <T extends { confirmationFolders?: Folder[] }>(
      promptLabel: string,
      request: (confirmedFolderIds: string[]) => Promise<T>
    ): Promise<T | null> => {
      if (inFlight.current)
        throw new Error("An AI request is already in progress.")
      inFlight.current = true
      try {
        const response = await request([])
        const folders = response.confirmationFolders ?? []
        if (folders.length === 0) return response
        if (!mounted.current) return null

        const confirmed = await new Promise<boolean>((resolve) => {
          resolveRef.current = resolve
          setPending({ question: promptLabel, folders })
        })
        if (!confirmed || !mounted.current) return null
        const result = await request(folders.map((folder) => folder.id))
        if (result.confirmationFolders?.length)
          throw new Error(
            "The AI consent scope changed. Submit your request again to review the new scope."
          )
        return result
      } finally {
        inFlight.current = false
      }
    },
    []
  )

  const ask = React.useCallback(
    (question: string, folderId: string | null) =>
      runWithConsent(question, async (confirmedFolderIds) =>
        unwrapApi(
          await glashusApi.POST("/v1/ai/ask", {
            body: { question, folderId, confirmedFolderIds },
          })
        )
      ),
    [runWithConsent]
  )

  const suggestName = React.useCallback(
    (fileId: string, fileName: string) =>
      runWithConsent(`Suggest names for ${fileName}`, async (confirmedFolderIds) =>
        unwrapApi(
          await glashusApi.POST("/v1/files/{id}/suggest-name", {
            params: { path: { id: fileId } },
            body: { confirmedFolderIds },
          })
        )
      ),
    [runWithConsent]
  )

  return { ask, suggestName, pending, decide }
}

export function AiConsentPrompt({
  pending,
  onDecision,
}: {
  pending: PendingConsent
  onDecision: (confirmed: boolean) => void
}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  const titleId = React.useId()
  const descriptionId = React.useId()
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="card glass"
      style={{
        width: "min(440px, calc(100% - 32px))",
        margin: "auto",
        padding: 24,
      }}
      onCancel={(event) => {
        event.preventDefault()
        onDecision(false)
      }}
    >
      <div className="col" style={{ gap: 12 }}>
        <h2 id={titleId} className="h2">
          Allow AI for this question?
        </h2>
        <p id={descriptionId} className="p muted">
          Glashus requests permission to read eligible files from these folders.
          This approval applies to this question only.
        </p>
        <div
          className="glass-soft"
          style={{ padding: 12, overflowWrap: "anywhere" }}
        >
          {pending.question}
        </div>
        <ul
          className="col"
          style={{
            gap: 6,
            paddingInlineStart: 20,
            maxHeight: 180,
            overflow: "auto",
          }}
        >
          {pending.folders.map((folder) => (
            <li key={folder.id}>{folder.name}</li>
          ))}
        </ul>
        <div
          className="row wrap"
          style={{ justifyContent: "flex-end", gap: 8 }}
        >
          <Button
            label="Cancel"
            variant="secondary"
            onClick={() => onDecision(false)}
          />
          <Button
            label="Allow once"
            variant="primary"
            onClick={() => onDecision(true)}
          />
        </div>
      </div>
    </dialog>
  )
}
