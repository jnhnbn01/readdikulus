import { floatPieces } from './floatPieces'
import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type CompareRequestPaper, type Hit, type LibrarySource, type Meta, type RefCard, type ZoteroImportResult, type ZoteroItem, api, arxivDocId, errorText, isUnread } from './api'
import { OPEN_SOURCE_EVENT } from './libraryMode'
import { movePaperState } from './moveReading'
import { OPEN_REF_EVENT, setZoteroIds } from './refCards'
import type { ArxivJobsState } from './useArxivJobs'
import type { DialogsState } from './useDialogs'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import { type Tab, type TabsState, blankTab } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { findArxivPaper } from './zoteroSmart'

/** The PDFs of papers opened one after another are asked for at least this far apart; arXiv allows four a second. */
const ARXIV_GAP = 350

/** Opening papers in tabs: from the library, a search result, a citation or an AI answer. */
export function useOpenPapers({
  notices,
  library,
  tabs,
  paper,
  sides,
  dialogs,
  zotero,
  arxiv,
  loader,
}: {
  notices: NoticesState
  library: PapersState
  tabs: TabsState
  paper: PaperState
  sides: SidebarsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  arxiv: ArxivJobsState
  loader: PaperLoaderState
}) {
  const { setError } = notices
  const { papers, refreshList, setRecentIds } = library
  const { activeTab, backgroundTabs, closeTab, patchTab, pickTab, previewTabsRef, setTabState, showPaper, tabsRef, viewRef } = tabs
  const { doc, loadedRef, mode, pendingJumpRef, setJumpTo } = paper
  const { setFolded } = sides
  const { setComparePapers } = dialogs
  const { allZoteroItems, setAllZoteroItems, setZoteroRefresh, zoteroArxivIds, zoteroConnected } = zotero
  const { arxivQueue, jobsRef, lastArxiv, setJobs, textQueue } = arxiv
  const { open, reimported } = loader

  const openPaperInTabRef = useRef<(docId: string, title: string, inBackground?: boolean) => number>(() => 0)
  const imported = async (meta: Meta | null) => {
    if (!meta) return
    await refreshList()
    reimported.current = meta.id
    openPaperInTabRef.current(meta.id, meta.title)
  }

  const handleZoteroImported = useCallback(
    async (res: ZoteroImportResult) => {
      await refreshList()
      reimported.current = res.meta.id
      openPaperInTabRef.current(res.meta.id, res.meta.title)
    },
    [refreshList]
  )

  useEffect(() => setZoteroIds(zoteroArxivIds), [zoteroArxivIds])
  const openRef = useRef<(card: RefCard) => void>(() => {})
  openRef.current = card =>
    void openHit({ id: card.arxivId!, title: card.title, authors: card.authors, summary: card.summary, published: card.year ? String(card.year) : '', category: '' }, setError)
  useEffect(() => {
    const onRef = (e: Event) => openRef.current((e as CustomEvent<RefCard>).detail)
    window.addEventListener(OPEN_REF_EVENT, onRef)
    return () => window.removeEventListener(OPEN_REF_EVENT, onRef)
  }, [])

  const openWeb = (id: string) => void api.openArxivPage(id).catch(err => setError(errorText(err)))

  const handleMergedDuplicates = useCallback(
    (primary: ZoteroItem, trashKeys: string[]) => {
      const trashSet = new Set(trashKeys.map(k => k.toUpperCase()))
      const trashDocIds = new Set(trashKeys.map(k => `zotero-${k.toLowerCase()}`))
      const primaryDocId = `zotero-${primary.key.toLowerCase()}`
      setAllZoteroItems(prev => {
        const filtered = prev.filter(it => !trashSet.has(it.key.toUpperCase()))
        const exists = filtered.some(it => it.key === primary.key)
        return exists ? filtered.map(it => (it.key === primary.key ? primary : it)) : [primary, ...filtered]
      })
      // Redirect any open tab that pointed to a merged duplicate onto the surviving primary doc (preserving translations!).
      setTabState(prev => ({
        ...prev,
        tabs: prev.tabs.map(t =>
          t.docId && trashDocIds.has(t.docId) ? { ...t, docId: primaryDocId, title: primary.title } : t
        ),
      }))
      if (doc && trashDocIds.has(doc.id)) {
        void open(primaryDocId, false, mode, true)
      }
      void refreshList()
      setZoteroRefresh(n => n + 1)
    },
    [doc, mode, open, refreshList]
  )

  // A paper that was only opened has been added to Zotero and goes on as its Zotero copy: what shows it follows.
  const moved = useRef<(from: string[], to: Meta) => void>(() => {})
  moved.current = (from, to) => {
    for (const id of from) movePaperState(id, to.id)
    floatPieces.follow(from, to.id)
    const follow = (id: string) => (from.includes(id) ? to.id : id)
    setTabState(prev => ({
      ...prev,
      tabs: prev.tabs.map(x => ({
        ...x,
        docId: x.docId && follow(x.docId),
        title: x.view === 'doc' && x.docId && from.includes(x.docId) ? to.title : x.title,
        splitDocId: x.splitDocId && follow(x.splitDocId),
        roadmapSeed: x.roadmapSeed && { ...x.roadmapSeed, docId: follow(x.roadmapSeed.docId) },
        roadmap: x.roadmap && { ...x.roadmap, docId: follow(x.roadmap.docId) },
      })),
    }))
    setRecentIds(prev => [...new Set(prev.map(follow))])
    // Also when the tab's paper was still opening, or couldn't be because its copy was gone already.
    const shown = tabsRef.current.find(x => x.id === activeTab.current)?.docId
    if (shown && from.includes(shown)) void open(to.id, false, loadedRef.current?.id === shown ? mode : undefined, true)
    void refreshList()
  }
  useEffect(() => {
    const stop = listen<{ meta: Meta; moved: string[] }>('paper-moved', e => moved.current(e.payload.moved, e.payload.meta))
    return () => void stop.then(un => un()).catch(() => {})
  }, [])

  // Tabs. ⌘T opens an empty one next to the current tab, ⌘W closes the current one (with the last
  // tab left, ⌘W closes the window on macOS as before), ⌃Tab and ⌘1-9 switch, ⌘-click opens a paper in a new tab.
  const [focusSide, setFocusSide] = useState(0)
  /** `background`: add it after the current tab and its other background tabs, and stay where you are. */
  const newTab = useCallback((docId: string | null = null, title = '', background = false): number => {
    // A dialog (model settings, update) keeps the keyboard; ⌘T waits until it closes.
    if (!docId && !background && document.querySelector('.modal-back')) return activeTab.current
    const next = blankTab(docId, title)
    setTabState(s => {
      const tabs = [...s.tabs]
      let at = tabs.findIndex(x => x.id === s.active) + 1
      if (background) while (at < tabs.length && backgroundTabs.current.has(tabs[at]!.id)) at++
      tabs.splice(at, 0, next)
      return { tabs, active: background ? s.active : next.id }
    })
    if (background) backgroundTabs.current.add(next.id)
    else backgroundTabs.current.clear()
    if (docId || background) return next.id
    // Like a browser's address bar: the sidebar search takes the typing.
    setFolded(f => {
      if (f) localStorage.setItem('openpaper.sideFolded', '0')
      return false
    })
    setFocusSide(n => n + 1)
    return next.id
  }, [])
  useEffect(() => {
    if (!focusSide) return
    const box = document.querySelector<HTMLInputElement>('.import input')
    box?.focus()
    box?.select()
  }, [focusSide])
  /** Opens a paper in its own tab (or focuses its existing tab) without clobbering other open tabs. */
  const openPaperInTab = useCallback(
    (docId: string, title: string, inBackground = false) => {
      const existing = tabsRef.current.find(x => x.view === 'doc' && x.docId === docId)
      if (existing) {
        if (!inBackground) {
          pickTab(existing.id)
          if (existing.id === activeTab.current) {
            reimported.current = null
            void open(docId, false)
          }
        }
        return existing.id
      }
      if (!inBackground && previewTabsRef.current) {
        // Preview tabs are turned on: as in an editor, a paper opened this way takes the place of the previous preview.
        const prev = tabsRef.current.find(x => x.preview && !x.pinned && x.view === 'doc')
        const fresh: Tab = { ...blankTab(docId, title), preview: true }
        backgroundTabs.current.clear()
        setTabState(s => {
          const tabs = [...s.tabs]
          const at = prev ? tabs.findIndex(x => x.id === prev.id) : -1
          if (at >= 0) tabs.splice(at, 1, fresh)
          else tabs.splice(tabs.findIndex(x => x.id === s.active) + 1, 0, fresh)
          return { tabs, active: fresh.id }
        })
        return fresh.id
      }
      return newTab(docId, title, inBackground)
    },
    [newTab, pickTab, open]
  )
  openPaperInTabRef.current = openPaperInTab

  /** Opens an arXiv paper that is on this Mac or in Zotero; false when it has to come from arXiv. */
  const openKnown = async (arxivId: string): Promise<boolean> => {
    const { item, copy } = findArxivPaper(papers, allZoteroItems, arxivId)
    if (copy) openPaperInTab(copy.id, copy.title)
    else if (item && zoteroConnected) await handleZoteroImported(await api.zoteroImport(item))
    else return false
    return true
  }

  /**
   * A search, AI or roadmap pick. A paper on this Mac or in Zotero opens here. Otherwise it is fetched in a new tab
   * behind this one, so the list stays on screen and more papers can be started; clicking a
   * paper that is still on its way switches to its tab.
   */
  const openHit = async (hit: Hit, onError: (msg: string) => void) => {
    const job = jobsRef.current[hit.id]
    if (job && tabsRef.current.some(x => x.id === job.tab)) return pickTab(job.tab)
    try {
      if (await openKnown(hit.id)) return
    } catch (err) {
      return onError(errorText(err))
    }
    if (job) return
    const tabId = newTab(null, hit.title, true)
    setJobs(j => ({ ...j, [hit.id]: { tab: tabId } }))
    const drop = () =>
      setJobs(j => {
        const { [hit.id]: _, ...rest } = j
        return rest
      })
    try {
      // Fetches run one at a time, at least ARXIV_GAP apart, to stay polite to arXiv.
      const fetched = arxivQueue.current.then(async () => {
        const wait = lastArxiv.current + ARXIV_GAP - Date.now()
        if (wait > 0) await new Promise(r => setTimeout(r, wait))
        try {
          return await api.openToRead(hit.id, hit.title)
        } finally {
          lastArxiv.current = Date.now()
        }
      })
      arxivQueue.current = fetched.catch(() => {})
      const meta = await fetched
      drop()
      // Its text is made ready behind the list, one paper after another; showing the tab reads it at once.
      textQueue.current = textQueue.current.then(async () => {
        const d = await api.get(meta.id)
        if (isUnread(d)) await api.readText(meta.id)
      }).catch(() => {})
      patchTab(tabId, () => ({ docId: meta.id, title: meta.title, view: 'doc' }))
      void refreshList()
      // Already switched to the tab while it was fetching: show the paper now.
      if (activeTab.current === tabId) void open(meta.id, false)
    } catch (err) {
      drop()
      if (tabsRef.current.some(x => x.id === tabId && !x.docId)) closeTab(tabId)
      onError(errorText(err))
    }
  }

  const openCompareForZoteroItems = useCallback(
    (items: ZoteroItem[]) => {
      const localById = new Set(papers.map(p => p.id))
      const req: CompareRequestPaper[] = items.slice(0, 6).map(it => {
        const zId = `zotero-${it.key.toLowerCase()}`
        const aId = it.arxivId ? arxivDocId(it.arxivId) : null
        const id = localById.has(zId) ? zId : aId && localById.has(aId) ? aId : zId
        return {
          id,
          title: it.title,
          year: it.year,
          authors: it.authors,
          venue: it.publicationTitle ?? '',
          doi: it.doi,
          url: it.url,
        }
      })
      setComparePapers(req)
    },
    [papers]
  )
  // A library answer's source chip: open that paper at the cited passage.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const src = (e as CustomEvent<LibrarySource>).detail
      if (!src?.docId) return
      const target = src.unitId != null ? `sentence:${src.unitId}:${src.sentenceIndex ?? 0}` : null
      if (src.docId === loadedRef.current?.id && viewRef.current === 'doc') {
        showPaper()
        if (target) setJumpTo(prev => ({ id: target, seq: (prev?.seq ?? 0) + 1 }))
        return
      }
      if (target) pendingJumpRef.current = { docId: src.docId, target }
      openPaperInTabRef.current(src.docId, src.title)
    }
    window.addEventListener(OPEN_SOURCE_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_SOURCE_EVENT, onOpen)
  }, [showPaper])

  return {
    handleMergedDuplicates, handleZoteroImported, imported, newTab, openCompareForZoteroItems, openHit,
    openKnown, openPaperInTab, openWeb,
  }
}
export type OpenPapersState = ReturnType<typeof useOpenPapers>
