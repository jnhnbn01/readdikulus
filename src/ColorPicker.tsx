// The colours to mark with, the same wherever one is picked: as dots, or by the names the reader gave them. The names are
// written right here.

import { useEffect, useRef, useState } from 'react'
import { colorLabel, nameColor, NAME_LENGTH, showNamedOnly, useColorNames } from './colorNames'
import { Glyph } from './Glyph'
import { t, useT } from './i18n'
import { colorsFor } from './markColors'

type Color = { hex: string; name: string }

export function ColorPicker({ colors = colorsFor('highlight'), value, line = false, label, editable = true, onPick, onEditing }: {
  colors?: Color[]
  /** The colour in use. It is shown even when it has no name and only named ones are. */
  value: string | null
  /** For underlines: the colour is drawn as a line. */
  line?: boolean
  label?: string
  editable?: boolean
  onPick: (hex: string) => void
  /** Names are being written: what holds the picker has to stay open. */
  onEditing?: (on: boolean) => void
}) {
  useT()
  const { names, only } = useColorNames()
  const [editing, setEditing] = useState(false)
  const telling = useRef(onEditing)
  telling.current = onEditing
  useEffect(() => {
    telling.current?.(editing)
    return () => void (editing && telling.current?.(false))
  }, [editing])
  const now = value?.toLowerCase() ?? null
  // Where colours are only chosen from, as in a filter, none of them is left out.
  const shown = only && editable ? colors.filter(c => names[c.hex] || c.hex === now) : colors

  if (editing) return <NameEditor colors={colors} only={only} onDone={() => setEditing(false)} />
  return (
    <div className={`cp${only ? ' named' : ''}`} role="group" aria-label={label ?? t('Color')}>
      {shown.map(c => {
        const on = now === c.hex
        const name = colorLabel(c.hex)
        return only && names[c.hex] ? (
          <button key={c.hex} type="button" className={`cp-chip${on ? ' on' : ''}`} style={{ '--c': c.hex } as React.CSSProperties} aria-pressed={on} onClick={() => onPick(c.hex)}>
            <i className={`cp-dot${line ? ' line' : ''}`} aria-hidden="true" />
            <span>{name}</span>
          </button>
        ) : (
          <button key={c.hex} type="button" className={`cp-swatch${on ? ' on' : ''}`} style={{ '--c': c.hex } as React.CSSProperties} title={name} aria-label={name} aria-pressed={on} onClick={() => onPick(c.hex)}>
            <i className={`cp-dot${line ? ' line' : ''}`} aria-hidden="true" />
          </button>
        )
      })}
      {editable && (
        <button type="button" className="cp-name" onClick={() => setEditing(true)} title={t('Color names')} aria-label={t('Color names')}>
          <Glyph name="tag" size={13} />
        </button>
      )}
    </div>
  )
}

function NameEditor({ colors, only, onDone }: { colors: Color[]; only: boolean; onDone: () => void }) {
  const { names } = useColorNames()
  const list = useRef<HTMLDivElement>(null)
  const any = colors.some(c => names[c.hex]?.trim())
  useEffect(() => list.current?.querySelector('input')?.focus({ preventScroll: true }), [])
  const field = (i: number) => list.current?.querySelectorAll('input')[i]
  return (
    <div
      className="cp-edit"
      role="group"
      aria-label={t('Color names')}
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        onDone()
      }}
    >
      <div className="cp-rows" ref={list}>
        {colors.map((c, i) => (
          <label key={c.hex} className="cp-row" style={{ '--c': c.hex } as React.CSSProperties}>
            <i className="cp-dot" aria-hidden="true" />
            <input
              value={names[c.hex] ?? ''}
              maxLength={NAME_LENGTH}
              placeholder={t(c.name)}
              aria-label={t(c.name)}
              spellCheck={false}
              onChange={e => nameColor(c.hex, e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                const to = e.key === 'ArrowDown' || e.key === 'Enter' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : null
                if (to === null) return
                e.preventDefault()
                e.stopPropagation()
                const next = field(to)
                if (next) next.focus()
                else if (e.key === 'Enter') onDone()
              }}
            />
          </label>
        ))}
      </div>
      <div className="cp-foot">
        <div className="cp-modes" role="group" aria-label={t('Colors shown')}>
          <button type="button" className={only ? '' : 'on'} aria-pressed={!only} onClick={() => showNamedOnly(false)}>{t('All colors')}</button>
          <button type="button" className={only ? 'on' : ''} aria-pressed={only} disabled={!any} onClick={() => showNamedOnly(true)}>{t('Named only')}</button>
        </div>
        <button type="button" className="cp-done" onClick={onDone} title={t('Close')} aria-label={t('Close')}><Glyph name="check" size={14} /></button>
      </div>
    </div>
  )
}
