import { useEffect, useMemo, useRef, useState } from 'react'
import { t, useT } from './i18n'
import { outlineLabel } from './Outline'
import type { OutlineItem } from './paperIndex'

export type QuickTab = { id: number; label: string; detail: string; active: boolean }
export type QuickPaper = { id: string; title: string; detail: string }

type Row =
  | { key: string; group: string; title: string; sub: string; badge?: string; run: () => void }

/** Subsequence match score (lower is better), or -1. Contiguous and early matches rank first. */
function score(hay: string, q: string): number {
  if (!q) return 0
  const h = hay.toLowerCase()
  const at = h.indexOf(q)
  if (at >= 0) return at === 0 ? 0 : 1 + at / 1000
  let i = 0
  let gaps = 0
  let last = -1
  for (const ch of q) {
    const found = h.indexOf(ch, i)
    if (found < 0) return -1
    if (last >= 0 && found > last + 1) gaps++
    last = found
    i = found + 1
  }
  return 10 + gaps
}

/**
 * Navigation-only palette, like an IDE's Go to File / Go to Symbol: ⌘P lists open tabs and papers;
 * ⌘⇧O (or typing `@`) lists the current paper's sections, figures, tables and equations.
 */
export function QuickOpen({
  initialMode,
  tabs,
  papers,
  outline,
  onPickTab,
  onOpenPaper,
  onJumpBlock,
  onClose,
}: {
  initialMode: 'files' | 'symbols'
  tabs: QuickTab[]
  papers: QuickPaper[]
  outline: OutlineItem[] | null
  onPickTab: (id: number) => void
  onOpenPaper: (id: string, title: string) => void
  onJumpBlock: (blockIndex: number) => void
  onClose: () => void
}) {
  useT()
  const [query, setQuery] = useState(initialMode === 'symbols' ? '@' : '')
  const [cursor, setCursor] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => input.current?.focus(), [])

  const symbols = query.startsWith('@')
  const q = (symbols ? query.slice(1) : query).trim().toLowerCase()

  const rows = useMemo<Row[]>(() => {
    if (symbols) {
      if (!outline) return []
      const kindName = (k: OutlineItem['kind']) =>
        k === 'section' ? t('Section') : k === 'figure' ? t('Figure') : k === 'table' ? t('Table') : t('Equation')
      return outline
        .map(it => ({ it, s: score(`${it.label} ${outlineLabel(it)} ${it.sub}`, q) }))
        .filter(x => x.s >= 0)
        .sort((a, b) => (q ? a.s - b.s : 0))
        .slice(0, 120)
        .map(({ it }) => ({
          key: `sym:${it.blockIndex}`,
          group: t('This paper'),
          title: it.kind === 'section' ? `${'  '.repeat(Math.max(0, it.depth - 1))}${it.label}` : outlineLabel(it),
          sub: it.sub,
          badge: kindName(it.kind),
          run: () => onJumpBlock(it.blockIndex),
        }))
    }
    const out: Row[] = []
    const tabRows = tabs
      .map(x => ({ x, s: score(`${x.label} ${x.detail}`, q) }))
      .filter(r => r.s >= 0)
      .sort((a, b) => (q ? a.s - b.s : 0))
    for (const { x } of tabRows) {
      out.push({
        key: `tab:${x.id}`,
        group: t('Open tabs'),
        title: x.label,
        sub: x.detail,
        badge: x.active ? t('Current') : undefined,
        run: () => onPickTab(x.id),
      })
    }
    const paperRows = papers
      .map(p => ({ p, s: score(`${p.title} ${p.detail}`, q) }))
      .filter(r => r.s >= 0)
      .sort((a, b) => (q ? a.s - b.s : 0))
      .slice(0, 60)
    for (const { p } of paperRows) {
      out.push({ key: `paper:${p.id}`, group: t('Papers'), title: p.title, sub: p.detail, run: () => onOpenPaper(p.id, p.title) })
    }
    return out
  }, [symbols, q, outline, tabs, papers, onJumpBlock, onPickTab, onOpenPaper])

  useEffect(() => setCursor(0), [query])
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('.cmd-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const pick = (row: Row | undefined) => {
    if (!row) return
    onClose()
    row.run()
  }

  let lastGroup = ''
  return (
    <div className="modal-back cmd-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div
        className="modal cmd-palette quick-open"
        role="dialog"
        aria-modal="true"
        aria-label={symbols ? t('Go to section, figure, table or equation') : t('Quick open')}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setCursor(c => (rows.length ? (c + 1) % rows.length : 0))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setCursor(c => (rows.length ? (c - 1 + rows.length) % rows.length : 0))
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            pick(rows[cursor])
          }
        }}
      >
        <div className="cmd-head">
          <span className="qo-mode" aria-hidden="true">{symbols ? '@' : '⌘P'}</span>
          <input
            ref={input}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={
              symbols
                ? t('Go to a section, figure, table or equation in this paper…')
                : t('Go to an open tab or paper… (type @ for this paper’s sections)')
            }
            spellCheck={false}
          />
          <kbd>ESC</kbd>
        </div>
        <div className="cmd-list" role="listbox" ref={list}>
          {rows.map((row, idx) => {
            const showGroup = row.group !== lastGroup
            lastGroup = row.group
            return (
              <div key={row.key}>
                {showGroup && <div className="cmd-group">{row.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === cursor}
                  className={`cmd-item${idx === cursor ? ' on' : ''}`}
                  onMouseEnter={() => setCursor(idx)}
                  onClick={() => pick(row)}
                >
                  <div className="cmd-item-top">
                    <span className="cmd-item-title qo-title">{row.title}</span>
                    {row.badge && <span className="cmd-item-badge">{row.badge}</span>}
                  </div>
                  {row.sub && <div className="cmd-item-sub">{row.sub}</div>}
                </button>
              </div>
            )
          })}
          {rows.length === 0 && (
            <div className="cmd-empty">{symbols && !outline ? t('Open a paper to jump inside it') : t('Nothing matches')}</div>
          )}
        </div>
      </div>
    </div>
  )
}
