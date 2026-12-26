// The formula that is being written, shown as it will look below the text cursor.

import { tokens } from './liveEditor'
import { split } from './markdownLines'
import { tex } from './render'

/** `end`: of the block it is, in the text. */
export type Formula = { source: string; display: boolean; end?: number }

/** The formula at a place in the text, also one whose closing mark is not written yet. */
export function mathAt(text: string, pos: number): Formula | null {
  const seg = split(text).find(s => pos <= s.end)
  if (!seg || seg.kind === 'code') return null
  if (seg.kind === 'math') {
    const source = text.slice(seg.start, seg.end).trim().replace(/^(?:\$\$|\\\[)/, '').replace(/(?:\$\$|\\\])$/, '').trim()
    return source ? { source, display: true, end: seg.end } : null
  }
  const from = text.lastIndexOf('\n', pos - 1) + 1
  const end = text.indexOf('\n', pos)
  const line = text.slice(from, end < 0 ? undefined : end)
  const at = pos - from
  const find = (src: string, off: number): Formula | 'text' | null => {
    for (const t of tokens(src)) {
      if (at < off + t.start || at > off + t.end) continue
      if (t.kind === 'math') return { source: t.inner.trim(), display: false }
      if (t.kind === 'code') return 'text'
      const inside = t.kind === 'strong' || t.kind === 'em' || t.kind === 'tag' ? find(t.inner, off + t.start + t.a.length) : null
      if (inside) return inside
    }
    return null
  }
  const found = find(line, 0)
  if (found) return found === 'text' ? null : found
  // Still open: from the last single `$` to the cursor, when that reads like a formula and not like a price.
  const before = line.slice(0, at)
  const past = tokens(before).filter(t => t.kind === 'math' || t.kind === 'code').pop()?.end ?? 0
  const open = /(?<![\\$])(\$\$?)(?![\s$])([^$]+)$/.exec(before.slice(past))
  return open && /[\\^_{}=]/.test(open[2]!) ? { source: open[2]!.trim(), display: false } : null
}

export class MathPeek {
  private box: HTMLElement | null = null
  private good = ''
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
      // A formula wider than the box is made smaller rather than cut off.
      Object.assign(box.style, { fontSize: '', maxWidth: 'none', width: 'max-content' })
      const wide = box.getBoundingClientRect().width - 28
      const room = Math.min(560, window.innerWidth - 20) - 28
      if (wide > room) box.style.fontSize = `${Math.max(0.5, room / wide) * parseFloat(getComputedStyle(box).fontSize)}px`
      box.style.maxWidth = ''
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
