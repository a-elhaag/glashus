import type { AuditEventData } from "@/lib/queries"

/** Written by the API in `core/mass-change-alert.ts`. */
const MASS_CHANGE_ACTION = "security.mass_change"

const SHOWN_FOR_MS = 7 * 24 * 60 * 60 * 1000

export function isMassChange(event: AuditEventData): boolean {
  return event.action === MASS_CHANGE_ACTION
}

/** The newest mass-change alert of the last week, if there is one. */
export function recentMassChange(
  events: AuditEventData[],
  now: number = Date.now()
): AuditEventData | undefined {
  return events
    .filter(
      (event) =>
        isMassChange(event) && now - Date.parse(event.time) < SHOWN_FOR_MS
    )
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0]
}
