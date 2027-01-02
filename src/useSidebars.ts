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
  // A paper has the whole window until its sidebar is asked for; the library keeps its collections beside it. Each is remembered.
  const [foldedIn, setFoldedIn] = useState(() => ({ paper: localStorage.getItem(FOLDED.paper) !== '0', library: localStorage.getItem(FOLDED.library) === '1' }))
  const place = useRef<'paper' | 'library'>('library')
  place.current = view === 'doc' ? 'paper' : 'library'
  const folded = foldedIn[place.current]
  const setFolded = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const at = place.current
    setFoldedIn(prev => {
      const f = typeof next === 'function' ? next(prev[at]) : next
      localStorage.setItem(FOLDED[at], f ? '1' : '0')
      return { ...prev, [at]: f }
    })
  }, [])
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
  // The sidebar stands 10 px in from the window's edge and ends 8 px short of its column, and the panel starts 8 px into its own.
  const SIDE_FROM = 10 - 8
  const PANEL_FROM = 8 + 4
  const resizeSide = (e: React.PointerEvent) => {
    const el = app.current
    if (!el) return
    const max = sideMaxFor(window.innerWidth, rightShown ? TR_SIDE_MIN : 0)
    let w = sideWNow
    let fold = false
    dragSplit(
      e,
      x => {
        const adj = x - SIDE_FROM
        fold = adj < SIDE_MIN - 60
        w = Math.min(max, Math.max(SIDE_MIN, Math.round(adj)))
        el.style.setProperty('--side-w', `${fold ? 0 : w}px`)
        el.classList.toggle('folding', fold)
      },
      () => {
        el.style.setProperty('--side-w', `${fold ? sideWNow : w}px`)
        el.classList.remove('folding')
        if (fold) {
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
        w = Math.min(trMax, Math.max(TR_SIDE_MIN, Math.round(window.innerWidth - x + PANEL_FROM)))
        el.style.setProperty('--right-panels-w', `${w}px`)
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
  const sideWNow = Math.min(sideW, sideMaxFor(winW, rightShown ? TR_SIDE_MIN : 0))
  /** Room for the PDF and the translation together. */
  const paperW = winW - 60 - (sideHidden ? 0 : sideWNow)
  const trMax = Math.max(TR_SIDE_MIN, Math.min(Math.round(winW / 2), paperW - (inSplit ? 2 * 240 : PAPER_BESIDE_MIN_W)))
  const trWShown = Math.min(Math.max(trSideW, TR_SIDE_MIN), trMax)

  const rightPanelsW = rightShown ? trWShown : 0

  return {
    aiSide, annOpen, app, codeLinked, cutSlot, dockChat, fold, folded, openAid, openDistill, openNotesRef, openSideChat, paperW, pdfControls, pickSideTab, resizeSide, resizeTranslation, rightPanelsW,
    rightShown, rightTabNow, rightTabs, setAnnOpen, setCutSlot, setFolded, unfoldLibrary, setPdfControls,
    setRightTab, setSideW, setTrSideW, showRight, showSidebar, sideHidden, sideTab, sideWNow,
    toggleTranslationSide, trSide,
  }
}
export type SidebarsState = ReturnType<typeof useSidebars>
