import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SearchIcon } from './AppIcons'
import { DockAssistantBar, DockAssistantChat, useMorphDockWidth, useWorkspaceAsk } from './Assistant'
import { DockScroll } from './DockScroll'
import { FeedSwitch } from './FeedSwitch'
import { Glyph } from './Glyph'
import { ClockMiniIcon, CloseIcon, ExternalIcon, RefreshMiniIcon } from './Icons'
import { WorkingLabel, type Working } from './Working'
import { AI_TAGS, type AiPapers, type Hit, type Lang, api, errorText, looksLikeArxivId, looksLikePaperLink } from './api'
import { useBesidePop } from './besidePop'
import { t, uiLang, useT } from './i18n'
import { Logo, type LogoId } from './logos'
import type { Feed } from './useTabs'

type Sort = 'relevance' | 'recent'
type Shown = { query: string; tags: string[]; sort: Sort }

const TAGS_KEY = 'readdikulus.arxivTags'
const FRESH_MS = 10 * 60 * 1000

const savedTags = (): string[] => {
  try {
    const tags: unknown = JSON.parse(localStorage.getItem(TAGS_KEY) ?? '[]')
    return Object.keys(AI_TAGS).filter(x => Array.isArray(tags) && tags.includes(x))
  } catch {
    return []
  }
}
// Kept while the window is open, so coming back to the tab asks arXiv nothing.
let last: Shown | null = null
const lists = new Map<string, { list: AiPapers; at: number }>()
const underway = new Map<string, Promise<void>>()
const keyOf = (s: Shown) => JSON.stringify([s.query, s.tags, s.query ? s.sort : 'recent'])

/** Reads a list, or its next page, into `lists`. The same one is never asked for twice at a time. */
function read(shown: Shown, more: boolean): Promise<void> {
  const key = keyOf(shown)
  const running = underway.get(key)
  if (running) return running
  const before = more ? lists.get(key)?.list : undefined
  const job = api
    .arxivPapers(shown.query, shown.tags, shown.sort === 'relevance', before?.next ?? 0, !!before?.day)
    .then(page => {
      const seen = new Set(before?.hits.map(h => h.id))
      const hits = [...(before?.hits ?? []), ...page.hits.filter(h => !seen.has(h.id))]
      lists.set(key, { list: { ...page, hits }, at: Date.now() })
    })
    .finally(() => underway.delete(key))
  underway.set(key, job)
  return job
}

/** "Dec 25" in the interface language; arXiv gives `YYYY-MM-DD`. */
function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(uiLang(), { year: 'numeric', month: 'short', day: 'numeric' })
}

/** The tags to choose from, in a card over a button of the dock. None chosen is all of them. */
function TagPicker({ tags, onTags }: { tags: string[]; onTags: (tags: string[]) => void }) {
  const { shown, hide, open, enter, leave, stay } = useBesidePop<'tags'>(170)
  const card = useRef<HTMLDivElement>(null)
  const byKey = useRef(false)
  useEffect(() => {
    if (!shown) return
    if (byKey.current) card.current?.querySelector('button')?.focus()
    byKey.current = false
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      hide()
      shown.el.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown, hide])
  const name = tags.length ? `${t('Tags')}: ${tags.join(', ')}` : t('Tags')
  const chip = (key: string, label: string, title: string | undefined, on: boolean, next: string[]) => (
    <button key={key} type="button" className={on ? 'on' : ''} aria-pressed={on} title={title} onClick={() => onTags(next)}>
      {label}
    </button>
  )
  return (
    <>
      <button
        type="button"
        className={`dock-btn dock-icon-btn dock-tags-btn${tags.length ? ' picked' : ''}`}
        aria-haspopup="true"
        aria-expanded={!!shown}
        aria-label={name}
        onPointerEnter={e => e.pointerType !== 'touch' && enter('tags', e.currentTarget)}
        onPointerLeave={leave}
        onClick={e => {
          byKey.current = e.detail === 0
          open('tags', e.currentTarget)
        }}
      >
        <Glyph name="tag" size={15} />
        {tags.length > 0 && <span className="dock-badge-count">{tags.length}</span>}
      </button>
      {shown &&
        createPortal(
          <div className={`mark-colors${shown.below ? ' below' : ''}`} style={{ left: shown.x, top: shown.y }} role="group" aria-label={t('Tags')} onPointerEnter={stay} onPointerLeave={leave} ref={card}>
            <div className="mark-colors-card arxiv-tags">
              {chip('all', 'All', undefined, !tags.length, [])}
              {Object.entries(AI_TAGS).map(([tag, full]) => {
                const on = tags.includes(tag)
                return chip(tag, tag, full, on, Object.keys(AI_TAGS).filter(x => (x === tag ? !on : tags.includes(x))))
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

/** The newest AI papers on arXiv, and a search that stays among them. */
export function ArxivView({
  lang,
  modelLogoId = 'claude',
  busy,
  inZotero,
  working,
  zoteroConnected,
  addingZotero,
  onOpen,
  onOpenLink,
  onAddZotero,
  onWeb,
  onFeed,
}: {
  lang: Lang
  modelLogoId?: LogoId
  busy: boolean
  inZotero: Set<string>
  working: Working
  zoteroConnected: boolean
  addingZotero: Set<string>
  onOpen: (hit: Hit, onError: (msg: string) => void) => void
  /** An arXiv ID, a DOI or a link typed in the field opens that paper, of any subject. */
  onOpenLink: (raw: string) => void
  onAddZotero: (hit: Hit, onError: (msg: string) => void) => void
  onWeb: (hit: Hit) => void
  onFeed: (feed: Feed) => void
}) {
  useT()
  const [shown, setShown] = useState<Shown>(() => last ?? { query: '', tags: savedTags(), sort: 'relevance' })
  last = shown
  const [text, setText] = useState(shown.query)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const key = keyOf(shown)
  const keyRef = useRef(key)
  keyRef.current = key
  const scroller = useRef<HTMLDivElement>(null)
  const list = lists.get(key)?.list ?? null

  const load = async (more = false) => {
    setLoading(true)
    setError(null)
    let failed: string | null = null
    try {
      await read(shown, more)
    } catch (e) {
      failed = errorText(e)
    }
    // Another list may be on screen by now.
    if (keyRef.current !== key) return
    setError(failed)
    setLoading(false)
  }
  useEffect(() => {
    scroller.current?.scrollTo(0, 0)
    setError(null)
    setLoading(false)
    const kept = lists.get(key)
    if (!kept || Date.now() - kept.at > FRESH_MS) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const change = (part: Partial<Shown>) => {
    setActionError(null)
    setShown(prev => ({ ...prev, ...part }))
  }
  const pickTags = (tags: string[]) => {
    localStorage.setItem(TAGS_KEY, JSON.stringify(tags))
    change({ tags })
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const q = text.trim()
    if (looksLikeArxivId(q) || looksLikePaperLink(q)) return onOpenLink(q)
    change({ query: q })
  }

  const ask = useWorkspaceAsk(
    'workspace:arxiv',
    lang,
    () => {
      if (!list?.hits.length) return null
      const lines = list.hits.slice(0, 25).map((h, i) => `${i + 1}. ${h.title} [arXiv:${h.id}] (${h.category}, ${h.published}) — ${h.summary.slice(0, 220)}`)
      return `arXiv papers (${shown.query ? `search="${shown.query}"` : 'newest'}, categories=${shown.tags.join(', ') || 'all AI'}):\n${lines.join('\n')}`
    },
    {
      label: t('Summarize trends'),
      prompt: t('Summarize the main themes of this list of new arXiv papers, and point out the 5 worth reading first.'),
    }
  )
  const morph = useMorphDockWidth(ask.open)
  useEffect(() => {
    const focusAi = () => ask.setOpen(true)
    window.addEventListener('readdikulus-focus-ai', focusAi)
    return () => window.removeEventListener('readdikulus-focus-ai', focusAi)
  }, [ask.setOpen])

  return (
    <section className="workspace-view arxiv-view">
      <div className="hot-scroll" ref={scroller}>
        <header className="hot-page-head">
          <h1>arXiv</h1>
          {list?.total != null && <span>{list.total.toLocaleString()}</span>}
          {shown.tags.length > 0 && <span>{shown.tags.join(', ')}</span>}
        </header>
        <div className="arxiv-list">
          {actionError && <div className="error inline" role="alert">{actionError}</div>}
          {list?.day && (
            <p className="arxiv-note" role="note">
              {t('arXiv search is busy, so these are the {tag} papers announced on {day}.', { tag: shown.tags[0] ?? 'cs.AI', day: dayLabel(list.day) })}
            </p>
          )}
          {list?.hits.map(h => {
            const have = inZotero.has(h.id)
            const isAdding = addingZotero.has(h.id)
            const open = () => {
              setActionError(null)
              onOpen(h, setActionError)
            }
            return (
              <article key={h.id} className="hit">
                <h2 className="hit-title" lang="en">
                  <button type="button" onClick={open}>{h.title}</button>
                </h2>
                <div className="hit-meta">
                  <span lang="en">
                    {h.authors.slice(0, 3).join(', ')}
                    {h.authors.length > 3 ? ` +${h.authors.length - 3}` : ''}
                  </span>
                  <span className="dot">·</span>
                  <span>{dayLabel(h.published)}</span>
                  {h.category && (
                    <>
                      <span className="dot">·</span>
                      <span title={AI_TAGS[h.category]}>{h.category}</span>
                    </>
                  )}
                </div>
                <p className="hit-summary" lang="en">{h.summary}</p>
                <div className="hit-actions">
                  <button type="button" className="open" onClick={open} title={working.has(h.id) ? t('Opening in a new tab. Click to go to it') : undefined}>
                    {working.has(h.id) ? <WorkingLabel /> : have ? t('Open from library') : t('Open')}
                  </button>
                  {zoteroConnected && (
                    <button
                      type="button"
                      className={have ? 'done' : undefined}
                      disabled={isAdding || have}
                      onClick={() => {
                        setActionError(null)
                        onAddZotero(h, setActionError)
                      }}
                    >
                      {isAdding ? t('Adding…') : have ? t('In Zotero') : t('Add to Zotero')}
                    </button>
                  )}
                  <button type="button" onClick={() => onWeb(h)} title={t('Open on arXiv')}>arXiv <ExternalIcon /></button>
                </div>
              </article>
            )
          })}
          {error && (
            <div className="error inline" role="alert">
              {error} <button type="button" className="notice-link" onClick={() => void load(!!list)}>{t('Try again')}</button>
            </div>
          )}
          {loading && !list && <div className="search-loading">{shown.query ? t('Searching…') : t('Fetching the newest papers from arXiv…')}</div>}
          {!loading && !error && list?.hits.length === 0 && <div className="search-empty">{t('No papers found. Try other words.')}</div>}
          {!error && list?.next != null && (
            <button type="button" className="more" disabled={loading} onClick={() => void load(true)}>
              {loading ? t('Loading…') : t('More results')}
            </button>
          )}
        </div>
      </div>

      <div className="ws-dock-wrap">
        {ask.open && <DockAssistantChat ask={ask} docTitle="arXiv" modelLogoId={modelLogoId} />}
        <div ref={morph.dockRef} style={morph.style} className={`reader-dock${ask.open ? ' is-ask' : ''}`} role="toolbar" aria-label="arXiv">
          {ask.open ? (
            <DockAssistantBar ask={ask} docTitle={null} modelLogoId={modelLogoId} placeholder={t('Ask about these papers…')} quickActionLabel={t('Summarize trends')} />
          ) : (
            <DockScroll className="dock-tools">
              <FeedSwitch feed="arxiv" onFeed={onFeed} />
              <form className="dock-search-box wide" onSubmit={submit} noValidate>
                <SearchIcon />
                <input
                  value={text}
                  onChange={e => {
                    setText(e.target.value)
                    if (!e.target.value.trim() && shown.query) change({ query: '' })
                  }}
                  placeholder={t('Search AI papers · ID · URL')}
                  aria-label={t('Search AI papers on arXiv, or open an ID or URL')}
                  spellCheck={false}
                  disabled={busy}
                />
                {text && (
                  <button
                    type="button"
                    className="dock-search-clear"
                    onClick={() => {
                      setText('')
                      change({ query: '' })
                    }}
                    title={t('Clear')}
                    aria-label={t('Clear')}
                  >
                    <CloseIcon size={11} />
                  </button>
                )}
              </form>
              <TagPicker tags={shown.tags} onTags={pickTags} />
              <span className="dock-sep" aria-hidden="true" />
              {shown.query && (
                <div className="view-switch dock-icon-seg" role="group" aria-label={t('Sort')}>
                  <button type="button" className={`icon${shown.sort === 'relevance' ? ' on' : ''}`} aria-pressed={shown.sort === 'relevance'} onClick={() => change({ sort: 'relevance' })} title={t('Relevance')} aria-label={t('Relevance')}>
                    <SearchIcon />
                  </button>
                  <button type="button" className={`icon${shown.sort === 'recent' ? ' on' : ''}`} aria-pressed={shown.sort === 'recent'} onClick={() => change({ sort: 'recent' })} title={t('Recent')} aria-label={t('Recent')}>
                    <ClockMiniIcon size={14} />
                  </button>
                </div>
              )}
              {shown.query && <span className="dock-sep" aria-hidden="true" />}
              <button
                type="button"
                className={`dock-btn dock-icon-btn dock-refresh-btn${loading ? ' spinning' : ''}`}
                disabled={loading}
                onClick={() => void load()}
                title={t('Refresh')}
                aria-label={t('Refresh')}
              >
                <RefreshMiniIcon size={14} />
              </button>
              <span className="dock-sep" aria-hidden="true" />
              <button
                type="button"
                className={`dock-ai-trigger${ask.messages.length > 0 ? ' has-chat' : ''}`}
                onClick={() => ask.setOpen(true)}
                title={t('Ask about these papers…')}
                aria-label={t('Ask about these papers…')}
              >
                <Logo id={modelLogoId} size={15} />
                {ask.loading && <span className="dock-ai-dot" />}
              </button>
            </DockScroll>
          )}
        </div>
      </div>
    </section>
  )
}
