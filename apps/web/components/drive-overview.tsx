"use client"

import Link from "next/link"
import { Button, Icon } from "@workspace/ui/components/glashus"
import { formatBytes, formatShortDate, formatTimeOrDate } from "@/lib/format"
import {
  useAudit,
  useExposure,
  useFiles,
  useMe,
  useShares,
} from "@/lib/queries"

const SOON_MS = 48 * 60 * 60 * 1000

function fileType(mime: string): string {
  if (mime === "application/pdf") return "PDF"
  if (mime.startsWith("image/")) return "Images"
  if (mime.startsWith("video/")) return "Video"
  if (mime.startsWith("audio/")) return "Audio"
  if (mime.startsWith("text/") || mime.includes("document")) return "Documents"
  return "Other"
}

/** Drive home: the numbers, what happened lately and which links are open. */
export function DriveOverview() {
  const me = useMe()
  const files = useFiles({ trashed: false })
  const shares = useShares()
  const audit = useAudit()
  const exposure = useExposure()

  const events = audit.data ?? []
  // Links that still work: not revoked and not past their end date.
  const openLinks = (shares.data ?? []).filter(
    (s) =>
      !s.revokedAt &&
      (!s.expiresAt || Date.parse(s.expiresAt) > shares.dataUpdatedAt)
  )
  const stats = [
    { label: "Files", value: files.data?.length },
    {
      label: "Storage used",
      value: me.data ? formatBytes(me.data.user.bytesUsed) : undefined,
    },
    { label: "Open links", value: shares.data ? openLinks.length : undefined },
    {
      label: "Uploads blocked",
      value: audit.data
        ? events.filter((e) => e.action === "scan.blocked").length
        : undefined,
    },
  ]

  const soon = openLinks.filter(
    (s) =>
      s.expiresAt &&
      Date.parse(s.expiresAt) - shares.dataUpdatedAt < SOON_MS
  )
  const total = files.data?.reduce((sum, f) => sum + f.size, 0) ?? 0
  const byType = Object.entries(
    (files.data ?? []).reduce<Record<string, number>>((sizes, f) => {
      const type = fileType(f.mime)
      sizes[type] = (sizes[type] ?? 0) + f.size
      return sizes
    }, {})
  ).sort((a, b) => b[1] - a[1])

  return (
    <>
      <section
        aria-label="Totals"
        className="grid grid-cols-2 gap-4 lg:grid-cols-4"
      >
        {stats.map((s) => (
          <div key={s.label} className="glass card col" style={{ gap: 4 }}>
            <span className="xs muted">{s.label}</span>
            <span className="h1">{s.value ?? "—"}</span>
          </div>
        ))}
      </section>

      {soon.length > 0 ? (
        <div className="glass card row wrap between" role="status">
          <div className="row grow">
            <Icon glyph="warn" size={18} />
            <span className="sm">
              <span className="m">
                {soon.length === 1
                  ? "1 link ends"
                  : `${soon.length} links end`}{" "}
                within 48 hours:
              </span>{" "}
              {soon.map((s) => s.fileName).join(", ")}
            </span>
          </div>
          <Button label="Manage links" size="sm" href="/sharing" />
        </div>
      ) : null}

      {total > 0 ? (
        <section className="glass card col">
          <h2 className="h2">Storage by file type</h2>
          {byType.map(([type, size]) => (
            <div key={type} className="row">
              <span className="sm" style={{ width: 96 }}>
                {type}
              </span>
              <div className="bar acc grow" aria-hidden="true">
                <i style={{ width: `${(size / total) * 100}%` }} />
              </div>
              <span className="xs muted" style={{ width: 72 }}>
                {formatBytes(size)}
              </span>
            </div>
          ))}
        </section>
      ) : null}

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass card col">
          <div className="row between">
            <h2 className="h2">Recent activity</h2>
            <Link href="/security/activity" className="sm muted">
              View all
            </Link>
          </div>
          {events.slice(0, 5).map((e) => (
            <div key={e.id} className="row between">
              <span className="sm ell grow">{e.title}</span>
              <span className="xs muted">{formatTimeOrDate(e.time)}</span>
            </div>
          ))}
          {!audit.isLoading && events.length === 0 ? (
            <span className="sm muted">Nothing yet</span>
          ) : null}
        </div>

        <div className="glass card col">
          <div className="row between">
            <h2 className="h2">Open share links</h2>
            <Link href="/sharing" className="sm muted">
              Manage
            </Link>
          </div>
          {openLinks.slice(0, 5).map((s) => (
            <div key={s.id} className="row between">
              <span className="sm ell grow">{s.fileName}</span>
              <span className="xs muted">
                {s.expiresAt
                  ? `Ends ${formatShortDate(s.expiresAt)}`
                  : "No end date"}{" "}
                · {s.downloads} downloads
              </span>
            </div>
          ))}
          {!shares.isLoading && openLinks.length === 0 ? (
            <>
              <span className="sm muted">No file is shared right now</span>
              <div>
                <Button label="Share a file" size="sm" href="/sharing/share" />
              </div>
            </>
          ) : null}
        </div>
      </section>

      {exposure.data?.armedCanaries === 0 ? (
        <div className="glass card row wrap between">
          <div className="row grow">
            <Icon glyph="flag" size={18} />
            <div className="col grow" style={{ gap: 2 }}>
              <span className="sm m">No canary files yet</span>
              <span className="xs muted">
                A bait file that warns you when someone opens it
              </span>
            </div>
          </div>
          <Button
            label="Create a canary file"
            size="sm"
            href="/security/canaries"
          />
        </div>
      ) : null}
    </>
  )
}
