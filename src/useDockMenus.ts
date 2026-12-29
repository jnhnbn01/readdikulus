import { useCallback, useEffect, useRef, useState } from 'react'
import { useMorphDockWidth } from './Assistant'
import { type Doc, api, arxivIdOf, errorText } from './api'
import { type CiteStyle, copyToClipboard, formatCitation, zoteroToCitation } from './citations'
import type { AssistantChatState } from './useAssistantChat'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** The menus of the reader dock and copying a citation from them. */
export function useDockMenus({
  notices,
  tabs,
  paper,
  split,
  assist,
  zotero,
}: {
  notices: NoticesState
  tabs: TabsState
  paper: PaperState
  split: SplitViewState
  assist: AssistantChatState
  zotero: ZoteroLibraryState
}) {
  const { setError } = notices
  const { paperView, splitOpen, view } = tabs
  const { doc } = paper
  const { secondary } = split
  const { assistant } = assist
  const { allZoteroItems } = zotero

  const [dockPop, setDockPop] = useState<{ kind: 'refresh' | 'cite' | 'more'; side: 'left' | 'right'; anchorX: number } | null>(null)
  const [bibtexState, setBibtexState] = useState<'idle' | 'copying' | 'copied'>('idle')
  const [copiedCiteStyle, setCopiedCiteStyle] = useState<CiteStyle | null>(null)
  const bibtexTimer = useRef<number | null>(null)
  const dockWrapRef = useRef<HTMLDivElement>(null)
  const dockPopRef = useRef<HTMLDivElement>(null)
  const toggleDockPop = useCallback((kind: 'refresh' | 'cite' | 'more', side: 'left' | 'right', btn: HTMLElement) => {
    setDockPop(prev => {
      if (prev && prev.kind === kind && prev.side === side) return null
      const wrap = dockWrapRef.current
      if (!wrap) return { kind, side, anchorX: 160 }
      const wr = wrap.getBoundingClientRect()
      const br = btn.getBoundingClientRect()
      const rawX = br.left + br.width / 2 - wr.left
      const half = 136
      const anchorX = wr.width > half * 2 ? Math.max(half, Math.min(wr.width - half, rawX)) : wr.width / 2
      return { kind, side, anchorX }
    })
  }, [])
  useEffect(() => {
    if (!dockPop) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (dockPopRef.current?.contains(target)) return
      if (target?.closest('.dock-pop-trigger')) return
      setDockPop(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDockPop(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [dockPop])
  useEffect(() => {
    setDockPop(null)
    setBibtexState('idle')
    setCopiedCiteStyle(null)
  }, [doc?.id, secondary.docId, paperView, splitOpen])

  const copyFormattedCitation = useCallback(
    async (d: Doc, style: CiteStyle) => {
      const zKey = d.id.startsWith('zotero-') ? d.id.slice('zotero-'.length).toUpperCase() : null
      const matched = zKey ? allZoteroItems.find(it => it.key.toUpperCase() === zKey) : undefined
      const text = formatCitation(
        matched
          ? zoteroToCitation(matched)
          : {
              title: d.title,
              arxivId: arxivIdOf(d.id),
              url: d.source.startsWith('http') ? d.source : undefined,
            },
        style
      )
      await copyToClipboard(text)
      setCopiedCiteStyle(style)
      if (bibtexTimer.current !== null) window.clearTimeout(bibtexTimer.current)
      bibtexTimer.current = window.setTimeout(() => {
        setCopiedCiteStyle(null)
        setDockPop(null)
        bibtexTimer.current = null
      }, 1100)
    },
    [allZoteroItems]
  )

  const copyBibtex = useCallback(
    async (id: string) => {
      if (bibtexState === 'copying') return
      setBibtexState('copying')
      try {
        const bib = await api.paperBibtex(id)
        await copyToClipboard(bib)
        setBibtexState('copied')
        if (bibtexTimer.current !== null) window.clearTimeout(bibtexTimer.current)
        bibtexTimer.current = window.setTimeout(() => {
          setBibtexState('idle')
          setDockPop(null)
          bibtexTimer.current = null
        }, 1200)
      } catch (err) {
        setBibtexState('idle')
        setError(errorText(err))
      }
    },
    [bibtexState]
  )
  useEffect(() => () => {
    if (bibtexTimer.current !== null) window.clearTimeout(bibtexTimer.current)
  }, [])
  const [linkCopied, setLinkCopied] = useState(false)
  const readerDockMorph = useMorphDockWidth(view === 'doc' && !!doc && assistant.open && (paperView === 'reader' || paperView === 'pdf'))

  return {
    bibtexState, copiedCiteStyle, copyBibtex, copyFormattedCitation, dockPop, dockPopRef, dockWrapRef, linkCopied,
    readerDockMorph, setDockPop, setLinkCopied, toggleDockPop,
  }
}
export type DockMenusState = ReturnType<typeof useDockMenus>
