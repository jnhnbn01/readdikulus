import { useEffect, useRef, useState } from 'react'
import { ChevronDownIcon } from './Icons'
import type { Mode } from './api'
import { t, useT } from './i18n'

/** Translate (or Retranslate in the new style) → pick a faithful translation or an easy explanation. */
export function StartMenu({ label, title, onPick }: { label: string; title?: string; onPick: (mode: Mode) => void }) {
  useT()
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const openMenu = menuPos !== null
  useEffect(() => {
    if (!openMenu) return
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setMenuPos(null)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenuPos(null)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [openMenu])
  const toggle = () => {
    if (openMenu) {
      setMenuPos(null)
      return
    }
    const rect = box.current?.getBoundingClientRect()
    if (!rect) return
    const half = 116
    const left = Math.max(half + 8, Math.min(window.innerWidth - half - 8, rect.left + rect.width / 2))
    setMenuPos({ left, bottom: window.innerHeight - rect.top + 10 })
  }
  const pick = (m: Mode) => {
    setMenuPos(null)
    onPick(m)
  }
  return (
    <div className="start" ref={box}>
      <button className="primary" onClick={toggle} aria-haspopup="menu" aria-expanded={openMenu} title={title}>
        <span>{label}</span>
        <ChevronDownIcon size={12} className="caret" />
      </button>
      {menuPos && (
        <div
          className="start-menu start-menu-fixed"
          role="menu"
          style={{ left: `${menuPos.left}px`, bottom: `${menuPos.bottom}px` }}
        >
          <button role="menuitem" onClick={() => pick('plain')}>
            <b>{t('Translate')}</b>
            <span>{t('Faithful, sentence by sentence')}</span>
          </button>
          <button role="menuitem" onClick={() => pick('easy')}>
            <b>{t('Make easy version')}</b>
            <span>{t('Hard terms in plain words')}</span>
          </button>
        </div>
      )}
    </div>
  )
}
