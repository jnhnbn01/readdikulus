import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { stepGuide } from './aids'
import { type ActiveTranslation, type Doc, type Mode, type PaperResource, type Status, api } from './api'
import { buildOutline, sectionPath } from './paperIndex'
import { noteOpened, noteProgress, noteSection } from './readingState'
import type { LanguageState } from './useLanguage'
import type { TabsState } from './useTabs'

/** Translated sentences by unit id. */
export type Tr = Record<string, string[]>

/** The paper of the open tab: its text and translation, its outline, and jumping to a place in it. */
export function usePaper({ tabs, language }: { tabs: TabsState; language: LanguageState }) {
  const { showPaper, tab, view, viewRef } = tabs
  const { lang } = language

  const [pdfReload, setPdfReload] = useState(0)
  const [pdfReloadR, setPdfReloadR] = useState(0)
  // The paper last loaded; it is on screen only in the tab that holds it.
  const [loaded, setDoc] = useState<Doc | null>(null)
  const loadedRef = useRef(loaded)
  loadedRef.current = loaded
  const doc = loaded && loaded.id === tab.docId ? loaded : null
  const [tr, setTr] = useState<Tr>({})
  const [loadedStatus, setStatus] = useState<Status | null>(null)
  const status = doc ? loadedStatus : null
  const [activeTranslations, setActiveTranslations] = useState<ActiveTranslation[]>([])
  const refreshActiveTranslations = useCallback(() => {
    void api.translationActive().then(setActiveTranslations).catch(() => {})
  }, [])
  const [mode, setMode] = useState<Mode>('plain')
  // Whether the mode not on screen already has text or a running job, so both can be switched between.
  const [otherHas, setOtherHas] = useState(false)
  const [docResources, setDocResources] = useState<PaperResource[]>([])
  // Questions are about the paper on screen; in Split Mode with two papers, AI answers about both together.
  const shownDoc = view === 'doc' ? doc : null
  const [jumpTo, setJumpTo] = useState<{ id: string; seq: number } | null>(null)
  const pendingJumpRef = useRef<{ docId: string; target: string } | null>(null)

  const shownDocId = shownDoc?.id
  const jumpInPaper = (target: string) => {
    showPaper()
    setJumpTo(prev => ({ id: target, seq: (prev?.seq ?? 0) + 1 }))
  }
  const stepKeySentence = useRef<(by: 1 | -1) => void>(() => {})
  stepKeySentence.current = by => {
    const to = view === 'doc' && doc && stepGuide(doc.id, lang, by)
    if (to) jumpInPaper(to)
  }

  // Apply deferred jump when navigating from ⌘K full-text search into another paper.
  useEffect(() => {
    const p = pendingJumpRef.current
    if (!p || !doc || doc.id !== p.docId) return
    pendingJumpRef.current = null
    showPaper()
    const timer = window.setTimeout(() => {
      setJumpTo(prev => ({ id: p.target, seq: (prev?.seq ?? 0) + 1 }))
    }, 120)
    return () => window.clearTimeout(timer)
  }, [doc?.id])
  const [activeBlock, setActiveBlock] = useState<number | null>(null)

  // ---- IDE workspace: outline, breadcrumb, reading state, layouts, problems ----
  const outline = useMemo(() => (doc ? buildOutline(doc, tr) : []), [doc, tr])
  const crumbPath = useMemo(() => (activeBlock === null ? [] : sectionPath(outline, activeBlock)), [outline, activeBlock])
  useEffect(() => {
    setActiveBlock(null)
    setJumpTo(null)
  }, [doc?.id])
  const clearJump = useCallback(() => setJumpTo(null), [])
  const jumpToBlock = useCallback(
    (blockIndex: number) => {
      if (viewRef.current !== 'doc') return
      showPaper()
      setJumpTo(prev => ({ id: `block:${blockIndex}`, seq: (prev?.seq ?? 0) + 1 }))
    },
    [showPaper]
  )
  useEffect(() => {
    if (doc) noteOpened(doc.id, doc.title)
  }, [doc?.id])
  const onReaderProgress = useCallback((ratio: number, page?: number, pages?: number) => {
    const id = loadedRef.current?.id
    if (id) noteProgress(id, ratio, page, pages)
  }, [])
  const section = crumbPath.length ? crumbPath[crumbPath.length - 1]!.label : ''
  useEffect(() => {
    if (doc?.id && section) noteSection(doc.id, section)
    // The section belongs to the paper it was read in, not to one that is only just opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section])
  // Extract GitHub / Hugging Face / OpenReview / Project badges whenever active paper changes.
  useEffect(() => {
    if (!doc?.id) {
      setDocResources([])
      return
    }
    let alive = true
    api
      .paperResources(doc.id)
      .then(res => {
        if (alive) setDocResources(res)
      })
      .catch(() => {
        if (alive) setDocResources([])
      })
    return () => {
      alive = false
    }
  }, [doc?.id])

  // Same units the Rust job translates: section headings, paragraphs and captions.
  const unitIds = useMemo(() => {
    const ids: number[] = []
    for (const b of doc?.blocks ?? []) {
      if ((b.kind === 'heading' && b.level > 1) || b.kind === 'para') ids.push(b.unit.id)
      else if ((b.kind === 'figure' || b.kind === 'table') && b.caption) ids.push(b.caption.id)
    }
    return ids
  }, [doc])
  const total = unitIds.length
  const translated = useMemo(() => {
    let n = 0
    for (const id of unitIds) {
      if (tr[id] !== undefined) n++
    }
    return n
  }, [unitIds, tr])
  const remaining = total - translated

  return {
    activeTranslations, clearJump, crumbPath, doc, docResources, jumpInPaper, jumpTo, jumpToBlock, loadedRef, mode,
    onReaderProgress, otherHas, outline, pdfReload, pdfReloadR, pendingJumpRef, refreshActiveTranslations,
    remaining, setActiveBlock, setDoc, setJumpTo, setMode, setOtherHas, setPdfReload, setPdfReloadR, setStatus,
    setTr, shownDoc, shownDocId, status, stepKeySentence, tr, translated,
  }
}
export type PaperState = ReturnType<typeof usePaper>
