import { Blank } from './Blank'
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { api, errorText, type Lang, type RankingData } from './api'
import { DockAssistantBar, DockAssistantChat, useMorphDockWidth, useWorkspaceAsk } from './Assistant'
import { DockScroll } from './DockScroll'
import { CloseIcon, ExternalIcon, RefreshMiniIcon } from './Icons'
import { t, uiLang, useT } from './i18n'
import { Logo, type LogoId } from './logos'
import {
  AREAS,
  areaOn,
  CONTINENTS,
  FIRST_YEAR,
  loadFilter,
  rank,
  saveFilter,
  shownName,
  siteUrl,
  VENUE_NAMES,
  type RankedPlace,
  type RankingFilter,
} from './ranking'
import { YearRange } from './YearRange'

const PAGE = 100
let kept: RankingData | null = null

const continentName = (id: string) =>
  ({
    africa: t('Africa'),
    asia: t('Asia'),
    australasia: t('Australasia'),
    europe: t('Europe'),
    northamerica: t('North America'),
    southamerica: t('South America'),
  })[id] ?? id

/** Country names in the interface language, from their codes. */
function countryNamer(lang: string): (code: string) => string {
  const names = new Intl.DisplayNames([lang, 'en'], { type: 'region' })
  return code => {
    // macOS says "China mainland", which reads oddly beside a school's name.
    if (code === 'cn') return t('China')
    try {
      return names.of(code.toUpperCase()) ?? code.toUpperCase()
    } catch {
      return code.toUpperCase()
    }
  }
}

export function RankingView({
  lang,
  modelLogoId = 'claude',
  onOpenWeb,
}: {
  lang: Lang
  modelLogoId?: LogoId
  onOpenWeb: (url: string) => void
}) {
  useT()
  const ui = uiLang()
  const thisYear = new Date().getFullYear()
  const [data, setData] = useState<RankingData | null>(kept)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [filter, setFilter] = useState<RankingFilter>(() => loadFilter(thisYear))
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const [limit, setLimit] = useState(PAGE)

  const load = useCallback(async (force: boolean) => {
    setLoading(true)
    setErr(null)
    try {
      kept = await api.rankingFetch(force)
      setData(kept)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    if (!kept) void load(false)
  }, [load])

  const change = (part: Partial<RankingFilter>) => {
    const next = { ...filter, ...part }
    setFilter(next)
    saveFilter(next, thisYear)
    setLimit(PAGE)
  }
  const toggleArea = (area: (typeof AREAS)[number]) => {
    const all = [...area.venues, ...area.extra]
    const rest = filter.venues.filter(v => !all.includes(v))
    change({ venues: areaOn(area, filter.venues) ? rest : [...rest, ...area.venues] })
  }
  const toggleVenue = (v: number) =>
    change({ venues: filter.venues.includes(v) ? filter.venues.filter(x => x !== v) : [...filter.venues, v] })

  const country = useMemo(() => countryNamer(ui), [ui])
  const countries = useMemo(() => {
    const codes = new Set(data?.places.map(p => p.country).filter(Boolean))
    return [...codes].map(code => ({ code, name: country(code) })).sort((a, b) => a.name.localeCompare(b.name, ui))
  }, [data, country, ui])
  const regionName =
    filter.region === 'world'
      ? t('World')
      : (CONTINENTS as readonly string[]).includes(filter.region)
        ? continentName(filter.region)
        : country(filter.region)

  const shown = useDeferredValue(filter)
  const ranking = useMemo(() => (data ? rank(data, shown) : []), [data, shown])
  const q = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!data || !q) return ranking
    return ranking.filter(
      p =>
        data.places[p.place]!.name.toLowerCase().includes(q) ||
        p.faculty.some(f => shownName(data.people[f.person]!.name).toLowerCase().includes(q))
    )
  }, [data, ranking, q])
  const areas = AREAS.map((a, i) => ({ ...a, i })).filter(a => areaOn(a, filter.venues))
  const updated = data?.updated ? new Date(data.updated) : null

  const ask = useWorkspaceAsk(
    'workspace:ranking',
    lang,
    () => {
      if (!data || visible.length === 0) return null
      const line = (p: RankedPlace) => {
        const place = data.places[p.place]!
        const top = p.faculty.slice(0, 4).map(f => `${shownName(data.people[f.person]!.name)} (${f.papers})`)
        const sums = areas.map(a => `${a.label} ${p.areas[a.i]!.toFixed(1)}`)
        return `${p.rank}. ${place.name}${place.country ? ` (${place.country.toUpperCase()})` : ''} score ${p.score.toFixed(1)}, ${p.faculty.length} faculty; ${sums.join(', ')}; most papers: ${top.join(', ')}`
      }
      const venues = VENUE_NAMES.filter((_, v) => filter.venues.includes(v)).join(', ')
      return `CSRankings, AI only (region=${filter.region}, years=${filter.from}-${filter.to}, venues=${venues}). Score is the geometric mean over areas of papers divided by their number of authors. First ${Math.min(40, visible.length)} of ${visible.length}:\n${visible.slice(0, 40).map(line).join('\n')}`
    },
    {
      label: t('Summarize this ranking'),
      prompt: t('Summarize this ranking: which institutions lead, what each is strong in, and who publishes the most there.'),
    }
  )
  const morph = useMorphDockWidth(ask.open)
  const { setOpen: setAskOpen } = ask
  useEffect(() => {
    const focusAi = () => setAskOpen(true)
    window.addEventListener('readdikulus-focus-ai', focusAi)
    return () => window.removeEventListener('readdikulus-focus-ai', focusAi)
  }, [setAskOpen])

  /** Papers of each year at the conferences chosen; a paper is shared among its authors. */
  const counts = useMemo(() => {
    const all = Array.from({ length: thisYear - FIRST_YEAR + 1 }, () => 0)
    for (const [, venue, year, , adjusted] of data?.rows ?? []) {
      if (filter.venues.includes(venue) && year >= FIRST_YEAR && year <= thisYear) all[year - FIRST_YEAR]! += adjusted
    }
    return all
  }, [data, filter.venues, thisYear])

  // The best of each area among those shown: the others are tinted by how near they come.
  const best: Record<number, number> = {}
  for (const a of areas) best[a.i] = Math.max(1, ...visible.map(p => p.areas[a.i] ?? 0))

  return (
    <section className="workspace-view hot-view rank-view">
      <div className="hot-scroll">
        {err && <div className="prompt-status err">{err}</div>}
        {data?.offline && <div className="hot-warning-bar">{t("Couldn't reach csrankings.org. This is the copy from before.")}</div>}

        <header className="hot-page-head">
          <h1>{t('AI Ranking')}</h1>
          {data && <span>{visible.length}</span>}
          <button type="button" className="rank-source" onClick={() => onOpenWeb(siteUrl(filter, thisYear))} title={t('Open on csrankings.org')}>
            CSRankings
            {updated && !Number.isNaN(updated.getTime()) && ` · ${updated.toLocaleDateString(ui, { year: 'numeric', month: 'short', day: 'numeric' })}`}
            <ExternalIcon />
          </button>
        </header>

        <div className="rank-venues" role="group" aria-label={t('Conferences')}>
          {AREAS.map(a => (
            <span key={a.id} className="rank-venue-set" role="group" aria-label={a.name}>
              <small>{a.label}</small>
              {[...a.venues, ...a.extra].map(v => {
                const on = filter.venues.includes(v)
                return (
                  <button key={v} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => toggleVenue(v)}>
                    {VENUE_NAMES[v]}
                  </button>
                )
              })}
            </span>
          ))}
        </div>

        {!data ? (
          loading && <div className="split-empty-state muted">{t('Reading the ranking from CSRankings…')}</div>
        ) : visible.length === 0 ? (
          <Blank icon="search" title={areas.length === 0 ? t('Choose at least one area below') : t('Nothing matches these filters')} />
        ) : (
          <div className="rank-table" style={{ '--areas': areas.length } as React.CSSProperties}>
            <div className="rank-row rank-head" aria-hidden="true">
              <span />
              <span>{t('Institution')}</span>
              {areas.map(a => (
                <span key={a.id} className="rank-num rank-area" title={t('Papers divided by their number of authors')}>
                  {a.label}
                </span>
              ))}
              <span className="rank-num">{t('Faculty')}</span>
              <span className="rank-num" title={t('The geometric mean of the areas, as on csrankings.org')}>
                {t('Score')}
              </span>
            </div>
            {visible.slice(0, limit).map(p => {
              const place = data.places[p.place]!
              const isOpen = open === p.place
              return (
                <div key={p.place} className={`rank-item${isOpen ? ' open' : ''}`}>
                  <button type="button" className="rank-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : p.place)}>
                    <span className="rank-pos">{p.rank}</span>
                    <span className="rank-name">
                      <b lang="en">{place.name}</b>
                      {place.country && <small>{country(place.country)}</small>}
                    </span>
                    {areas.map(a => (
                      <span key={a.id} className={`rank-num rank-area${p.areas[a.i] ? '' : ' none'}`} style={{ '--h': ((p.areas[a.i] ?? 0) / best[a.i]!).toFixed(3) } as React.CSSProperties}>
                        {p.areas[a.i] ? p.areas[a.i]!.toFixed(1) : '–'}
                      </span>
                    ))}
                    <span className="rank-num rank-faculty">{p.faculty.length}</span>
                    <span className="rank-num rank-score">{p.score.toFixed(1)}</span>
                  </button>
                  {isOpen && (
                    <div className="rank-people">
                      {p.faculty.map(f => {
                        const who = data.people[f.person]!
                        const hit = q && shownName(who.name).toLowerCase().includes(q)
                        return (
                          <div key={f.person} className={`rank-person${hit ? ' found' : ''}`}>
                            <span className="rank-person-name" lang="en">
                              {who.url ? (
                                <button type="button" onClick={() => onOpenWeb(who.url)} title={t('Open home page')}>
                                  {shownName(who.name)}
                                </button>
                              ) : (
                                shownName(who.name)
                              )}
                              {who.scholar && (
                                <button
                                  type="button"
                                  className="rank-scholar"
                                  onClick={() => onOpenWeb(`https://scholar.google.com/citations?user=${encodeURIComponent(who.scholar)}`)}
                                >
                                  Scholar
                                  <ExternalIcon />
                                </button>
                              )}
                            </span>
                            <span className="rank-person-areas">
                              {areas
                                .filter(a => f.areas[a.i])
                                .map(a => `${a.label} ${f.areas[a.i]}`)
                                .join(' · ')}
                            </span>
                            <span className="rank-num" title={t('Papers')}>
                              {f.papers}
                            </span>
                            <span className="rank-num" title={t('Papers divided by their number of authors')}>
                              {f.adjusted.toFixed(1)}
                            </span>
                          </div>
                        )
                      })}
                      {place.url && (
                        <button type="button" className="rank-site" onClick={() => onOpenWeb(place.url)}>
                          {t('Department website')}
                          <ExternalIcon />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            {visible.length > limit && (
              <button type="button" className="rank-more" onClick={() => setLimit(limit + PAGE)}>
                {t('+{n} more', { n: Math.min(PAGE, visible.length - limit) })}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="ws-dock-wrap">
        {ask.open && <DockAssistantChat ask={ask} docTitle={t('AI Ranking')} modelLogoId={modelLogoId} />}
        <div ref={morph.dockRef} style={morph.style} className={`reader-dock${ask.open ? ' is-ask' : ''}`} role="toolbar" aria-label={t('AI Ranking')}>
          {ask.open ? (
            <DockAssistantBar
              ask={ask}
              docTitle={null}
              modelLogoId={modelLogoId}
              placeholder={t('Ask about this ranking…')}
              quickActionLabel={t('Summarize this ranking')}
            />
          ) : (
            <DockScroll className="dock-tools">
              <div className="view-switch" role="group" aria-label={t('Areas')}>
                {AREAS.map(a => {
                  const on = areaOn(a, filter.venues)
                  return (
                    <button key={a.id} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => toggleArea(a)} title={a.name}>
                      {a.label}
                    </button>
                  )
                })}
              </div>

              <span className="dock-sep" aria-hidden="true" />

              {/* As wide as the name chosen, not as the longest one in the list. */}
              <span className="dock-select" data-shown={regionName}>
                <select value={filter.region} onChange={e => change({ region: e.target.value })} aria-label={t('Region')} title={t('Region')}>
                  <option value="world">{t('World')}</option>
                  <optgroup label={t('Continents')}>
                    {CONTINENTS.map(c => (
                      <option key={c} value={c}>
                        {continentName(c)}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={t('Countries')}>
                    {countries.map(c => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </span>

              <span className="dock-sep" aria-hidden="true" />

              <YearRange first={FIRST_YEAR} last={thisYear} value={filter} counts={counts} onChange={change} />

              <span className="dock-sep" aria-hidden="true" />

              <div className="dock-search-box">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" />
                  <path d="m10.7 10.7 3.4 3.4" />
                </svg>
                <input
                  value={query}
                  onChange={e => {
                    setQuery(e.target.value)
                    setLimit(PAGE)
                  }}
                  placeholder={t('School or person…')}
                  aria-label={t('Find a school or a person')}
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
                onClick={() => void load(true)}
                title={t('Refresh')}
                aria-label={t('Check csrankings.org for new data')}
              >
                <RefreshMiniIcon size={14} />
              </button>

              <span className="dock-sep" aria-hidden="true" />

              <button
                type="button"
                className={`dock-ai-trigger${ask.messages.length > 0 ? ' has-chat' : ''}`}
                onClick={() => ask.setOpen(true)}
                title={t('Ask AI')}
                aria-label={t('Ask about this ranking…')}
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
