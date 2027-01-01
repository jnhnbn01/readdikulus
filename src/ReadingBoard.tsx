import { FirstPage } from './FirstPage'
import { CloseIcon } from './Icons'
import { useMemo, useState } from 'react'
import type { Meta } from './api'
import { t, useT } from './i18n'
import { continueCandidates, READING_STATUSES, setReadingStatus, useReading, type ReadingStatus } from './readingState'

export const STATUS_LABEL: Record<ReadingStatus, string> = {
  inbox: 'To read',
  reading: 'Reading',
  done: 'Done',
  revisit: 'Revisit',
}

function ago(ms?: number): string {
  if (!ms) return ''
  const d = Math.round((Date.now() - ms) / 86_400_000)
  if (d <= 0) return t('today')
  if (d === 1) return t('yesterday')
  return t('{n} days ago', { n: d })
}

/** "Continue reading" cards for the newest unfinished papers. */
export function ContinueReading({ papers, onOpen }: { papers: Meta[]; onOpen: (id: string, title: string) => void }) {
  useT()
  const reading = useReading()
  const known = useMemo(() => new Map(papers.map(p => [p.id, p])), [papers])
  const list = continueCandidates(reading, 4).filter(x => known.has(x.id))
  if (!list.length) return null
  return (
    <section className="continue-strip" aria-label={t('Continue reading')}>
      <div className="continue-cards">
        {list.map(({ id, info }, i) => {
          const title = known.get(id)?.title ?? info.title ?? id
          const pct = Math.round((info.progress ?? 0) * 100)
          // Up to the references, which is as far as `progress` counts.
          const share = info.progress ?? 0
          const left = info.page && share > 0.04 ? Math.round(info.page / share - info.page) : 0
          const first = i === 0
          return (
            <button key={id} type="button" className="continue-card" onClick={() => onOpen(id, title)} title={first ? undefined : `${title} · ${ago(info.openedAt)}`}>
              {/* The last one lies open where one stopped. */}
              <FirstPage docId={id} large page={first ? info.page : undefined} />
              <span className="continue-words">
                {first && <span className="continue-when">{[ago(info.openedAt), info.section].filter(Boolean).join(' · ')}</span>}
                <span className="continue-card-title">{title}</span>
                <span className="continue-meta">
                  <span className="continue-bar" aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  <span>{pct}%</span>
                </span>
                {first && <span className="continue-go">{pct > 0 ? t('Read on') : t('Start reading')}{left > 0 && <small>{t('{n} pages left', { n: left })}</small>}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

/** Kanban board over the library: drag a card between columns to change its reading status. */
export function ReadingBoard({
  papers,
  onOpen,
  onClose,
  onMarkRead,
}: {
  papers: Meta[]
  onOpen: (id: string, title: string) => void
  onClose: () => void
  onMarkRead: (id: string, read: boolean) => void
}) {
  useT()
  const reading = useReading()
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<ReadingStatus | null>(null)
  const [query, setQuery] = useState('')

  const columns = useMemo(() => {
    const q = query.trim().toLowerCase()
    const cols: Record<ReadingStatus, Meta[]> = { inbox: [], reading: [], done: [], revisit: [] }
    for (const p of papers) {
      if (q && !p.title.toLowerCase().includes(q)) continue
      const st = reading[p.id]?.status ?? (p.read ? 'done' : 'inbox')
      cols[st].push(p)
    }
    for (const st of READING_STATUSES) {
      cols[st].sort((a, b) => (reading[b.id]?.openedAt ?? b.addedAt) - (reading[a.id]?.openedAt ?? a.addedAt))
    }
    return cols
  }, [papers, reading, query])

  const move = (id: string, status: ReadingStatus) => {
    const p = papers.find(x => x.id === id)
    setReadingStatus(id, status, p?.title)
    const read = status === 'done'
    if (p && !!p.read !== read) onMarkRead(id, read)
  }

  return (
    <div className="modal-back board-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div
        className="modal reading-board"
        role="dialog"
        aria-modal="true"
        aria-label={t('Reading board')}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          }
        }}
      >
        <header className="board-head">
          <h2>{t('Reading board')}</h2>
          <input className="board-search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Filter papers')} aria-label={t('Filter papers')} autoFocus />
          <button type="button" className="bp-close" onClick={onClose} aria-label={t('Close')}>
            <CloseIcon size={14} />
          </button>
        </header>
        <div className="board-cols">
          {READING_STATUSES.map(st => (
            <section
              key={st}
              className={`board-col st-${st}${over === st ? ' over' : ''}`}
              onDragOver={e => {
                if (!drag) return
                e.preventDefault()
                setOver(st)
              }}
              onDragLeave={() => setOver(o => (o === st ? null : o))}
              onDrop={e => {
                e.preventDefault()
                if (drag) move(drag, st)
                setDrag(null)
                setOver(null)
              }}
            >
              <div className="board-col-head">
                <span className="board-dot" aria-hidden="true" />
                {t(STATUS_LABEL[st])}
                <span className="ol-count">{columns[st].length}</span>
              </div>
              <div className="board-cards">
                {columns[st].map(p => {
                  const info = reading[p.id]
                  const pct = Math.round((info?.progress ?? 0) * 100)
                  return (
                    <article
                      key={p.id}
                      className={`board-card${drag === p.id ? ' dragging' : ''}`}
                      draggable
                      onDragStart={e => {
                        setDrag(p.id)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('text/plain', p.id)
                      }}
                      onDragEnd={() => {
                        setDrag(null)
                        setOver(null)
                      }}
                      onDoubleClick={() => {
                        onClose()
                        onOpen(p.id, p.title)
                      }}
                    >
                      <FirstPage docId={p.id} />
                      <button
                        type="button"
                        className="board-card-title"
                        onClick={() => {
                          onClose()
                          onOpen(p.id, p.title)
                        }}
                      >
                        {p.title}
                      </button>
                      <div className="board-card-meta">
                        {pct > 0 && (
                          <span className="continue-bar" aria-label={t('{n}% read', { n: pct })}>
                            <span style={{ width: `${pct}%` }} />
                          </span>
                        )}
                        {info?.openedAt ? <span>{ago(info.openedAt)}</span> : null}
                        <select
                          className="board-move"
                          value={st}
                          aria-label={t('Reading status')}
                          onChange={e => move(p.id, e.target.value as ReadingStatus)}
                          onClick={e => e.stopPropagation()}
                        >
                          {READING_STATUSES.map(s => (
                            <option key={s} value={s}>
                              {t(STATUS_LABEL[s])}
                            </option>
                          ))}
                        </select>
                      </div>
                    </article>
                  )
                })}
                {columns[st].length === 0 && <div className="board-empty">{t('Drop papers here')}</div>}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
