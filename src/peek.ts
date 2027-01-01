import { useSyncExternalStore } from 'react'

/** A paper looked at beside the list it is in, without opening it. */
export type Peeked = {
  /** Its row: `data-peek` there. */
  key: string
  title: string
  authors?: string[]
  /** Where and when, such as `ICLR` and `2024`. */
  where?: string[]
  summary?: string
  docId?: string | null
  attachment?: string | null
  arxivId?: string | null
  open: () => void
  /** Adds it to Zotero; left out when it is there or can't be added. */
  add?: () => void
  web?: () => void
}

let now: Peeked | null = null
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export function peek(p: Peeked | null) {
  now = p
  listeners.forEach(f => f())
}
export const usePeek = () => useSyncExternalStore(subscribe, () => now)
/** Which row of a list is looked at, to mark it. */
export const usePeekKey = () => useSyncExternalStore(subscribe, () => now?.key ?? null)

/** What a row of a list does on a click: shows its paper beside it. Its buttons and links do their own. */
export const peeks = (p: Peeked) => ({
  'data-peek': p.key,
  onClick: (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || (e.target as HTMLElement).closest('button:not(.page-open), a, input, select, textarea')) return
    // Words are being selected.
    if (window.getSelection()?.toString()) return
    peek(p)
  },
  onDoubleClick: (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest('button:not(.page-open), a, input')) p.open()
  },
})
