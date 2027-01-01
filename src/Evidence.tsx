import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Glyph } from './Glyph'
import { t } from './i18n'
import { SIDES, type Evidence, type Side } from './research'
import { openEvidence, openResearch, useResearch } from './researchStore'

export const sideLabel = (s: Side) => ({ For: t('For'), Against: t('Against'), Method: t('Way to test'), Gap: t('Gap') })[s]

/** A field as tall as its text. Enter in a one-line one leaves it. */
export function Grow({ value, onChange, label, placeholder, className, oneLine = false, autoFocus = false, onLeave }: {
  value: string
  onChange: (text: string) => void
  label: string
  placeholder?: string
  className?: string
  oneLine?: boolean
  autoFocus?: boolean
  onLeave?: () => void
}) {
  const el = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const e = el.current
    if (!e) return
    e.style.height = 'auto'
    e.style.height = `${e.scrollHeight}px`
  })
  // Its width decides how many lines there are.
  const [, redraw] = useState(0)
  useEffect(() => {
    let was = 0
    const watch = new ResizeObserver(([r]) => {
      if (r && Math.abs(r.contentRect.width - was) > 1) {
        was = r.contentRect.width
        redraw(n => n + 1)
      }
    })
    if (el.current) watch.observe(el.current)
    return () => watch.disconnect()
  }, [])
  return (
    <textarea
      ref={el}
      rows={1}
      className={`grow${className ? ` ${className}` : ''}`}
      value={value}
      aria-label={label}
      placeholder={placeholder}
      autoFocus={autoFocus}
      onChange={e => onChange(oneLine ? e.target.value.replace(/\n/g, ' ') : e.target.value)}
      onBlur={onLeave}
      onKeyDown={e => {
        if (oneLine && e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
    />
  )
}

/** What was gathered from papers, each piece with its place. `sides`: what each says to the question. */
export function EvidenceList({ list, sides, onChange }: { list: Evidence[]; sides: boolean; onChange: (list: Evidence[]) => void }) {
  const { entries } = useResearch()
  /** An Idea that came of a Question names it. */
  const questionOf = (e: Evidence) => (!e.url && e.text.startsWith('Question: ') ? entries.find(x => x.item.kind === 'question' && x.item.title === e.text.slice(10)) : undefined)
  const change = (at: number, part: Partial<Evidence>) => onChange(list.map((e, i) => (i === at ? { ...e, ...part } : e)))
  return (
    <ul className="ev-list">
      {list.map((e, i) => (
        // They have no name of their own, and only ever change by what is done here.
        <li key={i} className={sides && e.side ? `ev s-${e.side.toLowerCase()}` : 'ev'}>
          {sides && (
            <select className="ev-side" value={e.side ?? ''} aria-label={t('What it says to the question')} onChange={x => change(i, { side: (x.target.value || null) as Side | null })}>
              {!e.side && <option value="">–</option>}
              {SIDES.map(s => (
                <option key={s} value={s}>{sideLabel(s)}</option>
              ))}
            </select>
          )}
          <div className="ev-body">
            {questionOf(e) ? (
              <button type="button" className="returns-paper" onClick={() => openResearch(questionOf(e)!.id)}>{e.text}</button>
            ) : (
              <Grow value={e.text} onChange={text => change(i, { text })} label={t('Why it matters here')} placeholder={t('Why it matters here')} />
            )}
            {e.quote && <blockquote lang="en">{e.quote}</blockquote>}
            {e.url && (
              <button type="button" className="ev-from" onClick={() => openEvidence(e)} title={t('Go to the place in the paper')}>
                {e.paper || t('Paper')}
              </button>
            )}
          </div>
          <button type="button" className="ann-card-icon-btn danger" onClick={() => onChange(list.filter((_, at) => at !== i))} title={t('Remove')} aria-label={t('Remove')}>
            <Glyph name="close" size={12} />
          </button>
        </li>
      ))}
    </ul>
  )
}
