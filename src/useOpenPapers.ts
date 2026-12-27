import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type CompareRequestPaper, type Hit, type LibrarySource, type Meta, type RefCard, type ZoteroImportResult, type ZoteroItem, api, arxivDocId, arxivIdOf, errorText } from './api'
import { OPEN_SOURCE_EVENT } from './libraryMode'
import { OPEN_REF_EVENT, setSavedIds } from './refCards'
import type { ArxivJobsState } from './useArxivJobs'
import type { DialogsState } from './useDialogs'
import type { LanguageState } from './useLanguage'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import { type PaperLoaderState, modeKey } from './usePaperLoader'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import { type Tab, type TabsState, blankTab } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** Keep arXiv requests from the app at least this far apart (the Rust side uses the same gap). */
const ARXIV_GAP = 1100

/** Opening papers in tabs: from the library, a search result, a citation or an AI answer. */
export function useOpenPapers({
  notices,
  library,
  tabs,
  language,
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
  language: LanguageState
  paper: PaperState
  sides: SidebarsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  arxiv: ArxivJobsState
  loader: PaperLoaderState
}) {
  const { setError } = notices
  const { papers, refreshList } = library
  const { activeTab, backgroundTabs, closeTab, patchTab, pickTab, previewTabsRef, setTabState, showPaper, tabsRef, viewRef } = tabs
  const { lang } = language
  const { doc, loadedRef, mode, pendingJumpRef, setJumpTo } = paper
  const { setFolded } = sides
  const { setComparePapers } = dialogs
  const { addedZotero, allZoteroItems, setAllZoteroItems, setZoteroRefresh } = zotero
  const { arxivQueue, jobsRef, lastArxiv, setJobs } = arxiv
  const { open, pendingAutoTranslate } = loader

  const openPaperInTabRef = useRef<(docId: string, title: string, autoTranslate?: boolean, inBackground?: boolean) => number>(() => 0)
  const imported = async (meta: Meta | null) => {
    if (!meta) return
    await refreshList()
    openPaperInTabRef.current(meta.id, meta.title, true)
  }

  const handleZoteroImported = useCallback(
    async (res: ZoteroImportResult) => {
      await refreshList()
      openPaperInTabRef.current(res.meta.id, res.meta.title, true)
    },
    [refreshList]
  )

  const savedArxivIds = useMemo(() => {
    const s = new Set<string>()
    for (const p of papers) {
      const id = arxivIdOf(p.id)
      if (id) s.add(id.replace(/v\d+$/i, ''))
    }
    for (const it of allZoteroItems) {
      if (it.arxivId) s.add(it.arxivId.replace(/v\d+$/i, ''))
    }
    for (const id of addedZotero) {
      s.add(id.replace(/v\d+$/i, ''))
    }
    return s
  }, [papers, allZoteroItems, addedZotero])

  useEffect(() => setSavedIds(savedArxivIds), [savedArxivIds])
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
    (docId: string, title: string, autoTranslate = true, inBackground = false) => {
      const existing = tabsRef.current.find(x => x.view === 'doc' && x.docId === docId)
      if (existing) {
        if (!inBackground) {
          if (autoTranslate) pendingAutoTranslate.current = docId
          pickTab(existing.id)
          if (existing.id === activeTab.current) {
            pendingAutoTranslate.current = null
            void open(docId, autoTranslate)
          }
        }
        return existing.id
      }
      if (autoTranslate && !inBackground) pendingAutoTranslate.current = docId
      if (!inBackground && previewTabsRef.current) {
        // Like an editor's preview tab: a paper opened this way takes the place of the previous preview.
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

  /**
   * A search, AI or roadmap pick. A paper in the library opens here. Otherwise it is fetched and translated
   * in a new tab behind this one, so the list stays on screen and more papers can be started; clicking a
   * paper that is still on its way switches to its tab.
   */
  const openHit = async (hit: Hit, onError: (msg: string) => void) => {
    const bareId = hit.id.replace(/v\d+$/i, '')
    // A saved copy may carry a version (arxiv-2005.14165v4) or live under a zotero-<key> doc id.
    const zMatch = allZoteroItems.find(it => it.arxivId && it.arxivId.replace(/v\d+$/i, '') === bareId)
    const have =
      papers.find(p => arxivIdOf(p.id)?.replace(/v\d+$/i, '') === bareId) ??
      (zMatch ? papers.find(p => p.id === `zotero-${zMatch.key.toLowerCase()}`) : undefined)
    const job = jobsRef.current[hit.id]
    if (job && tabsRef.current.some(x => x.id === job.tab)) return pickTab(job.tab)
    if (have) return void openPaperInTab(have.id, have.title, false)
    if (zMatch) {
      try {
        const res = await api.zoteroImport(zMatch)
        await handleZoteroImported(res)
      } catch (err) {
        onError(errorText(err))
      }
      return
    }
    if (job) return
    const asked = lang
    const tabId = newTab(null, hit.title, true)
    setJobs(j => ({ ...j, [hit.id]: { tab: tabId, docId: null, lang: asked, done: 0, total: 0 } }))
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
          return await api.openArxiv(hit.id)
        } finally {
          lastArxiv.current = Date.now()
        }
      })
      arxivQueue.current = fetched.catch(() => {})
      const meta = await fetched
      localStorage.setItem(modeKey(meta.id), 'plain')
      await api.translate(meta.id, 'plain', asked)
      setJobs(j => (j[hit.id] ? { ...j, [hit.id]: { ...j[hit.id]!, docId: meta.id } } : j))
      patchTab(tabId, () => ({ docId: meta.id, title: meta.title, view: 'doc' }))
      void refreshList()
      // Already switched to the tab while it was fetching: show the paper now.
      if (activeTab.current === tabId) void open(meta.id, false, 'plain', false)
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
      openPaperInTabRef.current(src.docId, src.title, false)
    }
    window.addEventListener(OPEN_SOURCE_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_SOURCE_EVENT, onOpen)
  }, [showPaper])

  return {
    handleMergedDuplicates, handleZoteroImported, imported, newTab, openCompareForZoteroItems, openHit,
    openPaperInTab, openWeb, savedArxivIds,
  }
}
export type OpenPapersState = ReturnType<typeof useOpenPapers>
