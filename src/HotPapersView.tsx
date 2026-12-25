import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, errorText, type HotPaper, type HotPapersFeed, type Lang } from './api'
import { DockAssistantBar, DockAssistantChat, useMorphDockWidth, useWorkspaceAsk } from './Assistant'
import { DockScroll } from './DockScroll'
import { AllSourcesIcon, AlphaXivIcon, CheckIcon, ClockMiniIcon, CloseIcon, ExternalIcon, FlameMiniIcon, HuggingFaceIcon, RefreshMiniIcon } from './Icons'
import { t, uiLang, useT } from './i18n'
import { Logo, type LogoId } from './logos'

type SourceFilter = 'all' | 'alphaxiv' | 'huggingface'
type IntervalOption = '3d' | '7d' | '30d'
type SortOption = 'popular' | 'recent'

const CACHE_TTL_MS = 5 * 60 * 1000
const feedCache = new Map<IntervalOption, { feed: HotPapersFeed; at: number }>()

function formatCompact(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

/** "Dec 19" in the interface language; the feed gives an ISO date. */
function shortDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(uiLang(), { month: 'short', day: 'numeric' })
}

export function HotPapersView({
  lang,
  modelLogoId = 'claude',
  saved,
  working,
  addingZotero,
  onOpen,
  onAddZotero,
  onOpenWeb,
}: {
  lang: Lang
  modelLogoId?: LogoId
  saved: Set<string>
  working: Record<string, { done: number; total: number }>
  addingZotero: Set<string>
  onOpen: (paper: HotPaper) => void
  onAddZotero: (paper: HotPaper) => void
  onOpenWeb: (url: string) => void
}) {
  useT()
  const [interval, setIntervalOpt] = useState<IntervalOption>('7d')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [sortBy, setSortBy] = useState<SortOption>('popular')
  const [query, setQuery] = useState('')
  const [feed, setFeed] = useState<HotPapersFeed | null>(() => feedCache.get('7d')?.feed ?? null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [actionErr, setActionErr] = useState<string | null>(null)

  const load = useCallback(async (iv: IntervalOption, force = false) => {
    const cached = feedCache.get(iv)
    if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
      setFeed(cached.feed)
      setErr(null)
      return
    }
    setLoading(true)
    setErr(null)
    try {
      const res = await api.hotPapersFetch(iv)
      feedCache.set(iv, { feed: res, at: Date.now() })
      setFeed(res)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(interval, false)
  }, [interval, load])

  const counts = useMemo(() => {
    const items = feed?.items ?? []
    let ax = 0
    let hf = 0
    for (const it of items) {
      if (it.sources.includes('alphaxiv')) ax++
      if (it.sources.includes('huggingface')) hf++
    }
    return { all: items.length, alphaxiv: ax, huggingface: hf }
  }, [feed])

  const visibleItems = useMemo(() => {
    const items = feed?.items ?? []
    const q = query.trim().toLowerCase()
    const filtered = items.filter(it => {
      if (sourceFilter !== 'all' && !it.sources.includes(sourceFilter)) return false
      if (!q) return true
      const hay = `${it.title} ${it.summary} ${it.authors.join(' ')} ${it.topics.join(' ')} ${it.organizations.join(' ')} ${it.arxivId ?? ''}`.toLowerCase()
      return hay.includes(q)
    })

    return [...filtered].sort((a, b) => {
      if (sortBy === 'recent') {
        return b.published.localeCompare(a.published) || b.score - a.score
      }
      if (sourceFilter === 'alphaxiv') {
        return (b.alphaxivVotes ?? 0) - (a.alphaxivVotes ?? 0) || (b.alphaxivViews ?? 0) - (a.alphaxivViews ?? 0)
      }
      if (sourceFilter === 'huggingface') {
        return (b.hfUpvotes ?? 0) - (a.hfUpvotes ?? 0) || (b.hfComments ?? 0) - (a.hfComments ?? 0)
      }
      return b.score - a.score || b.published.localeCompare(a.published)
    })
  }, [feed, sourceFilter, sortBy, query])

  const hotAsk = useWorkspaceAsk(
    'workspace:hotpapers',
    lang,
    () => {
      if (visibleItems.length === 0) return null
      const top = visibleItems.slice(0, 20).map((it, idx) => {
        const metrics: string[] = []
        if (it.hfUpvotes !== null) metrics.push(`HF▲${it.hfUpvotes}`)
        if (it.alphaxivVotes !== null) metrics.push(`aX▲${it.alphaxivVotes}`)
        if (it.githubStars) metrics.push(`GH★${it.githubStars}`)
        const idTag = it.arxivId ? ` [arXiv:${it.arxivId}]` : ''
        const topics = it.topics.length ? ` (${it.topics.slice(0, 3).join(', ')})` : ''
        const summary = it.summary ? ` — ${it.summary.slice(0, 180)}` : ''
        return `${idx + 1}. ${it.title}${idTag} ${metrics.join(' ')}${topics}${summary}`
      })
      return `Trending AI Papers (filter=${sourceFilter}, range=${interval}, sort=${sortBy}, showing ${visibleItems.length}):\n${top.join('\n')}`
    },
    {
      label: t('Summarize trends'),
      prompt: t('Summarize the key research trends and top 5 standout papers from this Hot Papers list, grouping them by theme.'),
    }
  )

  const hotDockMorph = useMorphDockWidth(hotAsk.open)
  useEffect(() => {
    const focusAi = () => hotAsk.setOpen(true)
    window.addEventListener('readdikulus-focus-ai', focusAi)
    return () => window.removeEventListener('readdikulus-focus-ai', focusAi)
  }, [hotAsk.setOpen])

  return (
    <section className="workspace-view hot-view">
      <div className="hot-scroll">
        {err && <div className="prompt-status err">{err}</div>}
        {actionErr && <div className="prompt-status err">{actionErr}</div>}
        {feed && feed.warnings.length > 0 && (
          <div className="hot-warning-bar">
            {feed.warnings.join(' · ')}
          </div>
        )}

        <header className="hot-page-head">
          <h1>{t('Hot Papers')}</h1>
          {feed && <span>{visibleItems.length}</span>}
        </header>
        {!feed && loading ? (
          <div className="split-empty-state muted">{t('Fetching trending papers from alphaXiv and Hugging Face…')}</div>
        ) : visibleItems.length === 0 ? (
          <div className="split-empty-state muted">{t('No trending papers match this filter')}</div>
        ) : (
          <div className="hot-list">
            {visibleItems.map((item, idx) => {
              const bareArxiv = item.arxivId ? item.arxivId.replace(/v\d+$/i, '') : null
              const isSaved = bareArxiv ? saved.has(bareArxiv) : false
              const isWorking = bareArxiv ? bareArxiv in working : false
              const isAdding = bareArxiv ? addingZotero.has(bareArxiv) : false

              // Strict arXiv-first external link rule: use arXiv whenever mapped, fallback to alphaXiv/HF only when absent
              const externalLabel = item.arxivUrl
                ? t('Open on arXiv')
                : item.alphaxivUrl
                  ? t('Open on alphaXiv')
                  : t('Open on Hugging Face')
              const externalUrl = item.arxivUrl || item.alphaxivUrl || item.huggingfaceUrl

              return (
                <article key={item.id} className="hot-card">
                  <span className="hot-rank-num">{idx + 1}</span>
                  <div className="hot-card-body">
                    <h3 className="hot-card-title" lang="en">
                      <button
                        type="button"
                        disabled={isWorking}
                        onClick={() => {
                          setActionErr(null)
                          onOpen(item)
                        }}
                      >
                        {item.title}
                      </button>
                    </h3>
                    <div className="hot-card-meta">
                      {item.authors.length > 0 && (
                        <span lang="en">
                          {item.authors.slice(0, 3).join(', ')}
                          {item.authors.length > 3 ? ` +${item.authors.length - 3}` : ''}
                        </span>
                      )}
                      {item.organizations[0] && <span lang="en">{item.organizations[0]}</span>}
                      {item.published && <span>{shortDate(item.published)}</span>}
                    </div>

                    {item.summary && (
                      <p className="hot-card-summary" lang="en">
                        {item.summary}
                      </p>
                    )}

                    <div className="hot-card-actions">
                      <button
                        type="button"
                        className="ui-btn primary"
                        disabled={isWorking}
                        onClick={() => {
                          setActionErr(null)
                          onOpen(item)
                        }}
                      >
                        {isWorking ? t('Opening…') : t('Open')}
                      </button>
                      {item.arxivId && (
                        <button
                          type="button"
                          className={`ui-btn${isSaved ? ' is-saved' : ''}`}
                          disabled={isSaved || isAdding}
                          onClick={() => {
                            setActionErr(null)
                            onAddZotero(item)
                          }}
                        >
                          {isSaved && <CheckIcon size={13} />}
                          {isSaved ? t('Saved') : isAdding ? t('Adding…') : t('Add to Zotero')}
                        </button>
                      )}
                      {externalUrl && (
                        <button type="button" className="ui-btn" onClick={() => onOpenWeb(externalUrl)} title={externalLabel}>
                          {item.arxivUrl ? 'arXiv' : item.alphaxivUrl ? 'alphaXiv' : 'Hugging Face'}
                          <ExternalIcon />
                        </button>
                      )}
                      {item.githubUrl && (
                        <button type="button" className="ui-btn" onClick={() => onOpenWeb(item.githubUrl!)} title={item.githubUrl}>
                          GitHub{item.githubStars ? ` ${formatCompact(item.githubStars)}` : ''}
                          <ExternalIcon />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="hot-votes">
                    {item.hfUpvotes !== null && (
                      <span title={t('Hugging Face upvotes')}>
                        {formatCompact(item.hfUpvotes)}
                        <HuggingFaceIcon size={13} />
                      </span>
                    )}
                    {item.alphaxivVotes !== null && (
                      <span title={t('alphaXiv likes')}>
                        {formatCompact(item.alphaxivVotes)}
                        <AlphaXivIcon size={12} />
                      </span>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      {/* Floating dock */}
      <div className="ws-dock-wrap">
        {hotAsk.open && (
          <DockAssistantChat ask={hotAsk} docTitle={t('Hot Papers')} modelLogoId={modelLogoId} />
        )}
        <div
          ref={hotDockMorph.dockRef}
          style={hotDockMorph.style}
          className={`reader-dock${hotAsk.open ? ' is-ask' : ''}`}
          role="toolbar"
          aria-label={t('Hot Papers')}
        >
          {hotAsk.open ? (
            <DockAssistantBar
              ask={hotAsk}
              docTitle={null}
              modelLogoId={modelLogoId}
              placeholder={t('Ask about trending papers…')}
              quickActionLabel={t('Summarize trends')}
            />
          ) : (
            <DockScroll className="dock-tools">
              <div className="view-switch dock-icon-seg" role="group" aria-label={t('Source')}>
                <button
                  type="button"
                  className={`icon${sourceFilter === 'all' ? ' on' : ''}`}
                  aria-pressed={sourceFilter === 'all'}
                  onClick={() => setSourceFilter('all')}
                  title={`${t('All')} (${counts.all})`}
                  aria-label={`${t('All')} (${counts.all})`}
                >
                  <AllSourcesIcon size={14} />
                </button>
                <button
                  type="button"
                  className={`icon${sourceFilter === 'alphaxiv' ? ' on' : ''}`}
                  aria-pressed={sourceFilter === 'alphaxiv'}
                  onClick={() => setSourceFilter('alphaxiv')}
                  title={`alphaXiv (${counts.alphaxiv})`}
                  aria-label={`alphaXiv (${counts.alphaxiv})`}
                >
                  <AlphaXivIcon size={14} />
                </button>
                <button
                  type="button"
                  className={`icon${sourceFilter === 'huggingface' ? ' on' : ''}`}
                  aria-pressed={sourceFilter === 'huggingface'}
                  onClick={() => setSourceFilter('huggingface')}
                  title={`Hugging Face (${counts.huggingface})`}
                  aria-label={`Hugging Face (${counts.huggingface})`}
                >
                  <HuggingFaceIcon size={15} />
                </button>
              </div>

              <span className="dock-sep" aria-hidden="true" />

              <div className="view-switch" role="group" aria-label={t('Time range')}>
                {(['3d', '7d', '30d'] as const).map(iv => (
                  <button
                    key={iv}
                    type="button"
                    className={interval === iv ? 'on' : ''}
                    aria-pressed={interval === iv}
                    onClick={() => setIntervalOpt(iv)}
                  >
                    {iv === '3d' ? t('3D') : iv === '7d' ? t('7D') : t('30D')}
                  </button>
                ))}
              </div>

              <span className="dock-sep" aria-hidden="true" />

              <div className="view-switch dock-icon-seg" role="group" aria-label={t('Sort')}>
                <button
                  type="button"
                  className={`icon${sortBy === 'popular' ? ' on' : ''}`}
                  aria-pressed={sortBy === 'popular'}
                  onClick={() => setSortBy('popular')}
                  title={t('Popular')}
                  aria-label={t('Popular')}
                >
                  <FlameMiniIcon size={14} />
                </button>
                <button
                  type="button"
                  className={`icon${sortBy === 'recent' ? ' on' : ''}`}
                  aria-pressed={sortBy === 'recent'}
                  onClick={() => setSortBy('recent')}
                  title={t('Recent')}
                  aria-label={t('Recent')}
                >
                  <ClockMiniIcon size={14} />
                </button>
              </div>

              <span className="dock-sep" aria-hidden="true" />

              <div className="dock-search-box">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" />
                  <path d="m10.7 10.7 3.4 3.4" />
                </svg>
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={t('Filter…')}
                  aria-label={t('Filter hot papers…')}
                  spellCheck={false}
                />
                {query && (
                  <button type="button" className="dock-search-clear" onClick={() => setQuery('')} aria-label={t('Clear')}>
                    <CloseIcon size={11} />
                  </button>
                )}
              </div>

              <button
                type="button"
                className={`dock-btn dock-icon-btn dock-refresh-btn${loading ? ' spinning' : ''}`}
                disabled={loading}
                onClick={() => void load(interval, true)}
                title={t('Refresh feed')}
                aria-label={t('Refresh feed')}
              >
                <RefreshMiniIcon size={14} />
              </button>

              <span className="dock-sep" aria-hidden="true" />

              <button
                type="button"
                className={`dock-ai-trigger${hotAsk.messages.length > 0 ? ' has-chat' : ''}`}
                onClick={() => hotAsk.setOpen(true)}
                title={t('Ask about trending papers…')}
                aria-label={t('Ask about trending papers…')}
              >
                <Logo id={modelLogoId} size={15} />
                {hotAsk.loading && <span className="dock-ai-dot" />}
              </button>
            </DockScroll>
          )}
        </div>
      </div>
    </section>
  )
}
