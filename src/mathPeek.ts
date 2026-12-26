// The formula that is being written, shown as it will look below the text cursor.

import { split } from './markdownLines'
import { tex } from './render'

/** `start`: its place in the text. `end`: of one that goes over several lines. */
export type Formula = { source: string; display: boolean; start: number; end?: number }

const CJK = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af]/
/** Reads like a formula, and not like a price or a sentence between two dollar signs. */
const formulaLike = (s: string) => /[\\^_{}=+<>|]/.test(s) && !CJK.test(s.replace(/\\\w+\s*\{[^{}]*\}/g, ''))

/** The lines that belong together around `pos`: of a paragraph, a list item or a quote; one row of a table. */
function partAt(text: string, pos: number): { start: number; end: number; code: boolean } {
  const segs = split(text)
  const here = Math.max(0, segs.findIndex(s => pos <= s.end))
  const seg = segs[here]!
  if (seg.kind === 'code') return { ...seg, code: true }
  if (seg.kind === 'table' || seg.kind === 'heading') {
    const end = text.indexOf('\n', pos)
    return { start: text.lastIndexOf('\n', pos - 1) + 1, end: end < 0 ? text.length : end, code: false }
  }
  const goesOn = (k: string) => k === 'para' || k === 'quote' || k === 'math'
  let first = here
  let last = here
  if (seg.kind !== 'blank') {
    while (first > 0 && goesOn(segs[first]!.kind) && (goesOn(segs[first - 1]!.kind) || segs[first - 1]!.kind === 'item')) first--
    while (last + 1 < segs.length && goesOn(segs[last + 1]!.kind)) last++
  }
  return { start: segs[first]!.start, end: segs[last]!.end, code: false }
}

/**
 * The whole formula the place is in, wherever in it that is. More is taken for one than the note will show as one, such
 * as `$ x $`; of one whose closing mark is not written yet it is all that can belong to it.
 */
export function mathAt(text: string, pos: number): Formula | null {
  const seg = split(text).find(s => pos <= s.end)
  if (seg?.kind === 'math') {
    const source = text.slice(seg.start, seg.end).trim().replace(/^(?:\$\$|\\\[)/, '').replace(/(?:\$\$|\\\])$/, '').trim()
    if (!source.includes('$$')) return source ? { source, display: true, start: seg.start, end: seg.end } : null
  }
  const part = partAt(text, pos)
  if (part.code) return null
  const src = text.slice(part.start, part.end)
  const at = pos - part.start
  /** Where the next `mark` is that no backslash takes away. */
  const next = (mark: string, from: number) => {
    for (let i = from; i < src.length; i++) {
      if (src.startsWith(mark, i)) return i
      if (src[i] === '\\') i++
    }
    return -1
  }
  const made = (from: number, to: number, block: boolean): Formula | null => {
    const inner = src.slice(from, to)
    const lines = inner.includes('\n')
    const source = inner.replace(/\n[ \t]*>[ \t]?/g, '\n').trim()
    return source ? { source, display: block || lines, start: part.start + from, ...(lines ? { end: part.start + to } : {}) } : null
  }
  for (let i = 0; i < src.length && i <= at; ) {
    if (src[i] === '`') {
      const close = src.indexOf('`', i + 1)
      if (close > i) {
        if (at > i && at <= close) return null
        i = close + 1
        continue
      }
    }
    const open = ['$$', '\\[', '\\(', '$'].find(m => src.startsWith(m, i))
    if (!open) {
      i += src[i] === '\\' ? 2 : 1
      continue
    }
    const from = i + open.length
    const shut = open === '\\[' ? '\\]' : open === '\\(' ? '\\)' : open
    const to = next(shut, from)
    const inner = to < 0 ? '' : src.slice(from, to)
    // "$100 and $200" is money.
    const plain = !/^\s|\s$|\n/.test(inner) && !/^\d[\d,.]*\s+[a-zA-Z]/.test(inner)
    if (inner && (open !== '$' || plain || formulaLike(inner))) {
      if (at <= to + shut.length) return made(from, to, open === '\\[')
      i = to + shut.length
      continue
    }
    // Not closed: it can go on to the next mark, or to words that are no formula.
    let end = from
    for (let depth = 0; end < src.length; end++) {
      const c = src[end]!
      if (c === '$' || (c === '\n' && open.length === 1) || (CJK.test(c) && depth <= 0)) break
      if (c === '\\') end++
      else if (c === '{') depth++
      else if (c === '}') depth--
    }
    end = Math.min(end, src.length)
    if (at >= i && at <= end) return formulaLike(src.slice(from, end)) ? made(from, end, false) : null
    i = from
  }
  return null
}

export class MathPeek {
  private box: HTMLElement | null = null
  /** The last drawing without a mistake in it, and the formula it was of. */
  private good = ''
  private of = -1
  private place: (() => void) | null = null
  private moved = () => this.place?.()

  show(math: Formula, caret: () => DOMRect, page: HTMLElement) {
    if (!this.box) {
      this.box = document.createElement('div')
      this.box.className = 'math-peek'
      this.box.setAttribute('aria-hidden', 'true')
      document.body.append(this.box)
      window.addEventListener('scroll', this.moved, true)
      window.addEventListener('resize', this.moved)
    }
    const { box } = this
    const html = tex(math.source, math.display)
    // Half a command is no formula yet: the last one that was stays, paler.
    const broken = html.includes('katex-error')
    if (this.of !== math.start) this.good = ''
    this.of = math.start
    if (!broken) this.good = html
    box.innerHTML = broken && this.good ? this.good : html
    box.classList.toggle('unfinished', broken)
    this.place = () => {
      const at = caret()
      let view = page.parentElement
      while (view && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement
      const seen = view?.getBoundingClientRect()
      // Scrolled out of sight, together with the line it belongs to.
      box.style.visibility = seen && (at.bottom < seen.top || at.top > seen.bottom) ? 'hidden' : ''
      // All of it is seen: one that is too wide makes the card wider and its letters smaller.
      Object.assign(box.style, { fontSize: '', maxWidth: 'none', width: 'max-content' })
      const natural = box.getBoundingClientRect()
      const room = window.innerWidth - 20 - 28
      const wide = natural.width - 28
      const fit = Math.min(1, Math.max(0.8, 532 / wide), room / wide, (window.innerHeight - 40) / natural.height)
      if (fit < 1) box.style.fontSize = `${fit * parseFloat(getComputedStyle(box).fontSize)}px`
      const { width, height } = box.getBoundingClientRect()
      const below = at.bottom + 8 + height <= window.innerHeight - 8
      box.style.left = `${Math.max(10, Math.min(window.innerWidth - width - 10, at.left - 18))}px`
      box.style.top = `${below ? at.bottom + 8 : Math.max(8, at.top - 8 - height)}px`
    }
    this.place()
    // Letters used for the first time bring their font, and with it the real width.
    if (document.fonts.status === 'loading') void document.fonts.ready.then(this.moved)
  }

  hide() {
    if (!this.box) return
    this.box.remove()
    this.box = null
    this.good = ''
    this.place = null
    window.removeEventListener('scroll', this.moved, true)
    window.removeEventListener('resize', this.moved)
  }
}
