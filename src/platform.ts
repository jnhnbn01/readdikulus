// Readdikulus is a macOS-native app using standard ⌘ shortcuts.

export const isMac = true

/** True when ⌘ (and not Ctrl) is held. */
export function modKey(e: KeyboardEvent): boolean {
  return e.metaKey && !e.ctrlKey
}

/** Formats a macOS shortcut label, e.g. `⌘F` or `⇧⌘G`. */
export function shortcut(key: string, shift = false): string {
  return `${shift ? '⇧' : ''}⌘${key}`
}

/**
 * True when `e` is the letter key `letter` (lowercase a-z). With Korean, Japanese or other non-Latin
 * input sources the key reports its own character (⌘ㅅ for ⌘T), so fall back to the physical key.
 */
export function isLetter(e: KeyboardEvent, letter: string): boolean {
  const k = e.key.toLowerCase()
  if (k === letter) return true
  return k.length === 1 && k.charCodeAt(0) > 0x7f && e.code === `Key${letter.toUpperCase()}`
}
