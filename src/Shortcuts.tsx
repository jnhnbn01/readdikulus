import { Glyph } from './Glyph'
import { useEffect, useRef, useState } from 'react'
import { CloseIcon } from './Icons'
import { t, useT } from './i18n'
import { COMMANDS, comboFromEvent, formatCombo, RESERVED, resetAllBindings, setBinding, useKeymap, type CommandId } from './keymap'
import { isMac, shortcut } from './platform'

/** Keyboard shortcuts (⌘/): workspace commands can be rebound here; the rest are listed for reference. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useT()
  const box = useRef<HTMLDivElement>(null)
  const keys = useKeymap()
  const [recording, setRecording] = useState<CommandId | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const recordingRef = useRef(recording)
  recordingRef.current = recording

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const rec = recordingRef.current
      if (rec) {
        // Recording a new combo: swallow the key so it doesn't also run a command.
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') {
          setRecording(null)
          setNotice(null)
          return
        }
        const combo = comboFromEvent(e)
        if (!combo) return
        const hasMod = /\b(Mod|Ctrl|Alt)\+/.test(combo)
        if (!hasMod && !/^F\d+$/.test(combo)) {
          setNotice(t('Use ⌘, ⌃ or ⌥ with the key'))
          return
        }
        if (RESERVED.has(combo)) {
          setNotice(t('{combo} is used by the app menu or the reader', { combo: formatCombo(combo) }))
          return
        }
        const clash = COMMANDS.find(c => c.id !== rec && keys[c.id] === combo)
        if (clash) {
          setNotice(t('{combo} is already used for “{command}”', { combo: formatCombo(combo), command: t(clash.label) }))
          return
        }
        setBinding(rec, combo)
        setRecording(null)
        setNotice(null)
        return
      }
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, keys])

  const mod = isMac ? '⌘' : 'Ctrl+'
  const sections: { title: string; rows: { keys: string; desc: string }[] }[] = [
    {
      title: t('Tabs'),
      rows: [
        { keys: shortcut('T'), desc: t('Open a new tab') },
        { keys: shortcut('W'), desc: t('Close current tab') },
        { keys: `${mod}1–9`, desc: t('Switch to tab 1–9') },
        { keys: '⌃Tab', desc: t('Cycle through open tabs') },
        { keys: t('Double-click'), desc: t('Keep a preview tab open') },
        { keys: t('Drag down'), desc: t('Drag a tab below the tab bar to open it in a new window') },
      ],
    },
    {
      title: t('Reading & Annotations'),
      rows: [
        { keys: `${shortcut('[')} / ${shortcut(']')}`, desc: t('Jump back to previous reading spot') },
        { keys: `${shortcut('+')} / ${shortcut('−')} / ${shortcut('0')}`, desc: t('Increase, decrease, or reset text size') },
        { keys: `${isMac ? '⌥' : 'Alt'}+Click / ${shortcut('D')}`, desc: t('Pin or unpin a sentence bookmark') },
        { keys: shortcut('Z'), desc: t('Undo recent annotation change') },
        { keys: 'Backspace', desc: t('Delete the selected highlight or underline') },
        { keys: 'Esc', desc: t('Exit focus mode, or close the active dialog or popover') },
      ],
    },
    {
      title: t('Library & App'),
      rows: [
        { keys: `${mod}Click / ⇧+Click`, desc: t('Multi-select papers for batch actions or AI compare') },
        { keys: shortcut(','), desc: t('Open Settings') },
        { keys: shortcut('/'), desc: t('Show keyboard shortcuts') },
      ],
    },
  ]

  const customized = COMMANDS.some(c => keys[c.id] !== c.combo)

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal shortcuts-dialog" role="dialog" aria-modal="true" aria-labelledby="sc-title" ref={box} tabIndex={-1}>
        <div className="modal-head">
          <h2 id="sc-title">{t('Keyboard shortcuts')}</h2>
          <button className="modal-close" onClick={onClose} aria-label={t('Close')}>
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="sc-groups">
          <div className="sc-group sc-custom">
            <div className="sc-group-head">
              <h3>{t('Workspace commands')}</h3>
              <span className="sc-hint">{t('Click a shortcut to change it')}</span>
              {customized && (
                <button type="button" className="sc-reset-all ico" onClick={resetAllBindings} title={t('Reset all')} aria-label={t('Reset all')}><Glyph name="undo" /></button>
              )}
            </div>
            {notice && <div className="sc-notice" role="alert">{notice}</div>}
            <div className="sc-list">
              {COMMANDS.map(c => {
                const changed = keys[c.id] !== c.combo
                const rec = recording === c.id
                return (
                  <div key={c.id} className={`sc-row${rec ? ' recording' : ''}`}>
                    <span>{t(c.label)}</span>
                    <span className="sc-keys">
                      {changed && !rec && (
                        <button type="button" className="sc-reset" onClick={() => setBinding(c.id, null)} title={t('Restore {combo}', { combo: formatCombo(c.combo) })}>
                          ↺
                        </button>
                      )}
                      <button
                        type="button"
                        className={`sc-kbd${changed ? ' changed' : ''}`}
                        onClick={() => {
                          setNotice(null)
                          setRecording(rec ? null : c.id)
                        }}
                        aria-label={t('Change shortcut for {command}', { command: t(c.label) })}
                      >
                        {rec ? t('Press keys…') : formatCombo(keys[c.id])}
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
          {sections.map(sec => (
            <div key={sec.title} className="sc-group">
              <h3>{sec.title}</h3>
              <div className="sc-list">
                {sec.rows.map(r => (
                  <div key={r.keys + r.desc} className="sc-row">
                    <span>{r.desc}</span>
                    <kbd>{r.keys}</kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
