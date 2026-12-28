import { listen } from '@tauri-apps/api/event'
import { useEffect } from 'react'
import { api, errorText, looksLikeArxivId } from './api'
import { t } from './i18n'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** Adding papers: typed IDs and links, PDF files and links from the browser. */
export function useImports({
  notices,
  zotero,
  opener,
}: {
  notices: NoticesState
  zotero: ZoteroLibraryState
  opener: OpenPapersState
}) {
  const { busy, setBusy, setError } = notices
  const { realSelectedCol, setAddZoteroReq, setAllZoteroItems, setZoteroRefresh, zoteroCols, zoteroConnected } = zotero
  const { imported } = opener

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
      const meta = adding ? await api.openArxiv(raw, null, collections, true) : await api.openToRead(raw)
      if (adding) {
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

  /** An ID or link typed on the arXiv screen. Opening it only reads the paper; adding it to Zotero is a separate step. */
  const openLink = (raw: string) => {
    if (!busy) void runSubmitArxiv(raw, [])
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

  return { openLink, pickPdf, runPickPdf, runSubmitArxiv }
}
export type ImportsState = ReturnType<typeof useImports>
