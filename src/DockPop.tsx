import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBesidePop } from './besidePop'

/** A button of a dock with a card over it, there while it is pointed at, and after a click. `half`: half of the card's width. */
export function DockPop({ name, label, className, cardClass, half, button, children }: { name: string; label: string; className: string; cardClass: string; half: number; button: ReactNode; children: ReactNode }) {
  const { shown, hide, open, enter, leave, stay } = useBesidePop<'card'>(half)
  const card = useRef<HTMLDivElement>(null)
  const byKey = useRef(false)
  useEffect(() => {
    if (!shown) return
    if (byKey.current) card.current?.querySelector<HTMLElement>('button, [tabindex]')?.focus()
    byKey.current = false
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      hide()
      shown.el.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown, hide])
  return (
    <>
      <button
        type="button"
        className={`dock-btn ${className}`}
        aria-haspopup="true"
        aria-expanded={!!shown}
        aria-label={name}
        onPointerEnter={e => e.pointerType !== 'touch' && enter('card', e.currentTarget)}
        onPointerLeave={leave}
        onClick={e => {
          byKey.current = e.detail === 0
          open('card', e.currentTarget)
        }}
      >
        {button}
      </button>
      {shown &&
        createPortal(
          <div className={`mark-colors${shown.below ? ' below' : ''}`} style={{ left: shown.x, top: shown.y }} role="group" aria-label={label} onPointerEnter={stay} onPointerLeave={leave} ref={card}>
            <div className={`mark-colors-card ${cardClass}`}>{children}</div>
          </div>,
          document.body
        )}
    </>
  )
}
