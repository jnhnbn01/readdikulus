// What the reader means by each colour. The names are the reader's own and stay on this Mac; a mark keeps only its colour, as
// Zotero knows it. Once some are named, the pickers can show those alone.

import { useSyncExternalStore } from 'react'
import { BLACK, ZOTERO_COLORS } from './markColors'
import { t } from './i18n'

export type ColorNames = { names: Readonly<Record<string, string>>; /** Pickers show the named colours alone. */ only: boolean }

const KEY = 'readdikulus.colorNames.v1'
export const NAME_LENGTH = 24
const none: ColorNames = { names: {}, only: false }

function load(): ColorNames {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ColorNames> | null
    if (!raw || typeof raw.names !== 'object' || !raw.names) return none
    const names = Object.fromEntries(Object.entries(raw.names).filter(([hex, name]) => /^#[0-9a-f]{6}$/.test(hex) && typeof name === 'string' && name.trim()))
    return { names, only: raw.only === true && Object.keys(names).length > 0 }
  } catch {
    return none
  }
}

let now = load()
const listeners = new Set<() => void>()
function set(next: ColorNames, save = true) {
  now = next
  if (save) {
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      /* no room: the names last while the window does */
    }
  }
  listeners.forEach(f => f())
}
// Another window named one.
window.addEventListener('storage', e => e.key === KEY && set(load(), false))

export const useColorNames = () =>
  useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    () => now
  )

export function nameColor(hex: string, name: string) {
  const names = { ...now.names }
  const clean = name.replace(/\s+/g, ' ').trimStart().slice(0, NAME_LENGTH)
  if (clean.trim()) names[hex.toLowerCase()] = clean
  else delete names[hex.toLowerCase()]
  set({ names, only: now.only && Object.keys(names).length > 0 })
}
export const showNamedOnly = (only: boolean) => set({ ...now, only: only && Object.keys(now.names).length > 0 })

const plain = (hex: string) => (hex.toLowerCase() === BLACK ? 'Black' : (ZOTERO_COLORS.find(c => c.hex === hex.toLowerCase())?.name ?? null))
/** What the reader calls a colour, else what it is called. */
export const colorLabel = (hex: string) => {
  const named = now.names[hex.toLowerCase()]?.trim()
  if (named) return named
  const p = plain(hex)
  return p ? t(p) : hex
}
