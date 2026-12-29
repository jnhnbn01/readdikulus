import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CompareRequestPaper } from './api'
import { defaultView } from './defaultView'
import type { AnchorLink, Place } from './PdfViewer'
import type { PdfTool } from './pdfBoxes'
import { loadPdfViewer } from './loadPdfViewer'
import { handoff } from './position'
import { dragSplit, stored } from './resize'
import type { LanguageState } from './useLanguage'
import type { PaperState } from './usePaper'
import type { PapersState } from './usePapers'
import { type SplitCol, useSecondaryPaper } from './useSecondaryPaper'
import type { TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'

/** What the main area shows of the paper (PDF, text or both sides of split view) and the second paper beside it. */
export function useSplitView({
  library,
  tabs,
  language,
  paper,
  textLook,
}: {
  library: PapersState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  textLook: TextSettingsState
}) {
  const { papers } = library
  const { noPdf, paperView, setPaperView, setSplitDocId, setSplitOpen, splitOpen, tab, view } = tabs
  const { lang } = language
  const { doc, shownDoc } = paper
  const { pdfZooms } = textLook

  const [splitPct, setSplitPct] = useState(() => stored('readdikulus.splitPct', 50, 25, 75))
  const [splitColsL, setSplitColsL] = useState<SplitCol>('en')
  const splitStageRef = useRef<HTMLDivElement>(null)
  /** In split view: each side shows its PDF, or that paper's translation. */
  const [splitPdf, setSplitPdf] = useState({ left: true, right: true })
  /** The paper the dock works on: the one clicked last. */
  const [pickedSide, setSide] = useState<'left' | 'right'>('left')
  /** Where the right paper is to go; the left one has `jumpTo`. */
  const [jumpRight, setJumpRight] = useState<{ id: string; seq: number } | null>(null)
  const pdfShown = useRef(false)
  // The PDF engine is ready before the first paper is.
  useEffect(() => {
    const timer = window.setTimeout(() => void Promise.all([loadPdfViewer(), import('./pdfjs').then(async m => m.prepareWorker((await m.loadPdfjs()).core))]).catch(() => {}), 50)
    return () => window.clearTimeout(timer)
  }, [])
  const inSplit = splitOpen && view === 'doc' && !!doc
  /** One paper's PDF is on screen. */
  const inPdf = view === 'doc' && !!doc && !inSplit && paperView === 'pdf'
  pdfShown.current = inPdf
  // Anchor View: the paper's PDF twice, held where it was being read on the left and free on the right.
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const anchorLink = useRef<AnchorLink>({ place: null, leap: null, here: null }).current
  const [anchorTool, setAnchorTool] = useState<PdfTool | null>(null)
  const anchored = inPdf && !!anchorId && anchorId === doc?.id
  useEffect(() => {
    if (anchorId && !anchored) setAnchorId(null)
  }, [anchorId, anchored])
  const startAnchor = useCallback(() => {
    setAnchorTool(null)
    setAnchorId(doc?.id ?? null)
  }, [doc?.id])
  /** One view again: at the place that was held, or where the free side is now. */
  const endAnchor = useCallback(
    (at: 'held' | 'free') => {
      const there: Place | null = at === 'free' ? (anchorLink.here?.() ?? null) : null
      if (there) anchorLink.place = there
      setAnchorId(null)
    },
    [anchorLink]
  )
  const scheduleSyncRef = useRef<(docId: string) => void>(() => {})
  const onSecondaryAnnotationEdit = useCallback((id: string) => scheduleSyncRef.current(id), [])
  const secondary = useSecondaryPaper(inSplit, doc?.id ?? null, tab.splitDocId ?? null, setSplitDocId, papers, lang, onSecondaryAnnotationEdit)
  const side: 'left' | 'right' = inSplit && pickedSide === 'right' && secondary.doc ? 'right' : 'left'
  useEffect(() => {
    if (!inSplit) setSide('left')
    setAnchorTool(null)
  }, [inSplit])
  useEffect(() => setJumpRight(null), [secondary.docId])
  /** Shows a place in the right paper. A part of a page is a place in its PDF. */
  const goInRight = (from: string) => {
    if (/^(area|dest):/.test(from)) setSplitPdf(prev => ({ ...prev, right: true }))
    setJumpRight(prev => ({ id: from, seq: (prev?.seq ?? 0) + 1 }))
  }
  const secondaryCreate = useRef(secondary.createAnnotation)
  secondaryCreate.current = secondary.createAnnotation
  const secondaryRef = useRef(secondary)
  secondaryRef.current = secondary
  // In split view started from the PDF each side has its PDF, or the text when a paper has none.
  const splitHasPdf = {
    left: inSplit && paperView === 'pdf' && !noPdf.has(doc!.id),
    right: inSplit && paperView === 'pdf' && !!secondary.doc && !noPdf.has(secondary.doc.id),
  }
  const pdfPane = { left: splitHasPdf.left && splitPdf.left, right: splitHasPdf.right && splitPdf.right }
  const inWords = paperView === 'reader' || paperView === 'pdf'
  /** The text of a paper is on screen, so it can be marked with the tools of the text view. */
  const textPane = {
    left: view === 'doc' && !!doc && (inSplit ? inWords && !pdfPane.left : paperView === 'reader'),
    right: inSplit && !!secondary.doc && inWords && !pdfPane.right,
  }
  pdfZooms.current = inPdf || pdfPane.left || pdfPane.right
  const toggleSplit = useCallback(() => {
    if (paperView === 'pdf') {
      setSplitPdf({ left: true, right: true })
      handoff.docId = tab.docId
    }
    // Splitting a roadmap puts the two papers side by side; the switch in the dock shows both roadmaps.
    if (paperView === 'roadmap' && !splitOpen) setPaperView(defaultView())
    setSplitOpen(prev => !prev)
  }, [paperView, splitOpen, setPaperView, setSplitOpen, tab.docId])
  useEffect(() => {
    if (inSplit && paperView === 'roadmap' && secondary.docId && secondary.roadmap?.docId !== secondary.docId) {
      void secondary.loadRoadmap('saved')
    }
  }, [inSplit, paperView, secondary.docId, secondary.roadmap?.docId, secondary.loadRoadmap])
  const splitCompareContext = useMemo<CompareRequestPaper[] | null>(() => {
    if (!inSplit || !shownDoc || !secondary.doc) return null
    return [
      { id: shownDoc.id, title: shownDoc.title, authors: [], year: '', venue: '', doi: '', url: shownDoc.source },
      { id: secondary.doc.id, title: secondary.doc.title, authors: [], year: '', venue: '', doi: '', url: secondary.doc.source },
    ]
  }, [inSplit, shownDoc, secondary.doc])
  const resizeSplitCenter = (e: React.PointerEvent) => {
    const stage = splitStageRef.current
    if (!stage) return
    let pct = splitPct
    dragSplit(
      e,
      x => {
        const rect = stage.getBoundingClientRect()
        if (rect.width <= 0) return
        pct = Math.min(75, Math.max(25, Math.round(((x - rect.left) / rect.width) * 1000) / 10))
        stage.style.setProperty('--split-pct', `${pct}%`)
      },
      () => {
        localStorage.setItem('readdikulus.splitPct', String(pct))
        setSplitPct(pct)
      }
    )
  }

  return {
    anchorLink, anchorTool, anchored, endAnchor, goInRight, inPdf, inSplit, jumpRight, pdfPane, pdfShown, resizeSplitCenter, scheduleSyncRef, secondary, secondaryCreate,
    secondaryRef, setAnchorTool, setJumpRight, setSide, setSplitColsL, setSplitPct, setSplitPdf, splitColsL, splitCompareContext, splitHasPdf, splitPct,
    side, splitPdf, splitStageRef, startAnchor, textPane, toggleSplit,
  }
}
export type SplitViewState = ReturnType<typeof useSplitView>
