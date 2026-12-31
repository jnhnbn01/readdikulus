import { useEffect, useRef, useState } from 'react'
import { t, useT } from './i18n'
import { modKey, shortcut } from './platform'
import { goToOrigin, type Trail, useOrigin } from './trail'

/** Which way a key goes along the trail: ⌘[ or ⌥← back, ⌘] or ⌥→ forward. */
export function trailKey(e: KeyboardEvent): -1 | 0 | 1 {
  const mod = modKey(e) && !e.shiftKey && !e.altKey
  const alt = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey
  if ((mod && e.key === '[') || (alt && e.key === 'ArrowLeft')) return -1
  if ((mod && e.key === ']') || (alt && e.key === 'ArrowRight')) return 1
  return 0
}

/** After a jump the way back tells its name for this long; then only its arrow stays. */
const NAMED_FOR = 2600

const Arrow = ({ d }: { d: string }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

/** Back to the place that was left, or to the paper this one was opened from: an arrow at the start of the bar. */
export function TrailBack({ docId, trail, onStep }: { docId: string | null; trail: Trail; onStep: (by: -1 | 1) => void }) {
  useT()
  const spot = trail.past[trail.past.length - 1]
  const origin = useOrigin(docId)
  const name = spot ? spot.label || t('Back to spot') : (origin?.title ?? '')
  const steps = trail.past.length
  const before = useRef<{ steps: number; origin: typeof origin }>({ steps, origin: undefined })
  const [named, setNamed] = useState(false)
  useEffect(() => {
    const was = before.current
    before.current = { steps, origin }
    // Told when a place was left, not when one was gone back to, nor when the tab is shown again.
    if (!(steps > was.steps || (origin && origin !== was.origin && !steps))) return setNamed(false)
    setNamed(true)
    const timer = window.setTimeout(() => setNamed(false), NAMED_FOR)
    return () => window.clearTimeout(timer)
  }, [steps, origin])
  if (!spot && !origin) return null
  return (
    <button
      type="button"
      className={`trail-btn${named ? ' named' : ''}`}
      onClick={e => {
        e.stopPropagation()
        if (spot) onStep(-1)
        else goToOrigin(docId!)
      }}
      title={`${name}  ${shortcut('[')}`}
      aria-label={t('Return to previous position ({shortcut})', { shortcut: shortcut('[') })}
    >
      <Arrow d="M10 3.4 5.400 8l4.600 4.600" />
      <span className="trail-name">
        <span>{name}</span>
      </span>
    </button>
  )
}

/** Forward again after going back: an arrow at the end. */
export function TrailOn({ trail, onStep }: { trail: Trail; onStep: (by: -1 | 1) => void }) {
  useT()
  const spot = trail.future[0]
  if (!spot) return null
  return (
    <button
      type="button"
      className="trail-btn"
      onClick={e => {
        e.stopPropagation()
        onStep(1)
      }}
      title={`${spot.label}  ${shortcut(']')}`.trim()}
      aria-label={t('Forward again ({shortcut})', { shortcut: shortcut(']') })}
    >
      <Arrow d="M6 3.400 10.600 8 6 12.600" />
    </button>
  )
}

/** Both in a bar of their own, where there is no page counter to be beside. */
export function TrailBar(p: { docId: string | null; trail: Trail; onStep: (by: -1 | 1) => void }) {
  const origin = useOrigin(p.docId)
  const empty = !p.trail.past.length && !p.trail.future.length && !origin
  // There from the start, so that the first jump is told apart from a tab that is shown again.
  return (
    <div className="trail-bar" hidden={empty}>
      <div className="pdf-hud">
        <TrailBack {...p} />
        <TrailOn {...p} />
      </div>
    </div>
  )
}
