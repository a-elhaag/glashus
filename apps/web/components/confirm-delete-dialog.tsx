"use client"

import * as React from "react"
import { Button } from "@workspace/ui/components/glashus"

/** Asks before something is deleted for good. Cancel is focused first. */
export function ConfirmDeleteDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string
  message: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  const titleId = React.useId()
  const messageId = React.useId()
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={messageId}
      className="card glass"
      style={{
        width: "min(440px, calc(100% - 32px))",
        margin: "auto",
        padding: 24,
      }}
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
    >
      <div className="col" style={{ gap: 12 }}>
        <h2 id={titleId} className="h2">
          {title}
        </h2>
        <p
          id={messageId}
          className="p muted"
          style={{ overflowWrap: "anywhere" }}
        >
          {message}
        </p>
        <div
          className="row wrap"
          style={{ justifyContent: "flex-end", gap: 8 }}
        >
          <Button label="Cancel" variant="secondary" onClick={onCancel} />
          <Button label={confirmLabel} variant="danger" onClick={onConfirm} />
        </div>
      </div>
    </dialog>
  )
}
