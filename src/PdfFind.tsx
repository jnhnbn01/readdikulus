import { useEffect, useRef, useState } from 'react'
import type { EventBus } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { t, useT } from './i18n'
import { FindField } from './FindField'
import { modKey } from './platform'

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

  const count = !query ? '' : counts.total === 0 ? t('No matches') : t('{i} of {n}', { i: counts.current, n: String(counts.total) })
  return <FindField className=" pdf-find" input={input} query={query} setQuery={setQuery} count={count} none={!counts.total} step={by => find('again', by < 0)} onClose={onClose} />
}
