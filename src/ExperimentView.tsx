import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  api,
  errorText,
  type ClaimCheck,
  type ExperimentFocus,
  type ExperimentPlan,
  type Lang,
  type Meta,
  type PaperResource,
  type PromptId,
  type ZoteroItem,
} from './api'
import { copyToClipboard } from './citations'
import { ChevronDownIcon, CloseIcon, ExternalIcon, PlusIcon } from './Icons'
import { t, useT } from './i18n'
import { modKey } from './platform'
import { PromptFeedbackButton } from './PromptHarness'
import { RichMarkdown } from './RichMarkdown'

const FOCUS_OPTIONS: { id: ExperimentFocus; label: () => string; desc: () => string }[] = [
  {
    id: 'full',
    label: () => t('Full analysis'),
    desc: () => t('Experimental setup, ablation breakdown, step-by-step reproduction, and fair comparison guide'),
  },
  {
    id: 'repro',
    label: () => t('Reproduction'),
    desc: () => t('Code setup, sanity checks, lightweight baseline validation, and single-GPU scaling tips'),
  },
  {
    id: 'benchmark',
    label: () => t('Comparison'),
    desc: () => t('Fair-comparison fixed protocol, recommended ablation table, and follow-up hypotheses'),
  },
  {
    id: 'ablation',
    label: () => t('Ablations'),
    desc: () => t('Isolate core performance drivers, hyperparameter sensitivities, and failure modes'),
  },
]

function normalizeFocus(f?: string): ExperimentFocus {
  if (f === 'repro' || f === 'benchmark' || f === 'ablation') return f
  return 'full'
}

/** Turns `[[paperId|anchor]]` backlinks into clickable chips for preview. */
function renderBacklinks(md: string, paperLabels: Map<string, string>): string {
  return md.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (_m, pid: string, anchor: string) => {
    const raw = paperLabels.get(pid) ?? pid
    const short = raw.length > 26 ? `${raw.slice(0, 25)}…` : raw
    return `[${short} · ${anchor}](readdikulus-jump://${encodeURIComponent(pid)}/${encodeURIComponent(anchor)})`
  })
}

/** Counts `- [ ]` and `- [x]` checklist items in Markdown. */
function countChecklist(md: string): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const line of md.split('\n')) {
    const m = /^\s*[-*]\s+\[([ xX])\]\s+/.exec(line)
    if (m) {
      total += 1
      if (m[1]!.toLowerCase() === 'x') done += 1
    }
  }
  return { done, total }
}

/** Toggles the N-th `- [ ]` / `- [x]` checkbox directly in Markdown source. */
function toggleChecklistItem(md: string, targetIndex: number): string {
  let idx = 0
  return md
    .split('\n')
    .map(line => {
      const m = /^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/.exec(line)
      if (!m) return line
      const isTarget = idx === targetIndex
      idx += 1
      if (!isTarget) return line
      const nextMark = m[2]!.toLowerCase() === 'x' ? ' ' : 'x'
      return `${m[1]}${nextMark}${m[3]}`
    })
    .join('\n')
}

export function ExperimentView({
  allPapers,
  allZoteroItems = [],
  lang,
  onOpenPaper,
  onOpenPromptSettings,
}: {
  allPapers: Meta[]
  allZoteroItems?: ZoteroItem[]
  lang: Lang
  onOpenPaper: (docId: string, refOrAnn?: string) => void
  onOpenPromptSettings?: (id: PromptId) => void
}) {
  useT()
  const [plans, setPlans] = useState<ExperimentPlan[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [focus, setFocus] = useState<ExperimentFocus>('full')
  const [markdown, setMarkdown] = useState('')
  const [paperIds, setPaperIds] = useState<string[]>([])
  const [checks, setChecks] = useState<ClaimCheck[]>([])
  const [dirty, setDirty] = useState(false)

  // Clean IDE Layout State (Right Drawer starts CLOSED so the workspace stays spacious & uncluttered)
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>('preview')
  const [railOpen, setRailOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<'papers' | 'resources' | 'verify'>('papers')
  const [railSearch, setRailSearch] = useState('')
  const [paperSearch, setPaperSearch] = useState('')
  const [pickerSearch, setPickerSearch] = useState('')
  const [openMenu, setOpenMenu] = useState<'papers' | 'ai' | 'export' | null>(null)

  // AI Generation State
  const [customGoal, setCustomGoal] = useState('')
  const [aiInsertMode, setAiInsertMode] = useState<'replace' | 'append'>('replace')
  const [busy, setBusy] = useState<'generate' | 'verify' | 'save' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Official Code / Checkpoint Resources
  const [resourcesByPaper, setResourcesByPaper] = useState<{ paperId: string; res: PaperResource }[]>([])
  const [loadingResources, setLoadingResources] = useState(false)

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

  const loadPlan = useCallback((p: ExperimentPlan) => {
    setActiveId(p.id)
    setTitle(p.title)
    setFocus(normalizeFocus(p.focus))
    setMarkdown(p.markdown)
    setPaperIds(p.paperIds)
    setChecks(p.checks ?? [])
    setDirty(false)
    setErr(null)
    setMode('preview')
  }, [])

  const startNewPlan = useCallback(() => {
    setOpenMenu(null)
    setDrawerOpen(false)
    const id = `exp-${Date.now()}`
    setActiveId(id)
    setTitle('')
    setFocus('full')
    setMarkdown('')
    setPaperIds([])
    setChecks([])
    setCustomGoal('')
    setPickerSearch('')
    setDirty(false)
    setErr(null)
    setMode('preview')
  }, [])

  useEffect(() => {
    let alive = true
    api
      .experimentList()
      .then(list => {
        if (!alive) return
        setPlans(list)
        if (list.length > 0 && !activeId) {
          loadPlan(list[0]!)
        } else if (list.length === 0 && !activeId) {
          startNewPlan()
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

  // Fetch official code/project links for selected papers
  useEffect(() => {
    if (paperIds.length === 0) {
      setResourcesByPaper([])
      return
    }
    let alive = true
    setLoadingResources(true)
    Promise.all(
      paperIds.slice(0, 8).map(pid =>
        api
          .paperResources(pid)
          .then(list => list.map(res => ({ paperId: pid, res })))
          .catch(() => [])
      )
    )
      .then(groups => {
        if (!alive) return
        const seen = new Set<string>()
        const flat: { paperId: string; res: PaperResource }[] = []
        for (const item of groups.flat()) {
          if (seen.has(item.res.url)) continue
          seen.add(item.res.url)
          flat.push(item)
        }
        setResourcesByPaper(flat)
      })
      .finally(() => {
        if (alive) setLoadingResources(false)
      })
    return () => {
      alive = false
    }
  }, [paperIds])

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

  const defaultTitleFor = useCallback(
    (pids: string[]) => {
      if (pids.length === 1) {
        const lbl = labelMap.get(pids[0]!) ?? pids[0]!
        return `${lbl.slice(0, 44)} · ${t('Experiments')}`
      }
      if (pids.length > 1) {
        const first = (labelMap.get(pids[0]!) ?? pids[0]!).slice(0, 24)
        return `${first} + ${pids.length - 1} · ${t('Experiments')}`
      }
      return t('New experiment plan')
    },
    [labelMap]
  )

  const saveCurrent = useCallback(
    async (overrides?: Partial<ExperimentPlan>) => {
      const id = activeId ?? `exp-${Date.now()}`
      const effectivePapers = overrides?.paperIds ?? paperIds
      const finalTitle = (overrides?.title ?? title).trim() || defaultTitleFor(effectivePapers)
      setBusy('save')
      setErr(null)
      try {
        const saved = await api.experimentSave({
          id,
          title: finalTitle,
          focus: overrides?.focus ?? focus,
          markdown: overrides?.markdown ?? markdown,
          paperIds: effectivePapers,
          checks: overrides?.checks ?? checks,
          updatedAt: Math.floor(Date.now() / 1000),
        })
        setActiveId(saved.id)
        setTitle(saved.title)
        setPlans(prev => [saved, ...prev.filter(p => p.id !== saved.id)])
        setDirty(false)
        if (!overrides) flashNotice(t('Saved'))
      } catch (e) {
        setErr(errorText(e))
      } finally {
        setBusy(null)
      }
    },
    [activeId, title, focus, markdown, paperIds, checks, defaultTitleFor]
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (markdown.trim()) void saveCurrent()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveCurrent, markdown])

  const handleDelete = async (id: string) => {
    await api.experimentDelete(id).catch(() => {})
    setPlans(prev => {
      const rest = prev.filter(p => p.id !== id)
      if (activeId === id) {
        if (rest[0]) loadPlan(rest[0])
        else startNewPlan()
      }
      return rest
    })
  }

  const togglePaper = (pid: string) => {
    setPaperIds(prev => (prev.includes(pid) ? prev.filter(x => x !== pid) : [...prev, pid]))
    setDirty(true)
  }

  const runGenerate = async (opts?: {
    instruction?: string
    overrideFocus?: ExperimentFocus
    insertMode?: 'replace' | 'append'
  }) => {
    if (busy) return
    if (paperIds.length === 0 && !markdown.trim()) {
      setErr(t('Select at least one paper first'))
      return
    }
    setOpenMenu(null)
    setBusy('generate')
    setErr(null)
    const useFocus = opts?.overrideFocus ?? focus
    const effMode = opts?.insertMode ?? aiInsertMode
    const planTitle = title.trim() || defaultTitleFor(paperIds)
    try {
      const generated = await api.experimentGenerate(planTitle, paperIds, lang, {
        focus: useFocus,
        instruction: opts?.instruction ?? customGoal.trim(),
        existingNote: markdown,
      })
      const nextMd =
        effMode === 'append' && markdown.trim()
          ? `${markdown.trimEnd()}\n\n---\n\n${generated}`
          : generated
      setTitle(planTitle)
      setFocus(useFocus)
      setMarkdown(nextMd)
      setCustomGoal('')
      if (mode === 'edit') setMode('split')
      await saveCurrent({ title: planTitle, focus: useFocus, markdown: nextMd })
      flashNotice(t('Experiment plan ready'))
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
      const nextChecks = await api.experimentVerify(markdown, paperIds, lang)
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

  const previewHtmlMd = useMemo(() => renderBacklinks(markdown, labelMap), [markdown, labelMap])
  const checklistStats = useMemo(() => countChecklist(markdown), [markdown])

  const handlePreviewClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    const cb = target.closest<HTMLInputElement>('input[type="checkbox"]')
    if (cb) {
      const container = e.currentTarget as HTMLElement
      const allCbs = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      const idx = allCbs.indexOf(cb)
      if (idx >= 0) {
        setMarkdown(toggleChecklistItem(markdown, idx))
        setDirty(true)
      }
      return
    }
    const a = target.closest<HTMLElement>('a[data-href^="readdikulus-jump://"]')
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

  const filteredPlans = useMemo(() => {
    const q = railSearch.trim().toLowerCase()
    return plans.filter(p => !q || `${p.title} ${p.markdown}`.toLowerCase().includes(q))
  }, [plans, railSearch])

  const filterPapersList = useCallback(
    (query: string) => {
      const q = query.trim().toLowerCase()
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
    },
    [allPapers, shortTitleByDocId, paperIds]
  )

  const drawerPapers = useMemo(() => filterPapersList(paperSearch), [filterPapersList, paperSearch])
  const pickerPapers = useMemo(() => filterPapersList(pickerSearch), [filterPapersList, pickerSearch])

  const focusMeta = (f?: string) => {
    const nf = normalizeFocus(f)
    return FOCUS_OPTIONS.find(x => x.id === nf) ?? FOCUS_OPTIONS[0]!
  }

  const isEmpty = !markdown.trim() && mode !== 'edit'

  return (
    <section className="workspace-view syn-view exp-view">
      {/* Left Collapsible Saved Plans Rail */}
      {railOpen && (
        <aside className="syn-rail">
          <div className="syn-rail-head">
            <b>{t('Experiments')}</b>
            <button type="button" className="ui-btn primary syn-new-btn ico" onClick={startNewPlan} title={t('New plan')} aria-label={t('New plan')}><Glyph name="plus" /></button>
          </div>

          <div className="syn-rail-search">
            <input
              value={railSearch}
              onChange={e => setRailSearch(e.target.value)}
              placeholder={t('Search experiment plans…')}
              spellCheck={false}
            />
          </div>

          <ul className="syn-list">
            {filteredPlans.map(p => (
              <li key={p.id} className={p.id === activeId ? 'on' : ''}>
                <button type="button" className="syn-item" onClick={() => loadPlan(p)}>
                  <div className="syn-item-top">
                    <span className="syn-item-title">{p.title}</span>
                  </div>
                  <div className="syn-item-meta">
                    <span className={`syn-kind-tag k-exp-${normalizeFocus(p.focus)}`}>{focusMeta(p.focus).label()}</span>
                    {p.paperIds.length > 0 && <small>{p.paperIds.length} {t('papers')}</small>}
                  </div>
                </button>
                <button
                  type="button"
                  className="ann-card-icon-btn danger syn-item-del"
                  onClick={() => void handleDelete(p.id)}
                  title={t('Delete')}
                  aria-label={t('Delete')}
                >
                  <CloseIcon size={12} />
                </button>
              </li>
            ))}
            {filteredPlans.length === 0 && (
              <li className="syn-rail-empty muted">{t('No experiment plans yet')}</li>
            )}
          </ul>
        </aside>
      )}

      {/* Center Studio */}
      <div className="syn-main">
        {/* Single Clean Header Bar */}
        <header className="ws-head syn-head">
          <div className="syn-head-left">
            <button
              type="button"
              className={`ann-icon-btn${railOpen ? ' on' : ''}`}
              onClick={() => setRailOpen(v => !v)}
              title={t('Toggle plans list')}
              aria-label={t('Toggle plans list')}
            >
              ☰
            </button>
            {isEmpty ? (
              <span className="exp-head-heading">{t('New experiment plan')}</span>
            ) : (
              <input
                className="syn-title-input"
                value={title}
                onChange={e => {
                  setTitle(e.target.value)
                  setDirty(true)
                }}
                placeholder={t('Experiment plan title…')}
              />
            )}
          </div>

          <div className="ws-actions">
            {isEmpty ? (
              <PromptFeedbackButton
                promptId="experiment_plan"
                lang={lang}
                onOpenSettings={onOpenPromptSettings}
              />
            ) : (
              <>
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
                        <span>{t('Copy experiment plan with checklists & backlinks')}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpenMenu(null)
                          void api
                            .saveTextFile(`${(title || 'experiment-plan').replace(/[^\w-]+/g, '_')}.md`, markdown, 'md')
                            .then(ok => ok && flashNotice(t('Saved Markdown file')))
                        }}
                      >
                        <b>{t('Save as .md file')}</b>
                        <span>{t('Save as reproducible README / experiment checklist')}</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className={`ui-btn${drawerOpen ? ' on' : ''} ico`}
                  onClick={() => setDrawerOpen(v => !v)} title={t('Inspector')} aria-label={t('Inspector')}><Glyph name="sidebar" /></button>
              </>
            )}
          </div>
        </header>

        {/* Slim Context Strip (shown ONLY when viewing/editing a document) */}
        {!isEmpty && (
          <div className="exp-context-bar">
            <div className="exp-papers-strip">
              <div className="syn-pop-wrap">
                <button
                  type="button"
                  className={`ui-btn exp-pick-btn${openMenu === 'papers' ? ' on' : ''}`}
                  onClick={() => setOpenMenu(m => (m === 'papers' ? null : 'papers'))}
                >
                  <PlusIcon size={13} />
                  <span>{t('Papers')} ({paperIds.length})</span>
                </button>
                {openMenu === 'papers' && (
                  <div className="matrix-pop syn-pop-left matrix-paper-pop" role="dialog" aria-label={t('Select papers')}>
                    <input
                      className="matrix-pop-search"
                      value={pickerSearch}
                      onChange={e => setPickerSearch(e.target.value)}
                      placeholder={t('Search papers to analyze…')}
                      autoFocus
                      spellCheck={false}
                    />
                    <div className="matrix-pop-list">
                      {pickerPapers.map(p => {
                        const st = shortTitleByDocId.get(p.id)
                        const picked = paperIds.includes(p.id)
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={picked ? 'picked' : undefined}
                            onClick={() => togglePaper(p.id)}
                          >
                            <span className="exp-check-mark" aria-hidden="true">{picked ? '✓' : ''}</span>
                            {st && <span className="matrix-short-pill">{st}</span>}
                            <b>{p.title}</b>
                          </button>
                        )
                      })}
                      {pickerPapers.length === 0 && (
                        <div className="syn-rail-empty muted">{t('No papers in library yet')}</div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="exp-chip-row">
                {paperIds.map(pid => {
                  const lbl = labelMap.get(pid) ?? pid
                  return (
                    <span key={pid} className="exp-paper-chip">
                      <button
                        type="button"
                        className="exp-paper-chip-open"
                        onClick={() => onOpenPaper(pid)}
                        title={t('Open paper')}
                      >
                        {lbl.length > 24 ? `${lbl.slice(0, 23)}…` : lbl}
                      </button>
                      <button
                        type="button"
                        className="exp-paper-chip-x"
                        onClick={() => togglePaper(pid)}
                        aria-label={t('Remove')}
                      >
                        <CloseIcon size={12} />
                      </button>
                    </span>
                  )
                })}
                {resourcesByPaper.slice(0, 2).map(({ res }) => (
                  <button
                    key={res.url}
                    type="button"
                    className={`exp-res-pill kind-${res.kind}`}
                    onClick={() => void api.openExternalUrl(res.url)}
                    title={res.url}
                  >
                    {res.kind === 'github' ? 'GitHub' : res.kind === 'huggingface' ? 'HF' : res.label} <ExternalIcon />
                  </button>
                ))}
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
                  {busy === 'generate' ? (
                    t('Analyzing experiments…')
                  ) : (
                    <>
                      <span>✦ {t('AI Agent')}</span>
                      <ChevronDownIcon size={12} />
                    </>
                  )}
                </button>
                {openMenu === 'ai' && (
                  <div className="matrix-pop syn-ai-pop" role="dialog" aria-label={t('Experiment AI assistant')}>
                    <form
                      className="syn-ai-prompt-form"
                      onSubmit={e => {
                        e.preventDefault()
                        if (customGoal.trim()) void runGenerate({ instruction: customGoal.trim() })
                      }}
                    >
                      <input
                        value={customGoal}
                        onChange={e => setCustomGoal(e.target.value)}
                        placeholder={t('Specify GPU budget, dataset, or comparison goal…')}
                        autoFocus
                        spellCheck={false}
                      />
                      <button type="submit" className="ui-btn primary" disabled={!customGoal.trim()}>
                        ↑
                      </button>
                    </form>
                    <div className="syn-ai-mode-row">
                      <span className="ws-meta">
                        {paperIds.length > 0
                          ? t('Selected: {n} papers', { n: paperIds.length })
                          : t('Select at least one paper first')}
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
                    <div className="matrix-pop-title">{t('Experiment playbooks')}</div>
                    {FOCUS_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => void runGenerate({ overrideFocus: opt.id, instruction: '' })}
                      >
                        <b>{opt.label()}</b>
                        <span>{opt.desc()}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="ui-btn"
                disabled={!!busy || !markdown.trim()}
                onClick={() => void handleVerify()}
              >
                {busy === 'verify' ? t('Verifying…') : `✓ ${t('Verify numbers')}`}
              </button>

              <PromptFeedbackButton
                promptId="experiment_plan"
                lang={lang}
                onOpenSettings={onOpenPromptSettings}
              />
            </div>
          </div>
        )}

        {err && <div className="error ws-err">{err}</div>}

        {/* Center Body */}
        <div className="syn-body">
          {isEmpty ? (
            <div className="exp-starter">
              <div className="exp-setup">
                <div className="exp-setup-intro">
                  <h2>{t('Design an experiment & reproduction guide')}</h2>
                  <p>
                    {t(
                      'Select one or more papers from your library to organize datasets, metrics, ablations, reproduction steps, and fair comparison criteria.'
                    )}
                  </p>
                </div>

                {/* Step 1: Clean Paper Picker */}
                <div className="exp-section">
                  <div className="exp-section-head">
                    <span>{t('Papers to analyze')}</span>
                    <span className="exp-count-badge">
                      {paperIds.length > 0 ? t('Selected: {n} papers', { n: paperIds.length }) : t('None selected')}
                    </span>
                  </div>
                  <div className="exp-picker-box">
                    <input
                      className="exp-picker-search"
                      value={pickerSearch}
                      onChange={e => setPickerSearch(e.target.value)}
                      placeholder={t('Filter library papers by title or short title…')}
                      spellCheck={false}
                    />
                    <div className="exp-picker-list">
                      {pickerPapers.slice(0, 40).map(p => {
                        const picked = paperIds.includes(p.id)
                        const st = shortTitleByDocId.get(p.id)
                        return (
                          <label key={p.id} className={`exp-picker-row${picked ? ' picked' : ''}`}>
                            <input
                              type="checkbox"
                              checked={picked}
                              onChange={() => togglePaper(p.id)}
                            />
                            {st && <span className="matrix-short-pill">{st}</span>}
                            <span className="exp-picker-title">{p.title}</span>
                          </label>
                        )
                      })}
                      {pickerPapers.length === 0 && (
                        <div className="exp-picker-empty muted">{t('Open a paper once to download it locally first')}</div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Step 2: Compact Focus Segmented Bar */}
                <div className="exp-section">
                  <div className="exp-section-head">
                    <span>{t('Document focus')}</span>
                  </div>
                  <div className="seg-control exp-focus-seg" role="tablist" aria-label={t('Document focus')}>
                    {FOCUS_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={focus === opt.id}
                        className={focus === opt.id ? 'on' : ''}
                        onClick={() => setFocus(opt.id)}
                      >
                        {opt.label()}
                      </button>
                    ))}
                  </div>
                  <div className="exp-focus-desc">{focusMeta(focus).desc()}</div>
                </div>

                {/* Step 3: Optional Goal + Generate CTA */}
                <div className="exp-section">
                  <div className="exp-generate-row">
                    <input
                      value={customGoal}
                      onChange={e => setCustomGoal(e.target.value)}
                      placeholder={t('Optional: hardware or goal (e.g. single RTX 4090, baseline comparison)…')}
                      spellCheck={false}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && paperIds.length > 0) {
                          e.preventDefault()
                          void runGenerate({ overrideFocus: focus, instruction: customGoal.trim(), insertMode: 'replace' })
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ui-btn primary exp-go-btn"
                      disabled={!!busy || paperIds.length === 0}
                      onClick={() => void runGenerate({ overrideFocus: focus, instruction: customGoal.trim(), insertMode: 'replace' })}
                    >
                      {busy === 'generate' ? t('Analyzing experiments…') : `✦ ${t('Generate plan')}`}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className={`syn-workspace mode-${mode}`}>
              {(mode === 'edit' || mode === 'split') && (
                <div className="syn-editor-col">
                  <textarea
                    className="syn-editor"
                    value={markdown}
                    onChange={e => {
                      setMarkdown(e.target.value)
                      setDirty(true)
                    }}
                    placeholder={t('Edit experimental setup, reproduction checklists, and [[paperId|Table 2]] backlinks…')}
                    spellCheck={false}
                  />
                </div>
              )}
              {(mode === 'preview' || mode === 'split') && (
                <div className="syn-preview exp-preview" onClick={handlePreviewClick}>
                  <div className="exp-doc-sheet">
                    <RichMarkdown text={previewHtmlMd} />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Right Collapsible Inspector Drawer (off by default, opens on click) */}
          {!isEmpty && drawerOpen && (
            <aside className="syn-drawer">
              <div className="syn-drawer-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'papers'}
                  className={drawerTab === 'papers' ? 'on' : ''}
                  onClick={() => setDrawerTab('papers')}
                >
                  {t('Papers')} <span>{paperIds.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'resources'}
                  className={drawerTab === 'resources' ? 'on' : ''}
                  onClick={() => setDrawerTab('resources')}
                >
                  {t('Official code')} <span>{resourcesByPaper.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'verify'}
                  className={drawerTab === 'verify' ? 'on' : ''}
                  onClick={() => setDrawerTab('verify')}
                >
                  {t('Verify')} <span>{checks.length}</span>
                </button>
              </div>

              {drawerTab === 'papers' && (
                <div className="syn-drawer-body">
                  <input
                    className="syn-drawer-search"
                    value={paperSearch}
                    onChange={e => setPaperSearch(e.target.value)}
                    placeholder={t('Filter library papers…')}
                    spellCheck={false}
                  />
                  <div className="syn-source-list">
                    {drawerPapers.map(p => {
                      const linked = paperIds.includes(p.id)
                      const st = shortTitleByDocId.get(p.id)
                      return (
                        <div key={p.id} className={`syn-source-row${linked ? ' linked' : ''}`}>
                          <label className="syn-source-check">
                            <input
                              type="checkbox"
                              checked={linked}
                              onChange={() => togglePaper(p.id)}
                            />
                            <span className="syn-source-text">
                              {st && <span className="matrix-short-pill">{st}</span>}
                              <span>{p.title}</span>
                            </span>
                          </label>
                          <button
                            type="button"
                            className="ann-card-icon-btn"
                            onClick={() => onOpenPaper(p.id)}
                            title={t('Open paper')}
                            aria-label={t('Open paper')}
                          >
                            <ExternalIcon />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {drawerTab === 'resources' && (
                <div className="syn-drawer-body">
                  {loadingResources ? (
                    <div className="syn-drawer-empty muted">{t('Loading…')}</div>
                  ) : resourcesByPaper.length === 0 ? (
                    <div className="syn-drawer-empty muted">
                      {paperIds.length === 0
                        ? t('Select papers to extract official GitHub / Hugging Face links.')
                        : t('No official code or project URLs detected in the selected papers.')}
                    </div>
                  ) : (
                    <div className="exp-res-list">
                      {resourcesByPaper.map(({ paperId, res }) => (
                        <button
                          key={res.url}
                          type="button"
                          className="exp-res-card"
                          onClick={() => void api.openExternalUrl(res.url)}
                        >
                          <div className="exp-res-card-top">
                            <span className={`exp-res-badge kind-${res.kind}`}>{res.kind}</span>
                            <span className="exp-res-paper">{labelMap.get(paperId) ?? paperId}</span>
                          </div>
                          <div className="exp-res-url">{res.url}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {drawerTab === 'verify' && (
                <div className="syn-drawer-body">
                  {checks.length === 0 ? (
                    <div className="syn-drawer-empty muted">
                      <p>{t('Verify reported metrics, dataset splits, and hyperparameters directly against the selected papers.')}</p>
                      <button
                        type="button"
                        className="ui-btn"
                        disabled={!!busy || !markdown.trim()}
                        onClick={() => void handleVerify()}
                      >
                        ✓ {t('Run number & claim check')}
                      </button>
                    </div>
                  ) : (
                    <div className="syn-checks-list">
                      {checks.map((c, i) => (
                        <div key={i} className={`syn-check st-${c.status}`}>
                          <div className="syn-check-head">
                            <span className="syn-check-badge">
                              {c.status === 'verified'
                                ? t('Verified')
                                : c.status === 'needs_check'
                                  ? t('Needs check')
                                  : t('Unsupported')}
                            </span>
                            {c.paperId && (
                              <button
                                type="button"
                                className="syn-check-jump"
                                onClick={() => onOpenPaper(c.paperId, c.anchor || undefined)}
                              >
                                {c.anchor || t('Open paper')} <ExternalIcon />
                              </button>
                            )}
                          </div>
                          <div className="syn-check-claim">{c.claim}</div>
                          <div className="syn-check-reason">{c.reason}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </aside>
          )}
        </div>

        {/* Minimal Status Footer (when active) */}
        {!isEmpty && (
          <footer className="syn-status">
            <span>{focusMeta(focus).label()}</span>
            <span>·</span>
            <span>{paperIds.length} {t('papers')}</span>
            {checklistStats.total > 0 && (
              <>
                <span>·</span>
                <span>{checklistStats.done}/{checklistStats.total} {t('checklist done')}</span>
              </>
            )}
            {notice && <span className="syn-status-notice">{notice}</span>}
            {dirty && !notice && <span className="syn-status-dirty">{t('Unsaved changes')}</span>}
          </footer>
        )}
      </div>
    </section>
  )
}
