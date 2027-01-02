// What a page shows until it is drawn.
//
// The pages that were in view when a PDF was left, shown again the moment its tab is back: drawing a page with large
// pictures anew takes up to a second, in which it would be blank. Any other page one scrolls to shows a picture that
// macOS draws of it in a few milliseconds (`page_picture` in pictures.rs).

import type { PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'

/** Papers and pages kept, and the pixels of a page: enough to read by until it is drawn sharp again. */
const PAPERS = 4
const PAGES = 2
const PIXELS = 1.6e6

const left = new Map<string, Map<number, HTMLCanvasElement>>()

export function forgetPages(docId: string) {
  left.delete(docId)
  for (const key of quick.keys()) if (key.startsWith(`${docId}/`)) quick.delete(key)
}

/** Held so that they are there at once; the oldest go first. */
const quick = new Map<string, HTMLImageElement>()
const QUICK = 60
/** Pages on either side that show theirs before they come into sight, and that get one while nothing else is done. */
const NEAR = 6
const AHEAD = 12

function quickPicture(docId: string, i: number): HTMLImageElement {
  const key = `${docId}/${i}`
  const had = quick.get(key)
  const img = had ?? new Image()
  if (!had) img.src = `rdpic://paper/page/${encodeURIComponent(docId)}/${i}`
  quick.delete(key)
  quick.set(key, img)
  for (const old of quick.keys()) {
    if (quick.size <= QUICK) break
    quick.delete(old)
  }
  return img
}

type Page = { div: HTMLElement; renderingState: number }
type Seen = { first?: { id: number }; last?: { id: number } }
const DRAWN = 3
const pageAt = (view: PDFViewer, i: number) => (i < 0 || i >= view.pagesCount ? undefined : (view.getPageView(i) as Page | undefined))
/** The first and the last page in sight, from 0. */
function inSight(view: PDFViewer): [number, number] | null {
  const { first, last } = (view as unknown as { _getVisiblePages: () => Seen })._getVisiblePages()
  return first && last ? [first.id - 1, last.id - 1] : null
}

/** Gives the pages in sight that are not drawn yet, and those about to come, a picture to show until they are. */
export function quickPages(docId: string, view: PDFViewer) {
  const seen = inSight(view)
  if (!seen) return
  const show = (i: number, ask: boolean) => {
    const page = pageAt(view, i)
    if (!page || page.renderingState === DRAWN || page.div.querySelector(':scope > .pdf-before, :scope > .canvasWrapper canvas')) return
    // Those not in sight yet only if they have one: what is in sight is not to wait for them.
    if (!ask && !quick.get(`${docId}/${i}`)?.naturalWidth) return
    const picture = quickPicture(docId, i).cloneNode() as HTMLImageElement
    picture.alt = ''
    picture.decoding = 'sync'
    const under = document.createElement('div')
    under.className = 'canvasWrapper pdf-before'
    // None of this page, as one that is shown turned: it stays blank until it is drawn.
    picture.onerror = () => picture.remove()
    under.append(picture)
    page.div.append(under)
  }
  for (let i = seen[0]; i <= seen[1]; i++) show(i, true)
  for (let n = 1; n <= NEAR; n++) for (const i of [seen[1] + n, seen[0] - n]) show(i, false)
}

/** Pixels in a millisecond from which pages fly by: a page a quarter of a second. */
const FAST = 4
/** How long after that it goes on with drawing. */
const CALM = 70

type Queue = { renderHighestPriority: (seen?: unknown) => void; isHighestPriority: (page: unknown) => boolean }

/**
 * While pages fly by none is drawn: they show their pictures, and drawing would keep the window from putting on screen what there is. Call what
 * it returns with each scroll.
 */
export function restWhileFast(view: PDFViewer): { scrolled: () => void; stop: () => void } {
  const queue = (view as unknown as { renderingQueue: Queue }).renderingQueue
  const draw = queue.renderHighestPriority.bind(queue)
  const isNext = queue.isHighestPriority.bind(queue)
  let calm = 0
  queue.renderHighestPriority = seen => {
    if (!calm) draw(seen)
  }
  // Asked in the middle of a page: one that is not next waits.
  queue.isHighestPriority = page => !calm && isNext(page)
  let [top, at] = [view.container.scrollTop, performance.now()]
  return {
    scrolled: () => {
      const [to, now] = [view.container.scrollTop, performance.now()]
      const fast = Math.abs(to - top) > FAST * Math.max(8, now - at) && now - at < 200
      ;[top, at] = [to, now]
      if (!fast) return
      window.clearTimeout(calm)
      calm = window.setTimeout(() => {
        calm = 0
        draw()
      }, CALM)
    },
    stop: () => {
      const waited = !!calm
      window.clearTimeout(calm)
      calm = 0
      // Back to the queue's own.
      delete (queue as Partial<Queue>).renderHighestPriority
      delete (queue as Partial<Queue>).isHighestPriority
      if (waited && view.container.isConnected) draw()
    },
  }
}

let turn = 0
/** Gets the pictures of the pages around ready, one after the other, once the pages in sight are drawn. Ends when it is called again. */
export async function quickAhead(docId: string, view: PDFViewer) {
  const mine = ++turn
  const on = () => mine === turn && view.container.isConnected
  for (let n = 1; n <= AHEAD; n++) {
    for (const side of [1, -1]) {
      for (let seen = inSight(view); ; seen = inSight(view)) {
        if (!on() || !seen) return
        const busy = Array.from({ length: seen[1] - seen[0] + 1 }, (_, k) => pageAt(view, seen![0] + k)).some(p => p && p.renderingState !== DRAWN)
        if (!busy) {
          const i = side > 0 ? seen[1] + n : seen[0] - n
          if (pageAt(view, i)) await quickPicture(docId, i).decode().catch(() => {})
          break
        }
        await new Promise(r => setTimeout(r, 120))
      }
    }
  }
  if (!on()) return
  quickPages(docId, view)
  // Far from here they are not needed.
  const seen = inSight(view)
  for (const under of seen ? view.container.querySelectorAll('.pdf-before:has(> img)') : []) {
    const i = Number((under.parentElement as HTMLElement).dataset.pageNumber) - 1
    if (i < seen![0] - AHEAD || i > seen![1] + AHEAD) under.remove()
  }
}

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
