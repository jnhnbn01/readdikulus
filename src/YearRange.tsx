import { useRef, useState } from 'react'
import { DockPop } from './DockPop'
import { t } from './i18n'

type Range = { from: number; to: number }
const SPANS = [3, 5, 10]

/** A span of years, picked on one line: drag either end, or what is between them. `counts`: papers of each year from `first` on. */
export function YearRange({ first, last, value, counts, onChange }: { first: number; last: number; value: Range; counts: number[]; onChange: (range: Range) => void }) {
  const { from, to } = value
  const track = useRef<HTMLDivElement>(null)
  const [held, setHeld] = useState<'from' | 'to' | 'both' | null>(null)
  const total = last - first + 1
  const most = Math.max(1, ...counts)
  const set = (a: number, b: number) => {
    if (a !== from || b !== to) onChange({ from: a, to: b })
  }
  const between = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))

  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = track.current
    if (!el || e.button !== 0) return
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    const box = el.getBoundingClientRect()
    const step = box.width / total
    const yearAt = (x: number) => between(first + Math.floor((x - box.left) / step), first, last)
    const at = yearAt(e.clientX)
    // The edges of the span are taken by the end nearest to them; well inside it, the whole span moves.
    const left = box.left + (from - first) * step
    const right = box.left + (to - first + 1) * step
    const [toLeft, toRight] = [Math.abs(e.clientX - left), Math.abs(e.clientX - right)]
    const inside = e.clientX > left + 12 && e.clientX < right - 12
    const part = inside ? 'both' : toLeft < toRight || (toLeft === toRight && e.clientX < left) ? 'from' : 'to'
    const move = (x: number) => {
      const y = yearAt(x)
      if (part === 'from') return onChange({ from: Math.min(y, to), to })
      if (part === 'to') return onChange({ from, to: Math.max(y, from) })
      const by = between(y - at, first - from, last - to)
      onChange({ from: from + by, to: to + by })
    }
    if (part !== 'both') move(e.clientX)
    setHeld(part)
    const onMove = (ev: PointerEvent) => move(ev.clientX)
    const stop = () => {
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', stop)
      el.removeEventListener('pointercancel', stop)
      setHeld(null)
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', stop)
    el.addEventListener('pointercancel', stop)
  }
  const onKey = (end: 'from' | 'to') => (e: React.KeyboardEvent) => {
    const now = end === 'from' ? from : to
    const [low, high] = end === 'from' ? [first, to] : [from, last]
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -5, PageUp: 5 }[e.key]
    const next = e.key === 'Home' ? low : e.key === 'End' ? high : by ? between(now + by, low, high) : null
    if (next === null) return
    e.preventDefault()
    if (end === 'from') set(next, to)
    else set(from, next)
  }
  const pct = (y: number) => `${((y - first) / total) * 100}%`
  const shown = from === to ? `${from}` : `${from} – ${to}`
  const end = (which: 'from' | 'to') => {
    const year = which === 'from' ? from : to
    return (
      <span
        className={`years-end${held === which ? ' held' : ''}`}
        style={{ left: pct(which === 'from' ? from : to + 1) }}
        role="slider"
        tabIndex={0}
        aria-label={which === 'from' ? t('From year') : t('To year')}
        aria-valuemin={which === 'from' ? first : from}
        aria-valuemax={which === 'from' ? to : last}
        aria-valuenow={year}
        onKeyDown={onKey(which)}
      />
    )
  }
  const chip = (label: string, a: number) => {
    const on = to === last && from === a
    return (
      <button key={a} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => set(a, last)}>
        {label}
      </button>
    )
  }
  return (
    <DockPop name={`${t('Years')}: ${shown}`} label={t('Years')} className="years-btn" cardClass="years-card" half={225} button={shown}>
      <div className="years-head">
        <b>{shown}</b>
        <span className="arxiv-tags">
          {SPANS.map(n => chip(t('{n} years', { n }), last - n))}
          {chip(t('All'), first)}
        </span>
      </div>
      <div ref={track} className={`years-track${held ? ` held-${held}` : ''}`} onPointerDown={start}>
        <div className="years-bars" aria-hidden="true">
          {counts.map((n, i) => (
            <i key={i} className={first + i >= from && first + i <= to ? 'on' : ''} style={{ height: `${n ? Math.max(4, (n / most) * 100) : 0}%` }} />
          ))}
        </div>
        <div className="years-line" aria-hidden="true" />
        <div className="years-span" aria-hidden="true" style={{ left: pct(from), right: `${100 - ((to + 1 - first) / total) * 100}%` }} />
        {end('from')}
        {end('to')}
      </div>
      <div className="years-scale" aria-hidden="true">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </DockPop>
  )
}
