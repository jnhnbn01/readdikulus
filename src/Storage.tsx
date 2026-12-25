import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type PaperStorage, type StorageClearTarget, type StorageSummary } from './api'
import { t, useT } from './i18n'

export function StorageIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="8" cy="3.5" rx="5.5" ry="2" />
      <path d="M2.5 3.5v4.5c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V3.5" />
      <path d="M2.5 8v4.5c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V8" />
    </svg>
  )
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let val = bytes
  let i = 0
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024
    i++
  }
  return i === 0 ? `${Math.round(val)} B` : `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[i]}`
}

function clearBrowserZoteroCache() {
  try {
    const toRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && (k.startsWith('openpaper.zotero.') || k.startsWith('readdikulus.zotero.'))) toRemove.push(k)
    }
    for (const k of toRemove) localStorage.removeItem(k)
  } catch {
    /* ignore */
  }
}

export function StorageDialog({
  onClose,
  onChanged,
  embedded,
}: {
  onClose: () => void
  onChanged: (clearedZotero?: boolean) => void
  embedded?: boolean
}) {
  useT()
  const [summary, setSummary] = useState<StorageSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const box = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const s = await api.storageSummary()
      setSummary(s)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (embedded) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, embedded])

  const runClear = async (target: StorageClearTarget, paperId?: string) => {
    const key = paperId ? `${target}:${paperId}` : target
    setBusy(key)
    setConfirming(null)
    setError(null)
    setNotice(null)
    try {
      if (target === 'memory') clearBrowserZoteroCache()
      const res = await api.storageClearCache(target, paperId, true)
      setSummary(res.summary)
      if (target === 'memory') {
        setNotice(t('Refreshed app and Zotero caches'))
      } else if (target === 'images' && res.freedBytes > 0) {
        setNotice(t('Freed {size} ({n} images)', { size: formatBytes(res.freedBytes), n: res.removedFiles }))
      } else if (res.freedBytes > 0) {
        setNotice(t('Freed {size} ({n} files)', { size: formatBytes(res.freedBytes), n: res.removedFiles }))
      } else {
        setNotice(t('Nothing to clear'))
      }
      onChanged(target === 'memory')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const removePaper = async (paper: PaperStorage) => {
    const key = `remove:${paper.id}`
    setBusy(key)
    setConfirming(null)
    setError(null)
    setNotice(null)
    try {
      await api.remove(paper.id)
      const next = await api.storageSummary()
      setSummary(next)
      setNotice(t('Freed {size}', { size: formatBytes(paper.totalBytes) }))
      onChanged(false)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const openFolder = () => {
    void api.storageOpenFolder().catch(e => setError(errorText(e)))
  }

  const filteredPapers = useMemo(() => {
    const list = summary?.papers ?? []
    const q = filter.trim().toLowerCase()
    if (!q) return list
    return list.filter(p => p.title.toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
  }, [summary, filter])

  const total = summary?.totalBytes ?? 0
  const pct = (n: number) => (total > 0 ? Math.max(n > 0 ? 1.5 : 0, (n / total) * 100) : 0)

  const body = (
    <>
      {!embedded && (
        <div className="modal-head">
          <h2 id="storage-title">{t('Storage & cache')}</h2>
          <button className="modal-close" onClick={onClose} aria-label={t('Close')}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
          </button>
        </div>
      )}
      {embedded && <h3 className="settings-pane-title">{t('Storage & cache')}</h3>}
        <p className="modal-sub">{t('Manage cached papers, translations, and AI summaries stored on this computer.')}</p>

        {loading && !summary ? (
          <div className="storage-loading">{t('Calculating storage usage…')}</div>
        ) : summary ? (
          <>
            <div className="storage-overview">
              <div className="storage-total-row">
                <span className="storage-total-label">{t('Total local storage')}</span>
                <strong className="storage-total-size">{formatBytes(summary.totalBytes)}</strong>
              </div>
              <div className="storage-bar" aria-hidden="true">
                <span className="seg-img" style={{ width: `${pct(summary.imagesBytes)}%` }} />
                <span className="seg-doc" style={{ width: `${pct(summary.documentsBytes)}%` }} />
                <span className="seg-tr" style={{ width: `${pct(summary.translationsBytes)}%` }} />
                <span className="seg-ai" style={{ width: `${pct(summary.aiCacheBytes)}%` }} />
                <span className="seg-ann" style={{ width: `${pct(summary.annotationsBytes)}%` }} />
              </div>
              <div className="storage-legend">
                <span><i className="dot seg-img" />{t('Figure cache')} <b>{formatBytes(summary.imagesBytes)}</b></span>
                <span><i className="dot seg-doc" />{t('Paper text')} <b>{formatBytes(summary.documentsBytes)}</b></span>
                <span><i className="dot seg-tr" />{t('Translations')} <b>{formatBytes(summary.translationsBytes)}</b></span>
                <span><i className="dot seg-ai" />{t('AI cache')} <b>{formatBytes(summary.aiCacheBytes)}</b></span>
                <span><i className="dot seg-ann" />{t('Notes')} <b>{formatBytes(summary.annotationsBytes)}</b></span>
              </div>
            </div>

            <div className="storage-actions">
              <div className="storage-action-row">
                <div className="storage-action-info">
                  <b>{t('Figure cache')}</b>
                  <span>
                    {summary.imagesCount > 0
                      ? t('{size} across {n} images (keeps paper text, translations, and notes)', { size: formatBytes(summary.imagesBytes), n: summary.imagesCount })
                      : t('No cached figures')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!!busy || summary.imagesBytes === 0}
                  onClick={() => void runClear('images')} className="ico" title={busy === 'images' ? t('Clearing…') : t('Clear')} aria-label={busy === 'images' ? t('Clearing…') : t('Clear')}><Glyph name="trash" busy={busy === 'images'} /></button>
              </div>

              <div className="storage-action-row">
                <div className="storage-action-info">
                  <b>{t('App & Zotero cache')}</b>
                  <span>{t('Clears cached Zotero lists and CLI model lists so they reload fresh.')}</span>
                </div>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => void runClear('memory')} className="ico" title={busy === 'memory' ? t('Clearing…') : t('Refresh')} aria-label={busy === 'memory' ? t('Clearing…') : t('Refresh')}><Glyph name="refresh" busy={busy === 'memory'} /></button>
              </div>

              <div className="storage-action-row">
                <div className="storage-action-info">
                  <b>{t('AI summaries & roadmaps')}</b>
                  <span>{t('{size} across {n} files', { size: formatBytes(summary.aiCacheBytes), n: summary.aiCacheCount })}</span>
                </div>
                <button
                  type="button"
                  disabled={!!busy || summary.aiCacheBytes === 0}
                  onClick={() => void runClear('ai')} className="ico" title={busy === 'ai' ? t('Clearing…') : t('Clear')} aria-label={busy === 'ai' ? t('Clearing…') : t('Clear')}><Glyph name="trash" busy={busy === 'ai'} /></button>
              </div>

              <div className="storage-action-row">
                <div className="storage-action-info">
                  <b>{t('Translation cache')}</b>
                  <span>{t('{size} across {n} files', { size: formatBytes(summary.translationsBytes), n: summary.translationsCount })}</span>
                </div>
                {confirming === 'translations' ? (
                  <div className="storage-confirm">
                    <button type="button" className="danger" disabled={!!busy} onClick={() => void runClear('translations')}>
                      {t('Confirm clear')}
                    </button>
                    <button type="button" onClick={() => setConfirming(null)}>{t('Cancel')}</button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={!!busy || summary.translationsBytes === 0}
                    onClick={() => setConfirming('translations')} className="ico" title={busy === 'translations' ? t('Clearing…') : t('Clear')} aria-label={busy === 'translations' ? t('Clearing…') : t('Clear')}><Glyph name="trash" busy={busy === 'translations'} /></button>
                )}
              </div>

              <div className="storage-action-row">
                <div className="storage-action-info">
                  <b>{t('Cached papers')}</b>
                  <span>{t('Removes local paper caches (papers with unsynced notes are kept safe).')}</span>
                </div>
                {confirming === 'all-papers' ? (
                  <div className="storage-confirm">
                    <button type="button" className="danger" disabled={!!busy} onClick={() => void runClear('all-papers')}>
                      {t('Confirm clear')}
                    </button>
                    <button type="button" onClick={() => setConfirming(null)}>{t('Cancel')}</button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="danger-outline ico"
                    disabled={!!busy || summary.papers.length === 0}
                    onClick={() => setConfirming('all-papers')} title={busy === 'all-papers' ? t('Clearing…') : t('Clear all')} aria-label={busy === 'all-papers' ? t('Clearing…') : t('Clear all')}><Glyph name="trash" busy={busy === 'all-papers'} /></button>
                )}
              </div>
            </div>

            {notice && <div className="storage-notice" role="status">{notice}</div>}

            <div className="storage-papers-head">
              <span className="field-label">{t('Cached papers ({n})', { n: summary.papers.length })}</span>
              {summary.papers.length > 5 && (
                <input
                  className="storage-filter"
                  value={filter}
                  onChange={e => setFilter(e.target.value)}
                  placeholder={t('Filter papers…')}
                  spellCheck={false}
                />
              )}
            </div>

            <div className="storage-papers">
              {filteredPapers.length === 0 ? (
                <div className="storage-empty">{t('No cached papers on this computer.')}</div>
              ) : (
                filteredPapers.map(p => (
                  <div className="storage-paper-row" key={p.id}>
                    <div className="storage-paper-info">
                      <div className="storage-paper-title" title={p.title}>{p.title}</div>
                      <div className="storage-paper-meta">
                        <strong>{formatBytes(p.totalBytes)}</strong>
                        {p.imagesBytes > 0 && <span>· {t('Figure cache')} {formatBytes(p.imagesBytes)}</span>}
                        <span>· {t('Doc')} {formatBytes(p.docBytes)}</span>
                        {p.translationsBytes > 0 && <span>· {t('Translations')} {formatBytes(p.translationsBytes)}</span>}
                        {p.aiCacheBytes > 0 && <span>· {t('AI cache')} {formatBytes(p.aiCacheBytes)}</span>}
                        {p.unsyncedAnnotations > 0 && (
                          <span className="storage-unsynced">{t('{n} unsynced notes', { n: p.unsyncedAnnotations })}</span>
                        )}
                      </div>
                    </div>
                    <div className="storage-paper-btns">
                      {p.imagesBytes > 0 && (
                        <button
                          type="button"
                          className="ico"
                          aria-label={t('Clear figure images for this paper')}
                          disabled={!!busy}
                          onClick={() => void runClear('images', p.id)}
                          title={t('Clear figure images for this paper')}
                        >
                          <Glyph name="imageOff" />
                        </button>
                      )}
                      {p.translationsBytes > 0 && (
                        <button
                          type="button"
                          className="ico"
                          aria-label={t('Clear translations for this paper')}
                          disabled={!!busy}
                          onClick={() => void runClear('translations', p.id)}
                          title={t('Clear translations for this paper')}
                        >
                          <Glyph name="translateOff" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="danger-outline ico"
                        disabled={!!busy}
                        onClick={() => void removePaper(p)}
                        title={t('Remove local cache for this paper')} aria-label={t('Remove')}><Glyph name="trash" /></button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="storage-foot">
              <code className="storage-path" title={summary.dataDir}>{summary.dataDir}</code>
              <button type="button" className="link ico" onClick={openFolder} title={t('Open folder')} aria-label={t('Open folder')}><Glyph name="folder" /></button>
            </div>
          </>
        ) : null}

        {error && <div className="modal-error" role="alert">{error}</div>}
    </>
  )
  if (embedded) return <div className="settings-pane-body">{body}</div>
  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal storage-dialog" role="dialog" aria-modal="true" aria-labelledby="storage-title" ref={box} tabIndex={-1}>
        {body}
      </div>
    </div>
  )
}
