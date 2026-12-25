import type { Hit } from './api'
import { ExternalIcon } from './Icons'
import { t, useT } from './i18n'
import { WorkingLabel, type Working } from './Working'

export type SearchState = {
  query: string
  hits: Hit[]
  total: number
  loading: boolean
  error: string | null
}

function authors(list: string[]): string {
  if (list.length <= 3) return list.join(', ')
  return `${list.slice(0, 3).join(', ')} et al.`
}

type Props = {
  state: SearchState
  saved: Set<string>
  working: Working
  zoteroConnected?: boolean
  addingZotero?: Set<string>
  addedZotero?: Set<string>
  onOpen: (hit: Hit) => void
  onAddZotero?: (hit: Hit) => void
  onWeb: (hit: Hit) => void
  onMore: () => void
}

export function SearchResults({
  state,
  saved,
  working,
  zoteroConnected,
  addingZotero,
  addedZotero,
  onOpen,
  onAddZotero,
  onWeb,
  onMore,
}: Props) {
  useT()
  const { query, hits, total, loading, error } = state
  return (
    <section className="search">
      <div className="search-head">
        <span className="q">“{query}”</span>
        {!loading || hits.length ? <span className="n">{total === 1 ? t('{n} result', { n: total.toLocaleString() }) : t('{n} results', { n: total.toLocaleString() })}</span> : null}
      </div>
      {hits.map(h => {
        const inZotero = saved.has(h.id) || !!addedZotero?.has(h.id)
        const isAdding = !!addingZotero?.has(h.id)
        return (
          <article key={h.id} className="hit">
            <h2 className="hit-title">
              <button onClick={() => onOpen(h)} title={t('Read side by side')}>{h.title}</button>
            </h2>
            <div className="hit-meta">
              <span>{authors(h.authors)}</span>
              <span className="dot">·</span>
              <span>{h.published}</span>
              {h.category && (
                <>
                  <span className="dot">·</span>
                  <span>{h.category}</span>
                </>
              )}
              <span className="dot">·</span>
              <span>arXiv:{h.id}</span>
            </div>
            <p className="hit-summary">{h.summary}</p>
            <div className="hit-actions">
              <button className="open" onClick={() => onOpen(h)} title={working[h.id] ? t('Translating in a new tab. Click to go to it') : undefined}>
                {working[h.id] ? <WorkingLabel job={working[h.id]!} /> : saved.has(h.id) ? t('Open from library') : t('Read side by side')}
              </button>
              {zoteroConnected && onAddZotero && (
                <button
                  className={`zotero-add-hit${inZotero ? ' done' : ''}`}
                  onClick={() => !inZotero && !isAdding && onAddZotero(h)}
                  disabled={isAdding || inZotero}
                >
                  {isAdding ? t('Adding…') : inZotero ? t('In Zotero') : t('Add to Zotero')}
                </button>
              )}
              <button className="web" onClick={() => onWeb(h)}>arXiv <ExternalIcon /></button>
            </div>
          </article>
        )
      })}
      {error && <div className="error inline" role="alert">{error}</div>}
      {loading && <div className="search-loading">{t('Searching…')}</div>}
      {!loading && !error && hits.length === 0 && <div className="search-empty">{t('No papers found. Try other words.')}</div>}
      {!loading && hits.length > 0 && hits.length < total && (
        <button className="more" onClick={onMore}>{t('More results')}</button>
      )}
    </section>
  )
}
