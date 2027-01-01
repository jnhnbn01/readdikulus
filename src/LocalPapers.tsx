import { Blank } from './Blank'
import { FirstPage } from './FirstPage'
import { Glyph } from './Glyph'
import { useState } from 'react'
import { arxivIdOf, errorText, type Meta } from './api'
import { t, useT } from './i18n'

/**
 * Papers opened to read but never saved to Zotero (`localOnlyPapers`). Each can be opened again,
 * added to Zotero, or deleted with its translation and reading history.
 */
export function LocalPapers({
  papers,
  zoteroConnected,
  onOpen,
  onAddToZotero,
  onDelete,
}: {
  papers: Meta[]
  zoteroConnected: boolean
  onOpen: (id: string, inNewTab: boolean) => void
  onAddToZotero: (id: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
}) {
  useT()
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [error, setError] = useState<{ id: string; text: string } | null>(null)

  const run = async (key: string, id: string, job: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    try {
      await job()
      setConfirmId(null)
    } catch (e) {
      setError({ id, text: errorText(e) })
    } finally {
      setBusy(null)
    }
  }

  const sourceLabel = (p: Meta) => {
    const ax = arxivIdOf(p.id)
    if (ax) return `arXiv:${ax}`
    if (p.id.startsWith('pdf-')) return 'PDF'
    try {
      return new URL(p.source).hostname.replace(/^www\./, '')
    } catch {
      return ''
    }
  }

  return (
    <div className="zotero-library-view local-papers-view">
      <div className="zotero-lib-head">
        <div className="zotero-lib-title">
          <h1>{t('Not in Zotero')}</h1>
          <span className="zotero-count" title={t('Opened to read, not saved to Zotero')}>{papers.length.toLocaleString()}</span>
        </div>
      </div>
      {papers.length === 0 ? (
        <Blank icon="file" title={t('Papers you open from search, hot papers or a roadmap without adding them to Zotero show up here.')} />
      ) : (
        <ul className="zotero-items">
          {papers.map(p => {
            const src = sourceLabel(p)
            const added = p.addedAt ? new Date(p.addedAt * 1000).toLocaleDateString() : ''
            return (
              <li key={p.id} className={`zotero-item${p.read ? ' read' : ''}`}>
                <FirstPage docId={p.id} mark={src.startsWith('arXiv') ? 'arXiv' : 'PDF'} />
                <div className="zotero-item-body">
                  <button
                    className="zotero-item-title-btn"
                    onClick={e => onOpen(p.id, e.metaKey || e.ctrlKey)}
                  >
                    <span className="zotero-title-text">{p.title || p.id}</span>
                  </button>
                  <div className="zotero-item-meta">
                    {added && <span>{t('Opened {date}', { date: added })}</span>}
                    {src && <span className="zotero-src">{src}</span>}
                  </div>
                  {error?.id === p.id && <div className="zotero-item-error" role="alert">{error.text}</div>}
                </div>
                <div className="zotero-item-actions">
                  {confirmId === p.id ? (
                    <div className="storage-confirm">
                      <button
                        type="button"
                        className="danger"
                        disabled={!!busy}
                        onClick={() => void run(`del:${p.id}`, p.id, () => onDelete(p.id))}
                      >
                        {busy === `del:${p.id}` ? t('Deleting…') : t('Delete with translation')}
                      </button>
                      <button type="button" disabled={!!busy} onClick={() => setConfirmId(null)}>
                        {t('Cancel')}
                      </button>
                    </div>
                  ) : (
                    <>
                      {zoteroConnected && (
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => void run(`add:${p.id}`, p.id, () => onAddToZotero(p.id))}
                        >
                          {busy === `add:${p.id}` ? t('Adding…') : t('Add to Zotero')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="danger-outline ico"
                        disabled={!!busy}
                        onClick={() => setConfirmId(p.id)}
                        title={t('Delete this paper and its translation from this Mac')} aria-label={t('Delete')}><Glyph name="trash" /></button>
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
