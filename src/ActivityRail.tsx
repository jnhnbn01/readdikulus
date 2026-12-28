import { useEffect, useRef, useState } from 'react'
import { BilingualIcon, PdfIcon } from './AppIcons'
import { GearIcon, ThemeToggleSunIcon } from './Icons'
import { t } from './i18n'
import { shortcut } from './platform'
import { type Theme, applyTheme, initialTheme, subscribeTheme } from './theme'
import type { DialogsState } from './useDialogs'
import type { ImportsState } from './useImports'
import type { ModelsState } from './useModels'
import type { NoticesState } from './useNotices'
import type { SidebarsState } from './useSidebars'
import type { SurveyState } from './useSurvey'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

const RAIL_ORDER_KEY = 'readdikulus.railOrder.v1'
type RailItemId = 'library' | 'ai' | 'arxiv' | 'hot' | 'ranking' | 'graph'
const DEFAULT_RAIL_ORDER: RailItemId[] = ['library', 'ai', 'arxiv', 'hot', 'ranking', 'graph']

function loadRailOrder(): RailItemId[] {
  try {
    const raw = localStorage.getItem(RAIL_ORDER_KEY)
    if (!raw) return DEFAULT_RAIL_ORDER
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return DEFAULT_RAIL_ORDER
    const valid = parsed.filter((x): x is RailItemId => DEFAULT_RAIL_ORDER.includes(x as RailItemId))
    const unique = Array.from(new Set(valid))
    // One added by an update goes after the one it follows by default.
    DEFAULT_RAIL_ORDER.forEach((id, i) => {
      if (!unique.includes(id)) unique.splice(i ? unique.indexOf(DEFAULT_RAIL_ORDER[i - 1]!) + 1 : 0, 0, id)
    })
    return unique
  } catch {
    return DEFAULT_RAIL_ORDER
  }
}

/** The strip of buttons at the left edge; the ones at the top can be dragged into another order. */
export function ActivityRail({
  notices,
  tabs,
  sides,
  models,
  dialogs,
  zotero,
  imports,
  survey,
}: {
  notices: NoticesState
  tabs: TabsState
  sides: SidebarsState
  models: ModelsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  imports: ImportsState
  survey: SurveyState
}) {
  const { busy } = notices
  const { setView, view } = tabs
  const { fold, folded, showSidebar } = sides
  const { llm } = models
  const { setSettingsTab } = dialogs
  const { zoteroConnected } = zotero
  const { pickPdf } = imports
  const { chat } = survey

  const [theme, setTheme] = useState<Theme>(initialTheme)
  useEffect(() => subscribeTheme(() => setTheme(initialTheme())), [])
  const toggleAppTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    applyTheme(next, true)
    setTheme(next)
  }
  const [railOrder, setRailOrder] = useState<RailItemId[]>(loadRailOrder)
  const [draggingRailId, setDraggingRailId] = useState<RailItemId | null>(null)
  const [dropRailIdx, setDropRailIdx] = useState<number | null>(null)
  const railGroupRef = useRef<HTMLDivElement>(null)
  const didDragRailRef = useRef(false)
  const railOrderRef = useRef(railOrder)
  railOrderRef.current = railOrder
  const startRailDrag = (id: RailItemId, e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    const startY = e.clientY
    let dragging = false
    let latestDrop: number | null = null

    const calcDropIdx = (clientY: number) => {
      const container = railGroupRef.current
      if (!container) return 0
      const btns = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-rail-id]'))
      for (let i = 0; i < btns.length; i++) {
        const r = btns[i]!.getBoundingClientRect()
        if (clientY < r.top + r.height / 2) return i
      }
      return btns.length
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 5) return
      if (!dragging) {
        dragging = true
        didDragRailRef.current = true
        setDraggingRailId(id)
        document.body.classList.add('rail-dragging')
      }
      latestDrop = calcDropIdx(ev.clientY)
      setDropRailIdx(latestDrop)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('rail-dragging')
      if (dragging && latestDrop !== null) {
        const cur = railOrderRef.current
        const fromIdx = cur.indexOf(id)
        if (fromIdx >= 0) {
          const next = cur.filter(x => x !== id)
          const targetIdx = latestDrop > fromIdx ? latestDrop - 1 : latestDrop
          const clamped = Math.max(0, Math.min(next.length, targetIdx))
          next.splice(clamped, 0, id)
          setRailOrder(next)
          try {
            localStorage.setItem(RAIL_ORDER_KEY, JSON.stringify(next))
          } catch {
            /* ignore */
          }
        }
        window.setTimeout(() => {
          didDragRailRef.current = false
        }, 0)
      }
      setDraggingRailId(null)
      setDropRailIdx(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }
  const railItems: Record<
    RailItemId,
    {
      active: boolean
      title: string
      label: string
      onClick: () => void
      icon: React.ReactNode
      dot?: boolean
    }
  > = {
    library: {
      active: showSidebar,
      title: showSidebar
        ? folded
          ? t('Show collections sidebar ({shortcut})', { shortcut: shortcut('B') })
          : t('Hide collections sidebar ({shortcut})', { shortcut: shortcut('B') })
        : `${t('Zotero library')} (${shortcut('B')})`,
      label: t('Zotero library'),
      onClick: () => {
        if (showSidebar) {
          fold(!folded)
        } else {
          if (folded) fold(false)
          setView('zotero')
        }
      },
      icon: <BilingualIcon width={17} height={14} />,
    },
    ai: {
      active: view === 'ai',
      title: t('AI Survey'),
      label: t('AI Survey'),
      onClick: () => setView('ai'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6 8 2.2Z" />
        </svg>
      ),
      dot: chat.loading,
    },
    arxiv: {
      active: view === 'arxiv',
      title: t('Newest AI papers on arXiv, and search'),
      label: 'arXiv',
      onClick: () => setView('arxiv'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6.4 13.8H4a1.2 1.2 0 0 1-1.2-1.2V3.4A1.2 1.2 0 0 1 4 2.2h4.8l3.4 3.3v1.2" />
          <path d="M5.4 5.6h2.2M5.4 8.4h1.2" />
          <circle cx="10.2" cy="10.6" r="2.5" />
          <path d="m12.1 12.5 1.7 1.7" />
        </svg>
      ),
    },
    hot: {
      active: view === 'hot',
      title: t('Hot Papers'),
      label: t('Hot Papers'),
      onClick: () => setView('hot'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </svg>
      ),
    },
    ranking: {
      active: view === 'ranking',
      title: t('AI Ranking'),
      label: t('AI Ranking'),
      onClick: () => setView('ranking'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5.8 13.2V3.9a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v9.3" />
          <path d="M5.8 6.6H3a1 1 0 0 0-1 1v5.6h12V10a1 1 0 0 0-1-1h-2.8" />
        </svg>
      ),
    },
    graph: {
      active: view === 'graph',
      title: t('Citation lineage graph'),
      label: t('Citation lineage graph'),
      onClick: () => setView('graph'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="3.8" cy="8" r="1.7" />
          <circle cx="12" cy="4.2" r="1.7" />
          <circle cx="12" cy="11.8" r="1.7" />
          <path d="M5.4 7.3 10.4 4.9M5.4 8.7l5 2.4" />
        </svg>
      ),
    },
  }

  return (
    <nav className="activity-rail" aria-label={t('Workspace')}>
      <div className="rail-group rail-top-group" ref={railGroupRef}>
        {railOrder.map((id, idx) => {
          const item = railItems[id]
          const isDragging = draggingRailId === id
          const showLineBefore = draggingRailId !== null && dropRailIdx === idx
          return (
            <div key={id} className="rail-slot">
              {showLineBefore && <span className="rail-drop-line" aria-hidden="true" />}
              <button
                type="button"
                data-rail-id={id}
                className={`rail-btn${item.active ? ' active' : ''}${isDragging ? ' dragging' : ''}`}
                onPointerDown={e => startRailDrag(id, e)}
                onClick={() => {
                  if (didDragRailRef.current) return
                  item.onClick()
                }}
                title={item.title}
                aria-label={item.label}
              >
                {item.icon}
                {item.dot && <span className="rail-dot" />}
              </button>
            </div>
          )
        })}
        {draggingRailId !== null && dropRailIdx === railOrder.length && (
          <span className="rail-drop-line tail" aria-hidden="true" />
        )}
      </div>
      <div className="rail-group rail-bottom">
        <button
          type="button"
          className="rail-btn"
          onClick={pickPdf}
          disabled={!!busy}
          title={zoteroConnected ? t('Add a PDF file to Zotero and open it') : t('Open a PDF file')}
          aria-label={zoteroConnected ? t('Add a PDF file to Zotero and open it') : t('Open a PDF file')}
        >
          <PdfIcon />
        </button>
        <button
          type="button"
          className="rail-btn"
          onClick={toggleAppTheme}
          aria-pressed={theme === 'dark'}
          title={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
          aria-label={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
        >
          <ThemeToggleSunIcon size={17} />
        </button>
        <button
          type="button"
          className="rail-btn"
          onClick={() => setSettingsTab('general')}
          title={`${t('Settings')} (${shortcut(',')})`}
          aria-label={t('Settings')}
        >
          <GearIcon size={17} />
          {llm?.problem && !llm.backup && <span className="settings-dot warn rail-warn" aria-hidden="true" />}
        </button>
      </div>
    </nav>
  )
}
