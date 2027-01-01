// Papers that came out lately and fit an open Question or an Idea. arXiv is only asked for the list everyone gets, once a
// day; what fits is told on this Mac, so nothing of a Question or an Idea leaves it.

import { useSyncExternalStore } from 'react'
import { api, type Hit } from './api'
import { commonTerms, fits, waits } from './research'
import { loadResearch, research, useResearch } from './researchStore'

type Kept = { day: string; papers: Hit[]; /** Terms that too many papers have to tell them apart. */ common?: string[]; /** `<paper>|<entry>` of those that were put away. */ gone: string[] }
const KEY = 'readdikulus.newPapers.v1'
const TAGS_KEY = 'readdikulus.arxivTags'
const TAGS = ['cs.AI', 'cs.LG', 'cs.CV', 'cs.CL', 'cs.RO']
/** Lists of fifty for each subject. */
const PAGES = 2
const WAIT = 3000
/** Papers that fit are kept this long. */
const MONTH = 31 * 86_400_000
const today = () => new Date().toISOString().slice(0, 10)

const read = (): Kept => {
  try {
    const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null
    if (k && Array.isArray(k.papers) && Array.isArray(k.gone)) return k
  } catch {
    /* Read anew. */
  }
  return { day: '', papers: [], gone: [] }
}
let kept = read()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach(f => f())
const keep = (next: Kept) => {
  kept = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* No room: they are shown until the app is closed. */
  }
  tell()
}
window.addEventListener('storage', e => {
  if (e.key !== KEY) return
  kept = read()
  tell()
})
export function useNewPapers() {
  useResearch()
  return useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    () => kept
  )
}

let commonOf: { kept: Kept; set: Set<string> } | null = null
const common = () => (commonOf?.kept === kept ? commonOf : (commonOf = { kept, set: new Set(kept.common) })).set
/** As many as can be looked through. Those with more of the terms come first. */
const MOST = 8

/** The open Questions and Ideas a paper fits. */
export const fitsWhich = (title: string, summary: string) =>
  research().entries.flatMap(e => {
    const terms = waits(e.item) ? fits(e.item.terms, { title, summary }, common()) : null
    return terms ? [{ entry: e, terms }] : []
  })
/** The new papers that fit one of them. */
export function hitsFor(id: string): { hit: Hit; terms: string[] }[] {
  const e = research().entries.find(e => e.id === id)
  if (!e || !waits(e.item) || !e.item.terms.length) return []
  return kept.papers
    .flatMap(hit => {
      const terms = kept.gone.includes(`${hit.id}|${id}`) ? null : fits(e.item.terms, hit, common())
      return terms ? [{ hit, terms }] : []
    })
    .sort((a, b) => b.terms.length - a.terms.length || b.hit.published.localeCompare(a.hit.published))
    .slice(0, MOST)
}
export const anyNew = () => research().entries.some(e => hitsFor(e.id).length > 0)
export const dropNew = (paper: string, id: string) => keep({ ...kept, gone: [...kept.gone, `${paper}|${id}`].slice(-500) })

let looking = false
/** Reads today's lists, if anything waits for new papers and it was not done today. */
export async function lookForNew(): Promise<void> {
  loadResearch()
  if (looking || kept.day === today() || !research().entries.some(e => waits(e.item) && e.item.terms.length)) return
  looking = true
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TAGS_KEY) ?? '[]')
    const tags = Array.isArray(saved) && saved.length ? saved.filter((t): t is string => typeof t === 'string').slice(0, 6) : TAGS
    const found = new Map<string, Hit>()
    let whole = true
    for (const tag of tags) {
      let start: number | null = 0
      for (let page = 0; page < PAGES && start !== null; page++) {
        if (found.size) await new Promise(f => window.setTimeout(f, WAIT))
        try {
          const list: Awaited<ReturnType<typeof api.arxivPapers>> = await api.arxivPapers('', [tag], false, start, true)
          for (const h of list.hits) found.set(h.id, h)
          start = list.next
        } catch {
          whole = false
          start = null
        }
      }
    }
    if (!found.size) return
    const old = Date.now() - MONTH
    kept = { ...kept, common: commonTerms(research().entries.flatMap(e => (waits(e.item) ? e.item.terms : [])), [...found.values()]) }
    const fresh = [...found.values()].filter(h => fitsWhich(h.title, h.summary).length)
    // A list that came in part is asked for again with the next start.
    keep({ ...kept, day: whole ? today() : kept.day, papers: [...fresh, ...kept.papers.filter(h => !found.has(h.id) && Date.parse(h.published) > old)].slice(0, 200) })
  } catch {
    /* Tomorrow is another day. */
  } finally {
    looking = false
  }
}
