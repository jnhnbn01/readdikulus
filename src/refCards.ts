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

/** A title for comparing: its letters and digits. */
export const plainTitle = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\d]/gu, '')

// The papers in the library, by arXiv ID without its version, and by title.
let library: { ids: ReadonlySet<string>; titles: ReadonlySet<string> } = { ids: new Set(), titles: new Set() }
const listeners = new Set<() => void>()
export function setLibraryPapers(ids: ReadonlySet<string>, titles: ReadonlySet<string>) {
  library = { ids, titles }
  listeners.forEach(f => f())
}
export const useLibraryPapers = () =>
  useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    () => library
  )

/** Asks the window to open a cited paper: in a tab of its own, or in Split View beside the one that is read. */
export const OPEN_REF_EVENT = 'readdikulus-open-reference'
export type OpenRef = { card: RefCard; how: 'tab' | 'beside' }
export const openReference = (card: RefCard, how: OpenRef['how']) => window.dispatchEvent(new CustomEvent<OpenRef>(OPEN_REF_EVENT, { detail: { card, how } }))
