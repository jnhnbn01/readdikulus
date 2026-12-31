// Where the reader has been in each paper, for going back and forward, shared by its PDF and its text. A place that was
// only visited, such as a reference that was looked up, is not yet where the paper is read. Kept while its tab is open.

import { useSyncExternalStore } from 'react'

export type Spot = {
  /** The sentence at the top of the view, and how far into it the view was. */
  s: string | null
  dy: number
  /** What the place is called: its section, or its page. */
  label: string
  /** As it was in the PDF. `left` in points of the page; `frame`: how the pages were shown, which the zoom belongs to. */
  pdf?: { pageIndex: number; y: number; left: number; zoom: string; frame: string }
  /** As it was in the text, exact while the text is laid out the same. */
  text?: { y: number; height: number; width: number }
}

export type Trail = { past: Spot[]; future: Spot[] }
type Kept = Trail & {
  /** When the place now on screen was jumped to, while it is only visited. */
  since: number | null
  /** The last place seen on the visit. */
  now: Spot | null
  /** Got here by going from one sentence or heading to the next. */
  walk?: boolean
}

const MOST = 20
/** After this long, scrolling on is reading on. */
export const VISIT = 30_000
const NONE: Kept = { past: [], future: [], since: null, now: null }

const kept = new Map<string, Kept>()
const listeners = new Set<() => void>()
const put = (key: string, next: Kept) => {
  kept.set(key, next)
  listeners.forEach(f => f())
}
const of = (key: string) => kept.get(key) ?? NONE

const same = (a: Spot | undefined, b: Spot) =>
  !!a && a.s === b.s && a.pdf?.pageIndex === b.pdf?.pageIndex && Math.abs((a.pdf?.y ?? 0) - (b.pdf?.y ?? 0)) < 2 && Math.abs((a.text?.y ?? 0) - (b.text?.y ?? 0)) < 2

/**
 * A jump leaves `from`. `stay`: it is where reading goes on, not a visit. `walk`: one of several in a row, over the key
 * sentences or the headings, of which only the place they started from is kept.
 */
export function leave(key: string, from: Spot, how: 'visit' | 'stay' | 'walk' = 'visit', now = Date.now()) {
  const { past, since, walk } = of(key)
  if (how === 'walk' && walk && since !== null) return put(key, { ...of(key), since: now, now: null })
  put(key, { walk: how === 'walk', past: same(past[past.length - 1], from) ? past : [...past, from].slice(-MOST), future: [], since: how === 'stay' ? null : now, now: null })
}

/** One step back (-1) or forward (1) from `at`: where to go, or null when there is nothing there. */
export function step(key: string, by: -1 | 1, at: Spot | null, now = Date.now()): Spot | null {
  const { past, future } = of(key)
  const to = by < 0 ? past[past.length - 1] : future[0]
  if (!to) return null
  const next = by < 0 ? { past: past.slice(0, -1), future: at ? [at, ...future] : future } : { past: at ? [...past, at] : past, future: future.slice(1) }
  // Back at the first place, the paper is read where it was read before.
  put(key, { ...next, since: next.past.length ? now : null, now: null })
  return to
}

/** The view came to rest at `at`. True when the paper is read there, false while it is only visited. */
export function rest(key: string, at: Spot, now = Date.now()): boolean {
  const cur = of(key)
  if (cur.since === null) return true
  if (now - cur.since >= VISIT) {
    kept.set(key, { ...cur, since: null, now: null })
    return true
  }
  kept.set(key, { ...cur, now: at })
  return false
}

/** Where the visit is that was going on when the paper was last on screen. */
export const visited = (key: string): Spot | null => (of(key).since === null ? null : of(key).now)

/** The paper another one was opened from, by a citation. */
export type Origin = { docId: string; title: string }
const origins = new Map<string, Origin>()
export function setOrigin(docId: string, from: Origin) {
  if (docId === from.docId) return
  origins.set(docId, from)
  listeners.forEach(f => f())
}
export const GO_TO_PAPER_EVENT = 'readdikulus-go-to-paper'
/** Goes back to the paper this one was opened from. False when it was not opened from one. */
export function goToOrigin(docId: string): boolean {
  const from = origins.get(docId)
  if (from) window.dispatchEvent(new CustomEvent<Origin>(GO_TO_PAPER_EVENT, { detail: from }))
  return !!from
}

/** Forgets the papers that are not open any more. */
export function keepTrails(open: Set<string>) {
  for (const key of kept.keys()) if (!open.has(key.split('|')[0]!)) kept.delete(key)
  for (const id of origins.keys()) if (!open.has(id)) origins.delete(id)
}
export function dropTrail(key: string) {
  if (kept.delete(key)) listeners.forEach(f => f())
}
export function moveTrail(from: string, to: string) {
  const origin = origins.get(from)
  if (origin) {
    origins.delete(from)
    origins.set(to, origin)
  }
  const had = kept.get(from)
  if (!had) return
  kept.delete(from)
  if (!kept.has(to)) put(to, had)
}

const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const useOrigin = (docId: string | null): Origin | undefined => useSyncExternalStore(subscribe, () => (docId ? origins.get(docId) : undefined))
export const useTrail = (key: string): Trail =>
  useSyncExternalStore(subscribe, () => of(key))
