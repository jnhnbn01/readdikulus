import { Glyph } from './Glyph'
import { useEffect, useMemo, useState } from 'react'
import { api, type ActiveTranslation, type SyncProblem, type UsageSummary, type UsageTotals } from './api'
import { clearAiLog, useAiActivity, type AiKind, type AiLogEntry } from './activity'
import { CloseIcon } from './Icons'
import { t, tError, useT } from './i18n'
import { dropFailed, retryFailed, type FailedOp, type OfflineOp } from './offlineQueue'
import { formatTokens } from './StatusBar'

export type Problem = {
  id: string
  severity: 'error' | 'warning' | 'info'
  message: string
  detail?: string
  actionLabel?: string
  onAction?: () => void
}

export type BottomTab = 'problems' | 'tasks' | 'activity'

const KIND_LABEL: Record<string, string> = {
  ask: 'Question',
  summary: 'Summary',
  gloss: 'Explain selection',
  compare: 'Compare papers',
  glossary: 'Glossary',
  translate: 'Translation',
  roadmap: 'Roadmap',
  search: 'AI Survey',
  library: 'Library Q&A',
  equation: 'Equation',
  guide: 'Auto Highlight',
  distill: 'Distill',
  mindmap: 'Mind Map',
  note: 'Answer to note',
  code: 'Paper and code',
  other: 'Other',
}
const kindLabel = (k: AiKind | string) => t(KIND_LABEL[k] ?? 'Other')

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return t('just now')
  const m = Math.round(s / 60)
  if (m < 60) return t('{n} min ago', { n: m })
  const h = Math.round(m / 60)
  if (h < 48) return t('{n} h ago', { n: h })
  return new Date(ms).toLocaleDateString()
}

function TotalsRow({ name, v, max }: { name: string; v: UsageTotals; max: number }) {
  const total = v.tokensIn + v.tokensOut
  return (
    <div className="bp-usage-row">
      <span className="bp-usage-name" title={name}>{name}</span>
      <span className="bp-usage-bar" aria-hidden="true">
        <span style={{ width: `${max > 0 ? Math.max(2, (total / max) * 100) : 0}%` }} />
      </span>
      <span className="bp-usage-num">{t('{n} calls', { n: v.calls })}</span>
      <span className="bp-usage-num">≈ {formatTokens(total)}</span>
    </div>
  )
}

/** What a change to the library was, for the reader. */
function opLabel(op: OfflineOp, titleOf: (id: string) => string | null): string {
  const paper = (key: string) => titleOf(`zotero-${key.toLowerCase()}`) ?? key
  const papers = (keys: string[]) => (keys.length === 1 ? paper(keys[0]!) : t('{n} papers', { n: keys.length }))
  switch (op.kind) {
    case 'updateItem': return `${t('Edit')} · ${paper(op.itemKey)}`
    case 'batchModify': return `${t('Edit')} · ${papers(op.input.itemKeys)}`
    case 'deleteItems': return `${t('Move to Trash')} · ${papers(op.itemKeys)}`
    case 'mergeDuplicates': return `${t('Merge into selected')} · ${paper(op.primaryKey)}`
    case 'createCollection': return `${t('New collection')} · ${op.name}`
    case 'renameCollection': return `${t('Rename collection')} · ${op.name}`
    case 'deleteCollection': return t('Delete collection')
  }
}

/** IDE-style panel under the workspace: problems in the open paper, running work, and AI history with usage. */
export function BottomPanel({
  tab,
  onTab,
  onClose,
  height,
  onResize,
  problems,
  docId,
  docTitle,
  titleOf,
  offline,
  onOpenDoc,
}: {
  tab: BottomTab
  onTab: (tab: BottomTab) => void
  onClose: () => void
  height: number
  onResize: (h: number) => void
  problems: Problem[]
  docId: string | null
  docTitle: string | null
  titleOf: (id: string) => string | null
  offline: {
    pending: number
    online: boolean
    syncing: boolean
    syncError: string | null
    syncNow: () => void
    failed: FailedOp[]
    problems: SyncProblem[]
  }
  onOpenDoc: (id: string) => void
}) {
  useT()
  const { pending, log } = useAiActivity()
  const [active, setActive] = useState<ActiveTranslation[]>([])
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [scope, setScope] = useState<'paper' | 'all'>(docId ? 'paper' : 'all')
  const [open, setOpen] = useState<number | null>(null)

  useEffect(() => {
    if (!docId) setScope('all')
  }, [docId])

  useEffect(() => {
    if (tab !== 'tasks') return
    let alive = true
    const load = () =>
      api
        .translationActive()
        .then(list => alive && setActive(list ?? []))
        .catch(() => {})
    load()
    const timer = window.setInterval(load, 1500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [tab])

  useEffect(() => {
    if (tab !== 'activity') return
    let alive = true
    const load = () =>
      api
        .usageSummary(scope === 'paper' ? docId : null, 120)
        .then(s => alive && setUsage(s))
        .catch(() => {})
    load()
    const timer = window.setInterval(load, 5000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [tab, scope, docId, log.length])

  const shownLog = useMemo<AiLogEntry[]>(
    () => (scope === 'paper' && docId ? log.filter(e => e.doc === docId) : log).slice().reverse(),
    [log, scope, docId]
  )

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = height
    const move = (ev: PointerEvent) => onResize(Math.max(140, Math.min(window.innerHeight * 0.6, startH + startY - ev.clientY)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('resizing-row')
    }
    document.body.classList.add('resizing-row')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const taskCount = active.length + pending.length + (offline.pending > 0 ? 1 : 0) + offline.failed.length + offline.problems.length
  const byModel = usage ? Object.entries(usage.byModel).sort((a, b) => b[1].tokensIn + b[1].tokensOut - (a[1].tokensIn + a[1].tokensOut)) : []
  const byKind = usage ? Object.entries(usage.byKind).sort((a, b) => b[1].tokensIn + b[1].tokensOut - (a[1].tokensIn + a[1].tokensOut)) : []
  const maxModel = Math.max(0, ...byModel.map(([, v]) => v.tokensIn + v.tokensOut))
  const maxKind = Math.max(0, ...byKind.map(([, v]) => v.tokensIn + v.tokensOut))
  // Usage per paper, from the recent ledger entries.
  const byDoc = useMemo(() => {
    const m = new Map<string, UsageTotals>()
    for (const e of usage?.recent ?? []) {
      if (!e.doc) continue
      const cur = m.get(e.doc) ?? { calls: 0, tokensIn: 0, tokensOut: 0 }
      m.set(e.doc, { calls: cur.calls + 1, tokensIn: cur.tokensIn + e.tokensIn, tokensOut: cur.tokensOut + e.tokensOut })
    }
    return Array.from(m.entries()).sort((a, b) => b[1].tokensIn + b[1].tokensOut - (a[1].tokensIn + a[1].tokensOut)).slice(0, 8)
  }, [usage])
  const maxDoc = Math.max(0, ...byDoc.map(([, v]) => v.tokensIn + v.tokensOut))

  return (
    <section className="bottom-panel" style={{ height }} aria-label={t('Bottom panel')}>
      <div className="bp-resize" onPointerDown={startResize} onDoubleClick={() => onResize(260)} role="separator" aria-orientation="horizontal" />
      <header className="bp-head">
        <div className="bp-tabs" role="tablist">
          {(['problems', 'tasks', 'activity'] as BottomTab[]).map(id => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={`bp-tab${tab === id ? ' on' : ''}`} onClick={() => onTab(id)}>
              {id === 'problems' ? t('Problems') : id === 'tasks' ? t('Tasks') : t('AI activity')}
              {id === 'problems' && problems.length > 0 && <span className={`bp-badge${problems.some(p => p.severity === 'error') ? ' err' : ''}`}>{problems.length}</span>}
              {id === 'tasks' && taskCount > 0 && <span className="bp-badge">{taskCount}</span>}
            </button>
          ))}
        </div>
        <div className="bp-head-right">
          {tab === 'activity' && (
            <>
              <div className="bp-seg" role="group">
                <button type="button" className={scope === 'paper' ? 'on' : ''} disabled={!docId} onClick={() => setScope('paper')}>
                  {t('This paper')}
                </button>
                <button type="button" className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>
                  {t('All')}
                </button>
              </div>
              <button
                type="button"
                className="bp-link ico"
                onClick={() => {
                  clearAiLog()
                  void api.usageClear().then(() => setUsage(null)).catch(() => {})
                }} title={t('Clear history')} aria-label={t('Clear history')}><Glyph name="trash" /></button>
            </>
          )}
          <button type="button" className="bp-close" onClick={onClose} aria-label={t('Close panel')} title={t('Close panel')}>
            <CloseIcon size={12} />
          </button>
        </div>
      </header>

      <div className="bp-body">
        {tab === 'problems' &&
          (problems.length === 0 ? (
            <div className="bp-empty">{docTitle ? t('No problems in this paper') : t('No problems')}</div>
          ) : (
            <ul className="bp-list">
              {problems.map(p => (
                <li key={p.id} className={`bp-problem ${p.severity}`}>
                  <span className="bp-sev" aria-hidden="true">{p.severity === 'error' ? '✕' : p.severity === 'warning' ? '!' : 'i'}</span>
                  <div className="bp-problem-text">
                    <div>{p.message}</div>
                    {p.detail && <div className="bp-detail">{p.detail}</div>}
                  </div>
                  {p.onAction && p.actionLabel && (
                    <button type="button" className="bp-action" onClick={p.onAction}>
                      {p.actionLabel}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ))}

        {tab === 'tasks' &&
          (taskCount === 0 ? (
            <div className="bp-empty">{t('Nothing is running')}</div>
          ) : (
            <ul className="bp-list">
              {active.map(a => (
                <li key={`${a.id}-${a.lang}-${a.mode}`} className="bp-task">
                  <span className="sb-spin" aria-hidden="true" />
                  <button type="button" className="bp-task-title" onClick={() => onOpenDoc(a.id)} title={a.title}>
                    {a.redo ? t('Retranslating') : t('Translating')} · {a.title}
                  </button>
                  <span className="bp-progress" aria-hidden="true">
                    <span style={{ width: `${a.total ? (a.done / a.total) * 100 : 0}%` }} />
                  </span>
                  <span className="bp-usage-num">
                    {a.done}/{a.total}
                  </span>
                  <button type="button" className="bp-action ico" onClick={() => void api.cancel(a.id, a.mode, a.lang).catch(() => {})} title={t('Stop')} aria-label={t('Stop')}><Glyph name="stop" /></button>
                </li>
              ))}
              {pending.map(p => (
                <li key={p.id} className="bp-task">
                  <span className="sb-spin" aria-hidden="true" />
                  <span className="bp-task-title">
                    {kindLabel(p.kind)} · {p.title}
                  </span>
                  <span className="bp-usage-num">{Math.max(1, Math.round((Date.now() - p.startedAt) / 1000))}s</span>
                </li>
              ))}
              {offline.pending > 0 && (
                <li className="bp-task">
                  <span className={offline.syncing ? 'sb-spin' : 'sb-dot'} aria-hidden="true" />
                  <span className="bp-task-title">
                    {t('{n} Zotero changes waiting to sync', { n: offline.pending })}
                    {!offline.online && ` · ${t('Offline')}`}
                    {offline.syncError && ` · ${offline.syncError}`}
                  </span>
                  <button type="button" className="bp-action ico" disabled={offline.syncing || !offline.online} onClick={offline.syncNow} title={t('Sync now')} aria-label={t('Sync now')}><Glyph name="refresh" /></button>
                </li>
              )}
              {offline.failed.map(({ op, reason, conflict }) => {
                const why = conflict ? t('Also changed in Zotero') : tError(reason)
                const again = conflict ? t('Overwrite with mine') : t('Retry')
                return (
                  <li key={op.id} className="bp-task">
                    <span className="sb-dot err" aria-hidden="true" />
                    <span className="bp-task-title" title={why}>
                      {opLabel(op, titleOf)} · {why}
                    </span>
                    <button type="button" className={`bp-action${conflict ? '' : ' ico'}`} onClick={() => { retryFailed(op.id); offline.syncNow() }} title={again} aria-label={again}>{conflict ? again : <Glyph name="refresh" />}</button>
                    <button type="button" className="bp-action ico" onClick={() => dropFailed(op.id)} title={t('Discard this change')} aria-label={t('Discard this change')}><Glyph name="close" /></button>
                  </li>
                )
              })}
              {offline.problems.map(p => (
                <li key={`${p.docId}-${p.id}`} className="bp-task">
                  <span className="sb-dot err" aria-hidden="true" />
                  <button type="button" className="bp-task-title" onClick={() => onOpenDoc(p.docId)} title={`${p.title}\n${p.text}`}>
                    {p.text ? `“${p.text}”` : p.title} · {tError(p.reason)}
                  </button>
                </li>
              ))}
            </ul>
          ))}

        {tab === 'activity' && (
          <div className="bp-activity">
            <div className="bp-usage">
              <div className="bp-usage-cards">
                <div className="bp-card">
                  <span className="bp-card-label">{scope === 'paper' ? t('This paper') : t('This run')}</span>
                  <strong>≈ {formatTokens(scope === 'paper' ? (usage?.doc?.tokensIn ?? 0) + (usage?.doc?.tokensOut ?? 0) : (usage?.session.tokensIn ?? 0) + (usage?.session.tokensOut ?? 0))}</strong>
                  <span className="bp-card-sub">{t('{n} calls', { n: scope === 'paper' ? (usage?.doc?.calls ?? 0) : (usage?.session.calls ?? 0) })}</span>
                </div>
                <div className="bp-card">
                  <span className="bp-card-label">{t('All time')}</span>
                  <strong>≈ {formatTokens((usage?.allTime.tokensIn ?? 0) + (usage?.allTime.tokensOut ?? 0))}</strong>
                  <span className="bp-card-sub">{t('{n} calls', { n: usage?.allTime.calls ?? 0 })}</span>
                </div>
              </div>
              <p className="bp-note">{t('Token counts are estimates from text length; your provider’s bill is the exact figure.')}</p>
              {byModel.length > 0 && (
                <div className="bp-usage-group">
                  <div className="bp-usage-title">{t('By model')}</div>
                  {byModel.map(([name, v]) => <TotalsRow key={name} name={name} v={v} max={maxModel} />)}
                </div>
              )}
              {byKind.length > 0 && (
                <div className="bp-usage-group">
                  <div className="bp-usage-title">{t('By task')}</div>
                  {byKind.map(([name, v]) => <TotalsRow key={name} name={kindLabel(name)} v={v} max={maxKind} />)}
                </div>
              )}
              {scope === 'all' && byDoc.length > 0 && (
                <div className="bp-usage-group">
                  <div className="bp-usage-title">{t('By paper (recent)')}</div>
                  {byDoc.map(([id, v]) => <TotalsRow key={id} name={titleOf(id) ?? id} v={v} max={maxDoc} />)}
                </div>
              )}
            </div>
            <div className="bp-log">
              {shownLog.length === 0 ? (
                <div className="bp-empty">{t('No AI activity yet')}</div>
              ) : (
                <ul className="bp-list">
                  {shownLog.map(e => (
                    <li key={e.id} className={`bp-log-item${e.ok ? '' : ' failed'}${open === e.id ? ' open' : ''}`}>
                      <button type="button" className="bp-log-head" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
                        <span className="bp-kind">{kindLabel(e.kind)}</span>
                        <span className="bp-log-title">{e.title || '—'}</span>
                        {scope === 'all' && e.doc && <span className="bp-log-doc">{titleOf(e.doc) ?? ''}</span>}
                        <span className="bp-usage-num">{(e.ms / 1000).toFixed(1)}s</span>
                        <span className="bp-usage-num">{ago(e.at)}</span>
                      </button>
                      {open === e.id && (
                        <div className="bp-log-body">
                          {e.answer ? <pre>{e.answer}</pre> : <span className="bp-detail">{t('No text was saved for this call.')}</span>}
                          {e.doc && e.doc !== docId && (
                            <button type="button" className="bp-action ico" onClick={() => onOpenDoc(e.doc!)} title={t('Open paper')} aria-label={t('Open paper')}><Glyph name="open" /></button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
