import type { AuditEventData } from "@/lib/queries"

interface AlertKind {
  glyph: string
  /** What the user should do about it. */
  advice: string
  action: { label: string; icon: string; href: string }
}

/** The audit actions that are warnings, by the name the API writes. */
const ALERT_KINDS: Record<string, AlertKind> = {
  // `core/mass-change-alert.ts`
  "security.mass_change": {
    glyph: "warn",
    advice: "secure your account and restore files from Trash",
    action: { label: "Open Trash", icon: "trash", href: "/drive/trash" },
  },
  // `core/canary.ts`
  "canary.trigger": {
    glyph: "flag",
    advice: "secure your account and check your share links",
    action: { label: "Open Canaries", icon: "flag", href: "/security/canaries" },
  },
}

const SHOWN_FOR_MS = 7 * 24 * 60 * 60 * 1000

export function alertKind(event: AuditEventData): AlertKind | undefined {
  return Object.hasOwn(ALERT_KINDS, event.action)
    ? ALERT_KINDS[event.action]
    : undefined
}

/**
 * The warnings of the last week, newest first: one for each device with a mass
 * change and one for each canary that was opened.
 */
export function recentAlerts(
  events: AuditEventData[],
  now: number = Date.now()
): AuditEventData[] {
  const newestFirst = events
    .filter(
      (event) =>
        alertKind(event) && now - Date.parse(event.time) < SHOWN_FOR_MS
    )
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
  const seen = new Set<string>()
  return newestFirst.filter((event) => {
    // The target is the device or the canary.
    if (seen.has(event.target)) return false
    seen.add(event.target)
    return true
  })
}
