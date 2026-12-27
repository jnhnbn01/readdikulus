import { useState } from 'react'
import { Glyph } from './Glyph'
import type { ActiveTranslation, Mode } from './api'
import { t, useT } from './i18n'

/** Top-right anchored floating popup tracking every active translation job across the app. */
export function TranslationProgressPopup({
  jobs,
  activeDocId,
  shifted,
  onOpen,
  onCancel,
}: {
  jobs: ActiveTranslation[]
  activeDocId: string | null
  shifted: boolean
  onOpen: (id: string, mode: Mode) => void
  onCancel: (job: ActiveTranslation) => void
}) {
  useT()
  const [collapsed, setCollapsed] = useState(false)
  if (!jobs.length) return null

  const totalDone = jobs.reduce((acc, j) => acc + j.done, 0)
  const totalAll = jobs.reduce((acc, j) => acc + j.total, 0)
  const overallPct = totalAll > 0 ? Math.min(100, Math.round((totalDone / totalAll) * 100)) : 0

  if (collapsed) {
    return (
      <button
        type="button"
        className={`tr-dock tr-dock-pill${shifted ? ' shifted' : ''}`}
        onClick={() => setCollapsed(false)}
        role="status"
      >
        <span className="working-spin" aria-hidden="true" />
        <span className="tr-dock-pill-text">
          {t('Translation')} · {totalDone}/{totalAll} ({overallPct}%)
        </span>
      </button>
    )
  }

  return (
    <aside className={`tr-dock${shifted ? ' shifted' : ''}`} role="status" aria-live="polite">
      <div className="tr-dock-head">
        <span className="tr-dock-title">
          <span className="working-spin" aria-hidden="true" />
          {t('Translation')}
          {jobs.length > 1 && <span className="tr-dock-count">{jobs.length}</span>}
        </span>
        <button
          type="button"
          className="tr-dock-min"
          onClick={() => setCollapsed(true)}
          title={t('Show less')}
          aria-label={t('Show less')}
        >
          —
        </button>
      </div>
      <div className="tr-dock-list">
        {jobs.map(job => {
          const pct = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0
          const isCurrent = activeDocId === job.id
          const stageText = job.redo
            ? t('Retranslating {done}/{total}', { done: job.done, total: job.total })
            : job.mode === 'easy'
              ? t('Making easy version {done}/{total}', { done: job.done, total: job.total })
              : t('Translating {done}/{total}', { done: job.done, total: job.total })
          return (
            <div key={`${job.id}:${job.mode}:${job.lang}`} className="tr-dock-item">
              <div className="tr-dock-row">
                <button
                  type="button"
                  className="tr-dock-name"
                  onClick={() => !isCurrent && onOpen(job.id, job.mode)}
                  disabled={isCurrent}
                  title={job.title}
                >
                  {job.title}
                </button>
                <span className="tr-dock-pct">{pct}%</span>
              </div>
              <div className="tr-dock-bar" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
              <div className="tr-dock-foot">
                <span className="tr-dock-sub">{stageText}</span>
                <button type="button" className="tr-dock-stop ico" onClick={() => onCancel(job)} title={t('Stop')} aria-label={t('Stop')}><Glyph name="stop" /></button>
              </div>
            </div>
          )
        })}
      </div>
    </aside>
  )
}
