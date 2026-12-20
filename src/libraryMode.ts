// Library Q&A mode: off by default because each question sends passages from many papers.
// While on, the assistant answers from the whole library (with numbered sources) instead of one paper.

import { useSyncExternalStore } from 'react'

const KEY = 'readdikulus.libraryQa.v1'
const listeners = new Set<() => void>()
let on = localStorage.getItem(KEY) === '1'

window.addEventListener('storage', e => {
  if (e.key !== KEY) return
  on = e.newValue === '1'
  for (const f of listeners) f()
})

export function isLibraryMode(): boolean {
  return on
}

export function setLibraryMode(next: boolean) {
  on = next
  try {
    localStorage.setItem(KEY, next ? '1' : '0')
  } catch {
    /* ignore */
  }
  for (const f of listeners) f()
}

export function useLibraryMode(): boolean {
  return useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    isLibraryMode
  )
}

/** Fired when a library answer's source chip is clicked; App opens that paper at the passage. */
export const OPEN_SOURCE_EVENT = 'readdikulus-open-source'
