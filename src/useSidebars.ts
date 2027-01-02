import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { FIND_CODE_EVENT, OPEN_CODE_EVENT, codeMaps, findCode } from './aids'
import { matches } from './keymap'
import { dragSplit, stored } from './resize'
import { setWidth } from './sizes'
import type { AssistantChatState } from './useAssistantChat'
import type { LanguageState } from './useLanguage'
import type { PaperState } from './usePaper'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'

/** Width bounds of the sidebar, the same for all its tabs; the paper keeps at least `READER_MIN_W` beside it. */
export const SIDE_W = 300

const SIDE_MIN = 188
const SIDE_MAX = 560
const READER_MIN_W = 380
const sideMaxFor = (winW: number, rightW: number) => Math.max(SIDE_MIN, Math.min(SIDE_MAX, winW - 44 - rightW - READER_MIN_W))
export const TR_SIDE_KEY = 'readdikulus.trSideWidth'
export const TR_SIDE_W = 400
const TR_SIDE_MIN = 218

/** It can take half the window, as long as the paper keeps this much. */
const TR_SIDE_MAX = 4000

const PAPER_BESIDE_MIN_W = 340
const FOLDED = { paper: 'readdikulus.sideFolded.paper', library: 'openpaper.sideFolded' }
export type RightTab = 'translation' | 'context' | 'ai' | 'code' | 'note' | 'distill'
export type SideTab = 'library' | 'outline' | 'notes' | 'pieces' | 'info'

interface Widths {
  side: number
  right: number
  /** The widest the panel at the right can be now. */
  trMax: number
  /** The dock has less room than it takes. */
  tight: boolean
}
/** The dock's full width with a margin; over a narrower paper its controls move closer. */
const DOCK_ROOM = 540

/** The two sidebars: which tab each shows, whether it is open, and its width. */
export function useSidebars({
  tabs,
  language,
  paper,
  split,
  assist,
}: {
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  split: SplitViewState
  assist: AssistantChatState
}) {
  const { view } = tabs
  const { lang, langRef } = language
  const { doc, shownDoc } = paper
  const { inPdf, inSplit, pdfShown } = split
  const { assistant } = assist

  // The window width, so the inspector never squeezes the paper below a readable width. Dragging the window's edge gives a new one with
  // every frame: the app is drawn again only for one that changes a width of ours.
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const widths = useRef<(winW: number) => Widths>(null)
  const shownWidths = useRef<Widths>(null)
  useEffect(() => {
    const onResize = () => {
      const [now, next] = [shownWidths.current, widths.current?.(window.innerWidth)]
      if (now && next && (now.side !== next.side || now.right !== next.right || now.tight !== next.tight)) redraw()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // Sidebar: drag its edge to resize, drag it narrow (or press ⌘B / Ctrl+B) to fold it away.
  const app = useRef<HTMLDivElement>(null)
  // The translation beside the PDF is read, not glanced at: it has a width of its own.
  const [trSideW, setTrSideW] = useState(() => stored(TR_SIDE_KEY, TR_SIDE_W, TR_SIDE_MIN, TR_SIDE_MAX))
  const [sideW, setSideW] = useState(() => stored('openpaper.sideWidth', SIDE_W, SIDE_MIN, SIDE_MAX))
  // A paper has the whole window until its sidebar is asked for; the library keeps its collections beside it. Each is remembered.
  const [foldedIn, setFoldedIn] = useState(() => ({ paper: localStorage.getItem(FOLDED.paper) !== '0', library: localStorage.getItem(FOLDED.library) === '1' }))
  const place = useRef<'paper' | 'library'>('library')
  place.current = view === 'doc' ? 'paper' : 'library'
  const folded = foldedIn[place.current]
  /** A sidebar slides when one opens or closes it, not when another tab comes with it open. */
  const slid = useRef(0)
  const slide = useCallback((which: 'left' | 'right') => {
    const el = app.current
    if (!el) return
    el.dataset.slide = which
    window.clearTimeout(slid.current)
    slid.current = window.setTimeout(() => delete el.dataset.slide, 300)
  }, [])
  const setFolded = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    slide('left')
    const at = place.current
    setFoldedIn(prev => {
      const f = typeof next === 'function' ? next(prev[at]) : next
      localStorage.setItem(FOLDED[at], f ? '1' : '0')
      return { ...prev, [at]: f }
    })
  }, [slide])
  const fold = setFolded as (f: boolean) => void
  /** The library's, from wherever one is. */
  const unfoldLibrary = useCallback(() => {
    localStorage.setItem(FOLDED.library, '0')
    setFoldedIn(prev => ({ ...prev, library: false }))
  }, [])
  const sidebarAllowed = useRef(true)
  sidebarAllowed.current = view === 'zotero' || view === 'doc'
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (matches(e, 'toggleSidebar')) {
        if (!sidebarAllowed.current) return
        e.preventDefault()
        setFolded(f => !f)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [setFolded])
  const resizeSide = (e: React.PointerEvent) => {
    const el = app.current
    if (!el) return
    const max = sideMaxFor(window.innerWidth, rightShown ? TR_SIDE_MIN : 0)
    // The divider is taken where it lies, a little off the width it sets: there is room around the pieces.
    const from = e.clientX - sideWNow
    let w = sideWNow
    let fold = false
    dragSplit(
      e,
      x => {
        const adj = x - from
        fold = adj < SIDE_MIN - 60
        w = Math.min(max, Math.max(SIDE_MIN, Math.round(adj)))
        setWidth(el, '--side-w', fold ? 0 : w)
        el.classList.toggle('folding', fold)
      },
      () => {
        setWidth(el, '--side-w', fold ? sideWNow : w)
        el.classList.remove('folding')
        if (fold) {
          setFolded(true)
          // It was drawn shut already.
          delete el.dataset.slide
        } else {
          localStorage.setItem('openpaper.sideWidth', String(w))
          setSideW(w)
        }
      }
    )
  }
  const resizeTranslation = (e: React.PointerEvent) => {
    const el = app.current
    if (!el) return
    const from = e.clientX + rightPanelsW
    const most = widthsAt(window.innerWidth).trMax
    let w = rightPanelsW
    dragSplit(
      e,
      x => {
        w = Math.min(most, Math.max(TR_SIDE_MIN, Math.round(from - x)))
        setWidth(el, '--right-panels-w', w)
      },
      () => {
        localStorage.setItem(TR_SIDE_KEY, String(w))
        setTrSideW(w)
      }
    )
  }
  // The left sidebar: the library, the paper's outline, its annotations, its popups, or its details.
  const [sideMode, setSideMode] = useState<SideTab>(() => (localStorage.getItem('readdikulus.sideMode') === 'outline' ? 'outline' : 'library'))
  const sideTab: SideTab = view === 'doc' && doc ? sideMode : 'library'
  const showSidebar = view === 'zotero' || view === 'doc'
  const sideHidden = !showSidebar || folded
  /** The annotations are on screen. */
  const annOpen = sideTab === 'notes' && !sideHidden
  const pickSideTab = (m: SideTab) => {
    beforeNotes.current = null
    setSideMode(m)
    if (m === 'library' || m === 'outline') localStorage.setItem('readdikulus.sideMode', m)
  }
  /** What the sidebar was before the annotations were opened over it, to go back to. */
  const beforeNotes = useRef<{ mode: SideTab; folded: boolean } | null>(null)
  const sideNow = useRef({ sideMode, folded, annOpen })
  sideNow.current = { sideMode, folded, annOpen }
  const setAnnOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const now = sideNow.current
    const open = typeof next === 'function' ? next(now.annOpen) : next
    if (open === now.annOpen) return
    if (open) {
      if (now.sideMode !== 'notes') beforeNotes.current = { mode: now.sideMode, folded: now.folded }
      setSideMode('notes')
      fold(false)
    } else {
      const was = beforeNotes.current
      setSideMode(was?.mode ?? (localStorage.getItem('readdikulus.sideMode') === 'outline' ? 'outline' : 'library'))
      if (was?.folded) fold(true)
      beforeNotes.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The right sidebar: the translation beside the PDF, the AI chat, the
  // paper's code and the notes on it. The text view has the translation in a column of its own.
  // Closed until it is opened once: a paper starts as its pages alone.
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem('readdikulus.trPanel') === '1')
  const [chatOpen, setChatOpen] = useState(false)
  /** Where the dock holds the PDF view's page and zoom controls. */
  const [pdfControls, setPdfControls] = useState<HTMLElement | null>(null)
  /** And its tool for cutting out a part of the page, which is with what helps reading on. */
  const [cutSlot, setCutSlot] = useState<HTMLElement | null>(null)
  const [rightTab, setRightTab] = useState<RightTab>('translation')
  const rightShown = view === 'doc' && !!doc && (inPdf ? rightOpen : chatOpen)
  const rightTabs: RightTab[] = inPdf ? ['translation', 'context', 'ai', 'code', 'note', 'distill'] : inSplit ? ['ai', 'note', 'distill'] : ['context', 'ai', 'code', 'note', 'distill']
  const rightTabNow = rightTabs.includes(rightTab) ? rightTab : rightTabs[0]!
  /** The translation is beside the PDF. */
  const trSide = rightShown && rightTabNow === 'translation'
  const showRight = (on: boolean, inPdfNow = pdfShown.current) => {
    if (on && !rightShown) slide('right')
    if (!inPdfNow) return setChatOpen(on)
    localStorage.setItem('readdikulus.trPanel', on ? '1' : '0')
    setRightOpen(on)
  }
  const toggleTranslationSide = () => {
    setRightTab('translation')
    showRight(!trSide)
  }
  /** The chat is in the right sidebar: opening it in the dock as well would show it twice. */
  const aiSide = rightShown && rightTabNow === 'ai'
  const { open: dockChat, setOpen: setDockChat } = assistant
  useLayoutEffect(() => {
    if (!aiSide || !dockChat) return
    setDockChat(false)
    document.querySelector<HTMLElement>('.tr-shell .docked-ai-input textarea')?.focus()
  }, [aiSide, dockChat, setDockChat])
  const openSideChat = () => {
    assistant.setOpen(false)
    setRightTab('ai')
    showRight(true)
  }
  const openAid = (tab: 'code') => {
    if (inSplit) return
    setRightTab(tab)
    showRight(true)
  }
  const openNotes = () => {
    setRightTab('note')
    showRight(true)
  }
  /** In whichever view the paper is shown, or is about to be. */
  const openDistill = () => {
    setRightTab('distill')
    showRight(true, true)
    showRight(true, false)
  }
  const openNotesRef = useRef(openNotes)
  openNotesRef.current = openNotes
  const codeLinked = codeMaps.use(shownDoc?.id ?? '', lang).data !== null
  const openAidRef = useRef(openAid)
  openAidRef.current = openAid
  useEffect(() => {
    const onCode = () => openAidRef.current('code')
    const onFind = (e: Event) => {
      const { docId, key } = (e as CustomEvent<{ docId: string; key: string }>).detail
      findCode(docId, langRef.current, key)
    }
    window.addEventListener(OPEN_CODE_EVENT, onCode)
    window.addEventListener(FIND_CODE_EVENT, onFind)
    return () => {
      window.removeEventListener(OPEN_CODE_EVENT, onCode)
      window.removeEventListener(FIND_CODE_EVENT, onFind)
    }
  }, [])
  const widthsAt = (winW: number): Widths => {
    const side = Math.min(sideW, sideMaxFor(winW, rightShown ? TR_SIDE_MIN : 0))
    /** Room for the PDF and the translation together. */
    const paperW = winW - 60 - (sideHidden ? 0 : side)
    const trMax = Math.max(TR_SIDE_MIN, Math.min(Math.round(winW / 2), paperW - (inSplit ? 2 * 240 : PAPER_BESIDE_MIN_W)))
    const right = rightShown ? Math.min(Math.max(trSideW, TR_SIDE_MIN), trMax) : 0
    return { side, right, trMax, tight: paperW - right < DOCK_ROOM }
  }
  const { side: sideWNow, right: rightPanelsW, tight: dockTight } = (shownWidths.current = widthsAt(window.innerWidth))
  widths.current = widthsAt
  useLayoutEffect(() => {
    if (!app.current) return
    setWidth(app.current, '--side-w', sideWNow)
    setWidth(app.current, '--right-panels-w', rightPanelsW)
    // Only for a new one: while a divider is dragged, the app can be drawn again with those from before.
  }, [sideWNow, rightPanelsW])

  return {
    aiSide, annOpen, app, codeLinked, cutSlot, dockChat, fold, folded, openAid, openDistill, openNotesRef, openSideChat, dockTight, pdfControls, pickSideTab, resizeSide, resizeTranslation, rightPanelsW,
    rightShown, rightTabNow, rightTabs, setAnnOpen, setCutSlot, setFolded, unfoldLibrary, setPdfControls,
    setRightTab, setSideW, setTrSideW, showRight, showSidebar, sideHidden, sideTab, sideWNow,
    toggleTranslationSide, trSide,
  }
}
export type SidebarsState = ReturnType<typeof useSidebars>
