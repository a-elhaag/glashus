// Decides whether the deletes and moves made from one device are a mass change.
// It reads nothing and writes nothing: callers supply the history.

// Product policy values, not measured ones.
export const MASS_CHANGE_FILE_THRESHOLD = 20
export const MASS_CHANGE_WINDOW_MS = 5 * 60 * 1000
export const NEW_DEVICE_AGE_MS = 24 * 60 * 60 * 1000

/** One delete or move request. */
export interface FileChange {
  deviceId: string
  /** Milliseconds since the epoch. */
  time: number
  /** Emptying the trash is one request that changes many files. */
  fileCount: number
}

export interface MassChangeInput {
  changes: FileChange[]
  deviceId: string
  /** When this device was first seen, or null if it never was. */
  deviceFirstSeen: number | null
  now: number
}

export interface MassChangeResult {
  flagged: boolean
  /** Files this device deleted or moved within the window. */
  fileCount: number
}

export function isNewDevice(firstSeen: number | null, now: number): boolean {
  return firstSeen === null || now - firstSeen < NEW_DEVICE_AGE_MS
}

export function detectMassChange({
  changes,
  deviceId,
  deviceFirstSeen,
  now,
}: MassChangeInput): MassChangeResult {
  const fileCount = changes
    .filter(
      (change) =>
        change.deviceId === deviceId &&
        change.time <= now &&
        now - change.time <= MASS_CHANGE_WINDOW_MS
    )
    .reduce((total, change) => total + change.fileCount, 0)

  return {
    flagged:
      fileCount >= MASS_CHANGE_FILE_THRESHOLD &&
      isNewDevice(deviceFirstSeen, now),
    fileCount,
  }
}
