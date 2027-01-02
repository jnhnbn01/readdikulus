// The pages that were in view when a PDF was left, shown again the moment its tab is back: drawing a page with large
// pictures anew takes up to a second, in which it would be blank.

import type { PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'

/** Papers and pages kept, and the pixels of a page: enough to read by until it is drawn sharp again. */
const PAPERS = 4
const PAGES = 2
const PIXELS = 1.6e6

const left = new Map<string, Map<number, HTMLCanvasElement>>()

export const forgetPages = (docId: string) => void left.delete(docId)

/** Call while the pages are still in the window. */
export function keepPages(docId: string, view: PDFViewer) {
  const pages = new Map<number, HTMLCanvasElement>()
  // The page most in sight, and those beside it. Asked of the view, not of the window: that is being laid out for what comes next.
  const at = view.currentPageNumber - 1
  for (const i of [at, at + 1, at - 1]) {
    if (pages.size >= PAGES) break
    const div = i < 0 || i >= view.pagesCount ? undefined : (view.getPageView(i) as { div?: HTMLElement } | undefined)?.div
    if (!div) continue
    const from = div.querySelector<HTMLCanvasElement>('.canvasWrapper canvas')
    if (!from?.width) continue
    const scale = Math.min(1, Math.sqrt(PIXELS / (from.width * from.height)))
    const copy = document.createElement('canvas')
    copy.width = Math.round(from.width * scale)
    copy.height = Math.round(from.height * scale)
    copy.getContext('2d')?.drawImage(from, 0, 0, copy.width, copy.height)
    pages.set(i, copy)
  }
  // Left before anything was drawn: what is kept from the time before is still right.
  if (!pages.size) return
  left.delete(docId)
  left.set(docId, pages)
  for (const old of left.keys()) {
    if (left.size <= PAPERS) break
    left.delete(old)
  }
}

export function showKept(docId: string, view: PDFViewer) {
  for (const [i, picture] of left.get(docId) ?? []) {
    const div = (view.getPageView(i) as { div?: HTMLElement } | undefined)?.div
    if (!div) continue
    const under = document.createElement('div')
    under.className = 'canvasWrapper pdf-before'
    under.append(picture)
    div.append(under)
  }
}

export const dropKept = (view: PDFViewer, pageIndex: number) =>
  (view.getPageView(pageIndex) as { div?: HTMLElement } | undefined)?.div?.querySelector(':scope > .pdf-before')?.remove()
