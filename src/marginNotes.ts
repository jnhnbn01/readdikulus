// Whether the memos on highlights, underlines, sticky notes and areas are shown beside the pages of the PDF, and where
// each of them goes there.

import { useSyncExternalStore } from 'react'

const KEY = 'readdikulus.marginNotes'
const watching = new Set<() => void>()
const tell = () => watching.forEach(f => f())
window.addEventListener('storage', e => e.key === KEY && tell())

export function showMarginNotes(on: boolean) {
  localStorage.setItem(KEY, on ? '1' : '0')
  tell()
}
export const useMarginNotes = () =>
  useSyncExternalStore(
    f => {
      watching.add(f)
      return () => void watching.delete(f)
    },
    () => localStorage.getItem(KEY) === '1'
  )

/** The room a side needs for memos to be read there; with less they are small marks. */
const LEAST = 160
const WANTED = 230
/** The pages give up this share of their width at most. */
const SHRINK = 0.72

/** How wide the pages may be in a window `room` wide, when alone they would be `pages` wide. */
export function widthBeside(room: number, pages: number): number {
  const free = (room - pages) / 2
  if (free >= WANTED) return pages
  const side = Math.min(WANTED, (room - pages * SHRINK) / 2)
  return side >= LEAST ? Math.min(pages, room - side * 2) : pages
}

/** How wide a memo is with `side` of room beside the page, or 0 when there is too little. `rail`: the outline marks lie there too. */
export function memoWidth(side: number, rail: boolean): number {
  return side >= LEAST - 1 ? Math.min(250, side - 26 - (rail ? 34 : 0)) : 0
}

/**
 * Tops of memos that would like to be at `at`, moved apart where they would overlap. The column of them goes down
 * first, and comes back up when it would run past `end`.
 */
export function stack(items: { at: number; height: number }[], end: number, gap = 8): number[] {
  const tops: number[] = []
  let free = 0
  for (const { at, height } of items) {
    const top = Math.max(at, free)
    tops.push(top)
    free = top + height + gap
  }
  let floor = end
  for (let i = items.length - 1; i >= 0; i--) {
    const top = Math.min(tops[i]!, floor - items[i]!.height)
    if (top >= tops[i]!) break
    tops[i] = top
    floor = top - gap
  }
  // More than fits beside the page: from its top on, as far down as it takes.
  if (tops[0] !== undefined && tops[0] < 0) {
    let y = 0
    items.forEach((x, i) => {
      tops[i] = Math.max(tops[i]!, y)
      y = tops[i]! + x.height + gap
    })
  }
  return tops
}
