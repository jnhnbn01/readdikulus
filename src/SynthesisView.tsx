import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  errorText,
  type Annotation,
  type ClaimCheck,
  type Lang,
  type Meta,
  type NoteKind,
  type PromptId,
  type SynthesisNote,
  type ZoteroItem,
} from './api'
import { copyToClipboard } from './citations'
import { ChevronDownIcon, CloseIcon, ExternalIcon, PlusIcon, LibraryIcon } from './Icons'
import { t, useT } from './i18n'
import { modKey } from './platform'
import { PromptFeedbackButton } from './PromptHarness'
import { RichMarkdown } from './RichMarkdown'

/** Turns `[[paperId|anchor]]` backlink markers into clickable Markdown chips for preview. */
function renderBacklinks(md: string, paperLabels: Map<string, string>): string {
  return md.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (_m, pid: string, anchor: string) => {
    const raw = paperLabels.get(pid) ?? pid
    const short = raw.length > 26 ? `${raw.slice(0, 25)}…` : raw
    return `[${short} · ${anchor}](readdikulus-jump://${encodeURIComponent(pid)}/${encodeURIComponent(anchor)})`
  })
}

const NOTE_KINDS: { id: NoteKind; label: () => string }[] = [
  { id: 'note', label: () => t('Note') },
  { id: 'analysis', label: () => t('Analysis') },
  { id: 'review', label: () => t('Review') },
  { id: 'synthesis', label: () => t('Synthesis') },
  { id: 'idea', label: () => t('Idea') },
]

function templateFor(kind: NoteKind): { title: string; body: string } {
  switch (kind) {
    case 'analysis':
      return {
        title: t('Paper analysis note'),
        body: `## ${t('Problem & Motivation')}\n- \n\n## ${t('Core Method & Equations')}\n- \n\n## ${t('Key Experiments & Numbers')}\n- \n\n## ${t('Strengths, Limitations & Takeaways')}\n- \n`,
      }
    case 'review':
      return {
        title: t('Peer review'),
        body: `## ${t('Summary')}\n\n## ${t('Strengths')}\n- \n\n## ${t('Weaknesses & Missing Ablations')}\n- \n\n## ${t('Questions for Authors')}\n1. \n\n## ${t('Overall Assessment')}\n- \n`,
      }
    case 'synthesis':
      return {
        title: t('Literature synthesis'),
        body: `## ${t('Taxonomy & Landscape')}\n- \n\n## ${t('Method Comparison')}\n| Paper | Core Idea | Key Metric | Limitation |\n| --- | --- | --- | --- |\n|  |  |  |  |\n\n## ${t('Open Gaps & Next Directions')}\n- \n`,
      }
    case 'idea':
      return {
        title: t('Research idea & hypothesis'),
        body: `## ${t('Observation / Bottleneck')}\n- \n\n## ${t('Hypothesis')}\n- \n\n## ${t('Proposed Experiment & Baselines')}\n- \n\n## ${t('Risks & Sanity Checks')}\n- \n`,
      }
    default:
      return {
        title: t('Untitled research note'),
        body: '',
      }
  }
}

function normalizeKind(k?: string): NoteKind {
  if (k === 'analysis' || k === 'review' || k === 'synthesis' || k === 'idea') return k
  return 'note'
}

export function SynthesisView({
  allPapers,
  allZoteroItems = [],
  initialPaperIds = [],
  lang,
  onOpenPaper,
  onOpenPromptSettings,
}: {
  allPapers: Meta[]
  allZoteroItems?: ZoteroItem[]
  initialPaperIds?: string[]
  lang: Lang
  onOpenPaper: (docId: string, refOrAnn?: string) => void
  onOpenPromptSettings?: (id: PromptId) => void
}) {
  useT()
  const [notes, setNotes] = useState<SynthesisNote[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<NoteKind>('note')
  const [markdown, setMarkdown] = useState('')
  const [paperIds, setPaperIds] = useState<string[]>(initialPaperIds)
  const [checks, setChecks] = useState<ClaimCheck[]>([])
  const [dirty, setDirty] = useState(false)

  // IDE Layout & Popover State
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>('split')
  const [railOpen, setRailOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(true)
  const [drawerTab, setDrawerTab] = useState<'sources' | 'highlights' | 'verify'>('sources')
  const [railFilter, setRailFilter] = useState<'all' | NoteKind>('all')
  const [railSearch, setRailSearch] = useState('')
  const [sourceSearch, setSourceSearch] = useState('')
  const [linkSearch, setLinkSearch] = useState('')
  const [openMenu, setOpenMenu] = useState<'new' | 'ai' | 'link' | 'export' | null>(null)

  // AI Co-Author State
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiInsertMode, setAiInsertMode] = useState<'replace' | 'append'>('replace')
  const [busy, setBusy] = useState<'draft' | 'verify' | 'save' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Saved Highlights fetched for linked papers
  const [linkedHighlights, setLinkedHighlights] = useState<{ paperId: string; ann: Annotation }[]>([])
  const [loadingHighlights, setLoadingHighlights] = useState(false)

  const editorRef = useRef<HTMLTextAreaElement>(null)

  const shortTitleByDocId = useMemo(() => {
    const map = new Map<string, string>()
    for (const it of allZoteroItems) {
      if (!it.shortTitle) continue
      map.set(`zotero-${it.key.toLowerCase()}`, it.shortTitle)
      if (it.arxivId) map.set(`arxiv-${it.arxivId.replace('/', '_')}`, it.shortTitle)
    }
    return map
  }, [allZoteroItems])

  const labelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of allPapers) {
      map.set(p.id, shortTitleByDocId.get(p.id) || p.title)
    }
    return map
  }, [allPapers, shortTitleByDocId])

  const flashNotice = (msg: string) => {
    setNotice(msg)
    window.setTimeout(() => setNotice(cur => (cur === msg ? null : cur)), 2000)
  }

  const loadNote = useCallback((n: SynthesisNote) => {
    setActiveId(n.id)
    setTitle(n.title)
    setKind(normalizeKind(n.kind))
    setMarkdown(n.markdown)
    setPaperIds(n.paperIds)
    setChecks(n.checks ?? [])
    setDirty(false)
    setErr(null)
  }, [])

  useEffect(() => {
    let alive = true
    api
      .synthesisList()
      .then(list => {
        if (!alive) return
        setNotes(list)
        if (list.length > 0 && !activeId) {
          loadNote(list[0]!)
        } else if (list.length === 0) {
          setActiveId(`syn-${Date.now()}`)
          setTitle(t('Untitled research note'))
          setKind('note')
          setPaperIds(initialPaperIds.length ? initialPaperIds : allPapers.slice(0, 1).map(p => p.id))
          setDirty(false)
        }
      })
      .catch(e => {
        if (alive) setErr(errorText(e))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Load saved highlights from linked papers when viewing Highlights tab
  useEffect(() => {
    if (!drawerOpen || drawerTab !== 'highlights') return
    if (paperIds.length === 0) {
      setLinkedHighlights([])
      return
    }
    let alive = true
    setLoadingHighlights(true)
    Promise.all(
      paperIds.slice(0, 8).map(pid =>
        api
          .annotationsList(pid)
          .then(list => list.filter(a => a.text.trim() || a.comment.trim()).map(ann => ({ paperId: pid, ann })))
          .catch(() => [])
      )
    )
      .then(groups => {
        if (alive) setLinkedHighlights(groups.flat())
      })
      .finally(() => {
        if (alive) setLoadingHighlights(false)
      })
    return () => {
      alive = false
    }
  }, [drawerOpen, drawerTab, paperIds])

  // Close popovers on outside click / Escape
  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest('.syn-pop-wrap')) setOpenMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  const saveCurrent = useCallback(
    async (overrides?: Partial<SynthesisNote>) => {
      const id = activeId ?? `syn-${Date.now()}`
      setBusy('save')
      setErr(null)
      try {
        const saved = await api.synthesisSave({
          id,
          title: (overrides?.title ?? title).trim() || t('Untitled research note'),
          kind: overrides?.kind ?? kind,
          tags: overrides?.tags ?? [],
          markdown: overrides?.markdown ?? markdown,
          paperIds: overrides?.paperIds ?? paperIds,
          checks: overrides?.checks ?? checks,
          updatedAt: Math.floor(Date.now() / 1000),
        })
        setActiveId(saved.id)
        setNotes(prev => [saved, ...prev.filter(n => n.id !== saved.id)])
        setDirty(false)
        if (!overrides) flashNotice(t('Saved'))
      } catch (e) {
        setErr(errorText(e))
      } finally {
        setBusy(null)
      }
    },
    [activeId, title, kind, markdown, paperIds, checks]
  )

  // ⌘S shortcut to save current research note
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveCurrent()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveCurrent])

  const createNote = (nextKind: NoteKind) => {
    setOpenMenu(null)
    const tpl = templateFor(nextKind)
    const id = `syn-${Date.now()}`
    setActiveId(id)
    setKind(nextKind)
    setTitle(tpl.title)
    setMarkdown(tpl.body)
    setPaperIds(nextKind === 'synthesis' ? allPapers.slice(0, 3).map(p => p.id) : allPapers.slice(0, 1).map(p => p.id))
    setChecks([])
    setDirty(true)
    setErr(null)
  }

  const handleDelete = async (id: string) => {
    await api.synthesisDelete(id).catch(() => {})
    setNotes(prev => {
      const rest = prev.filter(n => n.id !== id)
      if (activeId === id) {
        if (rest[0]) loadNote(rest[0])
        else createNote('note')
      }
      return rest
    })
  }

  const runAiAction = async (instruction: string, overrideKind?: NoteKind) => {
    if (busy) return
    setOpenMenu(null)
    setBusy('draft')
    setErr(null)
    const useKind = overrideKind ?? kind
    try {
      const generated = await api.synthesisDraft(title || t('Research note'), paperIds, lang, {
        kind: useKind,
        instruction,
        existingNote: markdown,
      })
      const nextMd =
        aiInsertMode === 'append' && markdown.trim()
          ? `${markdown.trimEnd()}\n\n---\n\n${generated}`
          : generated
      setMarkdown(nextMd)
      setAiPrompt('')
      if (overrideKind) setKind(overrideKind)
      await saveCurrent({ markdown: nextMd, kind: useKind })
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const handleVerify = async () => {
    if (busy || !markdown.trim()) return
    setBusy('verify')
    setErr(null)
    try {
      const nextChecks = await api.synthesisVerify(markdown, paperIds, lang)
      setChecks(nextChecks)
      setDrawerOpen(true)
      setDrawerTab('verify')
      await saveCurrent({ checks: nextChecks })
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const togglePaper = (pid: string) => {
    setPaperIds(prev => {
      const next = prev.includes(pid) ? prev.filter(x => x !== pid) : [...prev, pid]
      return next
    })
    setDirty(true)
  }

  const insertAtCursor = (snippet: string, wrapBefore?: string, wrapAfter?: string) => {
    const el = editorRef.current
    if (!el) {
      setMarkdown(prev => `${prev}${prev.endsWith('\n') || !prev ? '' : '\n'}${snippet}`)
      setDirty(true)
      return
    }
    const start = el.selectionStart
    const end = el.selectionEnd
    const selected = markdown.slice(start, end)
    const replacement = wrapBefore !== undefined ? `${wrapBefore}${selected || snippet}${wrapAfter ?? ''}` : snippet
    const next = markdown.slice(0, start) + replacement + markdown.slice(end)
    setMarkdown(next)
    setDirty(true)
    requestAnimationFrame(() => {
      el.focus()
      const pos = start + replacement.length
      el.setSelectionRange(pos, pos)
    })
  }

  const previewHtmlMd = useMemo(() => renderBacklinks(markdown, labelMap), [markdown, labelMap])

  const handlePreviewClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('a[data-href^="readdikulus-jump://"]')
    if (!a?.dataset.href) return
    e.preventDefault()
    e.stopPropagation()
    const rest = a.dataset.href.slice('readdikulus-jump://'.length)
    const [pidEnc, anchorEnc] = rest.split('/')
    if (pidEnc) {
      const pid = decodeURIComponent(pidEnc)
      const anchor = anchorEnc ? decodeURIComponent(anchorEnc) : undefined
      onOpenPaper(pid, anchor)
    }
  }

  const filteredNotes = useMemo(() => {
    const q = railSearch.trim().toLowerCase()
    return notes.filter(n => {
      if (railFilter !== 'all' && normalizeKind(n.kind) !== railFilter) return false
      if (q && !`${n.title} ${n.markdown}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [notes, railFilter, railSearch])

  const filteredSourcePapers = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase()
    const matched = allPapers.filter(p => {
      if (!q) return true
      const st = shortTitleByDocId.get(p.id) ?? ''
      return `${st} ${p.title}`.toLowerCase().includes(q)
    })
    return [...matched].sort((a, b) => {
      const la = paperIds.includes(a.id) ? 0 : 1
      const lb = paperIds.includes(b.id) ? 0 : 1
      return la - lb
    })
  }, [allPapers, sourceSearch, shortTitleByDocId, paperIds])

  const linkablePapers = useMemo(() => {
    const q = linkSearch.trim().toLowerCase()
    return allPapers
      .filter(p => {
        if (!q) return true
        const st = shortTitleByDocId.get(p.id) ?? ''
        return `${st} ${p.title}`.toLowerCase().includes(q)
      })
      .slice(0, 24)
  }, [allPapers, linkSearch, shortTitleByDocId])

  const wordCount = useMemo(() => {
    const trimmed = markdown.trim()
    return trimmed ? trimmed.split(/\s+/).length : 0
  }, [markdown])

  const kindLabel = (k?: string) => {
    const nk = normalizeKind(k)
    return NOTE_KINDS.find(x => x.id === nk)?.label() ?? t('Note')
  }

  return (
    <section className="workspace-view syn-view">
      {/* Left Collapsible Note Explorer */}
      {railOpen && (
        <aside className="syn-rail">
          <div className="syn-rail-head">
            <b>{t('Research notes')}</b>
            <div className="syn-pop-wrap">
              <button
                type="button"
                className="ui-btn primary syn-new-btn ico-menu"
                onClick={() => setOpenMenu(m => (m === 'new' ? null : 'new'))} title={t('New')} aria-label={t('New')}><Glyph name="plus" />
<ChevronDownIcon size={11} /></button>
              {openMenu === 'new' && (
                <div className="matrix-pop syn-pop-left" role="menu">
                  <div className="matrix-pop-title">{t('Note templates')}</div>
                  <button type="button" role="menuitem" onClick={() => createNote('note')}>
                    <b>{t('Blank research note')}</b>
                    <span>{t('Free-form memo, meeting notes, or reading log')}</span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => createNote('analysis')}>
                    <b>{t('Paper deep analysis')}</b>
                    <span>{t('Break down one paper: method, math, experiments & limits')}</span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => createNote('review')}>
                    <b>{t('Conference peer review')}</b>
                    <span>{t('NeurIPS / ICML review: strengths, weaknesses & questions')}</span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => createNote('synthesis')}>
                    <b>{t('Cross-paper synthesis')}</b>
                    <span>{t('Taxonomy, comparison table & research gaps across papers')}</span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => createNote('idea')}>
                    <b>{t('Experiment & idea log')}</b>
                    <span>{t('Hypotheses, baseline comparisons & ablations')}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="syn-rail-search">
            <input
              value={railSearch}
              onChange={e => setRailSearch(e.target.value)}
              placeholder={t('Search notes…')}
              spellCheck={false}
            />
          </div>

          <div className="syn-rail-filters">
            {(['all', 'analysis', 'review', 'synthesis', 'idea'] as const).map(f => (
              <button
                key={f}
                type="button"
                className={railFilter === f ? 'on' : ''}
                onClick={() => setRailFilter(f)}
              >
                {f === 'all' ? t('All') : kindLabel(f)}
              </button>
            ))}
          </div>

          <ul className="syn-list">
            {filteredNotes.map(n => (
              <li key={n.id} className={n.id === activeId ? 'on' : ''}>
                <button type="button" className="syn-item" onClick={() => loadNote(n)}>
                  <div className="syn-item-top">
                    <span className="syn-item-title">{n.title}</span>
                  </div>
                  <div className="syn-item-meta">
                    <span className={`syn-kind-tag k-${normalizeKind(n.kind)}`}>{kindLabel(n.kind)}</span>
                    {n.paperIds.length > 0 && <small>{n.paperIds.length} {t('papers')}</small>}
                  </div>
                </button>
                <button
                  type="button"
                  className="ann-card-icon-btn danger syn-item-del"
                  onClick={() => void handleDelete(n.id)}
                  title={t('Delete')}
                  aria-label={t('Delete')}
                >
                  <CloseIcon size={12} />
                </button>
              </li>
            ))}
            {filteredNotes.length === 0 && (
              <li className="syn-rail-empty muted">{t('No notes yet')}</li>
            )}
          </ul>
        </aside>
      )}

      {/* Center Research Writing Studio */}
      <div className="syn-main">
        {/* Row 1: Studio Top Header */}
        <header className="ws-head syn-head">
          <div className="syn-head-left">
            <button
              type="button"
              className={`ann-icon-btn${railOpen ? ' on' : ''}`}
              onClick={() => setRailOpen(v => !v)}
              title={t('Toggle notes list')}
              aria-label={t('Toggle notes list')}
            >
              ☰
            </button>
            <input
              className="syn-title-input"
              value={title}
              onChange={e => {
                setTitle(e.target.value)
                setDirty(true)
              }}
              placeholder={t('Note title…')}
            />
            <select
              className="syn-kind-select"
              value={kind}
              onChange={e => {
                setKind(normalizeKind(e.target.value))
                setDirty(true)
              }}
              aria-label={t('Note type')}
            >
              {NOTE_KINDS.map(k => (
                <option key={k.id} value={k.id}>
                  {k.label()}
                </option>
              ))}
            </select>
          </div>

          <div className="ws-actions">
            <div className="seg-control">
              {(['edit', 'split', 'preview'] as const).map(m => (
                <button key={m} type="button" className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                  {m === 'edit' ? t('Edit') : m === 'split' ? t('Split') : t('Preview')}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`ui-btn${dirty ? ' primary' : ''} ico`}
              disabled={!!busy}
              onClick={() => void saveCurrent()}
              title="⌘S" aria-label={busy === 'save' ? t('Saving…') : t('Save')}><Glyph name="save" busy={busy === 'save'} /></button>

            <div className="syn-pop-wrap">
              <button
                type="button"
                className={`ui-btn${openMenu === 'export' ? ' on' : ''} ico-menu`}
                onClick={() => setOpenMenu(m => (m === 'export' ? null : 'export'))} title={t('Export')} aria-label={t('Export')}><Glyph name="download" />
<ChevronDownIcon size={11} /></button>
              {openMenu === 'export' && (
                <div className="matrix-pop" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null)
                      void copyToClipboard(markdown).then(() => flashNotice(t('Markdown copied')))
                    }}
                  >
                    <b>{t('Copy Markdown')}</b>
                    <span>{t('Copy raw note with equations & backlinks')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null)
                      void api
                        .saveTextFile(`${(title || 'research-note').replace(/[^\w-]+/g, '_')}.md`, markdown, 'md')
                        .then(ok => ok && flashNotice(t('Saved Markdown file')))
                    }}
                  >
                    <b>{t('Save as .md file')}</b>
                    <span>{t('Export for Obsidian, Notion, or paper drafting')}</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className={`ui-btn${drawerOpen ? ' on' : ''} ico-menu`}
              title={t('Sources')}
              aria-label={t('Sources')}
              onClick={() => setDrawerOpen(v => !v)}
            >
              <LibraryIcon size={14} /> <span>{paperIds.length}</span>
            </button>
          </div>
        </header>

        {/* Row 2: Compact Markdown + Universal AI Co-Author Toolbar */}
        <div className="syn-toolbar">
          <div className="syn-fmt-group">
            <button type="button" className="syn-fmt-btn" onClick={() => insertAtCursor('## ', '## ', '')} title={t('Heading')}>H2</button>
            <button type="button" className="syn-fmt-btn" onClick={() => insertAtCursor('text', '**', '**')} title={t('Bold')}><b>B</b></button>
            <button type="button" className="syn-fmt-btn" onClick={() => insertAtCursor('text', '*', '*')} title={t('Italic')}><i>I</i></button>
            <button type="button" className="syn-fmt-btn" onClick={() => insertAtCursor('code', '`', '`')} title={t('Inline code')}>&lt;/&gt;</button>
            <button type="button" className="syn-fmt-btn" onClick={() => insertAtCursor('\n$$\n\n$$\n')} title={t('Display equation')}>∑</button>
            <button
              type="button"
              className="syn-fmt-btn"
              onClick={() => insertAtCursor('\n| Paper | Method | Result |\n| --- | --- | --- |\n|  |  |  |\n')}
              title={t('Insert table')}
            >
              ⊞
            </button>
            <button type="button" className="syn-fmt-btn" onClick={() => insertAtCursor('> ', '> ', '')} title={t('Blockquote')}>❝</button>

            <span className="dock-sep" aria-hidden="true" />

            <div className="syn-pop-wrap">
              <button
                type="button"
                className={`syn-fmt-btn wide${openMenu === 'link' ? ' on' : ''}`}
                onClick={() => setOpenMenu(m => (m === 'link' ? null : 'link'))}
                title={t('Insert clickable paper backlink')}
              >
                [[ {t('Link paper')}
              </button>
              {openMenu === 'link' && (
                <div className="matrix-pop syn-pop-left matrix-paper-pop" role="menu">
                  <input
                    className="matrix-pop-search"
                    value={linkSearch}
                    onChange={e => setLinkSearch(e.target.value)}
                    placeholder={t('Search paper to cite…')}
                    autoFocus
                    spellCheck={false}
                  />
                  <div className="matrix-pop-list">
                    {linkablePapers.map(p => {
                      const st = shortTitleByDocId.get(p.id)
                      return (
                        <button
                          key={p.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (!paperIds.includes(p.id)) togglePaper(p.id)
                            insertAtCursor(`[[${p.id}|§1]]`)
                            setOpenMenu(null)
                            setLinkSearch('')
                          }}
                        >
                          {st && <span className="matrix-short-pill">{st}</span>}
                          <b>{p.title}</b>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="syn-ai-group">
            <div className="syn-pop-wrap">
              <button
                type="button"
                className="ui-btn primary syn-ai-trigger"
                disabled={!!busy}
                onClick={() => setOpenMenu(m => (m === 'ai' ? null : 'ai'))}
              >
                {busy === 'draft' ? (
                  t('Generating…')
                ) : (
                  <>
                    <span>✦ {t('AI Agent')}</span>
                    <ChevronDownIcon size={12} />
                  </>
                )}
              </button>
              {openMenu === 'ai' && (
                <div className="matrix-pop syn-ai-pop" role="dialog" aria-label={t('AI research co-author')}>
                  <form
                    className="syn-ai-prompt-form"
                    onSubmit={e => {
                      e.preventDefault()
                      if (aiPrompt.trim()) void runAiAction(aiPrompt.trim())
                    }}
                  >
                    <input
                      value={aiPrompt}
                      onChange={e => setAiPrompt(e.target.value)}
                      placeholder={t('Ask AI to analyze, review, expand, or refine…')}
                      autoFocus
                      spellCheck={false}
                    />
                    <button type="submit" className="ui-btn primary" disabled={!aiPrompt.trim()}>
                      ↑
                    </button>
                  </form>
                  <div className="syn-ai-mode-row">
                    <span className="ws-meta">
                      {paperIds.length > 0
                        ? t('Context: {n} linked papers', { n: paperIds.length })
                        : t('No papers linked (note-only)')}
                    </span>
                    <div className="seg-control syn-mini-seg">
                      <button
                        type="button"
                        className={aiInsertMode === 'replace' ? 'on' : ''}
                        onClick={() => setAiInsertMode('replace')}
                      >
                        {t('Replace')}
                      </button>
                      <button
                        type="button"
                        className={aiInsertMode === 'append' ? 'on' : ''}
                        onClick={() => setAiInsertMode('append')}
                      >
                        {t('Append')}
                      </button>
                    </div>
                  </div>
                  <div className="matrix-pop-title">{t('Research actions')}</div>
                  <button
                    type="button"
                    onClick={() =>
                      void runAiAction(
                        t('Write a deep technical analysis of the linked paper(s): problem, core method & equations, key experimental results, and limitations.'),
                        'analysis'
                      )
                    }
                  >
                    <b>{t('Deep paper analysis')}</b>
                    <span>{t('Detailed technical breakdown with equations & evidence')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runAiAction(
                        t('Write a rigorous NeurIPS/ICML-style peer review: Summary, Strengths, Weaknesses & missing ablations, Questions for authors, and Overall assessment.'),
                        'review'
                      )
                    }
                  >
                    <b>{t('Peer review (NeurIPS / ICML)')}</b>
                    <span>{t('Critical strengths, weaknesses & reviewer questions')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runAiAction(
                        t('Synthesize the linked papers into a structured literature review with taxonomy, comparison table, and open research gaps.'),
                        'synthesis'
                      )
                    }
                  >
                    <b>{t('Cross-paper synthesis')}</b>
                    <span>{t('Compare methods, baselines & trade-offs in one table')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runAiAction(
                        t('Extract concrete research gaps, 3 testable follow-up hypotheses, and an ablation/experiment plan grounded in these papers.'),
                        'idea'
                      )
                    }
                  >
                    <b>{t('Research gaps & follow-up ideas')}</b>
                    <span>{t('Identify bottlenecks & propose testable hypotheses')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!markdown.trim()}
                    onClick={() =>
                      void runAiAction(
                        t('Refine, tighten, and restructure my existing note clearly while preserving all facts, equations, and [[paperId|anchor]] backlinks.')
                      )
                    }
                  >
                    <b>{t('Refine & structure current note')}</b>
                    <span>{t('Polish your draft without losing your arguments')}</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="ui-btn"
              disabled={!!busy || !markdown.trim()}
              onClick={() => void handleVerify()}
            >
              {busy === 'verify' ? t('Verifying…') : `✓ ${t('Verify claims')}`}
            </button>

            <PromptFeedbackButton promptId="synthesis" lang={lang} onOpenSettings={onOpenPromptSettings} />
          </div>
        </div>

        {err && <div className="prompt-status err">{err}</div>}
        {notice && <div className="prompt-status ok">{notice}</div>}

        {/* Writing & Live Preview Surface */}
        <div className={`syn-body mode-${mode}`}>
          {(mode === 'edit' || mode === 'split') && (
            <textarea
              ref={editorRef}
              className="syn-editor"
              value={markdown}
              onChange={e => {
                setMarkdown(e.target.value)
                setDirty(true)
              }}
              placeholder={t('Write a paper analysis, peer review, idea log, or cross-paper synthesis… Use [[paperId|§]] backlinks or open AI Agent above.')}
            />
          )}
          {(mode === 'preview' || mode === 'split') && (
            <div className="syn-preview" onClickCapture={handlePreviewClick}>
              {markdown.trim() ? (
                <RichMarkdown text={previewHtmlMd} />
              ) : (
                <div className="syn-preview-empty muted">
                  <p>{t('Start typing in Markdown or pick an AI Agent action above.')}</p>
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="syn-status-foot">
          <span>{t('{n} words', { n: wordCount })}</span>
          <span>·</span>
          <span>{paperIds.length} {t('linked papers')}</span>
          {checks.length > 0 && (
            <>
              <span>·</span>
              <button
                type="button"
                className="syn-foot-link"
                onClick={() => {
                  setDrawerOpen(true)
                  setDrawerTab('verify')
                }}
              >
                {checks.filter(c => c.status === 'verified').length}/{checks.length} {t('claims verified')}
              </button>
            </>
          )}
        </footer>
      </div>

      {/* Right Collapsible Context Drawer: Sources · Highlights · Claim Verifier */}
      {drawerOpen && (
        <aside className="syn-drawer">
          <div className="syn-drawer-head">
            <div className="ann-panel-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'sources'}
                className={drawerTab === 'sources' ? 'on' : ''}
                onClick={() => setDrawerTab('sources')}
              >
                {t('Sources')} ({paperIds.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'highlights'}
                className={drawerTab === 'highlights' ? 'on' : ''}
                onClick={() => setDrawerTab('highlights')}
              >
                {t('Highlights')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'verify'}
                className={drawerTab === 'verify' ? 'on' : ''}
                onClick={() => setDrawerTab('verify')}
              >
                {t('Verify')} {checks.length > 0 ? `(${checks.length})` : ''}
              </button>
            </div>
          </div>

          {drawerTab === 'sources' ? (
            <div className="syn-drawer-body">
              <div className="syn-drawer-search">
                <input
                  value={sourceSearch}
                  onChange={e => setSourceSearch(e.target.value)}
                  placeholder={t('Link papers to this note…')}
                  spellCheck={false}
                />
              </div>
              <div className="syn-source-list">
                {filteredSourcePapers.map(p => {
                  const linked = paperIds.includes(p.id)
                  const st = shortTitleByDocId.get(p.id)
                  return (
                    <div key={p.id} className={`syn-source-row${linked ? ' linked' : ''}`}>
                      <label className="syn-source-check">
                        <input type="checkbox" checked={linked} onChange={() => togglePaper(p.id)} />
                        <div className="syn-source-info">
                          {st && <span className="matrix-short-pill">{st}</span>}
                          <span className="syn-source-title" lang="en">{p.title}</span>
                        </div>
                      </label>
                      <button
                        type="button"
                        className="ann-icon-btn"
                        onClick={() => onOpenPaper(p.id)}
                        title={t('Open paper')}
                        aria-label={t('Open paper')}
                      >
                        <ExternalIcon />
                      </button>
                    </div>
                  )
                })}
                {filteredSourcePapers.length === 0 && (
                  <p className="syn-rail-empty muted">{t('No matching papers')}</p>
                )}
              </div>
            </div>
          ) : drawerTab === 'highlights' ? (
            <div className="syn-drawer-body syn-drawer-pad">
              {paperIds.length === 0 ? (
                <p className="syn-rail-empty muted">{t('Link one or more papers in Sources to browse and insert highlights.')}</p>
              ) : loadingHighlights ? (
                <p className="syn-rail-empty muted">{t('Loading…')}</p>
              ) : linkedHighlights.length === 0 ? (
                <p className="syn-rail-empty muted">{t('No saved highlights in the linked papers yet.')}</p>
              ) : (
                <div className="syn-hl-list">
                  {linkedHighlights.map(({ paperId, ann }) => {
                    const anchor = ann.pageLabel?.trim() ? `p. ${ann.pageLabel.trim()}` : `ann:${ann.id}`
                    return (
                      <article key={`${paperId}:${ann.id}`} className="syn-hl-card" style={{ '--ann-color': ann.color } as React.CSSProperties}>
                        <div className="syn-hl-top">
                          <span className="matrix-short-pill">{labelMap.get(paperId) ?? paperId}</span>
                          <button
                            type="button"
                            className="syn-hl-insert ico"
                            onClick={() => {
                              const quoteLine = ann.text.trim() ? `> ${ann.text.trim()}\n` : ''
                              const noteLine = ann.comment.trim() ? `${ann.comment.trim()} ` : ''
                              insertAtCursor(`\n${quoteLine}${noteLine}[[${paperId}|${anchor}]]\n`)
                            }} title={t('Insert')} aria-label={t('Insert')}><Glyph name="plus" /></button>
                        </div>
                        {ann.text && <blockquote className="syn-hl-quote">{ann.text}</blockquote>}
                        {ann.comment && <p className="syn-hl-comment">{ann.comment}</p>}
                      </article>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="syn-drawer-body syn-drawer-pad">
              {checks.length === 0 ? (
                <div className="syn-verify-empty">
                  <p className="muted">{t('Verify factual claims in your note against the linked papers.')}</p>
                  <button
                    type="button"
                    className="ui-btn primary"
                    disabled={!!busy || !markdown.trim()}
                    onClick={() => void handleVerify()}
                  >
                    {busy === 'verify' ? t('Verifying…') : `✓ ${t('Verify claims')}`}
                  </button>
                </div>
              ) : (
                <div className="syn-verify-list">
                  {checks.map((c, i) => (
                    <div key={i} className={`syn-check-card status-${c.status}`}>
                      <div className="syn-check-top">
                        <span className={`syn-status-pill ${c.status}`}>
                          {c.status === 'verified' ? t('Verified') : c.status === 'needs_check' ? t('Needs check') : t('Unsupported')}
                        </span>
                        {c.paperId && (
                          <button
                            type="button"
                            className="cite-chip"
                            onClick={() => onOpenPaper(c.paperId, c.anchor || undefined)}
                          >
                            {(labelMap.get(c.paperId) ?? c.paperId).slice(0, 22)}{c.anchor ? ` · ${c.anchor}` : ''}
                          </button>
                        )}
                      </div>
                      <p className="syn-check-claim">{c.claim}</p>
                      <p className="syn-check-reason">{c.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </aside>
      )}
    </section>
  )
}
