import { useEffect, useRef, useState } from 'react'
import type { EventBus } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { t, useT } from './i18n'
import { modKey, shortcut } from './platform'

type Counts = { current: number; total: number }

/** ⌘F bar over the PDF: pdf.js searches every page and scrolls to the match. */
export function PdfFind({ bus, focus, onClose }: { bus: EventBus; focus: number; onClose: () => void }) {
  useT()
  const [query, setQuery] = useState('')
  const [counts, setCounts] = useState<Counts>({ current: 0, total: 0 })
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focus])

  const find = (type: '' | 'again', findPrevious = false) =>
    bus.dispatch('find', { source: null, type, query, caseSensitive: false, entireWord: false, highlightAll: true, matchDiacritics: false, findPrevious })
  const findRef = useRef(find)
  findRef.current = find

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!query) setCounts({ current: 0, total: 0 })
      findRef.current('')
    }, 160)
    return () => window.clearTimeout(timer)
  }, [query])

  useEffect(() => {
    const onCount = (e: { matchesCount: Counts }) => setCounts(e.matchesCount)
    bus.on('updatefindmatchescount', onCount)
    bus.on('updatefindcontrolstate', onCount)
    const key = (e: KeyboardEvent) => {
      if (modKey(e) && !e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        findRef.current('again', e.shiftKey)
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      bus.off('updatefindmatchescount', onCount)
      bus.off('updatefindcontrolstate', onCount)
      window.removeEventListener('keydown', key)
      bus.dispatch('findbarclose', { source: null })
    }
  }, [bus])

  const chevron = (d: string) => (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
  return (
    <div className="find-dock pdf-find">
      <div className="find" role="search">
        <input
          ref={input}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              find('again', e.shiftKey)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              onClose()
            }
          }}
          placeholder={t('Find in paper')}
          aria-label={t('Find in paper')}
          spellCheck={false}
        />
        <span className="count" aria-live="polite">
          {!query ? '' : counts.total === 0 ? t('No matches') : t('{i} of {n}', { i: counts.current, n: String(counts.total) })}
        </span>
        <button onClick={() => find('again', true)} disabled={!counts.total} title={t('Previous match ({key})', { key: shortcut('G', true) })} aria-label={t('Previous match')}>
          {chevron('M4 10l4-4 4 4')}
        </button>
        <button onClick={() => find('again')} disabled={!counts.total} title={t('Next match ({key})', { key: shortcut('G') })} aria-label={t('Next match')}>
          {chevron('M4 6l4 4 4-4')}
        </button>
        <button onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close find')}>
          {chevron('M4 4l8 8M12 4l-8 8')}
        </button>
      </div>
    </div>
  )
}
