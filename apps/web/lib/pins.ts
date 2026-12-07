// The server keeps only a hash of a link's PIN, so it cannot show it again.
// The owner's browser remembers the PINs it created. Signing out clears them.

export function rememberPin(shareId: string, pin: string | null) {
  if (pin) localStorage.setItem(`glashus:pin:${shareId}`, pin)
}

export function recallPin(shareId: string): string | null {
  return localStorage.getItem(`glashus:pin:${shareId}`)
}
