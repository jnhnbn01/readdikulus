import { getCurrentWindow } from '@tauri-apps/api/window'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoadmapState } from './Roadmap'
import { api, errorText } from './api'
import { DETACHED, nativeMenu } from './appWindow'
import { keepTrails } from './trail'
import { defaultView, pdfDefaultIsNew } from './defaultView'
import type { NoticesState } from './useNotices'

export const PREVIEW_TABS_KEY = 'readdikulus.previewTabs'
const VIEWS = ['doc', 'ai', 'arxiv', 'hot', 'ranking', 'roadmap', 'zotero', 'graph', 'mindmap'] as const
type View = (typeof VIEWS)[number]
/** Two lists of new papers that share a tab and a button in the rail; the dock switches between them. */
export type Feed = 'arxiv' | 'hot'
const isFeed = (v: View): v is Feed => v === 'arxiv' || v === 'hot'
const FEED_KEY = 'readdikulus.feed'
/** The one looked at last. */
export const lastFeed = (): Feed => (localStorage.getItem(FEED_KEY) === 'hot' ? 'hot' : 'arxiv')
/** Two maps of one's papers, which share a tab and a button in the same way. */
export type MapKind = 'mindmap' | 'graph'
const isMap = (v: View): v is MapKind => v === 'mindmap' || v === 'graph'
const MAP_KEY = 'readdikulus.map'
export const lastMap = (): MapKind => (localStorage.getItem(MAP_KEY) === 'graph' ? 'graph' : 'mindmap')
/** What shares a tab with this view. */
const pairOf = (v: View) => (isFeed(v) ? isFeed : isMap(v) ? isMap : null)
export type PaperView = 'reader' | 'roadmap' | 'pdf'
const WORKSPACE_KEY = 'readdikulus.workspace.v1'

/** A tab: what the main area shows, with its own paper, optional split companion paper and roadmap. */
export type Tab = {
  id: number
  view: View
  paperView: PaperView
  docId: string | null
  title: string
  splitOpen?: boolean
  splitDocId?: string | null
  roadmapSeed?: { docId: string; seedTitle: string } | null
  roadmap: RoadmapState | null
  /** Opened by a single click: the next paper opened this way replaces it, until it is kept. */
  preview?: boolean
  /** Kept at the left of the strip in a compact form and never replaced. */
  pinned?: boolean
}

let tabSeq = 0
const newTabId = () => ++tabSeq

export const blankTab = (docId: string | null = null, title = ''): Tab => ({
  id: newTabId(),
  view: docId ? 'doc' : 'zotero',
  paperView: defaultView(),
  docId,
  title,
  splitOpen: false,
  splitDocId: null,
  roadmapSeed: null,
  roadmap: null,
})

/** The tabs of the window: which one is shown, what each holds, and opening, closing and ordering them. */
export function useTabs({ notices }: { notices: NoticesState }) {
  const { setError } = notices

  const [tabState, setTabState] = useState(() => {
    if (DETACHED) {
      const only = blankTab(DETACHED.docId, DETACHED.title)
      return { tabs: [only], active: only.id }
    }
    try {
      const raw = JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? 'null') as {
        tabs?: {
          view?: View
          docId?: string | null
          title?: string
          /** An earlier version also had `artifact`. */
          paperView?: PaperView | 'artifact'
          splitOpen?: boolean
          splitDocId?: string | null
          roadmapSeed?: { docId: string; seedTitle: string } | null
          pinned?: boolean
        }[]
        activeIndex?: number
      } | null
      if (raw?.tabs && Array.isArray(raw.tabs) && raw.tabs.length > 0) {
        const pdfIsNew = pdfDefaultIsNew()
        const restored = raw.tabs.slice(0, 12).map(t => ({
          ...blankTab(t.docId ?? null, t.title ?? ''),
          view:
            t.view === 'roadmap' && !t.roadmapSeed
              ? t.docId
                ? 'doc'
                : 'zotero'
              : t.view && VIEWS.includes(t.view)
                ? t.view
                : t.docId
                  ? 'doc'
                  : 'zotero',
          paperView: !t.paperView || t.paperView === 'artifact' || (pdfIsNew && t.paperView === 'reader' && !t.splitOpen) ? defaultView() : t.paperView,
          splitOpen: !!t.splitOpen,
          splitDocId: t.splitDocId ?? null,
          roadmapSeed: t.roadmapSeed ?? null,
          pinned: !!t.pinned,
        }))
        const at = restored[Math.max(0, Math.min(restored.length - 1, raw.activeIndex ?? 0))]!
        // Two that share a tab now may both have been open: the one in front stays, or else the first.
        const tabs = restored.filter(x => {
          const pair = pairOf(x.view)
          return !pair || x === (pair(at.view) ? at : restored.find(y => pair(y.view)))
        })
        return { tabs, active: at.id }
      }
    } catch {
      /* ignore corrupted workspace storage */
    }
    const first = blankTab()
    return { tabs: [first], active: first.id }
  })
  const tab = tabState.tabs.find(x => x.id === tabState.active) ?? tabState.tabs[0]!
  const activeTab = useRef(tab.id)
  activeTab.current = tab.id
  const tabsRef = useRef(tabState.tabs)
  tabsRef.current = tabState.tabs
  // A closed paper starts without its trail when it is opened again.
  useEffect(() => keepTrails(new Set(tabState.tabs.flatMap(x => [x.docId, x.splitDocId].filter(id => id !== null && id !== undefined)))), [tabState.tabs])
  const patchTab = useCallback(
    (id: number, f: (tab: Tab) => Partial<Tab>) => setTabState(s => ({ ...s, tabs: s.tabs.map(x => (x.id === id ? { ...x, ...f(x) } : x)) })),
    []
  )
  const { view, roadmap } = tab
  // Papers whose PDF can't be had: they open as text, unless the PDF is asked for again.
  const [noPdf, setNoPdf] = useState<ReadonlySet<string>>(new Set())
  const askedForPdf = useRef(new Set<string>())
  const paperView: PaperView = tab.paperView === 'pdf' && !tab.splitOpen && tab.docId && noPdf.has(tab.docId) ? 'reader' : tab.paperView
  const splitOpen = !!tab.splitOpen
  const setSplitOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      patchTab(activeTab.current, cur => {
        const val = typeof next === 'function' ? next(!!cur.splitOpen) : next
        return { splitOpen: val }
      })
    },
    [patchTab]
  )
  const setSplitDocId = useCallback(
    (id: string | null) => {
      patchTab(activeTab.current, () => ({ splitDocId: id }))
    },
    [patchTab]
  )
  /**
   * Shows a workspace view (arXiv, graph, hot papers …) in its own tab: the one already open, or a
   * new one beside the current tab. A paper is never replaced by it. Returns the tab's id.
   */
  const openView = (v: Exclude<View, 'doc'>): number => {
    const at = tabsRef.current.find(x => x.id === activeTab.current)
    if (isFeed(v)) localStorage.setItem(FEED_KEY, v)
    if (isMap(v)) localStorage.setItem(MAP_KEY, v)
    if (at?.view === v) return at.id
    const pair = pairOf(v)
    const both = pair ? (at && pair(at.view) ? at : tabsRef.current.find(x => pair(x.view))) : undefined
    const existing = both ?? tabsRef.current.find(x => x.view === v)
    if (existing) {
      if (existing.view !== v) patchTab(existing.id, () => ({ view: v }))
      pickTab(existing.id)
      return existing.id
    }
    const next = { ...blankTab(null, ''), view: v }
    setTabState(s => {
      const tabs = [...s.tabs]
      tabs.splice(tabs.findIndex(x => x.id === s.active) + 1, 0, next)
      return { tabs, active: next.id }
    })
    return next.id
  }
  const setView = (v: View) => (v === 'doc' ? patchTab(activeTab.current, () => ({ view: v })) : void openView(v))
  const setPaperView = useCallback((pv: PaperView) => patchTab(activeTab.current, () => ({ paperView: pv })), [patchTab])
  /** Leaves the roadmap for the paper itself; the PDF and the text both stay as they are. */
  const showPaper = useCallback(
    () => patchTab(activeTab.current, x => (x.paperView === 'pdf' || x.paperView === 'reader' ? {} : { paperView: defaultView() })),
    [patchTab]
  )
  const setRoadmapIn = (id: number, f: (prev: RoadmapState | null) => RoadmapState | null) => patchTab(id, x => ({ roadmap: f(x.roadmap) }))
  // Tabs opened behind the current one since it was picked, so a row of them keeps the order they were started in.
  const backgroundTabs = useRef(new Set<number>())
  const closedTabsRef = useRef<Tab[]>([])
  const closeTab = useCallback((id: number) => {
    setTabState(s => {
      if (s.tabs.length < 2) return s
      const i = s.tabs.findIndex(x => x.id === id)
      const closed = i >= 0 ? s.tabs[i] : undefined
      if (closed) {
        closedTabsRef.current = [closed, ...closedTabsRef.current].slice(0, 15)
      }
      const tabs = s.tabs.filter(x => x.id !== id)
      // Closing the current tab moves to the one on its right, or the last one.
      return { tabs, active: s.active === id ? tabs[Math.min(i, tabs.length - 1)]!.id : s.active }
    })
  }, [])
  const reopenClosedTab = useCallback(() => {
    const prev = closedTabsRef.current.shift()
    if (!prev) return
    const fresh: Tab = { ...prev, id: newTabId() }
    setTabState(s => ({ tabs: [...s.tabs, fresh], active: fresh.id }))
  }, [])
  const reorderTabs = useCallback((fromId: number, toIndex: number) => {
    setTabState(s => {
      const fromIdx = s.tabs.findIndex(x => x.id === fromId)
      if (fromIdx < 0) return s
      const moved = s.tabs[fromIdx]!
      const rest = s.tabs.filter(x => x.id !== fromId)
      const target = toIndex > fromIdx ? toIndex - 1 : toIndex
      const clamped = Math.max(0, Math.min(rest.length, target))
      if (clamped === fromIdx) return s
      rest.splice(clamped, 0, moved)
      return { ...s, tabs: rest }
    })
  }, [])
  const closeCurrentTab = useCallback(() => {
    if (document.querySelector('.modal-back')) return
    const cur = tabsRef.current.find(x => x.id === activeTab.current)
    if (cur?.pinned && tabsRef.current.length > 1) {
      // A pinned tab is not closed by ⌘W: move to the next tab instead.
      const i = tabsRef.current.indexOf(cur)
      setTabState(s => ({ ...s, active: s.tabs[(i + 1) % s.tabs.length]!.id }))
      return
    }
    if (tabsRef.current.length > 1) closeTab(activeTab.current)
    else if (nativeMenu) void getCurrentWindow().close().catch(() => {})
  }, [closeTab])
  const pickTab = useCallback((id: number) => {
    backgroundTabs.current.clear()
    setTabState(s => (s.tabs.some(x => x.id === id) ? { ...s, active: id } : s))
  }, [])
  // Off unless asked for: every paper opens in a tab of its own.
  const [previewTabs, setPreviewTabs] = useState(() => localStorage.getItem(PREVIEW_TABS_KEY) === '1')
  const previewTabsRef = useRef(previewTabs)
  previewTabsRef.current = previewTabs
  /** A preview tab becomes a normal one: double-click, pin, notes, reading on, or a split. */
  const keepTab = useCallback((id: number) => {
    setTabState(s => (s.tabs.some(x => x.id === id && x.preview) ? { ...s, tabs: s.tabs.map(x => (x.id === id ? { ...x, preview: false } : x)) } : s))
  }, [])
  const togglePin = useCallback((id: number) => {
    setTabState(s => {
      const target = s.tabs.find(x => x.id === id)
      if (!target) return s
      const next = { ...target, pinned: !target.pinned, preview: false }
      const rest = s.tabs.filter(x => x.id !== id)
      // Pinned tabs sit together at the left, in the order they were pinned.
      const at = next.pinned ? rest.filter(x => x.pinned).length : rest.filter(x => x.pinned).length
      rest.splice(at, 0, next)
      return { ...s, tabs: rest }
    })
  }, [])
  const closeOtherTabs = useCallback((id: number) => {
    setTabState(s => {
      const keep = s.tabs.filter(x => x.id === id || x.pinned)
      const gone = s.tabs.filter(x => !keep.includes(x))
      closedTabsRef.current = [...gone.reverse(), ...closedTabsRef.current].slice(0, 15)
      return { tabs: keep, active: id }
    })
  }, [])
  /** Moves a paper tab into its own window; the tab here closes (or the window does, for the last one in a torn-off window). */
  const detachTab = useCallback(
    (id: number) => {
      const target = tabsRef.current.find(x => x.id === id)
      if (!target?.docId || target.view !== 'doc') return
      void api
        .openPaperWindow(target.docId, target.title)
        .then(() => {
          if (tabsRef.current.length > 1) closeTab(id)
          else if (DETACHED) void getCurrentWindow().close().catch(() => {})
        })
        .catch(err => setError(errorText(err)))
    },
    [closeTab]
  )
  /** Activates an existing Zotero library tab (or creates one) without overwriting open paper tabs. */
  const focusZoteroTab = useCallback(() => {
    const existing = tabsRef.current.find(x => x.view === 'zotero')
    if (existing) {
      pickTab(existing.id)
      return
    }
    const next = blankTab(null, '')
    setTabState(s => ({ tabs: [next, ...s.tabs], active: next.id }))
  }, [pickTab])
  const viewRef = useRef<View>(view)
  viewRef.current = view
  /** Whether a paper opened in this tab will show as its PDF. */
  const pdfNext = useRef<(id: string) => boolean>(() => false)
  pdfNext.current = id => (tabsRef.current.find(x => x.id === activeTab.current)?.paperView ?? defaultView()) === 'pdf' && !noPdf.has(id)
  // Reading on in a preview tab keeps it.
  useEffect(() => {
    if (!tab.preview || view !== 'doc') return
    const main = document.querySelector<HTMLElement>('.main')
    if (!main) return
    let moved = 0
    const id = tab.id
    const onWheel = (e: WheelEvent) => {
      moved += Math.abs(e.deltaY)
      if (moved > 1600) keepTab(id)
    }
    main.addEventListener('wheel', onWheel, { passive: true })
    return () => main.removeEventListener('wheel', onWheel)
  }, [tab.preview, tab.id, view, keepTab])
  useEffect(() => {
    if (tab.preview && (splitOpen || (paperView !== 'reader' && paperView !== 'pdf'))) keepTab(tab.id)
  }, [tab.preview, tab.id, splitOpen, paperView, keepTab])
  // Debounced persistence of open workspace session (tabs & active tab) for instant restoration on relaunch.
  useEffect(() => {
    // A torn-off window keeps its tabs to itself; the main window's saved workspace stays as it is.
    if (DETACHED) return
    const timer = window.setTimeout(() => {
      try {
        const activeIndex = Math.max(0, tabState.tabs.findIndex(x => x.id === tabState.active))
        localStorage.setItem(
          WORKSPACE_KEY,
          JSON.stringify({
            tabs: tabState.tabs.map(x => ({
              view: x.view,
              docId: x.docId,
              title: x.title,
              paperView: x.paperView,
              splitOpen: !!x.splitOpen,
              splitDocId: x.splitDocId ?? null,
              roadmapSeed: x.roadmapSeed ?? null,
              pinned: !!x.pinned,
            })),
            activeIndex,
          })
        )
      } catch {
        /* ignore quota errors */
      }
    }, 180)
    return () => window.clearTimeout(timer)
  }, [tabState])

  return {
    activeTab, askedForPdf, backgroundTabs, closedTabsRef, closeCurrentTab, closeOtherTabs, closeTab, detachTab, focusZoteroTab,
    keepTab, noPdf, openView, paperView, patchTab, pdfNext, pickTab, previewTabsRef, reopenClosedTab, reorderTabs,
    roadmap, setNoPdf, setPaperView, setPreviewTabs, setRoadmapIn, setSplitDocId,
    setSplitOpen, setTabState, setView, showPaper, splitOpen, tab, tabState, tabsRef, togglePin, view, viewRef,
  }
}
export type TabsState = ReturnType<typeof useTabs>
