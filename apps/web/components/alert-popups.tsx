"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { Button, Icon } from "@workspace/ui/components/glashus"
import { useAudit, useFiles } from "@/lib/queries"
import { alertKind, recentAlerts } from "@/lib/security-alerts"

const DISMISSED_KEY = "glashus:dismissed-alerts"
const SCAN_GRACE_MS = 2 * 60_000

/** The same alerts as the Notifications page, popped up bottom right. */
export function AlertPopups() {
  const pathname = usePathname()
  const files = useFiles({ trashed: false })
  const audit = useAudit()
  const [dismissed, setDismissed] = React.useState<string[]>(() => {
    if (typeof window === "undefined") return []
    return JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]")
  })

  const fileAlerts = (files.data ?? [])
    .filter(
      (f) =>
        f.scanStatus === "blocked" ||
        // A file still being scanned is not a warning yet.
        (f.scanStatus === "quarantined" &&
          files.dataUpdatedAt - Date.parse(f.updatedAt) > SCAN_GRACE_MS)
    )
    .map((f) => ({
      id: `${f.id}:${f.scanStatus}`,
      glyph: "warn",
      title:
        f.scanStatus === "blocked" ? "Virus found" : "Stuck in quarantine",
      detail: f.name,
    }))
  const securityAlerts = recentAlerts(audit.data ?? []).map((event) => ({
    id: event.id,
    glyph: alertKind(event)!.glyph,
    title: event.title,
    detail: event.detail,
  }))
  const alerts = [...fileAlerts, ...securityAlerts].filter(
    (a) => !dismissed.includes(a.id)
  )

  if (alerts.length === 0 || pathname === "/notifications") return null

  const dismissAll = () => {
    const next = [...dismissed, ...alerts.map((a) => a.id)]
    sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(next))
    setDismissed(next)
  }

  return (
    <div className="uploads alerts glass-menu col" role="alert">
      <span className="sm m">Alerts</span>
      {alerts.slice(0, 3).map((a) => (
        <div key={a.id} className="row" style={{ gap: 8 }}>
          <Icon glyph={a.glyph} size={16} />
          <div className="col grow" style={{ gap: 0 }}>
            <span className="xs m">{a.title}</span>
            <span className="xs muted ell">{a.detail}</span>
          </div>
        </div>
      ))}
      {alerts.length > 3 ? (
        <span className="xs muted">and {alerts.length - 3} more</span>
      ) : null}
      <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button label="Dismiss" variant="ghost" size="sm" onClick={dismissAll} />
        <Button label="View all" size="sm" href="/notifications" />
      </div>
    </div>
  )
}
