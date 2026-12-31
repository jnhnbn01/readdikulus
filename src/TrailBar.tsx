import { useEffect, useRef, useState } from 'react'
import { t, useT } from './i18n'
import { modKey, shortcut } from './platform'
import type { Trail } from './trail'

/** Which way a key goes along the trail: ⌘[ or ⌥← back, ⌘] or ⌥→ forward. */
export function trailKey(e: KeyboardEvent): -1 | 0 | 1 {
  const mod = modKey(e) && !e.shiftKey && !e.altKey
  const alt = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey
  if ((mod && e.key === '[') || (alt && e.key === 'ArrowLeft')) return -1
  if ((mod && e.key === ']') || (alt && e.key === 'ArrowRight')) return 1
  return 0
}

/** With only the way forward left, the paper is read again where it was: the button is not needed for long. */
const FORWARD_FOR = 8000

/** Over the dock after a jump: back to the place that was left, by its name, and forward again. */
export function TrailBar({ trail, onStep, className = '' }: { trail: Trail; onStep: (by: -1 | 1) => void; className?: string }) {
  useT()
  const back = trail.past[trail.past.length - 1]
  const on = trail.future[0]
  const first = useRef(true)
  const [late, setLate] = useState(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (back || !on) return
    setLate(false)
    const timer = window.setTimeout(() => setLate(true), FORWARD_FOR)
    return () => window.clearTimeout(timer)
  }, [back, on])
  if (!back && (!on || late)) return null
  const backTitle = t('Return to previous position ({shortcut})', { shortcut: shortcut('[') })
  const onTitle = `${t('Forward again ({shortcut})', { shortcut: shortcut(']') })}${on?.label ? ` · ${on.label}` : ''}`
  return (
    <div className={`jump-back-bar ${className}`}>
      {back && (
        <button
          type="button"
          className="jump-back-btn"
          onClick={e => {
            e.stopPropagation()
            onStep(-1)
          }}
          title={backTitle}
          aria-label={`${backTitle} ${back.label}`}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.5 3.5 5 8l4.5 4.5" />
            <path d="M5.5 8h6.5" />
          </svg>
          <span className="jump-back-name">{back.label || t('Back to spot')}</span>
        </button>
      )}
      {on && (
        <button
          type="button"
          className="jump-back-btn jump-on-btn"
          onClick={e => {
            e.stopPropagation()
            onStep(1)
          }}
          title={onTitle}
          aria-label={onTitle}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6.5 3.5 11 8l-4.5 4.5" />
            <path d="M10.5 8H4" />
          </svg>
        </button>
      )}
    </div>
  )
}
