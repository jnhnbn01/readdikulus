import { useEffect, useState, useSyncExternalStore } from 'react'
import { api, type RefCard } from './api'

/** Asked once per entry while the app runs. A failed look-up is tried again the next time. */
const cards = new Map<string, Promise<RefCard | null>>()

/** What a bibliography entry points at. `undefined` while it is looked up, null when nothing matched. */
export function useRefCard(entry: string | null): RefCard | null | undefined {
  const [got, setGot] = useState<{ entry: string; card: RefCard | null } | null>(null)
  useEffect(() => {
    if (!entry) return
    let gone = false
    let asked = cards.get(entry)
    if (!asked) {
      asked = api.referenceCard(entry)
      cards.set(entry, asked)
      asked.catch(() => cards.delete(entry))
    }
    asked.then(
      card => !gone && setGot({ entry, card }),
      () => !gone && setGot({ entry, card: null })
    )
    return () => {
      gone = true
    }
  }, [entry])
  return got?.entry === entry ? got.card : undefined
}

// The papers in the Zotero library, by arXiv ID without its version.
let inZotero: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
export function setZoteroIds(ids: ReadonlySet<string>) {
  inZotero = ids
  listeners.forEach(f => f())
}
export const useZoteroIds = () =>
  useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    () => inZotero
  )

/** Asks the window to open a cited paper in a tab of its own. */
export const OPEN_REF_EVENT = 'readdikulus-open-reference'
export const openReference = (card: RefCard) => window.dispatchEvent(new CustomEvent<RefCard>(OPEN_REF_EVENT, { detail: card }))
