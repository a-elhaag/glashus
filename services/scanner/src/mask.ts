// Turns a detected value into something safe to store. The result is the only
// form of the value that may leave memory.

export type SensitiveKind =
  "iban" | "national-id" | "credit-card" | "api-key" | "secret"

const HIDDEN = "••••"

/** Fewest characters that must stay hidden, or nothing is shown at all. */
const MIN_HIDDEN = 6

const VISIBLE: Record<SensitiveKind, { head: number; tail: number }> = {
  iban: { head: 4, tail: 4 },
  "national-id": { head: 0, tail: 4 },
  "credit-card": { head: 0, tail: 4 },
  "api-key": { head: 4, tail: 4 },
  // Passwords, tokens and private keys: any part of them helps an attacker.
  secret: { head: 0, tail: 0 },
}

export function maskValue(kind: SensitiveKind, raw: string): string {
  const { head, tail } = VISIBLE[kind]
  const value = raw.replace(/[\s-]/g, "")

  if (head + tail === 0 || value.length < head + tail + MIN_HIDDEN) {
    return HIDDEN
  }

  return [value.slice(0, head), HIDDEN, value.slice(value.length - tail)]
    .filter(Boolean)
    .join(" ")
}
