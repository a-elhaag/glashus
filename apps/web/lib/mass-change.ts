import type { AuditEventData } from "@/lib/queries"

/** Written by the API in `core/mass-change-alert.ts`. */
const MASS_CHANGE_ACTION = "security.mass_change"

const SHOWN_FOR_MS = 7 * 24 * 60 * 60 * 1000

export function isMassChange(event: AuditEventData): boolean {
  return event.action === MASS_CHANGE_ACTION
}

/** The newest mass-change alert of the last week for each device. */
export function recentMassChanges(
  events: AuditEventData[],
  now: number = Date.now()
): AuditEventData[] {
  const newestFirst = events
    .filter(
      (event) =>
        isMassChange(event) && now - Date.parse(event.time) < SHOWN_FOR_MS
    )
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
  const seen = new Set<string>()
  return newestFirst.filter((event) => {
    if (seen.has(event.target)) return false
    seen.add(event.target)
    return true
  })
}
