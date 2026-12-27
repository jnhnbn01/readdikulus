import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FIND_CODE_EVENT, OPEN_CODE_EVENT, codeMaps, findCode } from './aids'
import { matches } from './keymap'
import { dragSplit, stored } from './resize'
import type { AssistantChatState } from './useAssistantChat'
import type { LanguageState } from './useLanguage'
import type { PaperState } from './usePaper'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'

/** Width bounds of the sidebar, the same for all its tabs; the paper keeps at least `READER_MIN_W` beside it. */
export const SIDE_W = 300

const SIDE_MIN = 180
const SIDE_MAX = 560
const READER_MIN_W = 380
const sideMaxFor = (winW: number, rightW: number) => Math.max(SIDE_MIN, Math.min(SIDE_MAX, winW - 44 - rightW - READER_MIN_W))
export const TR_SIDE_KEY = 'readdikulus.trSideWidth'
export const TR_SIDE_W = 400
const TR_SIDE_MIN = 200

/** It can take half the window, as long as the paper keeps this much. */
const TR_SIDE_MAX = 4000

const PAPER_BESIDE_MIN_W = 340
export type RightTab = 'translation' | 'ai' | 'guide' | 'code' | 'note'
export type SideTab = 'library' | 'outline' | 'notes' | 'info'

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

  // The window width, so the inspector never squeezes the paper below a readable width.
  const [winW, setWinW] = useState(() => window.innerWidth)
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // Sidebar: drag its edge to resize, drag it narrow (or press ⌘B / Ctrl+B) to fold it away.
  const app = useRef<HTMLDivElement>(null)
  // The translation beside the PDF is read, not glanced at: it has a width of its own.
  const [trSideW, setTrSideW] = useState(() => stored(TR_SIDE_KEY, TR_SIDE_W, TR_SIDE_MIN, TR_SIDE_MAX))
  const [sideW, setSideW] = useState(() => stored('openpaper.sideWidth', SIDE_W, SIDE_MIN, SIDE_MAX))
  const [folded, setFolded] = useState(() => localStorage.getItem('openpaper.sideFolded') === '1')
  const fold = (f: boolean) => {
    localStorage.setItem('openpaper.sideFolded', f ? '1' : '0')
    setFolded(f)
  }
  const sidebarAllowed = useRef(true)
  sidebarAllowed.current = view === 'zotero' || view === 'doc' || view === 'search'
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (matches(e, 'toggleSidebar')) {
        if (!sidebarAllowed.current) return
        e.preventDefault()
        setFolded(f => {
          localStorage.setItem('openpaper.sideFolded', f ? '0' : '1')
          return !f
        })
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const RAIL_W = 46
  const resizeSide = (e: React.PointerEvent) => {
    const el = app.current
    if (!el) return
    const max = sideMaxFor(window.innerWidth, rightShown ? TR_SIDE_MIN : 0)
    let w = sideWNow
    let fold = false
    dragSplit(
      e,
      x => {
        const adj = x - RAIL_W
        fold = adj < SIDE_MIN - 60
        w = Math.min(max, Math.max(SIDE_MIN, Math.round(adj)))
        el.style.setProperty('--side-w', `${fold ? 0 : w}px`)
        el.classList.toggle('folding', fold)
      },
      () => {
        el.style.setProperty('--side-w', `${fold ? sideWNow : w}px`)
        el.classList.remove('folding')
        if (fold) {
          localStorage.setItem('openpaper.sideFolded', '1')
          setFolded(true)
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
    let w = trWShown
    dragSplit(
      e,
      x => {
        w = Math.min(trMax, Math.max(TR_SIDE_MIN, Math.round(window.innerWidth - x)))
        el.style.setProperty('--right-panels-w', `${w}px`)
      },
      () => {
        localStorage.setItem(TR_SIDE_KEY, String(w))
        setTrSideW(w)
      }
    )
  }
  // The left sidebar: the library, the paper's outline, its annotations, or its details.
  const [sideMode, setSideMode] = useState<SideTab>(() => (localStorage.getItem('readdikulus.sideMode') === 'outline' ? 'outline' : 'library'))
  const sideTab: SideTab = view === 'doc' && doc ? sideMode : 'library'
  const showSidebar = view === 'zotero' || view === 'doc' || view === 'search'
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
  // The right sidebar: the translation beside the PDF, the AI chat, the reading guide, the
  // paper's code and the notes on it. The text view has the translation in a column of its own.
  // Closed until it is opened once: a paper starts as its pages alone.
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem('readdikulus.trPanel') === '1')
  const [chatOpen, setChatOpen] = useState(false)
  /** Where the dock holds the PDF view's page and zoom controls. */
  const [pdfControls, setPdfControls] = useState<HTMLElement | null>(null)
  const [pdfControlsR, setPdfControlsR] = useState<HTMLElement | null>(null)
  /** Where each paper's own tools go in split view: the header above it. */
  const [paneTools, setPaneTools] = useState<HTMLElement | null>(null)
  const [paneToolsR, setPaneToolsR] = useState<HTMLElement | null>(null)
  const [rightTab, setRightTab] = useState<RightTab>('translation')
  const rightShown = view === 'doc' && !!doc && (inPdf ? rightOpen : chatOpen)
  const rightTabs: RightTab[] = inPdf ? ['translation', 'ai', 'guide', 'code', 'note'] : inSplit ? ['ai', 'note'] : ['ai', 'guide', 'code', 'note']
  const rightTabNow = rightTabs.includes(rightTab) ? rightTab : rightTabs[0]!
  /** The translation is beside the PDF. */
  const trSide = rightShown && rightTabNow === 'translation'
  const showRight = (on: boolean, inPdfNow = pdfShown.current) => {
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
  const openAid = (tab: 'guide' | 'code') => {
    if (inSplit) return
    setRightTab(tab)
    showRight(true)
  }
  const openNotes = () => {
    setRightTab('note')
    showRight(true)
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
  const sideWNow = Math.min(sideW, sideMaxFor(winW, rightShown ? TR_SIDE_MIN : 0))
  /** Room for the PDF and the translation together. */
  const paperW = winW - 60 - (sideHidden ? 0 : sideWNow)
  const trMax = Math.max(TR_SIDE_MIN, Math.min(Math.round(winW / 2), paperW - (inSplit ? 2 * 240 : PAPER_BESIDE_MIN_W)))
  const trWShown = Math.min(Math.max(trSideW, TR_SIDE_MIN), trMax)

  const rightPanelsW = rightShown ? trWShown : 0

  return {
    aiSide, annOpen, app, codeLinked, dockChat, fold, folded, openAid, openNotesRef, openSideChat, paneTools,
    paneToolsR, paperW, pdfControls, pdfControlsR, pickSideTab, resizeSide, resizeTranslation, rightPanelsW,
    rightShown, rightTabNow, rightTabs, setAnnOpen, setFolded, setPaneTools, setPaneToolsR, setPdfControls,
    setPdfControlsR, setRightTab, setSideW, setTrSideW, showRight, showSidebar, sideHidden, sideTab, sideWNow,
    toggleTranslationSide, trSide,
  }
}
export type SidebarsState = ReturnType<typeof useSidebars>
