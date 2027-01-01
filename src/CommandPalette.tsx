import { FirstPage } from './FirstPage'
import { Glyph, type GlyphName } from './Glyph'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type HybridHit, type Lang, type Meta, type ZoteroItem } from './api'
import { t, useT } from './i18n'
import { shortcutFor } from './keymap'

export type PaletteCommandId =
  | 'guide'
  | 'code'
  | 'new-tab'
  | 'reopen-tab'
  | 'ai-survey'
  | 'arxiv'
  | 'hot'
  | 'ranking'
  | 'graph'
  | 'mindmap'
  | 'distill'
  | 'split'
  | 'dock-ai'
  | 'toggle-theme'
  | 'toggle-reader-light'
  | 'settings'
  | 'shortcuts'
  | 'about'
  | 'add-pdf'
  | 'unfiled'
  | 'duplicates'
  | 'zen'
  | 'bottom-panel'
  | 'ai-activity'
  | 'reading-board'
  | 'quick-open'
  | 'go-symbol'
  | 'layout-reading'
  | 'layout-notes'
  | 'layout-compare'
  | 'layout-review'
  | 'toggle-preview-tabs'
  | 'mark-done'
  | 'mark-revisit'
  | 'new-window'
  | 'toggle-glossary-terms'
  | 'toggle-library-qa'

export type PaletteAction =
  | { kind: 'open-hit'; hit: HybridHit }
  | { kind: 'open-local'; docId: string; title: string }
  | { kind: 'open-zotero'; item: ZoteroItem }
  | { kind: 'command'; id: PaletteCommandId }

/** What stands before a command; the same drawing as on its button, where it has one. */
const SIGNS: Partial<Record<PaletteCommandId, GlyphName>> = {
  'ai-survey': 'survey', arxiv: 'feed', hot: 'feed', ranking: 'podium', mindmap: 'mindmap', graph: 'graph', 'quick-open': 'search', 'go-symbol': 'outline', distill: 'distill', guide: 'autoMarker', code: 'code',
  zen: 'fit', 'bottom-panel': 'window', 'ai-activity': 'spark', 'reading-board': 'columns', 'mark-done': 'check', 'mark-revisit': 'refresh', 'new-window': 'open', 'layout-reading': 'onePage', 'layout-notes': 'pencil',
  'layout-compare': 'columns', 'layout-review': 'sidebar', 'toggle-library-qa': 'library', 'toggle-glossary-terms': 'translate', 'toggle-preview-tabs': 'eye', split: 'columns', 'dock-ai': 'sidebar', 'toggle-theme': 'eye',
  'toggle-reader-light': 'onePage', 'reopen-tab': 'undo', 'add-pdf': 'plus', unfiled: 'folder', duplicates: 'copy', 'new-tab': 'plus', shortcuts: 'selectAll', settings: 'more', about: 'info',
}

export function CommandPalette({
  lang,
  papers,
  allZoteroItems,
  onSelect,
  onClose,
}: {
  lang: Lang
  papers: Meta[]
  allZoteroItems: ZoteroItem[]
  onSelect: (action: PaletteAction) => void
  onClose: () => void
}) {
  useT()
  const [query, setQuery] = useState('')
  const [fullHits, setFullHits] = useState<HybridHit[]>([])
  const [searching, setSearching] = useState(false)
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const seqRef = useRef(0)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    const q = query.trim()
    const seq = ++seqRef.current
    if (q.length < 2) {
      setFullHits([])
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = window.setTimeout(() => {
      api
        .librarySearchHybrid(q, lang, 24)
        .then(res => {
          if (seq === seqRef.current) setFullHits(res)
        })
        .catch(() => {
          if (seq === seqRef.current) setFullHits([])
        })
        .finally(() => {
          if (seq === seqRef.current) setSearching(false)
        })
    }, 140)
    return () => window.clearTimeout(timer)
  }, [query, lang])

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list: { key: string; group: string; title: string; sub?: string; badge?: string; action: PaletteAction }[] = []

    const commands: { id: PaletteCommandId; label: string; sub: string }[] = [
      { id: 'ai-survey', label: t('AI Survey'), sub: t('Find papers with AI') },
      { id: 'arxiv', label: 'arXiv', sub: t('Newest AI papers on arXiv, and search') },
      { id: 'hot', label: t('Hot Papers'), sub: t('Trending AI papers from alphaXiv and Hugging Face') },
      { id: 'ranking', label: t('AI Ranking'), sub: t('Universities by their AI papers, from CSRankings') },
      { id: 'mindmap', label: 'Mind Map', sub: t('Your papers and what links them') },
      { id: 'graph', label: t('Citation lineage graph'), sub: t('Explore library citation connections') },
      { id: 'quick-open', label: t('Quick open: tabs and papers'), sub: shortcutFor('quickOpen') },
      { id: 'go-symbol', label: t('Go to section, figure, table or equation'), sub: shortcutFor('goToSymbol') },
      { id: 'distill', label: 'Distill', sub: t('Write what of the paper is to last') },
      { id: 'guide', label: t('Auto Highlight'), sub: t('Key sentences, evidence and symbols') },
      { id: 'code', label: t('Paper and code'), sub: t('The lines that carry out each equation') },
      { id: 'zen', label: t('Toggle focus mode'), sub: shortcutFor('toggleZen') },
      { id: 'bottom-panel', label: t('Toggle bottom panel (problems, tasks, activity)'), sub: shortcutFor('toggleBottomPanel') },
      { id: 'ai-activity', label: t('AI activity & token usage'), sub: t('Per-paper history and usage by model') },
      { id: 'reading-board', label: t('Open the reading board'), sub: shortcutFor('readingBoard') },
      { id: 'mark-done', label: t('Mark this paper as done'), sub: t('Reading workflow') },
      { id: 'mark-revisit', label: t('Mark this paper to revisit'), sub: t('Reading workflow') },
      { id: 'new-window', label: t('Move the current tab to a new window'), sub: shortcutFor('detachTab') },
      { id: 'layout-reading', label: t('Layout: Reading'), sub: t('Layout presets') },
      { id: 'layout-notes', label: t('Layout: Note-taking'), sub: t('Layout presets') },
      { id: 'layout-compare', label: t('Layout: Compare'), sub: t('Layout presets') },
      { id: 'layout-review', label: t('Layout: Review (PDF + notes)'), sub: t('Layout presets') },
      { id: 'toggle-library-qa', label: t('Turn library Q&A on or off'), sub: t('Ask across your whole library (uses more tokens)') },
      { id: 'toggle-glossary-terms', label: t('Show or hide glossary terms in the paper'), sub: t('Underline glossary terms and show their translation on hover') },
      { id: 'toggle-preview-tabs', label: t('Turn preview tabs on or off'), sub: t('Reuse one tab for papers you are only glancing at') },
      { id: 'split', label: t('Toggle split view'), sub: shortcutFor('toggleSplit') },
      { id: 'dock-ai', label: t('Dock AI side panel'), sub: t('Ask AI beside the paper') },
      { id: 'toggle-theme', label: t('Toggle Light / Dark theme'), sub: shortcutFor('toggleTheme') },
      { id: 'toggle-reader-light', label: t('Keep paper reader in light mode'), sub: t('Keep paper canvas bright in dark mode') },
      { id: 'reopen-tab', label: t('Reopen closed tab'), sub: shortcutFor('reopenTab') },
      { id: 'add-pdf', label: t('Add PDF to Zotero'), sub: t('Import a local PDF file') },
      { id: 'unfiled', label: t('Unfiled items'), sub: t('Papers not in any collection') },
      { id: 'duplicates', label: t('Duplicate items'), sub: t('Review and merge duplicates') },
      { id: 'new-tab', label: t('New tab'), sub: '⌘T' },
      { id: 'shortcuts', label: t('Keyboard shortcuts'), sub: '⌘/' },
      { id: 'settings', label: t('Settings'), sub: '⌘,' },
      { id: 'about', label: t('About Readdikulus'), sub: t('Version, updates & developer info') },
    ]

    if (!q) {
      for (const p of papers.slice(0, 6)) {
        list.push({
          key: `local:${p.id}`,
          group: t('Downloaded papers'),
          title: p.title,
          action: { kind: 'open-local', docId: p.id, title: p.title },
        })
      }
      for (const c of commands) {
        list.push({
          key: `cmd:${c.id}`,
          group: t('Quick actions'),
          title: c.label,
          sub: c.sub,
          action: { kind: 'command', id: c.id },
        })
      }
      return list
    }

    // 1. Zotero library metadata matches — rank shortTitle exact/prefix/substring hits at the very top
    const compactQ = q.replace(/[\s\-_:./]+/g, '')
    const tokens = q.split(/\s+/).filter(Boolean)
    const zMatches: { item: ZoteroItem; rank: number }[] = []
    const seenZ = new Set<string>()
    for (const it of allZoteroItems) {
      if (seenZ.has(it.key)) continue
      const st = (it.shortTitle ?? '').trim().toLowerCase()
      const stCompact = st.replace(/[\s\-_:./]+/g, '')
      const title = it.title.trim().toLowerCase()
      const titleCompact = title.replace(/[\s\-_:./]+/g, '')
      const hay = `${st} ${title} ${it.publicationTitle ?? ''} ${it.authors.join(' ')} ${it.year} ${it.tags.join(' ')} ${it.arxivId ?? ''} ${it.doi}`.toLowerCase()
      const compactHay = hay.replace(/[\s\-_:./]+/g, '')
      const ok = tokens.every(tok => {
        if (hay.includes(tok)) return true
        const ct = tok.replace(/[\s\-_:./]+/g, '')
        return ct.length > 0 && compactHay.includes(ct)
      })
      if (!ok) continue
      seenZ.add(it.key)
      let rank = 6
      if (st && (st === q || (compactQ && stCompact === compactQ))) rank = 0
      else if (st && (st.startsWith(q) || (compactQ && stCompact.startsWith(compactQ)))) rank = 1
      else if (st && (st.includes(q) || (compactQ && stCompact.includes(compactQ)))) rank = 2
      else if (title === q || (compactQ && titleCompact === compactQ)) rank = 3
      else if (title.startsWith(q) || (compactQ && titleCompact.startsWith(compactQ))) rank = 4
      else if (title.includes(q) || (compactQ && titleCompact.includes(compactQ))) rank = 5
      zMatches.push({ item: it, rank })
    }
    zMatches.sort((a, b) => a.rank - b.rank)

    // Put exact/prefix/substring shortTitle hits first so short-title lookups are immediately #1
    for (const { item: it } of zMatches.filter(m => m.rank <= 2).slice(0, 6)) {
      list.push({
        key: `z-short:${it.key}`,
        group: 'Zotero',
        title: it.title,
        sub: [it.shortTitle, it.authors.slice(0, 2).join(', '), it.year].filter(Boolean).join(' · '),
        badge: it.shortTitle || undefined,
        action: { kind: 'open-zotero', item: it },
      })
    }

    // 2. Hybrid BM25 + conceptual semantic matches (body, translations, highlights, child notes)
    const kindLabel = (k: HybridHit['matchKind']) =>
      k === 'annotation'
        ? t('Highlight')
        : k === 'note'
          ? t('Note')
          : k === 'translation'
            ? t('Translation')
            : k === 'body'
              ? t('Original')
              : t('Title')

    for (let i = 0; i < fullHits.length; i++) {
      const h = fullHits[i]!
      list.push({
        key: `ft:${h.docId}:${h.matchKind}:${i}`,
        group: t('Hybrid semantic & full-text'),
        title: h.title,
        sub: h.snippet,
        badge: kindLabel(h.matchKind),
        action: { kind: 'open-hit', hit: h },
      })
    }

    // 3. Remaining Zotero library metadata matches
    for (const { item: it } of zMatches.filter(m => m.rank > 2).slice(0, 8)) {
      list.push({
        key: `z:${it.key}`,
        group: 'Zotero',
        title: it.title,
        sub: [it.shortTitle, it.authors.slice(0, 2).join(', '), it.year].filter(Boolean).join(' · '),
        action: { kind: 'open-zotero', item: it },
      })
    }

    // 3. Matching quick commands
    for (const c of commands) {
      if (c.label.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q)) {
        list.push({
          key: `cmd:${c.id}`,
          group: t('Quick actions'),
          title: c.label,
          sub: c.sub,
          action: { kind: 'command', id: c.id },
        })
      }
    }
    return list
  }, [query, papers, allZoteroItems, fullHits])

  useEffect(() => {
    setCursor(0)
  }, [query, fullHits.length])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setCursor(c => (items.length ? (c + 1) % items.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setCursor(c => (items.length ? (c - 1 + items.length) % items.length : 0))
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      const picked = items[cursor]
      if (picked) {
        onSelect(picked.action)
        onClose()
      }
    }
  }

  let lastGroup = ''
  const on = items[cursor]
  const seen = on && on.action.kind !== 'command' && 'docId' in on.action ? (on.action.docId as string) : null

  return (
    <div className="modal-back cmd-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`modal cmd-palette${seen ? ' with-page' : ''}`} role="dialog" aria-modal="true" aria-label={t('Quick search')} onKeyDown={onKeyDown}>
        <div className="cmd-head">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" />
            <path d="m10.7 10.7 3.4 3.4" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('Search papers, full text, translations, notes, or commands…')}
            spellCheck={false}
          />
          {searching && <span className="cmd-spin" aria-hidden="true" />}
        </div>
        <div className="cmd-body">
        <div className="cmd-list" role="listbox">
          {items.map((item, idx) => {
            const showGroup = item.group !== lastGroup
            lastGroup = item.group
            return (
              <div key={item.key}>
                {showGroup && <div className="cmd-group">{item.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === cursor}
                  className={`cmd-item${idx === cursor ? ' on' : ''}`}
                  onMouseEnter={() => setCursor(idx)}
                  onClick={() => {
                    onSelect(item.action)
                    onClose()
                  }}
                >
                  <span className="cmd-item-icon" aria-hidden="true"><Glyph name={item.action.kind === 'command' ? (SIGNS[item.action.id] ?? 'target') : 'file'} size={15} /></span>
                  <span className="cmd-item-title">{item.title}</span>
                  {item.sub && <span className="cmd-item-sub">{item.sub}</span>}
                  {item.badge && <span className="cmd-item-badge">{item.badge}</span>}
                </button>
              </div>
            )
          })}
          {!searching && items.length === 0 && (
            <div className="cmd-empty">{t('No matching papers, passages, or notes')}</div>
          )}
        </div>
        {seen && (
          <div className="cmd-page" aria-hidden="true">
            <FirstPage key={seen} docId={seen} large />
          </div>
        )}
        </div>
      </div>
    </div>
  )
}
