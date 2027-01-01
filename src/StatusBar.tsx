import { Glyph } from './Glyph'
import { useEffect, useRef, useState } from 'react'
import { api, type UsageTotals } from './api'
import { CloseIcon, GearIcon } from './Icons'
import { t, useT } from './i18n'
import { formatCombo, useKeymap } from './keymap'
import type { LayoutPreset } from './layouts'
import { siblingsOf, type OutlineItem } from './paperIndex'

export function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** A layout as it looks: the window, and what stands in it. */
function LayoutPicture({ of }: { of: LayoutPreset['state'] }) {
  const [left, right] = [of.sidebar ? 9 : 2, of.inspector ? 23 : 30]
  return (
    <svg className="layout-pic" width="32" height="22" viewBox="0 0 32 22" aria-hidden="true">
      <rect x=".5" y=".5" width="31" height="21" rx="3.5" />
      {of.sidebar && <path d="M3.500 5h3M3.500 8h3M3.500 11h3" />}
      {of.inspector && <path d="M25.500 5h3M25.500 8h3M25.500 11h3" />}
      {of.split ? <path d="M16 1v20" /> : null}
      <path className="page" d={of.split ? 'M4 5h9M4 8h9M4 11h6M19 5h9M19 8h9M19 11h6' : `M${left + 2} 5H${right - 2}M${left + 2} 8H${right - 2}M${left + 2} 11H${right - 5}`} />
    </svg>
  )
}

/** A small menu that opens upward from the status bar and closes on an outside click or Escape. */
function Popover({ anchor, onClose, children, className = '' }: { anchor: DOMRect; onClose: () => void; children: React.ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose])
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - 300))
  const under = anchor.top < window.innerHeight / 2
  return (
    <div ref={box} className={`sb-pop ${className}`} role="menu" style={{ left, ...(under ? { top: anchor.bottom + 6 } : { bottom: window.innerHeight - anchor.top + 6 }) }}>
      {children}
    </div>
  )
}

export type StatusBarProps = {
  /** What can be done from anywhere: the first rows. */
  actions: React.ReactNode
  /** The AI cannot be reached. */
  modelProblem: boolean
  /** Current paper: its outline and the section chain the view is in. */
  paper: { title: string; outline: OutlineItem[]; path: OutlineItem[] } | null
  onJumpBlock: (blockIndex: number) => void
  translation: { done: number; total: number; running: boolean; error: string | null } | null
  modelLabel: string
  zotero: { connected: boolean; syncing: boolean; error: string | null; pending: number }
  onOpenTasks: () => void
  problems: number
  panelOpen: boolean
  onTogglePanel: () => void
  onOpenActivity: () => void
  zen: boolean
  onToggleZen: () => void
  layouts: LayoutPreset[]
  onApplyLayout: (id: string) => void
  onSaveLayout: (name: string) => void
  onDeleteLayout: (id: string) => void
  readingStatusLabel: string | null
  onOpenReadingBoard: () => void
  libraryMode: boolean
  onToggleLibraryMode: () => void
}

export function StatusBar(p: StatusBarProps) {
  useT()
  const keys = useKeymap()
  const [usage, setUsage] = useState<UsageTotals | null>(null)
  const [menu, setMenu] = useState<{ kind: 'crumb'; item: OutlineItem; rect: DOMRect } | { kind: 'layout'; rect: DOMRect } | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (!host.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  // Session usage estimate: refreshed every few seconds while the window is visible.
  useEffect(() => {
    let alive = true
    const load = () => {
      if (document.hidden) return
      api
        .usageSummary(null, 0)
        .then(s => alive && setUsage(old => (JSON.stringify(old) === JSON.stringify(s.session) ? old : s.session)))
        .catch(() => {})
    }
    load()
    const timer = window.setInterval(load, 4000)
    window.addEventListener('focus', load)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [])

  const tr = p.translation
  const usageTitle = usage
    ? t('This run, estimated: {input} in / {output} out over {calls} AI calls. Click for details.', {
        input: formatTokens(usage.tokensIn),
        output: formatTokens(usage.tokensOut),
        calls: usage.calls,
      })
    : ''

  return (
    <div ref={host} className={`sb-host${p.problems > 0 || p.zotero.error || tr?.error || p.modelProblem ? ' warn' : ''}${open ? ' held' : ''}`}>
    <button type="button" className={`side-fold sb-sign${open ? ' on' : ''}`} onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open} title={t('Settings')} aria-label={t('Settings')}>
      <GearIcon size={17} />
      {p.zotero.syncing || tr?.running ? <span className="sb-spin" aria-hidden="true" /> : <span className="sb-dot" aria-hidden="true" />}
    </button>
    <footer
      className="status-bar"
      role="status"
      aria-label={t('Status bar')}
      onClick={e => {
        // A row does its thing and the menu is gone, but for those that open a menu of their own.
        const row = (e.target as HTMLElement).closest('.sb-btn')
        if (row && !row.hasAttribute('aria-haspopup')) setOpen(false)
      }}
    >
      <div className="sb-acts">{p.actions}</div>
      <div className="sb-left">
        {p.paper && (
          <nav className="sb-crumbs" aria-label={t('Breadcrumb')}>
            <span className="sb-crumb sb-crumb-paper" title={p.paper.title}>
              {p.paper.title}
            </span>
            {p.paper.path.map(item => (
              <span key={item.blockIndex} className="sb-crumb-wrap">
                <span className="sb-crumb-sep" aria-hidden="true">›</span>
                <button
                  type="button"
                  className="sb-crumb"
                  title={item.sub ? `${item.label} · ${item.sub}` : item.label}
                  onClick={e => setMenu({ kind: 'crumb', item, rect: e.currentTarget.getBoundingClientRect() })}
                >
                  {item.label}
                </button>
              </span>
            ))}
          </nav>
        )}
      </div>
      <div className="sb-right">
        {tr && tr.total > 0 && (tr.running || tr.error || tr.done < tr.total) && (
          <span className={`sb-item${tr.error ? ' warn' : ''}`} title={tr.error ?? t('Translation progress')}>
            {tr.running ? <span className="sb-spin" aria-hidden="true" /> : <Glyph name="translate" size={15} />}
            {t('Translation {done}/{total}', { done: tr.done, total: tr.total })}
          </span>
        )}
        {p.readingStatusLabel && (
          <button type="button" className="sb-item sb-btn" onClick={p.onOpenReadingBoard} title={t('Open the reading board')}>
            <Glyph name="columns" size={15} />
            {p.readingStatusLabel}
          </button>
        )}
        <button
          type="button"
          className={`sb-item sb-btn${p.problems > 0 ? ' warn' : ''}${p.panelOpen ? ' on' : ''}`}
          onClick={p.onTogglePanel}
          title={t('Problems, tasks and AI activity ({shortcut})', { shortcut: formatCombo(keys.toggleBottomPanel) })}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M8 2.2 14.3 13.4H1.7z" strokeLinejoin="round" />
            <path d="M8 6.5v3.2M8 11.6v.1" strokeLinecap="round" />
          </svg>
          {t('Problems')}{p.problems > 0 && <b>{p.problems}</b>}
        </button>
        {p.zotero.connected && (
          <button type="button" onClick={p.onOpenTasks} className={`sb-item sb-btn${p.zotero.error ? ' warn' : ''}`} title={p.zotero.error ?? (p.zotero.syncing ? t('Syncing with Zotero…') : t('Zotero connected'))}>
            {p.zotero.syncing ? <span className="sb-spin" aria-hidden="true" /> : <span className={`sb-dot${p.zotero.error ? ' err' : ''}`} aria-hidden="true" />}
            Zotero{p.zotero.pending > 0 ? ` · ${t('{n} waiting', { n: p.zotero.pending })}` : ''}
          </button>
        )}
        <button
          type="button"
          className={`sb-item sb-btn sb-lib${p.libraryMode ? ' on' : ''}`}
          onClick={p.onToggleLibraryMode}
          aria-pressed={p.libraryMode}
          title={
            p.libraryMode
              ? t('Library Q&A is on: the assistant answers from your whole library, citing sources. Each question sends passages from several papers. Click to turn off.')
              : t('Library Q&A is off. Turn on to ask questions across your whole library (uses more tokens per question).')
          }
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 3h3v10h-3zM6.5 3h3v10h-3zM10.6 3.4l2.8-.7 2 9.7-2.8.7z" />
          </svg>
          {t('Library Q&A')}
        </button>
        <button type="button" className="sb-item sb-btn" onClick={p.onOpenActivity} title={usageTitle}>
          <Glyph name="spark" size={15} />
          {usage ? `${formatTokens(usage.tokensIn + usage.tokensOut)} tok` : p.modelLabel}
        </button>
        <button
          type="button"
          className="sb-item sb-btn"
          aria-haspopup="menu"
          onClick={e => setMenu({ kind: 'layout', rect: e.currentTarget.getBoundingClientRect() })}
          title={t('Layout presets')}
          aria-label={t('Layout presets')}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <path d="M6 2.5v11M6 8h8" />
          </svg>
          {t('Layout presets')}
        </button>
        <button
          type="button"
          className={`sb-item sb-btn${p.zen ? ' on' : ''}`}
          onClick={p.onToggleZen}
          title={t('Focus mode ({shortcut})', { shortcut: formatCombo(keys.toggleZen) })}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
          </svg>
          {t('Focus mode')}
        </button>
      </div>

      {menu?.kind === 'crumb' && p.paper && (
        <Popover anchor={menu.rect} onClose={() => setMenu(null)}>
          {siblingsOf(p.paper.outline, menu.item).map(s => (
            <button
              key={s.blockIndex}
              type="button"
              role="menuitem"
              className={`sb-pop-item${s.blockIndex === menu.item.blockIndex ? ' on' : ''}`}
              onClick={() => {
                setMenu(null)
                p.onJumpBlock(s.blockIndex)
              }}
            >
              <span className="sb-pop-label">{s.label}</span>
              {s.sub && <span className="sb-pop-sub">{s.sub}</span>}
            </button>
          ))}
        </Popover>
      )}
      {menu?.kind === 'layout' && (
        <Popover
          anchor={menu.rect}
          className="sb-pop-layout"
          onClose={() => {
            setMenu(null)
            setNaming(null)
          }}
        >
          <div className="sb-pop-head">{t('Layout presets')}</div>
          {p.layouts.map(l => (
            <div key={l.id} className="sb-pop-row">
              <button
                type="button"
                role="menuitem"
                className="sb-pop-item"
                onClick={() => {
                  setMenu(null)
                  p.onApplyLayout(l.id)
                }}
              >
                <LayoutPicture of={l.state} />
                <span className="sb-pop-label">{l.builtin ? t(l.name) : l.name}</span>
              </button>
              {!l.builtin && (
                <button type="button" className="sb-pop-x" onClick={() => p.onDeleteLayout(l.id)} aria-label={t('Delete layout')} title={t('Delete layout')}>
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          ))}
          <div className="sb-pop-sep" />
          {naming === null ? (
            <button type="button" role="menuitem" className="sb-pop-item" onClick={() => setNaming('')}>
              <span className="sb-pop-label">{t('Save current layout…')}</span>
            </button>
          ) : (
            <form
              className="sb-pop-form"
              onSubmit={e => {
                e.preventDefault()
                const name = naming.trim()
                if (!name) return
                p.onSaveLayout(name)
                setNaming(null)
                setMenu(null)
              }}
            >
              <input autoFocus value={naming} onChange={e => setNaming(e.target.value)} placeholder={t('Layout name')} aria-label={t('Layout name')} maxLength={40} />
              <button type="submit" className="sb-pop-save ico" title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
            </form>
          )}
        </Popover>
      )}
    </footer>
    </div>
  )
}
