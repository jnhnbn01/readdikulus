import { useEffect, useState } from 'react'
import { api, errorText, type GlossaryEntry, type Lang } from './api'
import { CloseIcon } from './Icons'
import { t, useT } from './i18n'

/** Per-paper translation glossary editor: lock consistent translations for recurring domain terms. */
export function GlossaryDialog({
  docId,
  lang,
  onRetranslate,
  onClose,
}: {
  docId: string
  lang: Lang
  onRetranslate: () => void
  onClose: () => void
}) {
  useT()
  const [entries, setEntries] = useState<GlossaryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [extracting, setExtracting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [term, setTerm] = useState('')
  const [translation, setTranslation] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    api
      .glossaryGet(docId, lang)
      .then(setEntries)
      .catch(e => setError(errorText(e)))
      .finally(() => setLoading(false))
  }, [docId, lang])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const persist = async (next: GlossaryEntry[]) => {
    setSaving(true)
    setError(null)
    try {
      const saved = await api.glossarySet(docId, lang, next)
      setEntries(saved)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }

  const addEntry = (e: React.FormEvent) => {
    e.preventDefault()
    const cleanT = term.trim()
    const cleanTr = translation.trim()
    if (!cleanT || !cleanTr) return
    const next = [...entries.filter(x => x.term.toLowerCase() !== cleanT.toLowerCase()), { term: cleanT, translation: cleanTr }]
    setTerm('')
    setTranslation('')
    void persist(next)
  }

  const autoExtract = async () => {
    if (extracting) return
    setExtracting(true)
    setError(null)
    try {
      const extracted = await api.glossaryExtract(docId, lang)
      setEntries(extracted)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setExtracting(false)
    }
  }

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal glossary-dialog" role="dialog" aria-modal="true" aria-labelledby="glossary-title">
        <div className="modal-head">
          <h2 id="glossary-title">{t('Paper glossary')}</h2>
          <button className="modal-close" onClick={onClose} aria-label={t('Close')}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <p className="modal-sub">{t('Lock consistent translations for recurring technical terms in this paper.')}</p>

        <div className="glossary-actions">
          <button type="button" className="primary" onClick={() => void autoExtract()} disabled={extracting || saving}>
            {extracting ? t('Extracting terms…') : t('Auto-extract with AI')}
          </button>
          {entries.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onClose()
                onRetranslate()
              }}
              disabled={extracting || saving}
            >
              {t('Apply & retranslate')}
            </button>
          )}
        </div>

        {error && <div className="modal-error" role="alert">{error}</div>}

        <div className="glossary-list">
          {loading ? (
            <div className="glossary-empty">{t('Loading…')}</div>
          ) : entries.length === 0 ? (
            <div className="glossary-empty">{t('No glossary terms yet. Extract automatically or add terms below.')}</div>
          ) : (
            entries.map((g, i) => (
              <div key={`${g.term}-${i}`} className="glossary-row">
                <input
                  value={g.term}
                  onChange={e =>
                    setEntries(prev => prev.map((x, idx) => (idx === i ? { ...x, term: e.target.value } : x)))
                  }
                  onBlur={() => void persist(entries)}
                  spellCheck={false}
                />
                <span className="glossary-arrow" aria-hidden="true">→</span>
                <input
                  value={g.translation}
                  onChange={e =>
                    setEntries(prev => prev.map((x, idx) => (idx === i ? { ...x, translation: e.target.value } : x)))
                  }
                  onBlur={() => void persist(entries)}
                />
                <button
                  type="button"
                  className="glossary-del"
                  onClick={() => void persist(entries.filter((_, idx) => idx !== i))}
                  aria-label={t('Remove')}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            ))
          )}
        </div>

        <form className="glossary-add" onSubmit={addEntry}>
          <input
            value={term}
            onChange={e => setTerm(e.target.value)}
            placeholder={t('English term (e.g. depth map)')}
            spellCheck={false}
          />
          <input
            value={translation}
            onChange={e => setTranslation(e.target.value)}
            placeholder={t('Consistent translation')}
          />
          <button type="submit" disabled={!term.trim() || !translation.trim() || saving}>
            {t('Add')}
          </button>
        </form>
      </div>
    </div>
  )
}
