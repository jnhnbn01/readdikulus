import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ZOTERO_SAVED_PREFIX, ZOTERO_TRASH_COL } from './Zotero'
import { type Hit, type PendingSync, type ZoteroCollection, type ZoteroConfig, type ZoteroItem, api, errorText } from './api'
import { DETACHED } from './appWindow'
import { enqueueOfflineOp, inOrder, isNetworkError, useZoteroSync } from './offlineQueue'
import type { DialogsState } from './useDialogs'
import type { PapersState } from './usePapers'
import { type SavedSearch, isSpecialView, loadSavedSearches, loadTagColors, localOnlyPapers, saveSavedSearches, saveTagColors } from './zoteroSmart'

/** How often Zotero is asked for changes made elsewhere: while the window is looked at, and at most when it comes back. */
const PULL_EVERY = 120_000
const PULL_AGAIN = 15_000

const sameItems = (a: ZoteroItem[], b: ZoteroItem[]) =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i]!
    return x.key === y.key && x.version === y.version && x.attachmentKey === y.attachmentKey && x.hasLocalPdf === y.hasLocalPdf
  })

/** The Zotero library: its settings, collections, items, tags and saved searches. */
export function useZoteroLibrary({ library, dialogs }: { library: PapersState; dialogs: DialogsState }) {
  const { papers, refreshList, setPapers, setRecentIds } = library
  const { setSettingsTab } = dialogs

  // Zotero configuration, collections tree (main sidebar), and per-paper annotations.
  const [zoteroConfig, setZoteroConfig] = useState<ZoteroConfig | null>(() => {
    try {
      const raw = localStorage.getItem('openpaper.zotero.config.v1')
      return raw ? (JSON.parse(raw) as ZoteroConfig) : null
    } catch {
      return null
    }
  })
  const [selectedZoteroCol, setSelectedZoteroCol] = useState<string | null>(null)
  const [zoteroCols, setZoteroCols] = useState<ZoteroCollection[]>(() => {
    try {
      const raw = localStorage.getItem('openpaper.zotero.cols.v1')
      return raw ? (JSON.parse(raw) as ZoteroCollection[]) : []
    } catch {
      return []
    }
  })
  const [zoteroColsLoading, setZoteroColsLoading] = useState(false)
  const [zoteroRefresh, setZoteroRefresh] = useState(0)
  const [allZoteroItems, setAllZoteroItems] = useState<ZoteroItem[]>(() => {
    try {
      const raw = localStorage.getItem('readdikulus.zotero.allItems.v1')
      return raw ? (JSON.parse(raw) as ZoteroItem[]) : []
    } catch {
      return []
    }
  })
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>(loadSavedSearches)
  /** What the library is searched for; set when the search is sent, not while it is typed. */
  const [zoteroSearch, setZoteroSearch] = useState('')
  const [activeTags, setActiveTags] = useState<string[]>([])
  const [tagColors, setTagColors] = useState<Record<string, string>>(loadTagColors)
  const [addingZotero, setAddingZotero] = useState<Set<string>>(() => new Set())
  /** The Zotero item of each paper added since the start, by arXiv ID: a reused item may not carry the ID itself. */
  const [addedZotero, setAddedZotero] = useState<Record<string, string>>({})
  /** What is in the Zotero library, by arXiv ID without its version. A paper that is only opened is not. */
  const zoteroArxivIds = useMemo(() => {
    const keys = new Set(allZoteroItems.map(it => it.key))
    const ids = allZoteroItems.flatMap(it => (it.arxivId ? [it.arxivId] : []))
    const added = Object.keys(addedZotero).filter(id => keys.has(addedZotero[id]!))
    return new Set([...ids, ...added].map(id => id.replace(/v\d+$/i, '')))
  }, [allZoteroItems, addedZotero])
  const syncZoteroConfig = useCallback(() => {
    void api
      .zoteroConfig()
      .then(cfg => {
        setZoteroConfig(cfg)
        try {
          localStorage.setItem('openpaper.zotero.config.v1', JSON.stringify(cfg))
        } catch {
          /* ignore */
        }
      })
      .catch(() => {})
  }, [])
  const refreshZotero = useCallback(() => {
    syncZoteroConfig()
    setZoteroRefresh(n => n + 1)
  }, [syncZoteroConfig])
  useEffect(() => void syncZoteroConfig(), [syncZoteroConfig])
  // Another account was connected in another window: what is shown here is not the library any more.
  const shown = useRef('')
  shown.current = `${zoteroConfig?.keyHint ?? ''} ${zoteroConfig?.settings.userId ?? ''}`
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'openpaper.zotero.config.v1' || !e.newValue) return
      const cfg = JSON.parse(e.newValue) as ZoteroConfig
      if (`${cfg.keyHint ?? ''} ${cfg.settings.userId}` !== shown.current) refreshZotero()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [refreshZotero])
  const zoteroConnected = !!zoteroConfig?.keyHint && !!zoteroConfig.settings.userId
  // Papers opened to read but never saved to Zotero ("Not in Zotero" in the library sidebar).
  const localOnly = useMemo(() => localOnlyPapers(papers, allZoteroItems), [papers, allZoteroItems])
  const zoteroAutoSyncRef = useRef(true)
  zoteroAutoSyncRef.current = zoteroConnected && zoteroConfig.settings.autoSync
  const papersSyncedRef = useRef<(done: PendingSync) => void>(() => {})
  const offlineQueue = useZoteroSync({
    // One window does it for all.
    connected: zoteroConnected && !DETACHED,
    account: zoteroConfig?.settings.userId.trim() ?? '',
    marks: zoteroAutoSyncRef.current,
    onLibrary: useCallback(() => setZoteroRefresh(n => n + 1), []),
    onPapers: useCallback((done: PendingSync) => papersSyncedRef.current(done), []),
  })

  useEffect(() => {
    if (!zoteroConnected) {
      setZoteroCols([])
      return
    }
    let live = true
    setZoteroColsLoading(true)
    api
      .zoteroCollections()
      .then(list => {
        if (!live) return
        setZoteroCols(list)
        try {
          localStorage.setItem('openpaper.zotero.cols.v1', JSON.stringify(list))
        } catch {
          /* ignore */
        }
      })
      .catch(() => {})
      .finally(() => live && setZoteroColsLoading(false))
    api
      .zoteroAllItems()
      .then(list => {
        if (!live) return
        setAllZoteroItems(list)
        try {
          localStorage.setItem('readdikulus.zotero.allItems.v1', JSON.stringify(list.slice(0, 400)))
        } catch {
          /* ignore */
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [zoteroConnected, zoteroRefresh])

  // Changes made in Zotero itself come by themselves. Nothing new is one short answer, and nothing is drawn again.
  const shownItems = useRef(allZoteroItems)
  shownItems.current = allZoteroItems
  const shownCols = useRef(zoteroCols)
  shownCols.current = zoteroCols
  useEffect(() => {
    if (!zoteroConnected || DETACHED) return
    let last = Date.now()
    let live = true
    const pull = async (atLeast: number) => {
      if (document.hidden || Date.now() - last < atLeast) return
      last = Date.now()
      try {
        const [list, cols] = await Promise.all([api.zoteroAllItems(), api.zoteroCollections()])
        if (!live) return
        if (!sameItems(list, shownItems.current) || JSON.stringify(cols) !== JSON.stringify(shownCols.current)) setZoteroRefresh(n => n + 1)
      } catch {
        /* offline: the next time */
      }
    }
    const back = () => void pull(PULL_AGAIN)
    const timer = window.setInterval(() => void pull(PULL_EVERY - 1000), PULL_EVERY)
    window.addEventListener('focus', back)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', back)
    }
  }, [zoteroConnected])

  const realSelectedCol = selectedZoteroCol && !isSpecialView(selectedZoteroCol) ? selectedZoteroCol : null

  const handleToggleTag = useCallback((tag: string) => {
    setActiveTags(prev => {
      const lc = tag.toLowerCase()
      return prev.some(x => x.toLowerCase() === lc)
        ? prev.filter(x => x.toLowerCase() !== lc)
        : [...prev, tag]
    })
  }, [])

  const handleSetTagColor = useCallback((tag: string, color: string | null) => {
    setTagColors(prev => {
      const next = { ...prev }
      const lc = tag.trim().toLowerCase()
      if (color) next[lc] = color
      else delete next[lc]
      saveTagColors(next)
      return next
    })
  }, [])

  const handleSaveSearch = useCallback((search: SavedSearch) => {
    setSavedSearches(prev => {
      const next = [...prev, search]
      saveSavedSearches(next)
      return next
    })
    setSelectedZoteroCol(`${ZOTERO_SAVED_PREFIX}${search.id}`)
  }, [])

  const handleDeleteSavedSearch = useCallback((id: string) => {
    setSavedSearches(prev => {
      const next = prev.filter(s => s.id !== id)
      saveSavedSearches(next)
      return next
    })
    setSelectedZoteroCol(cur => (cur === `${ZOTERO_SAVED_PREFIX}${id}` ? null : cur))
  }, [])

  const handleRenameTag = useCallback(async (oldTag: string, newTag: string) => {
    const lc = oldTag.toLowerCase()
    const keys = allZoteroItems
      .filter(it => it.tags.some(x => x.toLowerCase() === lc))
      .map(it => it.key)
    if (!keys.length) return
    const input = { itemKeys: keys, renameTag: [oldTag, newTag] as [string, string] }
    try {
      await inOrder(() => api.zoteroBatchModify(input))
    } catch (e) {
      if (isNetworkError(e)) enqueueOfflineOp({ kind: 'batchModify', input })
      else throw e
    }
    setTagColors(prev => {
      const c = prev[lc]
      if (!c) return prev
      const next = { ...prev }
      delete next[lc]
      next[newTag.trim().toLowerCase()] = c
      saveTagColors(next)
      return next
    })
    setActiveTags(prev => prev.map(x => (x.toLowerCase() === lc ? newTag : x)))
    setZoteroRefresh(n => n + 1)
  }, [allZoteroItems])

  const handleDeleteTag = useCallback(async (tag: string) => {
    const lc = tag.toLowerCase()
    const keys = allZoteroItems
      .filter(it => it.tags.some(x => x.toLowerCase() === lc))
      .map(it => it.key)
    if (!keys.length) return
    const input = { itemKeys: keys, removeTags: [tag] }
    try {
      await inOrder(() => api.zoteroBatchModify(input))
    } catch (e) {
      if (isNetworkError(e)) enqueueOfflineOp({ kind: 'batchModify', input })
      else throw e
    }
    setActiveTags(prev => prev.filter(x => x.toLowerCase() !== lc))
    setZoteroRefresh(n => n + 1)
  }, [allZoteroItems])

  const handleDropPapers = useCallback(
    async (keys: string[], targetCol: string, fromCol: string | null, move: boolean) => {
      if (!keys.length) return
      if (targetCol === ZOTERO_TRASH_COL) {
        try {
          await inOrder(() => api.zoteroBatchDelete(keys))
        } catch (e) {
          if (isNetworkError(e)) enqueueOfflineOp({ kind: 'deleteItems', itemKeys: keys })
          else throw e
        }
        const delSet = new Set(keys.map(k => `zotero-${k.toLowerCase()}`))
        setPapers(ps => ps.filter(p => !delSet.has(p.id)))
        setRecentIds(prev => prev.filter(x => !delSet.has(x)))
        setZoteroRefresh(n => n + 1)
        return
      }
      const input = {
        itemKeys: keys,
        addCollection: targetCol,
        removeCollection: move && fromCol && fromCol !== targetCol ? fromCol : null,
      }
      try {
        await inOrder(() => api.zoteroBatchModify(input))
      } catch (e) {
        if (isNetworkError(e)) enqueueOfflineOp({ kind: 'batchModify', input })
        else throw e
      }
      setZoteroRefresh(n => n + 1)
    },
    []
  )

  const selectedColName = useMemo(
    () => (selectedZoteroCol ? zoteroCols.find(c => c.key === selectedZoteroCol)?.name ?? null : null),
    [selectedZoteroCol, zoteroCols]
  )

  // The Zotero settings can arrive after the paper does, and the paper can be added to Zotero while it is
  // open: look for its Zotero item, and sync, again on each.
  const autoSyncOn = zoteroConnected && !!zoteroConfig?.settings.autoSync
  const [addZoteroReq, setAddZoteroReq] = useState<
    | { kind: 'hit'; hit: Hit; onError: (msg: string) => void }
    | { kind: 'pdf' }
    | null
  >(null)

  const runAddHitToZotero = async (hit: Hit, collections: string[], onError: (msg: string) => void) => {
    setAddingZotero(prev => new Set(prev).add(hit.id))
    try {
      const meta = await api.openArxiv(hit.id, null, collections, true)
      const key = meta.id.replace(/^zotero-/, '').toUpperCase()
      setAddedZotero(prev => ({ ...prev, [hit.id]: key }))
      await refreshList()
      // Until the library has been read again, what is known of the paper stands in for its item.
      const known: ZoteroItem = {
        key, title: meta.title, authors: hit.authors, year: hit.published.slice(0, 4), itemType: 'preprint', doi: '',
        url: `https://arxiv.org/abs/${hit.id}`, arxivId: hit.id, tags: [], collections, attachmentKey: null,
        attachmentFilename: null, hasLocalPdf: false, hasCloudPdf: false, dateModified: '',
      }
      setAllZoteroItems(prev => (prev.some(it => it.key === key) ? prev : [known, ...prev]))
      setZoteroRefresh(n => n + 1)
    } catch (err) {
      onError(errorText(err))
    } finally {
      setAddingZotero(prev => {
        const next = new Set(prev)
        next.delete(hit.id)
        return next
      })
    }
  }

  const addHitToZotero = async (hit: Hit, onError: (msg: string) => void) => {
    if (!zoteroConnected) {
      setSettingsTab('zotero')
      return
    }
    if (zoteroCols.length > 0) {
      setAddZoteroReq({ kind: 'hit', hit, onError })
      return
    }
    await runAddHitToZotero(hit, realSelectedCol ? [realSelectedCol] : [], onError)
  }

  const forceRefreshAllZoteroItems = useCallback(async () => {
    if (!zoteroConnected) return
    const [freshAll, freshCols] = await Promise.all([
      api.zoteroAllItems(true),
      api.zoteroCollections().catch(() => null),
    ])
    setAllZoteroItems(freshAll)
    if (freshCols) setZoteroCols(freshCols)
    setZoteroRefresh(n => n + 1)
  }, [zoteroConnected])

  return {
    activeTags, addHitToZotero, addZoteroReq, addingZotero, allZoteroItems, autoSyncOn,
    forceRefreshAllZoteroItems, handleDeleteSavedSearch, handleDeleteTag, handleDropPapers, handleRenameTag,
    handleSaveSearch, handleSetTagColor, handleToggleTag, localOnly, offlineQueue, papersSyncedRef,
    realSelectedCol, refreshZotero, runAddHitToZotero, savedSearches, selectedColName, selectedZoteroCol,
    setActiveTags, setAddZoteroReq, setAllZoteroItems, setSavedSearches, setSelectedZoteroCol, setTagColors,
    setZoteroCols, setZoteroRefresh, setZoteroSearch, tagColors, zoteroAutoSyncRef, zoteroCols, zoteroColsLoading, zoteroConfig,
    zoteroArxivIds, zoteroConnected, zoteroRefresh, zoteroSearch,
  }
}
export type ZoteroLibraryState = ReturnType<typeof useZoteroLibrary>
