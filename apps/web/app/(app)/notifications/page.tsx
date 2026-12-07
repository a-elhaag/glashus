"use client"

import { Button, Icon, PageHead } from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { FlaggedFiles } from "@/components/flagged-files"
import { formatTimeOrDate } from "@/lib/format"
import { useAudit, useFiles } from "@/lib/queries"
import { alertKind, recentAlerts } from "@/lib/security-alerts"

export default function NotificationsPage() {
  const files = useFiles({ trashed: false })
  const audit = useAudit()

  const waiting = (files.data ?? []).filter((f) => f.scanStatus !== "clean")
  const alerts = recentAlerts(audit.data ?? [])
  const loading = files.isLoading || audit.isLoading
  const error = files.error?.message ?? audit.error?.message

  return (
    <div className="app">
      <AppSidebar active="notifications" />
      <main className="main">
        <PageHead
          title="Notifications"
          sub="Files the scan has not cleared, and security warnings from the last week"
          cta="none"
        />

        {error ? (
          <div role="alert" className="glass card sm">
            {error}
          </div>
        ) : null}

        <FlaggedFiles files={waiting} />

        {alerts.map((alert) => {
          const kind = alertKind(alert)!
          return (
            <div key={alert.id} className="glass card row wrap between">
              <div className="row grow">
                <Icon glyph={kind.glyph} size={18} />
                <div className="col grow" style={{ gap: 2 }}>
                  <span className="sm m">{alert.title}</span>
                  <span className="xs muted">
                    {alert.detail} · {formatTimeOrDate(alert.time)}. If this was
                    not you, {kind.advice}.
                  </span>
                </div>
              </div>
              <Button
                label={kind.action.label}
                size="sm"
                icon={kind.action.icon}
                href={kind.action.href}
              />
            </div>
          )
        })}

        {loading ? (
          <div className="glass card sm muted">Loading notifications…</div>
        ) : !error && waiting.length === 0 && alerts.length === 0 ? (
          <div className="glass card sm muted">No notifications</div>
        ) : null}
      </main>
    </div>
  )
}
