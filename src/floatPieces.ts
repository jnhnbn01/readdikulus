// Pieces of a paper kept in sight while it is read on: a figure, a table, an equation, or any part cut from a page.
// Each has a window of its own (PieceWindow.tsx).

import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef } from 'react'
import { api } from './api'
import { type Piece, inTauri } from './appWindow'

/** The bar at the top of a piece's window (`--piece-bar` in styles/pdf.css). */
const BAR = 32
let count = 0

/** How tall the piece is at this width. */
async function heightOf(piece: Piece, width: number): Promise<number> {
  const box = document.createElement('div')
  box.className = 'float-body'
  box.style.cssText = `position:fixed;left:0;top:0;visibility:hidden;width:${width}px`
  if (piece.html === undefined) box.append(...piece.pictures.map(src => Object.assign(new Image(), { src })))
  else box.append(Object.assign(document.createElement('div'), { className: 'float-html', innerHTML: piece.html }))
  document.body.append(box)
  try {
    await Promise.all([...box.querySelectorAll('img')].map(i => i.decode().catch(() => {})))
    return box.scrollHeight
  } finally {
    box.remove()
  }
}

/** Opens a window for the piece. `near`: where it is on the page now; it opens there, a little aside. */
export async function openPiece(piece: Piece, near: { left: number; top: number; width: number }) {
  const width = Math.round(Math.min(Math.max(near.width, 260), piece.html === undefined ? 900 : 560))
  const height = Math.ceil(await heightOf(piece, width)) + BAR
  const step = 28 + (count++ % 6) * 22
  await api.openPieceWindow(piece, { x: near.left + step, y: near.top + step, width, height })
}

/** `open`: the papers in this window's tabs; the windows of others close. `goTo`: shows a piece's place in its paper. */
export function usePaperWindows(open: string[], goTo: (docId: string, from: string) => void) {
  const tabs = open.join('\n')
  useEffect(() => void api.keepPaperWindows(tabs.split('\n').filter(Boolean)).catch(() => {}), [tabs])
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
