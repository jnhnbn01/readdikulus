// Pieces of a paper held over it while it is read on: a figure, a table, an equation, or any part cut from a page.

import { useSyncExternalStore } from 'react'

export type FloatPiece = {
  id: number
  docId: string
  /** "Figure 3", or the page it was cut from. */
  label: string
  /** Its pictures, or it as it stands in the text view. */
  pictures: string[]
  html?: string
  /** Cut from the PDF's pages, so in the dark theme it is as dark as they are. */
  paper?: boolean
  /** Where it is in the paper, as `jumpTo` takes it. */
  from: string | null
  x: number
  y: number
  width: number
}
let pieces: FloatPiece[] = []
let count = 0
const watching = new Set<() => void>()
const set = (next: FloatPiece[]) => {
  pieces = next
  watching.forEach(f => f())
}

const EDGE = 12
/** Keeps enough of a piece in the window to take hold of it. */
export const within = (x: number, y: number, width: number) => ({
  x: Math.min(Math.max(x, 60 - width), window.innerWidth - 60),
  y: Math.min(Math.max(y, 6), window.innerHeight - 60),
})

export const floatPieces = {
  /** `near`: where it is on the screen now; it opens there, a little aside. */
  add(piece: Pick<FloatPiece, 'docId' | 'label' | 'pictures' | 'html' | 'paper' | 'from'>, near: { left: number; top: number; width: number }) {
    const width = Math.round(Math.min(Math.max(near.width, 260), window.innerWidth * 0.55, piece.html === undefined ? Infinity : 560))
    const step = (pieces.filter(p => p.docId === piece.docId).length % 6) * 22
    const x = Math.min(Math.max(near.left + 28 + step, EDGE), window.innerWidth - width - EDGE)
    const y = Math.min(Math.max(near.top + 28 + step, 56), window.innerHeight - 220)
    set([...pieces, { ...piece, id: ++count, width, x, y }])
  },
  change(id: number, patch: Partial<Pick<FloatPiece, 'x' | 'y' | 'width'>>) {
    set(pieces.map(p => (p.id === id ? { ...p, ...patch } : p)))
  },
  /** The one taken hold of last lies on top. */
  raise(id: number) {
    const p = pieces.find(p => p.id === id)
    if (p && pieces.at(-1) !== p) set([...pieces.filter(q => q !== p), p])
  },
  close(id: number) {
    set(pieces.filter(p => p.id !== id))
  },
  /** A paper goes on under another ID. */
  follow(from: string[], to: string) {
    if (pieces.some(p => from.includes(p.docId))) set(pieces.map(p => (from.includes(p.docId) ? { ...p, docId: to } : p)))
  },
  /** Papers that were closed take theirs with them. */
  keep(open: ReadonlySet<string>) {
    if (pieces.some(p => !open.has(p.docId))) set(pieces.filter(p => open.has(p.docId)))
  },
}
export const useFloatPieces = () =>
  useSyncExternalStore(
    f => {
      watching.add(f)
      return () => void watching.delete(f)
    },
    () => pieces
  )

/** A figure, table or equation of the text view as a picture of itself: what works on the page doesn't in the copy. */
export function stillOf(el: Element): string {
  const clone = el.cloneNode(true) as HTMLElement
  clone.querySelectorAll('button, .block-copy, .side-tools, input, textarea, [data-ann-id]').forEach(n => {
    if (n instanceof HTMLElement && n.matches('[data-ann-id]')) n.removeAttribute('data-ann-id')
    else n.remove()
  })
  clone.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'))
  clone.removeAttribute('data-block-index')
  return clone.outerHTML
}
