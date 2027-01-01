import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type CompareRequestPaper, type Hit, type LibrarySource, type Meta, type RefCard, type ZoteroImportResult, type ZoteroItem, api, arxivDocId, errorText, isUnread } from './api'
import { OPEN_SOURCE_EVENT } from './libraryMode'
import { OPEN_PLACE_EVENT, type PlaceToOpen } from './researchStore'
import { movePaperState } from './moveReading'
import { OPEN_REF_EVENT, type OpenRef, openReference, plainTitle, setLibraryPapers } from './refCards'
import { GO_TO_PAPER_EVENT, type Origin, setOrigin } from './trail'
import type { ArxivJobsState } from './useArxivJobs'
import type { DialogsState } from './useDialogs'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import { type Tab, type TabsState, blankTab } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { t } from './i18n'
import { findArxivPaper } from './zoteroSmart'

/** The PDFs of papers opened one after another are asked for at least this far apart; arXiv allows four a second. */
const ARXIV_GAP = 350

/** Opening papers in tabs: from the library, a search result, a citation or an AI answer. */
export function useOpenPapers({
  notices,
  library,
  tabs,
  paper,
  split,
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
  split: SplitViewState
  sides: SidebarsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  arxiv: ArxivJobsState
  loader: PaperLoaderState
}) {
  const { setBusy, setError } = notices
  const { papers, refreshList, setPapers, setRecentIds } = library
  const { activeTab, backgroundTabs, closedTabsRef, closeTab, patchTab, pickTab, previewTabsRef, setTabState, showPaper, tabsRef, viewRef } = tabs
  const { loadedRef, mode, pendingJumpRef, refreshActiveTranslations, setDoc, setJumpTo } = paper
  const { setSplitPdf, startAnchor } = split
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

  useEffect(
    () => setLibraryPapers(zoteroArxivIds, new Set(allZoteroItems.map(x => plainTitle(x.title)).filter(x => x.length >= 12))),
    [zoteroArxivIds, allZoteroItems]
  )
  /** The cited paper, if it is on this Mac or in Zotero. */
  const cited = async (card: RefCard): Promise<{ id: string; title: string } | null> => {
    const title = plainTitle(card.title)
    const named = <T extends { title: string }>(list: T[]) => (title.length >= 12 ? list.find(x => plainTitle(x.title) === title) : undefined)
    const known = card.arxivId ? findArxivPaper(papers, allZoteroItems, card.arxivId) : { item: undefined, copy: undefined }
    const item = known.item ?? (known.copy ? undefined : named(allZoteroItems))
    const copy = known.copy ?? papers.find(p => item && p.id === `zotero-${item.key.toLowerCase()}`) ?? (item ? undefined : named(papers))
    if (copy) return { id: copy.id, title: copy.title }
    return item && zoteroConnected ? (await api.zoteroImport(item)).meta : null
  }
  const openRef = useRef<(to: OpenRef) => Promise<void>>(async () => {})
  openRef.current = async ({ card, how }) => {
    const at = tabsRef.current.find(x => x.id === activeTab.current)
    const from = at?.docId ? { docId: at.docId, title: at.title } : null
    const hit: Hit = { id: card.arxivId ?? '', title: card.title, authors: card.authors, summary: card.summary, published: card.year ? String(card.year) : '', category: '' }
    try {
      if (how === 'tab') {
        const known = await cited(card)
        if (known) {
          if (from) setOrigin(known.id, from)
          await refreshList()
          return void openPaperInTab(known.id, known.title)
        }
        if (card.arxivId) return await openHit(hit, setError, id => from && setOrigin(id, from))
      } else {
        setBusy(t('Opening the paper in Split View…'))
        const known = (await cited(card)) ?? (card.arxivId ? await fetchHit(hit) : null)
        if (known) {
          await refreshList()
          // Still the paper it was asked from.
          if (at && tabsRef.current.some(x => x.id === at.id && x.docId === at.docId)) {
            setSplitPdf({ left: true, right: true })
            patchTab(at.id, x => ({ splitOpen: true, splitDocId: known.id, ...(x.paperView === 'roadmap' ? { paperView: 'pdf' as const } : {}) }))
          }
          return
        }
      }
      if (card.url) await api.openExternalUrl(card.url)
    } catch (err) {
      setError(errorText(err))
    } finally {
      if (how === 'beside') setBusy(null)
    }
  }
  useEffect(() => {
    const onRef = (e: Event) => void openRef.current((e as CustomEvent<OpenRef>).detail)
    const onPaper = (e: Event) => {
      const { docId, title } = (e as CustomEvent<Origin>).detail
      openPaperInTabRef.current(docId, title)
    }
    window.addEventListener(OPEN_REF_EVENT, onRef)
    window.addEventListener(GO_TO_PAPER_EVENT, onPaper)
    return () => {
      window.removeEventListener(OPEN_REF_EVENT, onRef)
      window.removeEventListener(GO_TO_PAPER_EVENT, onPaper)
    }
  }, [])

  const openWeb = (id: string) => void api.openArxivPage(id).catch(err => setError(errorText(err)))

  const handleMergedDuplicates = useCallback(
    (primary: ZoteroItem, trashKeys: string[]) => {
      const trashSet = new Set(trashKeys.map(k => k.toUpperCase()))
      setAllZoteroItems(prev => {
        const filtered = prev.filter(it => !trashSet.has(it.key.toUpperCase()))
        const exists = filtered.some(it => it.key === primary.key)
        return exists ? filtered.map(it => (it.key === primary.key ? primary : it)) : [primary, ...filtered]
      })
      // Tabs with a duplicate follow by `paper-moved`.
      void refreshList()
      setZoteroRefresh(n => n + 1)
    },
    [refreshList]
  )

  // A paper goes on under another ID (added to Zotero, or merged with its duplicate): what shows it follows.
  const moved = useRef<(from: string[], to: Meta) => void>(() => {})
  moved.current = (from, to) => {
    for (const id of from) movePaperState(id, to.id)
    const follow = (id: string) => (from.includes(id) ? to.id : id)
    const followed = (x: Tab): Tab => ({
      ...x,
      docId: x.docId && follow(x.docId),
      title: x.view === 'doc' && x.docId && from.includes(x.docId) ? to.title : x.title,
      splitDocId: x.splitDocId && follow(x.splitDocId),
      roadmapSeed: x.roadmapSeed && { ...x.roadmapSeed, docId: follow(x.roadmapSeed.docId) },
      roadmap: x.roadmap && { ...x.roadmap, docId: follow(x.roadmap.docId) },
    })
    setTabState(prev => ({ ...prev, tabs: prev.tabs.map(followed) }))
    closedTabsRef.current = closedTabsRef.current.map(followed)
    setRecentIds(prev => [...new Set(prev.map(follow))])
    // Also when the tab's paper was still opening, or couldn't be because its copy was gone already.
    const shown = tabsRef.current.find(x => x.id === activeTab.current)?.docId
    if (shown && from.includes(shown)) void open(to.id, false, loadedRef.current?.id === shown ? mode : undefined, true)
    void refreshList()
  }
  // Papers were removed from this Mac, here or in another window: nothing goes on showing them.
  const gone = useRef<(ids: string[]) => void>(() => {})
  gone.current = ids => {
    const has = (id: string | null | undefined) => !!id && ids.includes(id)
    setPapers(ps => ps.filter(p => !has(p.id)))
    setRecentIds(prev => prev.filter(id => !has(id)))
    setTabState(prev => ({
      ...prev,
      tabs: prev.tabs.map(x => ({
        ...x,
        ...(has(x.docId) ? { docId: null, title: '', view: 'zotero' as const } : {}),
        splitDocId: has(x.splitDocId) ? null : x.splitDocId,
      })),
    }))
    closedTabsRef.current = closedTabsRef.current.filter(x => !has(x.docId))
    if (has(loadedRef.current?.id)) setDoc(null)
    refreshActiveTranslations()
  }
  useEffect(() => {
    const stops = [
      listen<{ meta: Meta; moved: string[] }>('paper-moved', e => moved.current(e.payload.moved, e.payload.meta)),
      listen<string[]>('papers-gone', e => gone.current(e.payload)),
    ]
    return () => stops.forEach(stop => void stop.then(un => un()).catch(() => {}))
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
  /** Fetches a paper from arXiv, one at a time and at least ARXIV_GAP apart, to stay polite. */
  const fetchHit = async (hit: Hit): Promise<Meta> => {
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
    return fetched
  }

  /** `opened`: a citation, whose tab comes to the front; it is told the paper's ID. */
  const openHit = async (hit: Hit, onError: (msg: string) => void, opened?: (docId: string) => void) => {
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
    if (opened) pickTab(tabId)
    const drop = () =>
      setJobs(j => {
        const { [hit.id]: _, ...rest } = j
        return rest
      })
    try {
      const meta = await fetchHit(hit)
      opened?.(meta.id)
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

  /** Shows where a piece held in its own window is in its paper. */
  const goToPiece = (docId: string, from: string): void => {
    // A cited paper held in a window: `cite:beside:` or `cite:tab:`, and its entry in the bibliography.
    const cite = /^cite:(beside|tab):([\s\S]*)$/.exec(from)
    if (cite) {
      const there = tabsRef.current.find(x => x.docId === docId)
      if (there) pickTab(there.id)
      return void api
        .referenceCard(cite[2]!)
        .then(card => card && openReference(card, cite[1] as OpenRef['how']))
        .catch(err => setError(errorText(err)))
    }
    // Into Anchor View, which holds a place in the PDF.
    if (from.startsWith('beside:')) {
      const to = from.slice('beside:'.length)
      const there = tabsRef.current.find(x => x.id === activeTab.current && x.docId === docId) ?? tabsRef.current.find(x => x.docId === docId)
      if (!there) return goToPiece(docId, to)
      const drawn = there.id === activeTab.current && there.view === 'doc' && there.paperView === 'pdf' && !there.splitOpen
      pickTab(there.id)
      patchTab(there.id, () => ({ view: 'doc', paperView: 'pdf', splitOpen: false }))
      window.setTimeout(() => {
        startAnchor(docId)
        setJumpTo(prev => ({ id: to, seq: (prev?.seq ?? 0) + 1 }))
      }, drawn ? 0 : 900)
      return
    }
    // A part of a page and a link are places in the PDF.
    const inPdf = /^(area|dest):/.test(from)
    const at = tabsRef.current.find(x => x.id === activeTab.current && x.docId === docId) ?? tabsRef.current.find(x => x.docId === docId)
    const shown = at?.id === activeTab.current && at.view === 'doc'
    if (!at) openPaperInTab(docId, papers.find(p => p.id === docId)?.title ?? '')
    else {
      pickTab(at.id)
      patchTab(at.id, x => ({ view: 'doc', ...(inPdf && !x.splitOpen ? { paperView: 'pdf' } : {}) }))
    }
    if (inPdf && at?.splitOpen) setSplitPdf(prev => ({ ...prev, left: true }))
    if (loadedRef.current?.id !== docId) {
      pendingJumpRef.current = { docId, target: from }
      return
    }
    showPaper()
    window.setTimeout(() => setJumpTo(prev => ({ id: from, seq: (prev?.seq ?? 0) + 1 })), shown ? 0 : 120)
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
  // The place a piece of evidence is from: that paper, at the mark.
  const openPlace = async ({ docId, title, key, arxiv, mark }: PlaceToOpen) => {
    const at = (id: string, title: string) => {
      if (mark && id === loadedRef.current?.id && viewRef.current === 'doc') {
        showPaper()
        setJumpTo(prev => ({ id: mark, seq: (prev?.seq ?? 0) + 1 }))
        return
      }
      if (mark) pendingJumpRef.current = { docId: id, target: mark }
      openPaperInTab(id, title)
    }
    const here = papers.find(p => p.id === docId || (key && p.id === `zotero-${key.toLowerCase()}`))
    if (here) return at(here.id, here.title)
    const item = key && allZoteroItems.find(x => x.key === key || x.attachmentKey === key)
    try {
      if (item) await handleZoteroImported(await api.zoteroImport(item))
      else if (arxiv && !(await openKnown(arxiv))) openWeb(arxiv)
      else if (!arxiv) setError(t('That paper is no longer in your library'))
    } catch (e) {
      setError(errorText(e))
    }
  }
  const openPlaceRef = useRef(openPlace)
  openPlaceRef.current = openPlace
  useEffect(() => {
    const onOpen = (e: Event) => void openPlaceRef.current((e as CustomEvent<PlaceToOpen>).detail)
    window.addEventListener(OPEN_PLACE_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_PLACE_EVENT, onOpen)
  }, [])

  return {
    goToPiece, handleMergedDuplicates, handleZoteroImported, imported, newTab, openCompareForZoteroItems, openHit,
    openKnown, openPaperInTab, openWeb,
  }
}
export type OpenPapersState = ReturnType<typeof useOpenPapers>
