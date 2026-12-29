// Selecting text by dragging, kept inside the pane it started in. Left to itself, WebKit continues a selection into
// whatever lies next in the page's order: past the paper's edge that is the whole translation panel, and in a PDF's
// margins it can be a line at the other end of the page. Here the end of the selection is always the letter nearest
// to the pointer, in the same pane and, in a PDF, in the same column.

import { TEXT_PIECES } from './pdfLetters'

type Spot = { node: Node; offset: number }
type Line = { el: HTMLElement; left: number; top: number; right: number; bottom: number }
type Column = { left: number; right: number }

const NOT_TEXT =
  'input, textarea, select, button, [contenteditable]:not([contenteditable="false"]), [draggable="true"], [role="separator"], [role="slider"], .memo-card, img, video, canvas'

/** The pane that scrolls what is under the pointer. */
function paneOf(from: Element): HTMLElement | null {
  for (let el: Element | null = from; el && el !== document.body; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return from.closest<HTMLElement>('.hover-preview, .main, .tr-shell, .side, .modal')
}

const selectable = (el: Element) => {
  const s = getComputedStyle(el)
  return (s.webkitUserSelect || s.userSelect) !== 'none'
}

/** The page's lines of text, where they are on the page. Text set on its side, like arXiv's stamp, is left out. */
function linesOf(page: HTMLElement, cache: Map<HTMLElement, Line[]>): Line[] {
  const known = cache.get(page)
  if (known) return known
  const box = page.getBoundingClientRect()
  const lines: Line[] = []
  for (const el of page.querySelectorAll<HTMLElement>(TEXT_PIECES)) {
    if (!el.textContent?.trim() || parseFloat(el.style.getPropertyValue('--rotate') || '0')) continue
    const r = el.getBoundingClientRect()
    if (r.width < 0.5 || r.height < 0.5) continue
    lines.push({ el, left: r.left - box.left, top: r.top - box.top, right: r.right - box.left, bottom: r.bottom - box.top })
  }
  if (lines.length) cache.set(page, lines)
  return lines
}

function pageAt(pane: HTMLElement, x: number, y: number): HTMLElement | null {
  let best: HTMLElement | null = null
  let least = Infinity
  for (const page of pane.querySelectorAll<HTMLElement>('.page')) {
    const r = page.getBoundingClientRect()
    const far = Math.max(r.top - y, y - r.bottom, 0) * 4 + Math.max(r.left - x, x - r.right, 0)
    if (far < least && page.querySelector('.textLayer')) {
      least = far
      best = page
    }
  }
  return best
}

/** The gap between two letters of a line nearest to `x`. */
function letterAt(line: HTMLElement, x: number): Spot | null {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let last: Spot | null = null
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.length) continue
    range.selectNodeContents(node)
    const all = range.getBoundingClientRect()
    last = { node, offset: node.length }
    if (x > all.right) continue
    let lo = 0
    let hi = node.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      range.setStart(node, mid)
      range.setEnd(node, mid + 1)
      const r = range.getBoundingClientRect()
      if (x < r.left + r.width / 2) hi = mid
      else lo = mid + 1
    }
    // Never between the two halves of one character.
    if (lo > 0 && lo < node.length && /[\udc00-\udfff]/.test(node.data[lo]!)) lo++
    return { node, offset: lo }
  }
  return last
}

class PdfText {
  private lines = new Map<HTMLElement, Line[]>()
  private column: Column | null = null
  constructor(private pane: HTMLElement) {}

  /** The letter for a point. On a line it is that line's; elsewhere the nearest line of the column last touched. */
  spot(clientX: number, clientY: number): Spot | null {
    const page = pageAt(this.pane, clientX, clientY)
    if (!page) return null
    const box = page.getBoundingClientRect()
    const x = clientX - box.left
    const y = clientY - box.top
    const lines = linesOf(page, this.lines)
    if (!lines.length) return null
    let line = lines.find(l => x >= l.left && x <= l.right && y >= l.top && y <= l.bottom) ?? null
    if (!line) {
      const column = this.column
      const inColumn = column ? lines.filter(l => Math.min(l.right, column.right) - Math.max(l.left, column.left) > 0) : []
      const near = inColumn.length ? inColumn : lines
      const tall = near.map(l => l.bottom - l.top).sort((a, b) => a - b)[near.length >> 1]!
      let least = Infinity
      for (const l of near) {
        const dx = Math.max(l.left - x, x - l.right, 0)
        const dy = Math.max(l.top - y, y - l.bottom, 0)
        // Small raised and lowered signs beside a line don't stand for it.
        const minor = dx > 0 && l.bottom - l.top < tall * 0.75 ? tall : 0
        const far = this.column ? (dy + minor) * 1000 + dx : Math.hypot(dx, dy * 3) + minor
        if (far < least) {
          least = far
          line = l
        }
      }
      // Above or below all the text, the whole first or last line belongs to the selection.
      if (line && this.column) {
        if (y > Math.max(...near.map(l => l.bottom))) return letterAt(line.el, Infinity)
        if (y < Math.min(...near.map(l => l.top))) return letterAt(line.el, -Infinity)
      }
    }
    if (!line) return null
    // A short piece of a line, such as a sign in a formula, says little about how wide the column is.
    if (!this.column || line.right - line.left > 60) this.column = { left: line.left, right: line.right }
    return letterAt(line.el, clientX)
  }
}

const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, figcaption, dt, dd, div'

/** Whether a letter beside this place is drawn where the pointer is. */
function touches(at: Range, x: number, y: number): boolean {
  const node = at.startContainer
  if (!(node instanceof Text)) return false
  const range = document.createRange()
  range.setStart(node, Math.max(0, at.startOffset - 1))
  range.setEnd(node, Math.min(node.length, at.startOffset + 1))
  return [...range.getClientRects()].some(r => x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 3 && y <= r.bottom + 3)
}

class PlainText {
  private column: Column | null = null
  private flow: Element
  constructor(private pane: HTMLElement, from: Element) {
    let flow = from.closest('.reader')
    if (!flow || !pane.contains(flow)) for (flow = from; flow.parentElement && flow !== pane && flow.parentElement !== pane; ) flow = flow.parentElement
    this.flow = flow
  }

  /** The letter for a point: the one under it, or the nearest across the column last touched. */
  spot(clientX: number, clientY: number): Spot | null {
    const r = this.pane.getBoundingClientRect()
    const y = Math.min(Math.max(clientY, r.top + 2), r.top + this.pane.clientHeight - 2)
    const inside = (at: Range | null | undefined) => (at && this.flow.contains(at.startContainer) ? at : null)
    let at = clientX > r.left && clientX < r.right ? inside(document.caretRangeFromPoint?.(clientX, y)) : null
    if (at && touches(at, clientX, y)) {
      const block = (at.startContainer.parentElement?.closest(BLOCK) ?? this.flow).getBoundingClientRect()
      this.column = { left: block.left, right: block.right }
    } else if (this.column) {
      // In a margin, or over something that floats there, the text at that height counts.
      const x = Math.min(Math.max(clientX, this.column.left + 1), this.column.right - 1)
      at = inside(document.caretRangeFromPoint?.(x, y))
    }
    return at && { node: at.startContainer, offset: at.startOffset }
  }
}

/** The word, or for three clicks the line or paragraph, around a letter. */
function unitAt(spot: Spot, clicks: number, pdf: boolean): Range {
  const range = document.createRange()
  range.setStart(spot.node, spot.offset)
  if (!(spot.node instanceof Text)) return range
  if (clicks > 2) {
    const block = pdf ? spot.node.parentElement?.closest(TEXT_PIECES) : spot.node.parentElement?.closest(BLOCK)
    if (block) range.selectNodeContents(block)
    return range
  }
  for (const w of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(spot.node.data)) {
    if (spot.offset > w.index + w.segment.length) continue
    range.setStart(spot.node, w.index)
    range.setEnd(spot.node, w.index + w.segment.length)
    break
  }
  return range
}

export function selectByDragging() {
  let stop: (() => void) | null = null
  window.addEventListener('mousedown', e => {
    stop?.()
    const from = e.target
    if (e.button !== 0 || e.ctrlKey || e.shiftKey || e.defaultPrevented || !(from instanceof Element)) return
    if (from.closest(NOT_TEXT)) return
    const paper = from.closest<HTMLElement>('.page') && from.closest<HTMLElement>('.pdf-scroll')
    if (!paper && !selectable(from)) return
    const pane = paper || paneOf(from)
    if (!pane) return
    const box = pane.getBoundingClientRect()
    // Pressing the scroll bar scrolls.
    if (e.clientX > box.left + pane.clientWidth || e.clientY > box.top + pane.clientHeight) return
    const selection = window.getSelection()
    if (!selection) return
    // Otherwise WebKit picks the selected text up to drop it elsewhere, and the old selection stays.
    if (e.detail === 1) selection.removeAllRanges()
    // By words and lines it selects even when told not to start. The first click has moved the focus already.
    else e.preventDefault()

    const text = paper ? new PdfText(paper) : new PlainText(pane, from)
    const anchor = text.spot(e.clientX, e.clientY)
    if (!anchor) return
    const clicks = e.detail
    const first = clicks > 1 ? unitAt(anchor, clicks, !!paper) : null
    let x = e.clientX
    let y = e.clientY
    let moving = false
    let raf = 0

    const extend = () => {
      const to = text.spot(x, y)
      if (!to || !anchor.node.isConnected) return
      if (!first) return selection.setBaseAndExtent(anchor.node, anchor.offset, to.node, to.offset)
      const unit = unitAt(to, clicks, !!paper)
      const back = unit.compareBoundaryPoints(Range.START_TO_START, first) < 0
      if (back) selection.setBaseAndExtent(first.endContainer, first.endOffset, unit.startContainer, unit.startOffset)
      else selection.setBaseAndExtent(first.startContainer, first.startOffset, unit.endContainer, unit.endOffset)
    }
    /** Held past the top or bottom edge, the pane scrolls along, faster the farther out. */
    const roll = () => {
      raf = 0
      const r = pane.getBoundingClientRect()
      const out = y < r.top ? y - r.top : y > r.bottom ? y - r.bottom : 0
      // The held side of Anchor View stays where it is.
      if (!out || pane.classList.contains('held')) return
      const before = pane.scrollTop
      pane.scrollTop += Math.sign(out) * Math.min(24, 3 + Math.abs(out) / 6)
      if (pane.scrollTop === before) return
      extend()
      raf = requestAnimationFrame(roll)
    }
    const move = (m: MouseEvent) => {
      // Let go unseen, or the press turned out to resize or move something.
      if (!(m.buttons & 1) || !selectable(pane)) return stop?.()
      m.preventDefault()
      x = m.clientX
      y = m.clientY
      if (!moving && Math.hypot(x - e.clientX, y - e.clientY) < 3) return
      moving = true
      extend()
      if (!raf) raf = requestAnimationFrame(roll)
    }
    const end = () => stop?.()
    /** A drag that began and ended on one link selected its text; it didn't press the link. */
    const click = (c: MouseEvent) => {
      if (!(c.target instanceof Element) || !c.target.closest('a')) return
      c.preventDefault()
      c.stopPropagation()
    }
    // WebKit would go on extending a selection of its own over this one, even with its mouse moves held back.
    const own = (s: Event) => s.preventDefault()
    stop = () => {
      stop = null
      cancelAnimationFrame(raf)
      window.removeEventListener('mousemove', move, true)
      window.removeEventListener('mouseup', end, true)
      window.removeEventListener('blur', end)
      // Letting go of the button is one more moment at which WebKit would select.
      window.setTimeout(() => window.removeEventListener('selectstart', own, true))
      window.removeEventListener('dragstart', own, true)
      if (!moving) return
      window.addEventListener('click', click, true)
      window.setTimeout(() => window.removeEventListener('click', click, true))
    }
    window.addEventListener('mousemove', move, true)
    window.addEventListener('mouseup', end, true)
    window.addEventListener('blur', end)
    window.addEventListener('selectstart', own, true)
    // Held for a moment before moving, it would also pick the new selection up and carry it.
    window.addEventListener('dragstart', own, true)
    if (first) selection.setBaseAndExtent(first.startContainer, first.startOffset, first.endContainer, first.endOffset)
  })
}
