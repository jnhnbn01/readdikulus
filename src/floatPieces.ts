// Pieces of a paper kept in sight while it is read on: a figure, a table, an equation, or any part of a page.
// Each has a window of its own (PieceWindow.tsx).

import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef } from 'react'
import { api } from './api'
import { type Piece, inTauri } from './appWindow'

/** The bar at the top of a piece's window (`--piece-bar` in styles/pdf.css). */
export const BAR = 32
let count = 0

/** Opens a window for the piece. `near`: where it is on the page now; it opens there, a little aside. */
export async function openPiece(piece: Piece, near: { left: number; top: number; width: number; height: number }) {
  const width = Math.round(Math.min(Math.max(near.width, 260), piece.spot ? 900 : 560))
  // What is under a figure's picture is added by its window, which knows it.
  const height = Math.ceil((near.height * width) / Math.max(near.width, 1)) + BAR
  const step = 28 + (count++ % 6) * 22
  await api.openPieceWindow(piece, { x: near.left + step, y: near.top + step, width, height })
}

/**
 * `open`: the papers in this window's tabs; the notes of others close. `shown`: those on screen, whose pieces stand
 * where they were left. `goTo`: shows a piece's place in its paper.
 */
export function usePaperWindows(open: string[], shown: string[], goTo: (docId: string, from: string) => void) {
  const tabs = open.join('\n')
  const seen = shown.join('\n')
  useEffect(() => {
    const ids = (s: string) => s.split('\n').filter(Boolean)
    // Not for tabs that are only passed on the way to another.
    const timer = window.setTimeout(() => void api.keepPaperWindows(ids(tabs), ids(seen)).catch(() => {}), 120)
    return () => window.clearTimeout(timer)
  }, [tabs, seen])
  const go = useRef(goTo)
  go.current = goTo
  useEffect(() => {
    if (!inTauri) return
    const off = listen<{ docId: string; from: string }>('go-to-piece', e => go.current(e.payload.docId, e.payload.from), { target: getCurrentWindow().label })
    return () => void off.then(un => un()).catch(() => {})
  }, [])
}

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
