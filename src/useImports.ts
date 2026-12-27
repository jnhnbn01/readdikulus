import { listen } from '@tauri-apps/api/event'
import { useEffect, useRef } from 'react'
import { api, errorText, looksLikeArxivId, looksLikePaperLink } from './api'
import { t } from './i18n'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** Adding papers: the import field, PDF files and links from the browser. */
export function useImports({
  notices,
  tabs,
  zotero,
  opener,
}: {
  notices: NoticesState
  tabs: TabsState
  zotero: ZoteroLibraryState
  opener: OpenPapersState
}) {
  const { busy, setBusy, setError } = notices
  const { openView, setSearchIn } = tabs
  const { realSelectedCol, setAddZoteroReq, setAllZoteroItems, setZoteroRefresh, zoteroCols, zoteroConnected } = zotero
  const { imported } = opener

  /** The import field keeps its own text: typing in it must not redraw the whole window. */
  const importField = useRef<HTMLInputElement>(null)
  const importText = useRef('')
  const clearImport = () => {
    importText.current = ''
    if (importField.current) importField.current.value = ''
  }
  // Per tab, so a search or roadmap still running in a tab that is not on screen lands there.
  const searchSeq = useRef(new Map<number, number>())

  const runSearch = async (query: string, start: number) => {
    const inTab = openView('search')
    const seq = (searchSeq.current.get(inTab) ?? 0) + 1
    searchSeq.current.set(inTab, seq)
    const current = () => searchSeq.current.get(inTab) === seq
    setSearchIn(inTab, prev =>
      start > 0 && prev ? { ...prev, loading: true, error: null } : { query, hits: [], total: 0, loading: true, error: null }
    )
    if (start === 0) document.querySelector('.main')?.scrollTo(0, 0)
    try {
      const page = await api.search(query, start)
      if (!current()) return
      setSearchIn(inTab, prev => {
        const kept = start > 0 && prev ? prev.hits : []
        const seen = new Set(kept.map(h => h.id))
        return { query, hits: [...kept, ...page.hits.filter(h => !seen.has(h.id))], total: page.total, loading: false, error: null }
      })
    } catch (err) {
      if (current()) setSearchIn(inTab, prev => (prev ? { ...prev, loading: false, error: errorText(err) } : prev))
    }
  }

  /** Opens a typed ID or link to read; `addToZotero` (the collection picker's Add) also saves it to Zotero. */
  const runSubmitArxiv = async (raw: string, collections: string[], addToZotero = false) => {
    const arxiv = looksLikeArxivId(raw)
    const adding = addToZotero && zoteroConnected
    setBusy(
      adding
        ? t('Adding paper to Zotero…')
        : arxiv
          ? t('Fetching the paper from arXiv…')
          : t('Fetching the paper…')
    )
    setError(null)
    try {
      const meta = await api.openArxiv(raw, null, collections, adding)
      if (adding) {
        const freshAll = await api.zoteroAllItems(true).catch(() => null)
        if (freshAll) setAllZoteroItems(freshAll)
        setZoteroRefresh(n => n + 1)
      }
      await imported(meta)
      clearImport()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const submitArxiv = async (e: React.FormEvent) => {
    e.preventDefault()
    const q = importText.current.trim()
    if (!q || busy) return
    const arxiv = looksLikeArxivId(q)
    // Other sites' paper links and DOIs open the same way; anything else is an arXiv search.
    if (!arxiv && !looksLikePaperLink(q)) return void runSearch(q, 0)
    // Opening a link only reads the paper; adding it to Zotero is a separate, explicit step.
    await runSubmitArxiv(q, [])
  }

  const runPickPdf = async (collections: string[]) => {
    if (busy) return
    setBusy(zoteroConnected ? t('Adding PDF to Zotero…') : t('Reading the PDF…'))
    setError(null)
    try {
      const meta = await api.openPdf(null, collections)
      if (meta && zoteroConnected) {
        const freshAll = await api.zoteroAllItems(true).catch(() => null)
        if (freshAll) setAllZoteroItems(freshAll)
        setZoteroRefresh(n => n + 1)
      }
      await imported(meta)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const pickPdf = async () => {
    if (busy) return
    if (zoteroConnected && zoteroCols.length > 0) {
      setAddZoteroReq({ kind: 'pdf' })
      return
    }
    await runPickPdf(realSelectedCol ? [realSelectedCol] : [])
  }

  // Browser one-click capture (`readdikulus://add?url=...`) emitted by macOS RunEvent::Opened.
  useEffect(() => {
    let stop: (() => void) | undefined
    let gone = false
    void listen<string[]>('open-url', e => {
      for (const raw of e.payload ?? []) {
        try {
          const u = new URL(raw)
          if (u.protocol !== 'readdikulus:') continue
          const targetUrl = u.searchParams.get('url')?.trim()
          const colParam = u.searchParams.get('col')?.trim() || realSelectedCol
          if (!targetUrl) continue
          setBusy(zoteroConnected ? t('Adding paper to Zotero…') : t('Fetching the paper…'))
          setError(null)
          void api
            .openArxiv(targetUrl, colParam, undefined, true)
            .then(async meta => {
              if (zoteroConnected) setZoteroRefresh(n => n + 1)
              await imported(meta)
            })
            .catch(err => setError(errorText(err)))
            .finally(() => setBusy(null))
        } catch {
          // Ignore malformed deep-link URLs.
        }
      }
    })
      .then(un => (gone ? un() : (stop = un)))
      .catch(() => {})
    return () => {
      gone = true
      stop?.()
    }
  }, [realSelectedCol, zoteroConnected])

  return { clearImport, importField, importText, pickPdf, runPickPdf, runSearch, runSubmitArxiv, submitArxiv }
}
export type ImportsState = ReturnType<typeof useImports>
