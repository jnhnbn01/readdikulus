import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBesidePop } from './besidePop'
import { Glyph } from './Glyph'
import type { ActiveTranslation, Mode } from './api'
import { t, useT } from './i18n'

export type JobsShown = {
  jobs: ActiveTranslation[]
  activeDocId: string | null
  onOpen: (id: string, mode: Mode) => void
  onCancel: (job: ActiveTranslation) => void
}

const part = (done: number, total: number) => (total > 0 ? Math.min(1, done / total) : 0)

/** The dock's translation button: a line under it shows how far the translations are, pointing at it tells which. */
export function TranslationHover({ jobs, activeDocId, onOpen, onCancel, children }: JobsShown & { children: ReactNode }) {
  useT()
  const { shown, enter, leave, stay } = useBesidePop<'jobs'>(160)
  if (!jobs.length) return children
  const all = part(jobs.reduce((n, j) => n + j.done, 0), jobs.reduce((n, j) => n + j.total, 0))
  return (
    <span className="tr-hover" onPointerEnter={e => e.pointerType !== 'touch' && enter('jobs', e.currentTarget)} onPointerLeave={leave}>
      {children}
      <span className="tr-hover-line" aria-hidden="true">
        <span style={{ transform: `scaleX(${Math.max(0.04, all)})` }} />
      </span>
      {shown &&
        createPortal(
          <div className={`mark-colors${shown.below ? ' below' : ''}`} style={{ left: shown.x, top: shown.y }} onPointerEnter={stay} onPointerLeave={leave}>
            <div className="mark-colors-card tr-jobs" role="status">
              {jobs.map(job => {
                const pct = Math.round(part(job.done, job.total) * 100)
                const here = activeDocId === job.id
                const stage = job.redo
                  ? t('Retranslating {done}/{total}', { done: job.done, total: job.total })
                  : job.mode === 'easy'
                    ? t('Making easy version {done}/{total}', { done: job.done, total: job.total })
                    : t('Translating {done}/{total}', { done: job.done, total: job.total })
                return (
                  <div key={`${job.id}:${job.mode}:${job.lang}`} className="tr-dock-item">
                    <div className="tr-dock-row">
                      <button type="button" className="tr-dock-name" onClick={() => onOpen(job.id, job.mode)} disabled={here}>
                        {job.title}
                      </button>
                      <span className="tr-dock-pct">{pct}%</span>
                    </div>
                    <div className="tr-dock-bar" aria-hidden="true">
                      <span style={{ width: `${pct}%` }} />
                    </div>
                    <div className="tr-dock-foot">
                      <span className="tr-dock-sub">{stage}</span>
                      <button type="button" className="tr-dock-stop ico" onClick={() => onCancel(job)} title={t('Stop')} aria-label={t('Stop')}>
                        <Glyph name="stop" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>,
          document.body
        )}
    </span>
  )
}
