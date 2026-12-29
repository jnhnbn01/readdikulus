import { useState, type CSSProperties } from 'react'
import { t } from './i18n'

const LEAST = 150
const fit = (h: number) => Math.round(Math.max(LEAST, Math.min(h, window.innerHeight - 170)))

/** The height of a card over a dock, dragged at its upper edge and kept. `usual`: until then; null leaves it to what is in the card. */
export function useCardHeight(key: string, usual: number | null) {
  const [height, setHeight] = useState<number | null>(() => Number(localStorage.getItem(key)) || usual)
  const keep = (h: number | null) => {
    setHeight(h ?? usual)
    if (h === null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(h))
  }
  const style: CSSProperties | undefined = height === null ? undefined : { height: fit(height), maxHeight: 'none' }
  const now = (grip: HTMLElement) => grip.parentElement!.getBoundingClientRect().height
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const [from, was] = [e.clientY, now(el)]
    const onMove = (ev: PointerEvent) => keep(fit(was + from - ev.clientY))
    const stop = () => {
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', stop)
      el.removeEventListener('pointercancel', stop)
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', stop)
    el.addEventListener('pointercancel', stop)
  }
  const grip = (
    <div
      className="dock-card-grip"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('Height')}
      tabIndex={0}
      title={t('Drag to resize · double-click to reset')}
      onPointerDown={drag}
      onDoubleClick={() => keep(null)}
      onKeyDown={e => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        keep(fit(now(e.currentTarget) + (e.key === 'ArrowUp' ? 24 : -24)))
      }}
    />
  )
  return { style, grip }
}
