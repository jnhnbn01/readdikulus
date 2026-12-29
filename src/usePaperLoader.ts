import { useCallback, useEffect, useRef, useState } from 'react'
import { type Doc, type Mode, type Status, api, arxivIdOf, errorText, isOldPdfReading, isUnread, wantsPictures } from './api'
import { warmPaperPdf } from './loadPdfViewer'
import { movePaperState } from './moveReading'
import type { AnnotationsState } from './useAnnotations'
import type { LanguageState } from './useLanguage'
import type { NoticesState } from './useNotices'
import type { PaperState, Tr } from './usePaper'
import type { PaperNotesState } from './usePaperNotes'
import type { PapersState } from './usePapers'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** Keeps array identity for units that were already translated so their blocks skip re-rendering. */
function mergeTr(prev: Tr, next: Tr): Tr {
  let changed = Object.keys(prev).length !== Object.keys(next).length
  const out: Tr = {}
  for (const [k, v] of Object.entries(next)) {
    const old = prev[k]
    if (old && old.length === v.length && old.every((s, i) => s === v[i])) out[k] = old
    else {
      out[k] = v
      changed = true
    }
  }
  return changed ? out : prev
}

export const modeKey = (id: string) => `openpaper.mode.${id}`

/** Opens the paper of the current tab, reloads it, and follows its translation. */
export function usePaperLoader({
  notices,
  library,
  tabs,
  language,
  paper,
  noteStore,
  marks,
  zotero,
}: {
  notices: NoticesState
  library: PapersState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  noteStore: PaperNotesState
  marks: AnnotationsState
  zotero: ZoteroLibraryState
}) {
  const { setError } = notices
  const { recordRecent, refreshList } = library
  const { activeTab, patchTab, pdfNext, tabState, tabsRef } = tabs
  const { lang, langRef } = language
  const {
    activeTranslations, doc, loadedRef, mode, refreshActiveTranslations, setDoc, setMode, setOtherHas, setStatus,
    setTr, status,
  } = paper
  const { setPaperNotes } = noteStore
  const { setAnnotations, syncAnnotations, zoteroLink } = marks
  const itemsRef = useRef(zotero.allZoteroItems)
  itemsRef.current = zotero.allZoteroItems

  const openSeq = useRef(0)
  const restoredFigsRef = useRef<Set<string>>(new Set())
  /** A paper just imported again: read it anew when its tab is shown, even if it is the one already loaded. */
  const reimported = useRef<string | null>(null)
  /** The last start of a translation was refused, so Retry starts it again rather than opening the paper. */
  const startFailed = useRef(false)
  /** The `open` call still in progress, so a language change can redo it in the new language. */
  const opening = useRef<{ id: string; start: boolean | 'redo'; want?: Mode; stay: boolean } | null>(null)

  const [reloadingDoc, setReloadingDoc] = useState(false)
  /** Papers shown as their PDF whose text is being read. */
  const [readingText, setReadingText] = useState<ReadonlySet<string>>(() => new Set())
  /** Reads the text of a paper that opened with its PDF alone, and shows what depends on it. */
  const readText = useCallback(
    async (id: string) => {
      setReadingText(prev => new Set(prev).add(id))
      try {
        const fresh = await api.readText(id, itemsRef.current.find(it => `zotero-${it.key.toLowerCase()}` === id))
        void refreshList()
        if (loadedRef.current?.id === id) {
          setDoc(fresh)
          // Marks made on the pages meanwhile know their sentences now.
          const list = await api.annotationsList(id).catch(() => null)
          if (list && loadedRef.current?.id === id) setAnnotations(list)
        }
        return fresh
      } finally {
        setReadingText(prev => new Set([...prev].filter(x => x !== id)))
      }
    },
    [refreshList]
  )

  const retryTranslationUnit = useCallback(
    async (unitId: number) => {
      const id = loadedRef.current?.id
      if (!id) return
      try {
        const sentences = await api.translationRetryUnit(id, unitId, mode, lang)
        if (loadedRef.current?.id === id) {
          setTr(prev => ({ ...prev, [String(unitId)]: sentences }))
        }
      } catch (e) {
        setError(errorText(e))
      }
    },
    [mode, lang]
  )

  /** Papers made again from their PDF in this run, so a failed attempt isn't repeated on every visit. */
  const remadeRef = useRef(new Set<string>())
  const [keptOldReading, setKeptOldReading] = useState<Set<string>>(() => new Set())
  const reloadDocComponents = useCallback(
    async (id: string) => {
      if (reloadingDoc) return
      setReloadingDoc(true)
      setError(null)
      try {
        // Sync annotations with Zotero first so local highlights/notes are safely preserved.
        if (zoteroLink) {
          await syncAnnotations(id, true)
        }
        const fresh = await api.reloadComponents(id)
        if (loadedRef.current?.id === id) {
          setDoc(fresh)
          const [s, other, annList] = await Promise.all([
            api.status(id, mode, langRef.current),
            api.status(id, mode === 'plain' ? 'easy' : 'plain', langRef.current),
            api.annotationsList(id).catch(() => null),
          ])
          setStatus(s)
          setTr(s.units)
          setOtherHas(other.running || Object.keys(other.units).length > 0)
          if (annList) setAnnotations(annList)
        }
      } catch (err) {
        setError(errorText(err))
      } finally {
        setReloadingDoc(false)
      }
    },
    [reloadingDoc, mode, zoteroLink, syncAnnotations]
  )

  const refetchDocSource = useCallback(
    async (id: string) => {
      if (reloadingDoc) return
      setReloadingDoc(true)
      setError(null)
      try {
        // Always sync annotations with Zotero before wiping and re-fetching the original source.
        if (zoteroLink) {
          await syncAnnotations(id, false)
        }
        const fresh = await api.refetchSource(id)
        if (loadedRef.current?.id === id) {
          setDoc(fresh)
          setTr({})
          setStatus(null)
          setOtherHas(false)
          const [annList, notesList] = await Promise.all([
            api.annotationsList(id).catch(() => null),
            api.paperNotesList(id).catch(() => null),
          ])
          if (annList) setAnnotations(annList)
          if (notesList) setPaperNotes(notesList)
          refreshActiveTranslations()
        }
      } catch (err) {
        setError(errorText(err))
      } finally {
        setReloadingDoc(false)
      }
    },
    [reloadingDoc, mode, zoteroLink, syncAnnotations]
  )

  /**
   * Opens a paper in `want` mode (default: the one last read for it) in the current language. A translation only
   * starts with `startTranslation`, which comes from a button that says so. `stay` reloads it in place without switching to the reader or scrolling.
   */
  const open = useCallback(async (id: string, startTranslation: boolean | 'redo', want?: Mode, stay = false) => {
    const seq = ++openSeq.current
    const inTab = activeTab.current
    opening.current = { id, start: startTranslation, want, stay }
    // The PDF and what shows it load beside the paper's text, not after it.
    if (pdfNext.current(id)) void warmPaperPdf(id)
    setError(null)
    startFailed.current = false
    try {
      const lang = langRef.current
      const m: Mode = want ?? (localStorage.getItem(modeKey(id)) === 'easy' ? 'easy' : 'plain')
      const otherMode: Mode = m === 'plain' ? 'easy' : 'plain'
      localStorage.setItem(modeKey(id), m)

      let d: Doc
      let s: Status
      let other: Status
      if (startTranslation === false) {
        ;[d, s, other] = await Promise.all([api.get(id), api.status(id, m, lang), api.status(id, otherMode, lang)])
        if (seq !== openSeq.current) return
        setDoc(d)
        recordRecent(id)
        patchTab(inTab, x => ({ docId: id, title: d.title, view: stay ? x.view : 'doc' }))
        setMode(m)
      } else {
        d = await api.get(id)
        if (seq !== openSeq.current) return
        setDoc(d)
        recordRecent(id)
        patchTab(inTab, x => ({ docId: id, title: d.title, view: stay ? x.view : 'doc' }))
        setMode(m)
        try {
          if (isUnread(d)) {
            d = await readText(id)
            if (seq !== openSeq.current) return
            setDoc(d)
          }
          if (startTranslation === 'redo') {
            setReloadingDoc(true)
            try {
              const refreshed = await api.retranslate(id, lang, m)
              if (seq === openSeq.current) {
                d = refreshed
                setDoc(refreshed)
              }
            } finally {
              setReloadingDoc(false)
            }
          } else if (startTranslation) {
            await api.translate(id, m, lang)
          }
          refreshActiveTranslations()
        } catch (te) {
          if (seq === openSeq.current) {
            startFailed.current = true
            setError(errorText(te))
          }
        }
        ;[s, other] = await Promise.all([api.status(id, m, lang), api.status(id, otherMode, lang)])
        if (seq !== openSeq.current) return
      }
      setOtherHas(other.running || Object.keys(other.units).length > 0)
      setStatus(s)
      setTr(s.units)
      if (isUnread(d) && startTranslation === false) {
        void readText(id).catch(e => {
          if (loadedRef.current?.id === id) setError(errorText(e))
        })
      }
      // Pictures that were cleared from the cache, or may be with the wrong figure, are fetched in the background.
      if (
        !restoredFigsRef.current.has(id) &&
        wantsPictures(d)
      ) {
        restoredFigsRef.current.add(id)
        void api
          .storageRestoreImages(id)
          .then(restored => {
            if (restored && loadedRef.current?.id === id) setDoc(restored)
          })
          .catch(() => {})
      }
      // Read by an earlier version from its PDF: made again at once, unless translations would be lost.
      if (isOldPdfReading(d) && !s.running && !other.running && !remadeRef.current.has(id)) {
        remadeRef.current.add(id)
        void api
          .renewText(id)
          .then(async fresh => {
            if (!fresh || loadedRef.current?.id !== id) return
            setDoc(fresh)
            const list = await api.annotationsList(id)
            if (loadedRef.current?.id === id) setAnnotations(list)
          })
          .catch(() => {})
      }
    } catch (e) {
      if (seq !== openSeq.current) return
      // Added to Zotero while this tab didn't hear of it: the paper goes on as its Zotero copy.
      const arxivId = arxivIdOf(id)
      const item = arxivId && itemsRef.current.find(it => it.arxivId?.replace(/v\d+$/, '') === arxivId)
      const copy = item ? `zotero-${item.key.toLowerCase()}` : null
      if (copy && (await api.get(copy).catch(() => null)) && seq === openSeq.current) {
        movePaperState(id, copy)
        return void openRef.current(copy, startTranslation, want, stay)
      }
      if (seq === openSeq.current) setError(errorText(e))
    } finally {
      if (seq === openSeq.current) opening.current = null
    }
  }, [patchTab, readText])
  const openRef = useRef(open)
  openRef.current = open

  // A new target language reloads the paper in it: the one still opening if any (it would otherwise be
  // dropped or finish in the old language), else the loaded one, in place so search and AI views stay put.
  const openLang = useRef(lang)
  useEffect(() => {
    if (openLang.current === lang) return
    openLang.current = lang
    const o = opening.current
    if (o) void open(o.id, o.start === true, o.want, o.stay)
    else if (doc) void open(doc.id, false, mode, true)
    // Only a language change reloads; doc and mode are read as they are at that moment.
  }, [lang])

  // Poll active translation jobs globally for the bottom-right progress popup.
  const anyActiveTranslation = !!status?.running || activeTranslations.length > 0
  useEffect(() => {
    refreshActiveTranslations()
    if (!anyActiveTranslation) return
    const timer = window.setInterval(refreshActiveTranslations, 1200)
    return () => window.clearInterval(timer)
  }, [anyActiveTranslation, refreshActiveTranslations])

  // Poll while a translation job runs (guarded against tab/language switch races).
  useEffect(() => {
    if (!doc || !status?.running) return
    const id = doc.id
    let live = true
    const timer = setInterval(async () => {
      try {
        const s = await api.status(id, mode, lang)
        if (!live || loadedRef.current?.id !== id) return
        setStatus(s)
        setTr(prev => mergeTr(prev, s.units))
      } catch {
        /* next tick retries */
      }
    }, 1200)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [doc, mode, lang, status?.running])
  // Switching tabs loads that tab's paper, unless it is the one already loaded.
  useEffect(() => {
    openSeq.current++
    opening.current = null
    setError(null)
    const id = tabsRef.current.find(x => x.id === tabState.active)?.docId
    const again = !!id && reimported.current === id
    if (again) reimported.current = null
    if (id && (loadedRef.current?.id !== id || again)) void open(id, false, undefined, true)
  }, [tabState.active, open])

  return {
    keptOldReading, open, readingText, refetchDocSource, reimported, reloadDocComponents, reloadingDoc,
    restoredFigsRef, retryTranslationUnit, setKeptOldReading, startFailed,
  }
}
export type PaperLoaderState = ReturnType<typeof usePaperLoader>
