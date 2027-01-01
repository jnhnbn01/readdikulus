import { useEffect, useRef, useState } from 'react'
import { Glyph } from './Glyph'
import { GearIcon, ThemeToggleSunIcon } from './Icons'
import { t } from './i18n'
import { shortcut } from './platform'
import { type Theme, applyTheme, initialTheme, subscribeTheme } from './theme'
import type { DialogsState } from './useDialogs'
import type { ImportsState } from './useImports'
import type { NoticesState } from './useNotices'
import type { SidebarsState } from './useSidebars'
import type { SurveyState } from './useSurvey'
import { type TabsState, lastFeed, lastMap } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

// v2: the order changed in 1.6, and one saved before would have hidden it.
const RAIL_ORDER_KEY = 'readdikulus.railOrder.v2'
type RailItemId = 'library' | 'mindmap' | 'ai' | 'arxiv' | 'ranking'
/** The reader's own papers, then where new ones are found, then what has to do with neither. */
const DEFAULT_RAIL_ORDER: RailItemId[] = ['library', 'mindmap', 'ai', 'arxiv', 'ranking']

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

/** The places of the app, as a segmented bar left of the tabs, in an order one can change by dragging. */
export function ActivityRail({
  tabs,
  sides,
  survey,
}: {
  tabs: TabsState
  sides: SidebarsState
  survey: SurveyState
}) {
  const { setView, view } = tabs
  const { fold, folded, showSidebar } = sides
  const { chat } = survey

  const [railOrder, setRailOrder] = useState<RailItemId[]>(loadRailOrder)
  const [draggingRailId, setDraggingRailId] = useState<RailItemId | null>(null)
  const [dropRailIdx, setDropRailIdx] = useState<number | null>(null)
  const railGroupRef = useRef<HTMLDivElement>(null)
  const didDragRailRef = useRef(false)
  const railOrderRef = useRef(railOrder)
  railOrderRef.current = railOrder
  const startRailDrag = (id: RailItemId, e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    const startX = e.clientX
    let dragging = false
    let latestDrop: number | null = null

    const calcDropIdx = (clientX: number) => {
      const container = railGroupRef.current
      if (!container) return 0
      const btns = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-rail-id]'))
      for (let i = 0; i < btns.length; i++) {
        const r = btns[i]!.getBoundingClientRect()
        if (clientX < r.left + r.width / 2) return i
      }
      return btns.length
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientX - startX) < 5) return
      if (!dragging) {
        dragging = true
        didDragRailRef.current = true
        setDraggingRailId(id)
        document.body.classList.add('rail-dragging')
      }
      latestDrop = calcDropIdx(ev.clientX)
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
      active: view === 'zotero' || (showSidebar && !folded),
      title: showSidebar
        ? folded
          ? t('Show collections sidebar ({shortcut})', { shortcut: shortcut('B') })
          : t('Hide collections sidebar ({shortcut})', { shortcut: shortcut('B') })
        : t('Zotero library'),
      label: t('Zotero library'),
      // Beside the library or a paper it opens and closes the sidebar; from anywhere else it leads to the library.
      onClick: () => (showSidebar ? fold(!folded) : setView('zotero')),
      icon: <Glyph name="library" size={17} />,
    },
    mindmap: {
      active: view === 'mindmap' || view === 'graph',
      title: `Mind Map · ${t('Citation lineage graph')}`,
      label: 'Mind Map',
      onClick: () => setView(view === 'graph' ? 'graph' : lastMap()),
      icon: <Glyph name="mindmap" size={17} />,
    },
    ai: {
      active: view === 'ai',
      title: t('AI Survey'),
      label: t('AI Survey'),
      onClick: () => setView('ai'),
      icon: <Glyph name="survey" size={17} />,
      dot: chat.loading,
    },
    arxiv: {
      active: view === 'arxiv' || view === 'hot',
      title: `arXiv · ${t('Hot Papers')}`,
      label: `arXiv · ${t('Hot Papers')}`,
      onClick: () => setView(view === 'hot' ? 'hot' : lastFeed()),
      icon: <Glyph name="feed" size={17} />,
    },
    ranking: {
      active: view === 'ranking',
      title: t('AI Ranking'),
      label: t('AI Ranking'),
      onClick: () => setView('ranking'),
      icon: <Glyph name="podium" size={17} />,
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
    </nav>
  )
}

/** What can be done from anywhere, as rows of the menu at the right end of the bar. */
export function AppActions({ notices, dialogs, zotero, imports }: { notices: NoticesState; dialogs: DialogsState; zotero: ZoteroLibraryState; imports: ImportsState }) {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  useEffect(() => subscribeTheme(() => setTheme(initialTheme())), [])
  const dark = theme === 'dark'
  return (
    <>
      <button type="button" className="sb-item sb-btn" onClick={() => dialogs.setSettingsTab('general')}>
        <GearIcon size={15} />
        {t('Settings')}
        <kbd>{shortcut(',')}</kbd>
      </button>
      <button type="button" className="sb-item sb-btn" onClick={imports.pickPdf} disabled={!!notices.busy} title={zotero.zoteroConnected ? t('Add a PDF file to Zotero and open it') : undefined}>
        <Glyph name="addFile" size={15} />
        {t('Open a PDF file')}
      </button>
      <button
        type="button"
        className="sb-item sb-btn"
        aria-pressed={dark}
        onClick={() => {
          applyTheme(dark ? 'light' : 'dark', true)
          setTheme(dark ? 'light' : 'dark')
        }}
      >
        <ThemeToggleSunIcon size={15} />
        {dark ? t('Switch to light mode') : t('Switch to dark mode')}
      </button>
    </>
  )
}
