import { Glyph, type GlyphName } from './Glyph'
import { useUpdate, watchForUpdates } from './update'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, arxivDocId, arxivIdOf, errorText, isOldPdfReading, looksLikeArxivId, looksLikePaperLink, wantsPictures, type ActiveTranslation, type Annotation, type CompareRequestPaper, type CreateAnnotationInput, type Doc, type Hit, type AiMode, type Lang, type Language, type LlmStatus, type Role, type RoleOrMain, type Meta, type Mode, type PaperNote, type PendingSync, type PaperResource, type PromptId, type RefCard, type SavedRoadmapSummary, type Status, type UpdateAnnotationInput, type ZoteroCollection, type ZoteroConfig, type ZoteroImportResult, type ZoteroItem, type ZoteroLink } from './api'
import { createPortal } from 'react-dom'
import { Reader, type Cols } from './Reader'
import { SearchResults, type SearchState } from './Search'
import type { ChatState } from './Ai'
import type { RoadmapState } from './Roadmap'
import { MarkTools } from './MarkTools'
import { PENS, useTextPen } from './textPen'
import { DockAssistantBar, DockAssistantChat, DockedAssistantPane, FloatingAssistant, SelectionAsk, useAsk, useMorphDockWidth, type Keeper, type Kept } from './Assistant'
import { keepsAnswers } from './keepAnswers'
import { ProblemNotice, QuickModelMenu, modelLogo } from './Model'
import { Logo } from './logos'
import { BrandMark, BrandWord } from './logos/BrandMark'
import { AddToZoteroDialog, clearZoteroClientCache, ZOTERO_DUPLICATES_COL, ZOTERO_LOCAL_COL, ZOTERO_SAVED_PREFIX, ZOTERO_TRASH_COL, ZOTERO_UNFILED_COL, ZoteroCollectionsNav, ZoteroIcon, ZoteroLibrary } from './Zotero'
import { copyToClipboard, formatCitation, zoteroToCitation, type CiteStyle } from './citations'
import { enqueueOfflineOp, inOrder, isNetworkError, syncSoon, useZoteroSync } from './offlineQueue'
import { noteDrafts } from './noteDrafts'
import { ASK_BLOCK_EVENT, prepareImages, setAskLogo, type AskBlockDetail } from './BlockCopy'
import { LocalPapers } from './LocalPapers'
import { isSpecialView, localOnlyPapers, loadSavedSearches, loadTagColors, saveSavedSearches, saveTagColors, type SavedSearch } from './zoteroSmart'
import type { SettingsTab } from './Settings'
import { ENABLE_RESEARCH_WORKSPACES } from './features'
import { codeMaps, FIND_CODE_EVENT, findCode, OPEN_CODE_EVENT, stepGuide } from './aids'
import { CodePanel } from './CodePanel'
import { GuidePanel } from './GuidePanel'
import { OPEN_REF_EVENT, setSavedIds } from './refCards'
import { CheckIcon, ChevronDownIcon, CloseIcon, CompareIcon, ExternalIcon, TranslateIcon, GearIcon, PlusIcon, ThemeToggleSunIcon } from './Icons'
import { applyReaderLight, applyTheme, initialReaderLight, initialTheme, subscribeTheme, type Theme } from './theme'
import { AnnotationsPanel } from './Annotations'
import type { PaletteAction } from './CommandPalette'
import { buildStudyNoteMarkdown } from './exportNote'
import { PatchNotes } from './PatchNotes'
import { DockScroll } from './DockScroll'
import { withTextFit } from './textBox'
import { useSecondaryPaper, type SplitCol } from './useSecondaryPaper'
import { setUiLang, t, tError, tx, useT } from './i18n'
import { isLetter, isMac, modKey, shortcut } from './platform'
import { appearance, setAppearance, useAppearance, inPt, stepPt, ZOOM_MAX, ZOOM_MIN } from './appearance'
import { dragSplit, stored } from './resize'
import { listen } from '@tauri-apps/api/event'
import { matches, shortcutFor } from './keymap'
import { ViewBoundary } from './ViewBoundary'
import { StatusBar } from './StatusBar'
import { OutlinePanel } from './Outline'
import { BottomPanel, type BottomTab, type Problem } from './BottomPanel'
import { ContinueReading, ReadingBoard, STATUS_LABEL } from './ReadingBoard'
import { BUILTIN_LAYOUTS, loadCustomLayouts, saveCustomLayouts, type LayoutPreset } from './layouts'
import { buildOutline, sectionPath } from './paperIndex'
import { defaultView, pdfDefaultIsNew } from './defaultView'
import { PDF_ZOOM_EVENT } from './pdfLink'
import { handoff } from './position'
import { rankTags, setKnownTags, withTags } from './TagInput'
import { TranslationPanel } from './TranslationPanel'
import { PanelTabs } from './PanelTabs'
import { withoutPictures, withPictures } from './notePictures'
import { NotesPanel } from './Notes'
import { toggleGlossaryTerms } from './GlossaryTerms'
import { OPEN_SOURCE_EVENT, setLibraryMode, useLibraryMode } from './libraryMode'
import type { LibrarySource } from './api'
import { noteOpened, noteProgress, setReadingStatus, useReading } from './readingState'
import { getCurrentWindow } from '@tauri-apps/api/window'

const AiChat = lazy(() => import('./Ai').then(m => ({ default: m.AiChat })))
const RoadmapView = lazy(() => import('./Roadmap').then(m => ({ default: m.RoadmapView })))
const loadPdfViewer = () => import('./PdfViewer')
const PdfViewer = lazy(() => loadPdfViewer().then(m => ({ default: m.PdfViewer })))
const warmPaperPdf = (docId: string) =>
  Promise.all([import('./pdfOpen'), loadPdfViewer()])
    .then(([m]) => m.warmPdf(docId))
    .catch(() => {})
const SettingsDialog = lazy(() => import('./Settings').then(m => ({ default: m.SettingsDialog })))
const OnboardingDialog = lazy(() => import('./Onboarding').then(m => ({ default: m.OnboardingDialog })))
const ShortcutsDialog = lazy(() => import('./Shortcuts').then(m => ({ default: m.ShortcutsDialog })))
const CommandPalette = lazy(() => import('./CommandPalette').then(m => ({ default: m.CommandPalette })))
const CompareDialog = lazy(() => import('./Compare').then(m => ({ default: m.CompareDialog })))
const GlossaryDialog = lazy(() => import('./Glossary').then(m => ({ default: m.GlossaryDialog })))
const PromptFeedbackModal = lazy(() => import('./PromptHarness').then(m => ({ default: m.PromptFeedbackModal })))
const MatrixView = lazy(() => import('./MatrixView').then(m => ({ default: m.MatrixView })))
const SynthesisView = lazy(() => import('./SynthesisView').then(m => ({ default: m.SynthesisView })))
const ExperimentView = lazy(() => import('./ExperimentView').then(m => ({ default: m.ExperimentView })))
const CitationGraphView = lazy(() => import('./CitationGraph').then(m => ({ default: m.CitationGraphView })))
const RankingView = lazy(() => import('./RankingView').then(m => ({ default: m.RankingView })))
const HotPapersView = lazy(() => import('./HotPapersView').then(m => ({ default: m.HotPapersView })))
const QuickOpen = lazy(() => import('./QuickOpen').then(m => ({ default: m.QuickOpen })))

/** Set by the backend in a window torn off from a tab: that window shows just this paper. */
const DETACHED = (window as unknown as { __READDIKULUS_DETACHED__?: { docId: string; title: string } }).__READDIKULUS_DETACHED__ ?? null
const PREVIEW_TABS_KEY = 'readdikulus.previewTabs'
const BOTTOM_H_KEY = 'readdikulus.bottomH'

const ONBOARDED_KEY = 'readdikulus.onboarded.v1'
/** Width bounds of the sidebar, the same for all its tabs; the paper keeps at least `READER_MIN_W` beside it. */
const SIDE_W = 300
const SIDE_MIN = 180
const SIDE_MAX = 560
const READER_MIN_W = 380
const sideMaxFor = (winW: number, rightW: number) => Math.max(SIDE_MIN, Math.min(SIDE_MAX, winW - 44 - rightW - READER_MIN_W))
const LANG_KEY = 'openpaper.lang'
const RAIL_ORDER_KEY = 'readdikulus.railOrder.v1'

type RailItemId = 'library' | 'ai' | 'hot' | 'ranking' | 'graph' | 'synthesis' | 'matrix' | 'experiment'
const DEFAULT_RAIL_ORDER: RailItemId[] = ENABLE_RESEARCH_WORKSPACES
  ? ['library', 'ai', 'hot', 'ranking', 'graph', 'synthesis', 'matrix', 'experiment']
  : ['library', 'ai', 'hot', 'ranking', 'graph']

function loadRailOrder(): RailItemId[] {
  try {
    const raw = localStorage.getItem(RAIL_ORDER_KEY)
    if (!raw) return DEFAULT_RAIL_ORDER
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return DEFAULT_RAIL_ORDER
    const valid = parsed.filter((x): x is RailItemId => DEFAULT_RAIL_ORDER.includes(x as RailItemId))
    const unique = Array.from(new Set(valid))
    // One added by an update goes after the one it follows by default.
    DEFAULT_RAIL_ORDER.forEach((id, i) => {
      if (!unique.includes(id)) unique.splice(i ? unique.indexOf(DEFAULT_RAIL_ORDER[i - 1]!) + 1 : 0, 0, id)
    })
    return unique
  } catch {
    return DEFAULT_RAIL_ORDER
  }
}

/** The saved target language if still supported, else the first one matching the system language, else Korean. */
function pickLang(langs: Language[], saved: string | null): Lang {
  if (saved && langs.some(l => l.code === saved)) return saved
  const prefs = navigator.languages?.length ? navigator.languages : [navigator.language]
  for (const p of prefs) {
    const hit = langs.find(l => l.code === p.toLowerCase().split('-')[0])
    if (hit) return hit.code
  }
  return 'ko'
}

function PdfIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 1.75H4.25a1.5 1.5 0 0 0-1.5 1.5v9.5a1.5 1.5 0 0 0 1.5 1.5h7.5a1.5 1.5 0 0 0 1.5-1.5V5.5Z" />
      <path d="M9.5 1.75V5.5h3.75" />
      <path d="M5.5 9.25h5M5.5 11.5h3.25" strokeLinecap="round" />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.75" />
      <path d="m10.5 10.5 3.75 3.75" />
    </svg>
  )
}

/** The ways to show a paper, as the dock lists them. */
const DOCK_VIEWS = ['pdf', 'reader', 'roadmap'] as const
/** Notes made from AI answers are purple, apart from the reader's own marks. */
const KEPT_COLOR = '#a28ae5'
/** The dock's full width with a margin; over a narrower paper its controls move closer. */
const DOCK_ROOM = 480
const TR_SIDE_KEY = 'readdikulus.trSideWidth'
const nothing = () => {}
const TR_SIDE_W = 400
const TR_SIDE_MIN = 200
/** It can take half the window, as long as the paper keeps this much. */
const TR_SIDE_MAX = 4000
const PAPER_BESIDE_MIN_W = 340

/** The paper's text size (⌘+ / ⌘−), as a factor of the default, stored per app. */
const ZOOM_KEY = 'openpaper.textSize'

/** Parallel bilingual text columns (Original + Translation side by side inside one paper). */
function BilingualIcon({ width = 16, height = 13 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 16 13" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
      <path d="M1.5 3h4.5M1.5 6.5h4.5M1.5 10h3.1" />
      <path d="M8 1.5v10" strokeOpacity="0.45" strokeWidth="1.15" />
      <path d="M10 3h4.5M10 6.5h4.5M10 10h3.1" />
    </svg>
  )
}

/** Dual-paper split workspace icon: two separate window panes side by side. */
function SplitPaneIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 17 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.2" y="1.8" width="6.2" height="10.4" rx="1.6" />
      <rect x="9.6" y="1.8" width="6.2" height="10.4" rx="1.6" />
      <path d="M1.5 4.8h5.6M9.9 4.8h5.6" strokeWidth="1.1" strokeOpacity="0.7" />
    </svg>
  )
}

function RightSidebarIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M10 2.75v10.5" />
    </svg>
  )
}

function RefreshIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.35-3.5" />
      <path d="M13.5 2.5v2.7h-2.7" />
    </svg>
  )
}

/** Iconic Cornell arXiv crossed-chi ribbon emblem. */
function ArxivIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.1 2.4 8 7.55 12.9 2.4" stroke="#b31b1b" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.1 13.6 8 8.45 12.9 13.6" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" opacity=".78" />
      <path d="M4.6 3.9 11.4 12.1" stroke="#b31b1b" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  )
}

function BibtexIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="1.5 1.5 13 13" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5.2 3.2c-1.2 0-1.7.65-1.7 1.7v1.8c0 .7-.45 1.3-1.2 1.3.75 0 1.2.6 1.2 1.3v1.8c0 1.05.5 1.7 1.7 1.7" />
      <path d="M10.8 3.2c1.2 0 1.7.65 1.7 1.7v1.8c0 .7.45 1.3 1.2 1.3-.75 0-1.2.6-1.2 1.3v1.8c0 1.05-.5 1.7-1.7 1.7" />
      <path d="M6.4 6.7h3.2M6.4 9.5h2.4" />
    </svg>
  )
}

/** Top-right anchored floating popup tracking every active translation job across the app. */
function TranslationProgressPopup({
  jobs,
  activeDocId,
  shifted,
  onOpen,
  onCancel,
}: {
  jobs: ActiveTranslation[]
  activeDocId: string | null
  shifted: boolean
  onOpen: (id: string, mode: Mode) => void
  onCancel: (job: ActiveTranslation) => void
}) {
  useT()
  const [collapsed, setCollapsed] = useState(false)
  if (!jobs.length) return null

  const totalDone = jobs.reduce((acc, j) => acc + j.done, 0)
  const totalAll = jobs.reduce((acc, j) => acc + j.total, 0)
  const overallPct = totalAll > 0 ? Math.min(100, Math.round((totalDone / totalAll) * 100)) : 0

  if (collapsed) {
    return (
      <button
        type="button"
        className={`tr-dock tr-dock-pill${shifted ? ' shifted' : ''}`}
        onClick={() => setCollapsed(false)}
        role="status"
      >
        <span className="working-spin" aria-hidden="true" />
        <span className="tr-dock-pill-text">
          {t('Translation')} · {totalDone}/{totalAll} ({overallPct}%)
        </span>
      </button>
    )
  }

  return (
    <aside className={`tr-dock${shifted ? ' shifted' : ''}`} role="status" aria-live="polite">
      <div className="tr-dock-head">
        <span className="tr-dock-title">
          <span className="working-spin" aria-hidden="true" />
          {t('Translation')}
          {jobs.length > 1 && <span className="tr-dock-count">{jobs.length}</span>}
        </span>
        <button
          type="button"
          className="tr-dock-min"
          onClick={() => setCollapsed(true)}
          title={t('Show less')}
          aria-label={t('Show less')}
        >
          —
        </button>
      </div>
      <div className="tr-dock-list">
        {jobs.map(job => {
          const pct = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0
          const isCurrent = activeDocId === job.id
          const stageText = job.redo
            ? t('Retranslating {done}/{total}', { done: job.done, total: job.total })
            : job.mode === 'easy'
              ? t('Making easy version {done}/{total}', { done: job.done, total: job.total })
              : t('Translating {done}/{total}', { done: job.done, total: job.total })
          return (
            <div key={`${job.id}:${job.mode}:${job.lang}`} className="tr-dock-item">
              <div className="tr-dock-row">
                <button
                  type="button"
                  className="tr-dock-name"
                  onClick={() => !isCurrent && onOpen(job.id, job.mode)}
                  disabled={isCurrent}
                  title={job.title}
                >
                  {job.title}
                </button>
                <span className="tr-dock-pct">{pct}%</span>
              </div>
              <div className="tr-dock-bar" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
              <div className="tr-dock-foot">
                <span className="tr-dock-sub">{stageText}</span>
                <button type="button" className="tr-dock-stop ico" onClick={() => onCancel(job)} title={t('Stop')} aria-label={t('Stop')}><Glyph name="stop" /></button>
              </div>
            </div>
          )
        })}
      </div>
    </aside>
  )
}

/** Translated sentences by unit id. */
type Tr = Record<string, string[]>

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

function onlyHeadingsMissing(doc: Doc, tr: Tr): boolean {
  let headingMissing = false
  for (const b of doc.blocks) {
    if (b.kind === 'heading') headingMissing ||= b.level > 1 && tr[b.unit.id] === undefined
    else if (b.kind === 'para' && tr[b.unit.id] === undefined) return false
    else if ((b.kind === 'figure' || b.kind === 'table') && b.caption && tr[b.caption.id] === undefined) return false
  }
  return headingMissing
}

const modeKey = (id: string) => `openpaper.mode.${id}`

type View = 'doc' | 'search' | 'ai' | 'hot' | 'ranking' | 'roadmap' | 'zotero' | 'matrix' | 'synthesis' | 'experiment' | 'graph'
type PaperView = 'reader' | 'roadmap' | 'pdf'
type RightTab = 'translation' | 'ai' | 'guide' | 'code' | 'note'
type SideTab = 'library' | 'outline' | 'notes' | 'info'
const SIDE_TABS: { id: SideTab; name: string; icon: GlyphName }[] = [
  { id: 'library', name: 'Library', icon: 'library' },
  { id: 'outline', name: 'Outline', icon: 'outline' },
  { id: 'notes', name: 'Annotation', icon: 'marker' },
  { id: 'info', name: 'Info', icon: 'info' },
]
const RIGHT_TAB_ICON: Record<RightTab, GlyphName> = { translation: 'translate', ai: 'spark', guide: 'guide', code: 'code', note: 'file' }
const RIGHT_TAB_ROLE: Record<RightTab, Role> = { translation: 'translate', ai: 'ask', guide: 'guide', code: 'code', note: 'ask' }
const RIGHT_TAB_LABEL: Record<RightTab, string> = { translation: 'Translation', ai: 'AI', guide: 'Guide', code: 'Code', note: 'Note' }
const WORKSPACE_KEY = 'readdikulus.workspace.v1'
const AI_CHAT_KEY = 'readdikulus.aiChat.v1'

/** A tab: what the main area shows, with its own paper, optional split companion paper, search and roadmap. */
type Tab = {
  id: number
  view: View
  paperView: PaperView
  docId: string | null
  title: string
  splitOpen?: boolean
  splitDocId?: string | null
  roadmapSeed?: { docId: string; seedTitle: string } | null
  search: SearchState | null
  roadmap: RoadmapState | null
  /** Opened by a single click: the next paper opened this way replaces it, until it is kept. */
  preview?: boolean
  /** Kept at the left of the strip in a compact form and never replaced. */
  pinned?: boolean
}

let tabSeq = 0

/** A paper fetched and translated in a background tab; `docId` is set once it is in the library. */
type Job = { tab: number; docId: string | null; lang: Lang; done: number; total: number }

/** Keep arXiv requests from the app at least this far apart (the Rust side uses the same gap). */
const ARXIV_GAP = 1100
const blankTab = (docId: string | null = null, title = ''): Tab => ({
  id: ++tabSeq,
  view: docId ? 'doc' : 'zotero',
  paperView: defaultView(),
  docId,
  title,
  splitOpen: false,
  splitDocId: null,
  roadmapSeed: null,
  search: null,
  roadmap: null,
})

const RECENT_KEY = 'openpaper.recent'
function loadRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

const inTauri = '__TAURI_INTERNALS__' in window
// On macOS the app menu owns ⌘T and ⌘W (src-tauri/src/main.rs) and sends them as a `menu` event.
const nativeMenu = isMac && inTauri

/** Always-on unified top tab strip: sits inside the top bar across the paper area. */
function TabStrip({
  tabs,
  active,
  busy,
  label,
  splitLabel,
  onPick,
  onClose,
  onNew,
  onReorder,
  onKeep,
  onPin,
  onDetach,
  onCloseOthers,
}: {
  tabs: Tab[]
  active: number
  busy: Set<number>
  label: (tab: Tab) => string
  splitLabel: (tab: Tab) => string | null
  onPick: (id: number) => void
  onClose: (id: number) => void
  onNew: () => void
  onReorder: (fromId: number, toIndex: number) => void
  onKeep: (id: number) => void
  onPin: (id: number) => void
  onDetach: ((id: number) => void) | null
  onCloseOthers: (id: number) => void
}) {
  useT()
  const stripRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null)
  const [tearing, setTearing] = useState<number | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  // With more tabs than fit, the strip scrolls: the one being read stays in sight.
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const show = () => strip.querySelector(`[data-tab-id="${active}"]`)?.parentElement?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    show()
    const watch = new ResizeObserver(show)
    watch.observe(strip)
    return () => watch.disconnect()
  }, [active, tabs.length])
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dropIdx, setDropIdx] = useState<number | null>(null)
  const didDragRef = useRef(false)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

  const startTabDrag = (id: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement | null)?.closest('.tab-x')) return
    const canReorder = tabsRef.current.length > 1
    const tab = tabsRef.current.find(x => x.id === id)
    // Dragging a paper tab well below the strip moves it into its own window.
    const canTear = !!onDetach && !!tab?.docId && tab.view === 'doc'
    if (!canReorder && !canTear) return
    const startX = e.clientX
    const startY = e.clientY
    let dragging = false
    let tear = false
    let latestDrop: number | null = null

    const calcDropIdx = (clientX: number) => {
      const container = stripRef.current
      if (!container) return 0
      const els = Array.from(container.querySelectorAll<HTMLElement>('.tab[data-tab-id]'))
      for (let i = 0; i < els.length; i++) {
        const r = els[i]!.getBoundingClientRect()
        if (clientX < r.left + r.width / 2) return i
      }
      return els.length
    }

    const onMove = (ev: PointerEvent) => {
      const nextTear = canTear && ev.clientY - startY > 70
      if (nextTear !== tear) {
        tear = nextTear
        setTearing(tear ? id : null)
      }
      if (!canReorder) return
      if (!dragging && Math.abs(ev.clientX - startX) < 6) return
      if (!dragging) {
        dragging = true
        didDragRef.current = true
        setDraggingId(id)
        document.body.classList.add('rail-dragging')
      }
      latestDrop = calcDropIdx(ev.clientX)
      setDropIdx(latestDrop)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('rail-dragging')
      setTearing(null)
      if (tear && onDetach) {
        didDragRef.current = true
        onDetach(id)
        window.setTimeout(() => {
          didDragRef.current = false
        }, 0)
      } else if (dragging && latestDrop !== null) {
        onReorder(id, latestDrop)
        window.setTimeout(() => {
          didDragRef.current = false
        }, 0)
      }
      setDraggingId(null)
      setDropIdx(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  return (
    <div
      ref={stripRef}
      className="tabs-inline"
      role="tablist"
      aria-label={t('Tabs')}
      data-tauri-drag-region
      onDoubleClick={e => {
        if (e.target === e.currentTarget) onNew()
      }}
      onWheel={e => {
        // A mouse wheel only turns one way.
        if (!e.deltaX && e.deltaY) e.currentTarget.scrollLeft += e.deltaY
      }}
    >
      {tabs.map((tab, idx) => {
        const rightTitle = splitLabel(tab)
        const isSplitTab = !!rightTitle
        const isDragging = draggingId === tab.id
        const showDropBefore = draggingId !== null && dropIdx === idx
        return (
          <div key={tab.id} className="tab-slot">
            {showDropBefore && <span className="tab-drop-line" aria-hidden="true" />}
            <div
              data-tab-id={tab.id}
              data-tauri-drag-region="false"
              className={`tab${tab.id === active ? ' active' : ''}${tab.view === 'zotero' ? ' is-zotero' : ''}${isSplitTab ? ' is-split' : ''}${isDragging ? ' dragging' : ''}${tab.preview ? ' is-preview' : ''}${tab.pinned ? ' is-pinned' : ''}${tearing === tab.id ? ' tearing' : ''}`}
              onPointerDown={e => startTabDrag(tab.id, e)}
              onAuxClick={e => e.button === 1 && tabs.length > 1 && !tab.pinned && onClose(tab.id)}
              onDoubleClick={() => tab.preview && onKeep(tab.id)}
              onContextMenu={e => {
                e.preventDefault()
                setMenu({ id: tab.id, x: e.clientX, y: e.clientY })
              }}
            >
              <button
                className={`tab-pick${isSplitTab ? ' is-split-pick' : ''}`}
                role="tab"
                aria-selected={tab.id === active}
                onClick={() => {
                  if (didDragRef.current) return
                  onPick(tab.id)
                }}
                title={isSplitTab ? `${label(tab)}  |  ${rightTitle}` : label(tab)}
              >
                {isSplitTab ? (
                  <>
                    <span className="tab-half left">
                      {busy.has(tab.id) && <span className="working-spin" aria-hidden="true" />}
                      <span className="tab-t">{label(tab)}</span>
                    </span>
                    <span className="tab-split-div" aria-hidden="true" />
                    <span className="tab-half right">
                      <span className="tab-t">{rightTitle}</span>
                    </span>
                  </>
                ) : (
                  <>
                    {busy.has(tab.id) ? (
                      <span className="working-spin" aria-hidden="true" />
                    ) : tab.view === 'zotero' ? (
                      <ZoteroIcon size={13} />
                    ) : tab.pinned ? (
                      <svg className="tab-pin-ic" width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <path d="M10.2 1.6 14.4 5.8l-1.3.6-2.6 2.6.3 3.2-1.4 1.4-2.8-2.8-3.7 3.7-.8-.8 3.7-3.7L3 7.2l1.4-1.4 3.2.3 2.6-2.6z" />
                      </svg>
                    ) : null}
                    <span className="tab-t">{label(tab)}</span>
                  </>
                )}
              </button>
              {tabs.length > 1 && !tab.pinned && (
                <button
                  className="tab-x"
                  onClick={() => onClose(tab.id)}
                  title={t('Close tab ({shortcut})', { shortcut: shortcut('W') })}
                  aria-label={t('Close tab')}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {draggingId !== null && dropIdx === tabs.length && <span className="tab-drop-line" aria-hidden="true" />}
      <button className="tab-new" onClick={onNew} title={t('New tab ({shortcut})', { shortcut: shortcut('T') })} aria-label={t('New tab')}>
        <PlusIcon size={14} />
      </button>
      {menu &&
        (() => {
          const tab = tabs.find(x => x.id === menu.id)
          if (!tab) return null
          const item = (labelText: string, run: () => void, hint?: string, disabled = false) => (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              disabled={disabled}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => {
                setMenu(null)
                run()
              }}
            >
              <span>{labelText}</span>
              {hint && <kbd>{hint}</kbd>}
            </button>
          )
          return (
            <div className="ctx-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 230), top: menu.y + 4 }}>
              {tab.preview && item(t('Keep open'), () => onKeep(tab.id))}
              {item(tab.pinned ? t('Unpin tab') : t('Pin tab'), () => onPin(tab.id), shortcutFor('togglePinTab'))}
              {onDetach && item(t('Move to new window'), () => onDetach(tab.id), shortcutFor('detachTab'), !(tab.docId && tab.view === 'doc'))}
              <div className="ctx-sep" />
              {item(t('Close other tabs'), () => onCloseOthers(tab.id), undefined, tabs.length < 2)}
              {item(t('Close tab'), () => onClose(tab.id), shortcut('W'), tabs.length < 2 || !!tab.pinned)}
            </div>
          )
        })()}
    </div>
  )
}

/** Translate (or Retranslate in the new style) → pick a faithful translation or an easy explanation. */
function StartMenu({ label, title, onPick }: { label: string; title?: string; onPick: (mode: Mode) => void }) {
  useT()
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const openMenu = menuPos !== null
  useEffect(() => {
    if (!openMenu) return
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setMenuPos(null)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenuPos(null)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [openMenu])
  const toggle = () => {
    if (openMenu) {
      setMenuPos(null)
      return
    }
    const rect = box.current?.getBoundingClientRect()
    if (!rect) return
    const half = 116
    const left = Math.max(half + 8, Math.min(window.innerWidth - half - 8, rect.left + rect.width / 2))
    setMenuPos({ left, bottom: window.innerHeight - rect.top + 10 })
  }
  const pick = (m: Mode) => {
    setMenuPos(null)
    onPick(m)
  }
  return (
    <div className="start" ref={box}>
      <button className="primary" onClick={toggle} aria-haspopup="menu" aria-expanded={openMenu} title={title}>
        <span>{label}</span>
        <ChevronDownIcon size={12} className="caret" />
      </button>
      {menuPos && (
        <div
          className="start-menu start-menu-fixed"
          role="menu"
          style={{ left: `${menuPos.left}px`, bottom: `${menuPos.bottom}px` }}
        >
          <button role="menuitem" onClick={() => pick('plain')}>
            <b>{t('Translate')}</b>
            <span>{t('Faithful, sentence by sentence')}</span>
          </button>
          <button role="menuitem" onClick={() => pick('easy')}>
            <b>{t('Make easy version')}</b>
            <span>{t('Hard terms in plain words')}</span>
          </button>
        </div>
      )}
    </div>
  )
}

export function App() {
  useT()
  const [papers, setPapers] = useState<Meta[]>([])
  const [recentIds, setRecentIds] = useState<string[]>(loadRecent)
  const recordRecent = useCallback((id: string) => {
    setRecentIds(prev => {
      const next = [id, ...prev.filter(x => x !== id)].slice(0, 60)
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      } catch {
        /* ignore quota errors */
      }
      return next
    })
  }, [])
  const [tabState, setTabState] = useState(() => {
    if (DETACHED) {
      const only = blankTab(DETACHED.docId, DETACHED.title)
      return { tabs: [only], active: only.id }
    }
    try {
      const raw = JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? 'null') as {
        tabs?: {
          view?: View
          docId?: string | null
          title?: string
          /** An earlier version also had `artifact`. */
          paperView?: PaperView | 'artifact'
          splitOpen?: boolean
          splitDocId?: string | null
          roadmapSeed?: { docId: string; seedTitle: string } | null
          pinned?: boolean
        }[]
        activeIndex?: number
      } | null
      if (raw?.tabs && Array.isArray(raw.tabs) && raw.tabs.length > 0) {
        const pdfIsNew = pdfDefaultIsNew()
        const restored = raw.tabs.slice(0, 12).map(t => ({
          ...blankTab(t.docId ?? null, t.title ?? ''),
          view:
            t.view === 'roadmap' && !t.roadmapSeed
              ? t.docId
                ? 'doc'
                : 'zotero'
              : !ENABLE_RESEARCH_WORKSPACES && (t.view === 'matrix' || t.view === 'synthesis' || t.view === 'experiment')
                ? t.docId
                  ? 'doc'
                  : 'zotero'
                : t.view && t.view !== 'search'
                  ? t.view
                  : t.docId
                    ? 'doc'
                    : 'zotero',
          paperView: !t.paperView || t.paperView === 'artifact' || (pdfIsNew && t.paperView === 'reader' && !t.splitOpen) ? defaultView() : t.paperView,
          splitOpen: !!t.splitOpen,
          splitDocId: t.splitDocId ?? null,
          roadmapSeed: t.roadmapSeed ?? null,
          pinned: !!t.pinned,
        }))
        const idx = Math.max(0, Math.min(restored.length - 1, raw.activeIndex ?? 0))
        return { tabs: restored, active: restored[idx]!.id }
      }
    } catch {
      /* ignore corrupted workspace storage */
    }
    const first = blankTab()
    return { tabs: [first], active: first.id }
  })
  const [splitPct, setSplitPct] = useState(() => stored('readdikulus.splitPct', 50, 25, 75))
  const [splitColsL, setSplitColsL] = useState<SplitCol>('en')
  const splitStageRef = useRef<HTMLDivElement>(null)
  // The window width, so the inspector never squeezes the paper below a readable width.
  const [winW, setWinW] = useState(() => window.innerWidth)
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const [docResources, setDocResources] = useState<PaperResource[]>([])
  const tab = tabState.tabs.find(x => x.id === tabState.active) ?? tabState.tabs[0]!
  const activeTab = useRef(tab.id)
  activeTab.current = tab.id
  const tabsRef = useRef(tabState.tabs)
  tabsRef.current = tabState.tabs
  const patchTab = useCallback(
    (id: number, f: (tab: Tab) => Partial<Tab>) => setTabState(s => ({ ...s, tabs: s.tabs.map(x => (x.id === id ? { ...x, ...f(x) } : x)) })),
    []
  )
  const { view, search, roadmap } = tab
  // Papers whose PDF can't be had: they open as text, unless the PDF is asked for again.
  const [noPdf, setNoPdf] = useState<ReadonlySet<string>>(new Set())
  const askedForPdf = useRef(new Set<string>())
  const paperView: PaperView = tab.paperView === 'pdf' && !tab.splitOpen && tab.docId && noPdf.has(tab.docId) ? 'reader' : tab.paperView
  const splitOpen = !!tab.splitOpen
  const setSplitOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      patchTab(activeTab.current, cur => {
        const val = typeof next === 'function' ? next(!!cur.splitOpen) : next
        return { splitOpen: val }
      })
    },
    [patchTab]
  )
  const setSplitDocId = useCallback(
    (id: string | null) => {
      patchTab(activeTab.current, () => ({ splitDocId: id }))
    },
    [patchTab]
  )
  /**
   * Shows a workspace view (search, graph, hot papers …) in its own tab: the one already open, or a
   * new one beside the current tab. A paper is never replaced by it. Returns the tab's id.
   */
  const openView = (v: Exclude<View, 'doc'>): number => {
    const at = tabsRef.current.find(x => x.id === activeTab.current)
    if (at?.view === v) return at.id
    const existing = tabsRef.current.find(x => x.view === v)
    if (existing) {
      pickTab(existing.id)
      return existing.id
    }
    const next = { ...blankTab(null, ''), view: v }
    setTabState(s => {
      const tabs = [...s.tabs]
      tabs.splice(tabs.findIndex(x => x.id === s.active) + 1, 0, next)
      return { tabs, active: next.id }
    })
    return next.id
  }
  const setView = (v: View) => (v === 'doc' ? patchTab(activeTab.current, () => ({ view: v })) : void openView(v))
  const setPaperView = useCallback((pv: PaperView) => patchTab(activeTab.current, () => ({ paperView: pv })), [patchTab])
  /** Leaves the roadmap for the paper itself; the PDF and the text both stay as they are. */
  const showPaper = useCallback(
    () => patchTab(activeTab.current, x => (x.paperView === 'pdf' || x.paperView === 'reader' ? {} : { paperView: defaultView() })),
    [patchTab]
  )
  const [pdfReload, setPdfReload] = useState(0)
  const [pdfReloadR, setPdfReloadR] = useState(0)
  /** In split view: each side shows its PDF, or that paper's translation. */
  const [splitPdf, setSplitPdf] = useState({ left: true, right: true })
  const setSearchIn = (id: number, f: (prev: SearchState | null) => SearchState | null) => patchTab(id, x => ({ search: f(x.search) }))
  const setRoadmapIn = (id: number, f: (prev: RoadmapState | null) => RoadmapState | null) => patchTab(id, x => ({ roadmap: f(x.roadmap) }))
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
  /** The import field keeps its own text: typing in it must not redraw the whole window. */
  const importField = useRef<HTMLInputElement>(null)
  const importText = useRef('')
  const clearImport = () => {
    importText.current = ''
    if (importField.current) importField.current.value = ''
  }
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [chat, setChat] = useState<ChatState>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(AI_CHAT_KEY) ?? 'null') as {
        messages?: ChatState['messages']
      } | null
      if (raw?.messages && Array.isArray(raw.messages)) {
        return { messages: raw.messages.slice(-80), loading: false }
      }
    } catch {
      /* ignore corrupted chat storage */
    }
    return { messages: [], loading: false }
  })
  const [aiMode, setAiMode] = useState<AiMode>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(AI_CHAT_KEY) ?? 'null') as { mode?: AiMode } | null
      return raw?.mode === 'roadmap' ? 'roadmap' : 'search'
    } catch {
      return 'search'
    }
  })
  const [savedRoadmaps, setSavedRoadmaps] = useState<SavedRoadmapSummary[]>([])
  const aiChatHydratedRef = useRef(false)
  useEffect(() => {
    let alive = true
    api
      .aiChatLoad()
      .then(raw => {
        if (!alive) return
        aiChatHydratedRef.current = true
        if (!raw) return
        try {
          const parsed = JSON.parse(raw) as { messages?: ChatState['messages']; mode?: AiMode }
          if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
            setChat(cur => (cur.messages.length === 0 ? { messages: parsed.messages!.slice(-80), loading: false } : cur))
          }
          if (parsed.mode === 'roadmap' || parsed.mode === 'search') {
            setAiMode(cur => (cur === 'search' && parsed.mode === 'roadmap' ? 'roadmap' : cur))
          }
        } catch {
          /* ignore */
        }
      })
      .catch(() => {
        aiChatHydratedRef.current = true
      })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (chat.loading) return
    const payload = JSON.stringify({
      mode: aiMode,
      messages: chat.messages.filter(m => m.role !== 'error').slice(-80),
    })
    try {
      localStorage.setItem(AI_CHAT_KEY, payload)
    } catch {
      /* ignore */
    }
    if (aiChatHydratedRef.current) {
      void api.aiChatSave(payload).catch(() => {})
    }
  }, [chat.messages, chat.loading, aiMode])
  // Papers picked from search, AI search or a roadmap that are being fetched or translated in a background
  // tab, by arXiv ID. The list stays where it is, so several can be started one after another.
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs
  const arxivQueue = useRef<Promise<unknown>>(Promise.resolve())
  const lastArxiv = useRef(0)
  const [langs, setLangs] = useState<Language[]>([])
  const [lang, setLang] = useState<Lang>(() => localStorage.getItem(LANG_KEY) ?? 'ko')
  useEffect(() => {
    api
      .languages()
      .then(list => {
        setLangs(list)
        setLang(pickLang(list, localStorage.getItem(LANG_KEY)))
      })
      .catch(() => {})
  }, [])
  // The interface follows the translation language.
  useLayoutEffect(() => void setUiLang(lang), [lang])
  // Read inside `open` after its awaits, so a paper that finishes importing opens in the language picked meanwhile.
  const langRef = useRef(lang)
  langRef.current = lang
  const changeLang = (next: Lang) => {
    localStorage.setItem(LANG_KEY, next)
    setLang(next)
  }
  // Which columns the reader shows: both side by side, or only one of them.
  const [cols, setColsState] = useState<Cols>(() => {
    const v = localStorage.getItem('openpaper.cols')
    return v === 'en' || v === 'tr' ? v : 'both'
  })
  const setCols = (c: Cols) => {
    localStorage.setItem('openpaper.cols', c)
    setColsState(c)
  }
  // Text size of the paper (⌘+ / ⌘− / ⌘0, Ctrl on Windows): one point at a time.
  const [zoom, setZoomState] = useState(() => stored(ZOOM_KEY, 1, ZOOM_MIN, ZOOM_MAX))
  const { sideFont } = useAppearance()
  const update = useUpdate()
  useEffect(() => (DETACHED ? undefined : watchForUpdates()), [])
  /** Which size the badge in the top bar tells, after a zoom key. */
  const [zoomShown, setZoomShown] = useState<{ n: number; side: boolean } | null>(null)
  const setZoom = (f: (z: number) => number) =>
    setZoomState(z => {
      const next = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, f(z))) * 1e4) / 1e4
      localStorage.setItem(ZOOM_KEY, String(next))
      return next
    })
  const [swapped, setSwapped] = useState(() => localStorage.getItem('openpaper.swapped') === '1')
  const toggleSwap = () =>
    setSwapped(s => {
      localStorage.setItem('openpaper.swapped', s ? '0' : '1')
      return !s
    })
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
  const zoomable = useRef(false)
  zoomable.current = view === 'doc' && !!doc
  const pdfShown = useRef(false)
  /** Whether a paper opened in this tab will show as its PDF. */
  const pdfNext = useRef<(id: string) => boolean>(() => false)
  pdfNext.current = id => (tabsRef.current.find(x => x.id === activeTab.current)?.paperView ?? defaultView()) === 'pdf' && !noPdf.has(id)
  // The PDF engine is ready before the first paper is.
  useEffect(() => {
    const timer = window.setTimeout(() => void Promise.all([loadPdfViewer(), import('./pdfjs').then(async m => m.prepareWorker((await m.loadPdfjs()).core))]).catch(() => {}), 50)
    return () => window.clearTimeout(timer)
  }, [])
  /** A PDF is on screen, alone or in split view, for the zoom keys. */
  const pdfZooms = useRef(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!modKey(e) || e.altKey || !zoomable.current) return
      // By physical key, so ⌘+ works with or without Shift and with any input source; the numpad too.
      const step = e.code === 'Equal' || e.code === 'NumpadAdd' ? 1 : e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1 : e.code === 'Digit0' || e.code === 'Numpad0' ? 0 : null
      if (step === null) return
      e.preventDefault()
      // In the PDF view they zoom the pages, or the text of a sidebar while the pointer is over it.
      const side = !!document.querySelector('.tr-shell:hover, .side:hover')
      if (side) {
        setAppearance({ sideFont: step === 0 ? 1 : stepPt('side', appearance().sideFont, step) })
        setZoomShown(z => ({ n: (z?.n ?? 0) + 1, side }))
        return
      }
      if (pdfZooms.current && !document.querySelector('.split-scroll-pane:not(.is-pdf):hover')) {
        window.dispatchEvent(new CustomEvent(PDF_ZOOM_EVENT, { detail: step }))
        return
      }
      setZoom(z => (step === 0 ? 1 : stepPt('html', z, step)))
      setZoomShown(z => ({ n: (z?.n ?? 0) + 1, side }))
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
  const openSeq = useRef(0)
  const restoredFigsRef = useRef<Set<string>>(new Set())
  /** Paper ID whose tab was just created and should auto-start translation when activated. */
  const pendingAutoTranslate = useRef<string | null>(null)
  /** The `open` call still in progress, so a language change can redo it in the new language. */
  const opening = useRef<{ id: string; start: boolean | 'redo'; want?: Mode; stay: boolean } | null>(null)
  // Per tab, so a search or roadmap still running in a tab that is not on screen lands there.
  const searchSeq = useRef(new Map<number, number>())
  // Questions are about the paper on screen; in Split Mode with two papers, AI answers about both together.
  const shownDoc = view === 'doc' ? doc : null
  const inSplit = splitOpen && view === 'doc' && !!doc
  /** One paper's PDF is on screen. */
  const inPdf = view === 'doc' && !!doc && !inSplit && paperView === 'pdf'
  pdfShown.current = inPdf
  const scheduleSyncRef = useRef<(docId: string) => void>(() => {})
  const onSecondaryAnnotationEdit = useCallback((id: string) => scheduleSyncRef.current(id), [])
  const secondary = useSecondaryPaper(inSplit, doc?.id ?? null, tab.splitDocId ?? null, setSplitDocId, papers, lang, onSecondaryAnnotationEdit)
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
      void secondary.loadRoadmap(false)
    }
  }, [inSplit, paperView, secondary.docId, secondary.roadmap?.docId, secondary.loadRoadmap])
  const splitCompareContext = useMemo<CompareRequestPaper[] | null>(() => {
    if (!inSplit || !shownDoc || !secondary.doc) return null
    return [
      { id: shownDoc.id, title: shownDoc.title, authors: [], year: '', venue: '', doi: '', url: shownDoc.source },
      { id: secondary.doc.id, title: secondary.doc.title, authors: [], year: '', venue: '', doi: '', url: secondary.doc.source },
    ]
  }, [inSplit, shownDoc, secondary.doc])
  const assistant = useAsk(shownDoc?.id ?? null, lang, splitCompareContext)
  // "Ask" on a figure, table or equation in the reader: explain it in the AI chat.
  const assistantRef = useRef(assistant)
  assistantRef.current = assistant
  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<AskBlockDetail>).detail
      if (!d?.question) return
      if (!d.images?.length) return assistantRef.current.send(d.question, d.quote || null)
      void prepareImages(d.images).then(imgs => assistantRef.current.send(d.question, d.quote || null, imgs))
    }
    window.addEventListener(ASK_BLOCK_EVENT, onAsk)
    return () => window.removeEventListener(ASK_BLOCK_EVENT, onAsk)
  }, [])

  const refreshList = useCallback(() => api.list().then(setPapers).catch(() => {}), [])
  useEffect(() => void refreshList(), [refreshList])

  // Translation and AI search need a working model backend (Claude Code by default); say so up
  // front instead of on first use.
  const [llms, setLlms] = useState<Partial<Record<RoleOrMain, LlmStatus>>>({})
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null)
  const [settingsPrompt, setSettingsPrompt] = useState<PromptId>('translation')
  const [promptFeedbackTarget, setPromptFeedbackTarget] = useState<'left' | 'right' | null>(null)
  const openPromptSettings = useCallback((id: PromptId) => {
    setSettingsPrompt(id)
    setSettingsTab('prompts')
  }, [])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [dismissedStatusErr, setDismissedStatusErr] = useState<string | null>(null)
  useEffect(() => {
    if (!inTauri) return
    void api.setWindowAppearance(initialTheme() === 'dark').catch(() => {})
  }, [])
  const checkLlm = useCallback(() => void api.llmStatuses().then(setLlms).catch(() => {}), [])
  useEffect(() => {
    void checkLlm()
    window.addEventListener('focus', checkLlm)
    return () => window.removeEventListener('focus', checkLlm)
  }, [checkLlm])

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
  const [activeTags, setActiveTags] = useState<string[]>([])
  const [tagColors, setTagColors] = useState<Record<string, string>>(loadTagColors)
  const [addingZotero, setAddingZotero] = useState<Set<string>>(() => new Set())
  const [addedZotero, setAddedZotero] = useState<Set<string>>(() => new Set())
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
  const zoteroConnected = !!zoteroConfig?.keyHint && !!zoteroConfig.settings.userId
  // Papers opened to read but never saved to Zotero ("Not in Zotero" in the library sidebar).
  const localOnly = useMemo(() => localOnlyPapers(papers, allZoteroItems), [papers, allZoteroItems])
  const zoteroAutoSyncRef = useRef(true)
  zoteroAutoSyncRef.current = zoteroConnected && zoteroConfig.settings.autoSync
  const papersSyncedRef = useRef<(done: PendingSync) => void>(() => {})
  const offlineQueue = useZoteroSync({
    // One window does it for all.
    connected: zoteroConnected && !DETACHED,
    marks: zoteroAutoSyncRef.current,
    onLibrary: useCallback(() => setZoteroRefresh(n => n + 1), []),
    onPapers: useCallback((done: PendingSync) => papersSyncedRef.current(done), []),
  })

  // Auto-open the 3-step setup wizard only on a genuine fresh install (never for existing users).
  useEffect(() => {
    if (localStorage.getItem(ONBOARDED_KEY)) return
    let live = true
    void Promise.all([api.list().catch(() => null), api.zoteroConfig().catch(() => null)]).then(([list, zcfg]) => {
      if (!live) return
      const hasPapers = (list?.length ?? 0) > 0
      const hasZotero = !!zcfg?.keyHint && !!zcfg.settings.userId
      if (hasPapers || hasZotero) {
        localStorage.setItem(ONBOARDED_KEY, '1')
      } else {
        setOnboardingOpen(true)
      }
    })
    return () => {
      live = false
    }
  }, [])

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

  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const annotationsRef = useRef<Annotation[]>(annotations)
  annotationsRef.current = annotations
  // Tags already used, in the library and on annotations, are suggested wherever one is typed.
  const [annTags, setAnnTags] = useState<string[][]>([])
  useEffect(() => {
    void api.annotationTags().then(setAnnTags).catch(() => {})
  }, [])
  useEffect(() => {
    // Those on annotations first: the library's are often keywords that came with the papers.
    setKnownTags(withTags(rankTags([...annTags, ...annotations.map(a => a.tags)]), rankTags(allZoteroItems.map(it => it.tags))))
  }, [annTags, allZoteroItems, annotations])
  const viewRef = useRef<View>(view)
  viewRef.current = view
  type AnnFingerprint = {
    dateAdded: string
    text: string
    annotationType: Annotation['annotationType']
    comment: string
    unitId?: number
    sentenceIndex?: number
    startOffset?: number
    endOffset?: number
  }
  type AnnUndoEntry =
    | { docId: string; op: 'create'; annId: string; fp: AnnFingerprint }
    | { docId: string; op: 'update'; annId: string; fp: AnnFingerprint; prev: UpdateAnnotationInput }
    | { docId: string; op: 'delete'; snapshot: Annotation }
  const annUndoRef = useRef<AnnUndoEntry[]>([])
  const annUndoBusyRef = useRef(false)
  const lastUndoAtRef = useRef(0)
  // One waiting upload per paper, so opening another paper never drops the last one's.
  const syncTimersRef = useRef(new Map<string, number>())
  const [annUndoToast, setAnnUndoToast] = useState<string | null>(null)
  const annUndoTimerRef = useRef<number | null>(null)
  const flashAnnUndo = useCallback((msg: string) => {
    setAnnUndoToast(msg)
    if (annUndoTimerRef.current !== null) window.clearTimeout(annUndoTimerRef.current)
    annUndoTimerRef.current = window.setTimeout(() => {
      setAnnUndoToast(null)
      annUndoTimerRef.current = null
    }, msg.length > 40 ? 4500 : 1800)
  }, [])
  const makeFp = (a: Annotation): AnnFingerprint => ({
    dateAdded: a.dateAdded,
    text: a.text,
    annotationType: a.annotationType,
    comment: a.comment,
    unitId: a.anchor?.unitId,
    sentenceIndex: a.anchor?.sentenceIndex,
    startOffset: a.anchor?.startOffset,
    endOffset: a.anchor?.endOffset,
  })
  const matchAnnByFp = (list: Annotation[], id: string, fp: AnnFingerprint): Annotation | undefined => {
    const exact = list.find(a => a.id === id)
    if (exact) return exact
    // Zotero sync rewrites `ann.id` from `local-...` to the Zotero item key and keeps the old one.
    const renamed = list.find(a => a.localId === id)
    if (renamed) return renamed
    return (
      list.find(
        a =>
          a.annotationType === fp.annotationType &&
          a.text === fp.text &&
          fp.unitId !== undefined &&
          a.anchor?.unitId === fp.unitId &&
          a.anchor?.sentenceIndex === fp.sentenceIndex &&
          a.anchor?.startOffset === fp.startOffset &&
          a.anchor?.endOffset === fp.endOffset
      ) ||
      list.find(a => a.dateAdded === fp.dateAdded && a.annotationType === fp.annotationType && a.text === fp.text) ||
      list.find(a => a.annotationType === fp.annotationType && a.text === fp.text && a.comment === fp.comment)
    )
  }
  const [paperNotes, setPaperNotes] = useState<PaperNote[]>([])
  /** Counts the notes saved or deleted: a list read before one of them is out of date. */
  const noteEdits = useRef(0)
  /** Shows the paper's notes as they are on this Mac now. */
  const showNotes = useCallback(async (docId: string) => {
    for (let seen = -1; seen !== noteEdits.current; ) {
      seen = noteEdits.current
      const notes = await api.paperNotesList(docId)
      if (loadedRef.current?.id !== docId) return
      if (seen === noteEdits.current) setPaperNotes(notes)
    }
  }, [])
  const [zoteroLink, setZoteroLink] = useState<ZoteroLink | null>(null)
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null)
  const [jumpTo, setJumpTo] = useState<{ id: string; seq: number } | null>(null)
  const pendingJumpRef = useRef<{ docId: string; target: string } | null>(null)
  const [cmdOpen, setCmdOpen] = useState(false)
  // IDE workspace chrome: focus mode, quick open, bottom panel, reading board, outline explorer.
  const [zen, setZen] = useState(false)
  const [quickOpen, setQuickOpen] = useState<'files' | 'symbols' | null>(null)
  const [bottomOpen, setBottomOpen] = useState(false)
  const [bottomTab, setBottomTab] = useState<BottomTab>('problems')
  const [bottomH, setBottomH] = useState(() => stored(BOTTOM_H_KEY, 240, 140, 640))
  const [boardOpen, setBoardOpen] = useState(false)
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
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem('readdikulus.trPanel') !== '0')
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
  /** What the AI on screen does, so the model in the top bar is the one that answers there. */
  const aiRole: Role =
    dockChat || aiSide
      ? 'ask'
      : view === 'doc'
        ? rightShown
          ? RIGHT_TAB_ROLE[rightTabNow]
          : paperView === 'roadmap'
            ? 'guide'
            : 'ask'
        : view === 'zotero'
          ? 'ask'
          : 'research'
  /** A role without a model of its own uses the main one. */
  const llmKey: RoleOrMain = llms[aiRole] ? aiRole : ''
  const llm = llms[llmKey] ?? null
  const askLlm = llms.ask ?? llms[''] ?? null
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
  const jumpInPaper = (target: string) => {
    showPaper()
    setJumpTo(prev => ({ id: target, seq: (prev?.seq ?? 0) + 1 }))
  }
  const stepKeySentence = useRef<(by: 1 | -1) => void>(() => {})
  stepKeySentence.current = by => {
    const to = view === 'doc' && doc && stepGuide(doc.id, lang, by)
    if (to) jumpInPaper(to)
  }
  const sideWNow = Math.min(sideW, sideMaxFor(winW, rightShown ? TR_SIDE_MIN : 0))
  /** Room for the PDF and the translation together. */
  const paperW = winW - 60 - (sideHidden ? 0 : sideWNow)
  const trMax = Math.max(TR_SIDE_MIN, Math.min(Math.round(winW / 2), paperW - (inSplit ? 2 * 240 : PAPER_BESIDE_MIN_W)))
  const trWShown = Math.min(Math.max(trSideW, TR_SIDE_MIN), trMax)
  const [activeBlock, setActiveBlock] = useState<number | null>(null)
  const [customLayouts, setCustomLayouts] = useState<LayoutPreset[]>(loadCustomLayouts)
  const togglePinRef = useRef<(id: number) => void>(() => {})
  const keepTabRef = useRef<(id: number) => void>(() => {})
  const detachTabRef = useRef<(id: number) => void>(() => {})
  const [comparePapers, setComparePapers] = useState<CompareRequestPaper[] | null>(null)
  const [glossaryTarget, setGlossaryTarget] = useState<'left' | 'right' | null>(null)
  const [linkCopied, setLinkCopied] = useState(false)
  const [tocDepth, setTocDepth] = useState<number>(() => {
    const v = Number(localStorage.getItem('readdikulus.tocDepth'))
    return v === 1 || v === 2 || v === 3 ? v : 3
  })
  const changeTocDepth = useCallback((d: number) => {
    const clamped = d === 1 || d === 2 || d === 3 ? d : 3
    setTocDepth(clamped)
    localStorage.setItem('readdikulus.tocDepth', String(clamped))
  }, [])
  const [addZoteroReq, setAddZoteroReq] = useState<
    | { kind: 'hit'; hit: Hit; onError: (msg: string) => void }
    | { kind: 'pdf' }
    | { kind: 'input'; raw: string }
    | null
  >(null)
  const [annSyncing, setAnnSyncing] = useState(false)
  const [annSyncNotice, setAnnSyncNotice] = useState<string | null>(null)
  const [annSyncError, setAnnSyncError] = useState<string | null>(null)
  const annSeq = useRef(0)
  const annMutSeqRef = useRef(0)

  const syncingCount = useRef(0)
  const lastSyncAt = useRef(new Map<string, number>())
  const syncNotesRef = useRef<(docId: string) => Promise<void>>(async () => {})
  const applySecondaryAnnotations = secondary.applyAnnotations

  /** Shows a list read from disk: an uploaded annotation has a new id by then, so the selection follows it. */
  const showAnnotations = useCallback(
    (docId: string, list: Annotation[]) => {
      applySecondaryAnnotations(docId, list)
      if (loadedRef.current?.id !== docId) return
      setAnnotations(list)
      setSelectedAnnId(cur => {
        if (!cur || list.some(a => a.id === cur)) return cur
        return list.find(a => a.localId === cur)?.id ?? null
      })
    },
    [applySecondaryAnnotations]
  )

  const syncAnnotations = useCallback(
    async (docId: string, silent = false): Promise<string> => {
      syncingCount.current += 1
      setAnnSyncing(true)
      if (!silent) {
        setAnnSyncError(null)
        setAnnSyncNotice(null)
      }
      try {
        let mut = annMutSeqRef.current
        const res = await api.annotationsSync(docId)
        lastSyncAt.current.set(docId, Date.now())
        if (res.pdfChanged) {
          if (loadedRef.current?.id === docId) setPdfReload(n => n + 1)
          else setPdfReloadR(n => n + 1)
        }
        let list = res.annotations
        // Something was edited meanwhile: read again rather than show a list without it.
        while (annMutSeqRef.current !== mut) {
          mut = annMutSeqRef.current
          list = await api.annotationsList(docId)
        }
        showAnnotations(docId, list)
        // The paper's notes go along when asked for by hand; otherwise they are read as the paper opens.
        if (!silent) await syncNotesRef.current(docId)
        const parts: string[] = []
        if (res.pushed > 0) parts.push(t('pushed {n}', { n: res.pushed }))
        if (res.pulled > 0) parts.push(t('pulled {n}', { n: res.pulled }))
        if (res.deleted > 0) parts.push(t('removed {n}', { n: res.deleted }))
        if (res.unplaced > 0) parts.push(t('{n} only here: not found in the PDF', { n: res.unplaced }))
        const notice = parts.length ? t('Synced ({summary})', { summary: parts.join(', ') }) : t('Up to date with Zotero')
        const refused = res.failed > 0 ? t('Zotero refused {n} annotations: {reason}', { n: res.failed, reason: res.error ?? '' }) : null
        if (loadedRef.current?.id === docId) {
          setAnnSyncNotice(notice)
          setAnnSyncError(refused)
        }
        return refused ?? notice
      } catch (e) {
        const text = errorText(e)
        if (loadedRef.current?.id === docId) setAnnSyncError(text)
        return text
      } finally {
        syncingCount.current -= 1
        if (syncingCount.current === 0) setAnnSyncing(false)
      }
    },
    [showAnnotations]
  )

  const shownDocId = shownDoc?.id
  useEffect(() => {
    const seq = ++annSeq.current
    setSelectedAnnId(null)
    setAnnSyncNotice(null)
    setAnnSyncError(null)
    setAnnotations([])
    setPaperNotes([])
    setZoteroLink(null)
    if (!shownDocId) return
    void api
      .annotationsList(shownDocId)
      .then(list => {
        if (seq === annSeq.current) setAnnotations(list)
      })
      .catch(() => {})
    void showNotes(shownDocId)
      .catch(() => {})
      .then(() => syncNotesRef.current(shownDocId))
  }, [shownDocId, showNotes])

  // The Zotero settings can arrive after the paper does, and the paper can be added to Zotero while it is
  // open: look for its Zotero item, and sync, again on each.
  const autoSyncOn = zoteroConnected && !!zoteroConfig?.settings.autoSync
  useEffect(() => {
    if (!shownDocId) return
    let live = true
    void api
      .paperZoteroLink(shownDocId)
      .then(link => {
        if (!live) return
        setZoteroLink(link)
        if (link && autoSyncOn) void syncAnnotations(shownDocId, true)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [shownDocId, autoSyncOn, zoteroRefresh, syncAnnotations])

  // What waited in this paper has gone to Zotero.
  papersSyncedRef.current = done => {
    const id = loadedRef.current?.id
    if (id && done.annotations.includes(id)) {
      const mut = annMutSeqRef.current
      void api.annotationsList(id).then(list => mut === annMutSeqRef.current && showAnnotations(id, list)).catch(() => {})
    }
    if (id && done.notes.includes(id)) void showNotes(id).catch(() => {})
    done.notes.forEach(noteDrafts.tellOthers)
    if (done.keptBoth) flashAnnUndo(t('A note was also changed in Zotero. Both versions are kept.'))
  }

  const syncNotes = useCallback(
    async (docId: string) => {
      try {
        const done = await api.paperNotesSync(docId)
        await showNotes(docId)
        if (done.waiting) syncSoon()
        if (done.keptBoth) flashAnnUndo(t('A note was also changed in Zotero. Both versions are kept.'))
      } catch {
        syncSoon()
      }
    },
    [showNotes, flashAnnUndo]
  )
  syncNotesRef.current = syncNotes
  const noteTimers = useRef(new Map<string, number>())
  /** Notes are saved here while they are written, and go to Zotero once the writing rests. */
  const sendNotes = useCallback((docId: string, delay = 4000) => {
    const timers = noteTimers.current
    window.clearTimeout(timers.get(docId))
    timers.set(
      docId,
      window.setTimeout(() => {
        timers.delete(docId)
        void syncNotesRef.current(docId)
      }, delay)
    )
  }, [])

  // What was being written when the app was closed or stopped, and notes changed in another window.
  useEffect(() => {
    const show = (docId: string) => loadedRef.current?.id === docId && void showNotes(docId).catch(() => {})
    void noteDrafts.recover().then(ids =>
      ids.forEach(id => {
        noteEdits.current++
        show(id)
        sendNotes(id)
      })
    )
    return noteDrafts.onOtherWindow(show)
  }, [showNotes, sendNotes])

  // Coming back to the window, often from Zotero itself: fetch what changed there.
  useEffect(() => {
    if (!autoSyncOn || !shownDocId || !zoteroLink) return
    const pull = () => {
      if (Date.now() - (lastSyncAt.current.get(shownDocId) ?? 0) <= 60_000) return
      void syncAnnotations(shownDocId, true)
      void syncNotesRef.current(shownDocId)
    }
    window.addEventListener('focus', pull)
    return () => window.removeEventListener('focus', pull)
  }, [autoSyncOn, shownDocId, zoteroLink, syncAnnotations])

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

  /** Saves on this Mac; Zotero gets it a little later. Rejects when it could not be saved. `was`: the text that was edited. */
  const savePaperNote = useCallback(
    async (noteId: string | null, markdown: string, forDoc?: string, was: string | null = null) => {
      const id = forDoc ?? loadedRef.current?.id
      if (!id) throw new Error(t('Open a paper first'))
      noteEdits.current++
      try {
        const saved = await api.paperNoteSave(id, noteId, markdown, was)
        if (loadedRef.current?.id === id) {
          setPaperNotes(prev => (prev.some(n => n.id === noteId) ? prev.map(n => (n.id === noteId ? saved : n)) : [saved, ...prev.filter(n => n.id !== saved.id)]))
        }
        noteDrafts.tellOthers(id)
        sendNotes(id)
        return saved
      } finally {
        noteEdits.current++
      }
    },
    [sendNotes]
  )

  const deletePaperNote = useCallback(
    async (noteId: string) => {
      const id = loadedRef.current?.id
      if (!id) return
      noteEdits.current++
      try {
        await api.paperNoteDelete(id, noteId)
        if (loadedRef.current?.id === id) setPaperNotes(prev => prev.filter(n => n.id !== noteId))
        noteDrafts.tellOthers(id)
        sendNotes(id, 300)
      } catch (e) {
        setAnnSyncError(errorText(e))
      } finally {
        noteEdits.current++
      }
    },
    [sendNotes]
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

  const exportStudyNote = useCallback(
    async (targetDoc: Doc, action: 'copy' | 'save') => {
      const zKey = targetDoc.id.startsWith('zotero-') ? targetDoc.id.slice('zotero-'.length).toUpperCase() : null
      const zItem =
        (zKey && allZoteroItems.find(it => it.key.toUpperCase() === zKey)) ||
        (zoteroLink && allZoteroItems.find(it => it.key === zoteroLink.itemKey)) ||
        null
      const full = buildStudyNoteMarkdown({
        doc: targetDoc,
        tr,
        annotations,
        notes: paperNotes,
        zoteroItem: zItem,
      })
      const md = action === 'copy' ? withoutPictures(full) : await withPictures(full)
      if (action === 'copy') {
        await copyToClipboard(md)
      } else {
        const safe = targetDoc.title.replace(/[^a-zA-Z0-9\u3131-\uD79D_-]+/g, '_').slice(0, 48) || targetDoc.id
        await api.saveTextFile(`${safe}.md`, md, 'md')
      }
    },
    [allZoteroItems, annotations, paperNotes, tr, zoteroLink]
  )

  const scheduleAutoSync = useCallback(
    (docId: string) => {
      if (!zoteroAutoSyncRef.current) return
      const timers = syncTimersRef.current
      window.clearTimeout(timers.get(docId))
      timers.set(
        docId,
        window.setTimeout(() => {
          timers.delete(docId)
          void api
            .paperZoteroLink(docId)
            .then(link => (link ? syncAnnotations(docId, true) : ''))
            .catch(() => {})
        }, 600)
      )
    },
    [syncAnnotations]
  )
  scheduleSyncRef.current = scheduleAutoSync

  const createAnnotation = useCallback(
    async (input: CreateAnnotationInput, openPanel = false, right = false, forDoc?: string) => {
      if (right) return secondaryCreate.current(input)
      const id = forDoc ?? loadedRef.current?.id
      if (!id) return undefined
      try {
        annMutSeqRef.current += 1
        const created = await api.annotationCreate(id, input)
        annMutSeqRef.current += 1
        keepTabRef.current(activeTab.current)
        // A sync that ran meanwhile may have shown it already, under its Zotero key.
        setAnnotations(prev =>
          loadedRef.current?.id !== id || prev.some(a => a.id === created.id || a.localId === created.id) ? prev : [...prev, created]
        )
        setSelectedAnnId(created.id)
        annUndoRef.current = [
          ...annUndoRef.current.slice(-29),
          { docId: id, op: 'create', annId: created.id, fp: makeFp(created) },
        ]
        if (openPanel) setAnnOpen(true)
        scheduleAutoSync(id)
        return created
      } catch (e) {
        setError(errorText(e))
        return undefined
      }
    },
    [scheduleAutoSync]
  )

  const pen = useTextPen(
    (textPane.left || textPane.right) && !(assistant.open && !inSplit) ? `${tab.id}:${doc!.id}:${paperView}:${inSplit}` : null,
    (input, right) => void createAnnotation(input, false, right)
  )
  const textPens = <MarkTools tools={PENS} tool={pen.tool} setTool={pen.setTool} />

  const [showNote, setShowNote] = useState<string | null>(null)
  const noteShown = useCallback(() => setShowNote(null), [])
  const keeper = useMemo<Keeper>(
    () => ({
      keep: async index => {
        const { messages, setKept } = assistantRef.current
        const answer = messages[index]
        const asked = messages[index - 1]
        const docId = asked?.role === 'user' && asked.at ? asked.at.docId : loadedRef.current?.id
        if (answer?.role !== 'assistant' || asked?.role !== 'user' || !docId) return
        try {
          const before = messages.slice(Math.max(0, index - 3), index - 1).map(m => m.text).join('\n\n')
          const { title, note } = await api.answerNote(docId, { passage: asked.quote ?? '', before, question: asked.text, answer: answer.text }, answer.lang)
          let kept: Kept
          if (asked.at) {
            const { docId: _, ...passage } = asked.at
            const right = secondaryRef.current.docId === docId && loadedRef.current?.id !== docId
            const made = await createAnnotation({ ...passage, annotationType: 'highlight', color: KEPT_COLOR, comment: note }, false, right, docId)
            if (!made) return
            kept = { docId, ann: made.id }
          } else {
            const saved = await savePaperNote(null, `${title ? `## ${title}\n\n` : ''}${note}`, docId)
            kept = { docId, note: saved.id }
          }
          // The chat may have been cleared or changed to another paper's meanwhile.
          if (assistantRef.current.messages[index]?.text === answer.text) setKept(index, kept)
          flashAnnUndo(kept.ann ? t('Kept as a note on the passage') : t('Kept among the notes of this paper'))
        } catch (e) {
          flashAnnUndo(errorText(e))
        }
      },
      show: kept => {
        // Kept on the paper at the right: it is marked there already.
        if (loadedRef.current?.id !== kept.docId) return flashAnnUndo(t('Kept as a note on the passage'))
        if (kept.note) {
          openNotesRef.current()
          return setShowNote(kept.note)
        }
        setAnnOpen(true)
        // Syncing gives a new highlight its Zotero key.
        const id = annotationsRef.current.find(a => a.id === kept.ann || a.localId === kept.ann)?.id
        if (!id) return flashAnnUndo(t('This note was deleted'))
        setSelectedAnnId(id)
        setJumpTo(prev => ({ id, seq: (prev?.seq ?? 0) + 1 }))
      },
    }),
    [createAnnotation, savePaperNote, flashAnnUndo, setAnnOpen]
  )
  // Answers about a passage are kept by themselves when that is on in Settings.
  useEffect(() => {
    if (!assistant.answered || !keepsAnswers()) return
    const { messages } = assistantRef.current
    const asked = messages[messages.length - 2]
    if (asked?.role === 'user' && asked.at) void keeper.keep(messages.length - 1)
  }, [assistant.answered, keeper])

  const updateAnnotation = useCallback(
    /** `forDoc`: the paper it is in, when that may no longer be the one on screen. */
    async (annId: string, patch: UpdateAnnotationInput, forDoc?: string) => {
      const id = forDoc ?? loadedRef.current?.id
      if (!id) return
      const before = annotationsRef.current.find(a => a.id === annId)
      const sent = withTextFit(before, patch)
      try {
        annMutSeqRef.current += 1
        const updated = await api.annotationUpdate(id, annId, sent)
        annMutSeqRef.current += 1
        setAnnotations(prev => prev.map(a => (a.id === annId || a.localId === annId || a.id === updated.id ? updated : a)))
        if (before) {
          annUndoRef.current = [
            ...annUndoRef.current.slice(-29),
            {
              docId: id,
              op: 'update',
              annId: updated.id,
              fp: makeFp(updated),
              prev: {
                annotationType: before.annotationType,
                color: before.color,
                comment: before.comment,
                text: before.text,
                tags: before.tags,
                ...(sent.position && before.position ? { position: before.position } : {}),
              },
            },
          ]
        }
        scheduleAutoSync(id)
      } catch (e) {
        setAnnSyncError(errorText(e))
      }
    },
    [scheduleAutoSync]
  )

  const deleteAnnotation = useCallback(
    async (annId: string) => {
      const id = loadedRef.current?.id
      if (!id) return
      const before = annotationsRef.current.find(a => a.id === annId)
      try {
        annMutSeqRef.current += 1
        await api.annotationDelete(id, annId)
        annMutSeqRef.current += 1
        setAnnotations(prev => prev.filter(a => a.id !== annId && a.localId !== annId))
        if (selectedAnnId === annId) setSelectedAnnId(null)
        if (before) {
          annUndoRef.current = [...annUndoRef.current.slice(-29), { docId: id, op: 'delete', snapshot: before }]
        }
        scheduleAutoSync(id)
      } catch (e) {
        setAnnSyncError(errorText(e))
      }
    },
    [selectedAnnId, scheduleAutoSync]
  )

  const undoAnnotation = useCallback(async () => {
    const now = Date.now()
    if (now - lastUndoAtRef.current < 120) return
    const id = loadedRef.current?.id
    if (!id || viewRef.current !== 'doc' || annUndoBusyRef.current) return
    const stack = annUndoRef.current
    let idx = -1
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i]!.docId === id) {
        idx = i
        break
      }
    }
    if (idx < 0) return
    lastUndoAtRef.current = now
    const entry = stack[idx]!
    annUndoRef.current = [...stack.slice(0, idx), ...stack.slice(idx + 1)]
    annUndoBusyRef.current = true
    window.clearTimeout(syncTimersRef.current.get(id))
    syncTimersRef.current.delete(id)
    try {
      annMutSeqRef.current += 1
      // Refresh latest IDs from backend if Zotero sync just rewrote a local ID to a Zotero key.
      const latestList = await api.annotationsList(id).catch(() => annotationsRef.current)
      if (entry.op === 'create') {
        const target = matchAnnByFp(latestList, entry.annId, entry.fp)
        const targetId = target?.id ?? entry.annId
        await api.annotationDelete(id, targetId)
        setAnnotations(prev => prev.filter(a => a.id !== targetId && a.id !== entry.annId))
        setSelectedAnnId(cur => (cur === targetId || cur === entry.annId ? null : cur))
        flashAnnUndo(t('Annotation undone'))
      } else if (entry.op === 'update') {
        const target = matchAnnByFp(latestList, entry.annId, entry.fp)
        const targetId = target?.id ?? entry.annId
        const reverted = await api.annotationUpdate(id, targetId, entry.prev)
        setAnnotations(prev => prev.map(a => (a.id === targetId || a.id === entry.annId ? reverted : a)))
        flashAnnUndo(t('Annotation undone'))
      } else {
        const snap = entry.snapshot
        const restored = await api.annotationCreate(id, {
          annotationType: snap.annotationType,
          color: snap.color,
          text: snap.text,
          comment: snap.comment,
          tags: snap.tags,
          anchor: snap.anchor ?? null,
          pageHint: snap.position?.pageIndex ?? null,
          position: snap.position ?? null,
          pageLabel: snap.pageLabel || null,
        })
        setAnnotations(prev => [...prev, restored])
        setSelectedAnnId(restored.id)
        const restoredFp = makeFp(restored)
        annUndoRef.current = annUndoRef.current.map(item => {
          if (item.docId !== id) return item
          if ((item.op === 'create' || item.op === 'update') && item.annId === snap.id) {
            return { ...item, annId: restored.id, fp: restoredFp }
          }
          return item
        })
        flashAnnUndo(t('Annotation restored'))
      }
      scheduleAutoSync(id)
    } catch (e) {
      setAnnSyncError(errorText(e))
    } finally {
      annUndoBusyRef.current = false
    }
  }, [scheduleAutoSync, flashAnnUndo])
  const undoAnnotationRef = useRef(undoAnnotation)
  undoAnnotationRef.current = undoAnnotation
  // With backups saved, check now and then which backend answers, so the sidebar shows it.
  const watchBackup = (llm?.backups ?? 0) > 0
  useEffect(() => {
    if (!watchBackup) return
    const timer = window.setInterval(() => {
      void api
        .llmBackup(llmKey)
        .then(b =>
          setLlms(all => {
            const prev = all[llmKey]
            return prev && JSON.stringify(prev.backup) !== JSON.stringify(b) ? { ...all, [llmKey]: { ...prev, backup: b } } : all
          })
        )
        .catch(() => {})
    }, 4000)
    return () => window.clearInterval(timer)
  }, [watchBackup, llmKey])

  const [reloadingDoc, setReloadingDoc] = useState(false)
  const [dockPop, setDockPop] = useState<{ kind: 'refresh' | 'cite'; side: 'left' | 'right'; anchorX: number } | null>(null)
  const [bibtexState, setBibtexState] = useState<'idle' | 'copying' | 'copied'>('idle')
  const [copiedCiteStyle, setCopiedCiteStyle] = useState<CiteStyle | null>(null)
  const bibtexTimer = useRef<number | null>(null)
  const dockWrapRef = useRef<HTMLDivElement>(null)
  const dockPopRef = useRef<HTMLDivElement>(null)
  const toggleDockPop = useCallback((kind: 'refresh' | 'cite', side: 'left' | 'right', btn: HTMLElement) => {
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
          try {
            await api.translate(id, mode, langRef.current)
          } catch {
            // Translation error will surface cleanly via status/banner if backend isn't configured.
          }
          const s = await api.status(id, mode, langRef.current)
          if (loadedRef.current?.id === id) {
            setStatus(s)
            setTr(s.units)
          }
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
   * Opens a paper in `want` mode (default: the one last read for it) in the current language, and optionally starts
   * that mode's job. `stay` reloads it in place without switching to the reader or scrolling.
   */
  const open = useCallback(async (id: string, startTranslation: boolean | 'redo', want?: Mode, stay = false) => {
    const seq = ++openSeq.current
    const inTab = activeTab.current
    opening.current = { id, start: startTranslation, want, stay }
    // The PDF and what shows it load beside the paper's text, not after it.
    if (pdfNext.current(id)) void warmPaperPdf(id)
    setError(null)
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
          if (seq === openSeq.current) setError(errorText(te))
        }
        ;[s, other] = await Promise.all([api.status(id, m, lang), api.status(id, otherMode, lang)])
        if (seq !== openSeq.current) return
      }
      setOtherHas(other.running || Object.keys(other.units).length > 0)
      setStatus(s)
      setTr(s.units)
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
      // Papers translated before headings were translated (in any style): fill in just the headings.
      if (m === 'plain' && !s.running && onlyHeadingsMissing(d, s.units)) {
        await api.translate(id, m, lang)
        refreshActiveTranslations()
        const s2 = await api.status(id, m, lang)
        if (seq === openSeq.current) {
          setStatus(s2)
          setTr(s2.units)
        }
      }
    } catch (e) {
      if (seq === openSeq.current) setError(errorText(e))
    } finally {
      if (seq === openSeq.current) opening.current = null
    }
  }, [patchTab])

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
  const anyActiveTranslation = !!status?.running || activeTranslations.length > 0 || Object.keys(jobs).length > 0
  useEffect(() => {
    refreshActiveTranslations()
    if (!anyActiveTranslation) return
    const timer = window.setInterval(refreshActiveTranslations, 1200)
    return () => window.clearInterval(timer)
  }, [anyActiveTranslation, refreshActiveTranslations])

  // Clean up lingering timers on unmount.
  useEffect(() => {
    return () => {
      if (annUndoTimerRef.current !== null) window.clearTimeout(annUndoTimerRef.current)
      for (const timer of syncTimersRef.current.values()) window.clearTimeout(timer)
      if (bibtexTimer.current !== null) window.clearTimeout(bibtexTimer.current)
    }
  }, [])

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

  const openPaperInTabRef = useRef<(docId: string, title: string, autoTranslate?: boolean, inBackground?: boolean) => number>(() => 0)
  const imported = async (meta: Meta | null) => {
    if (!meta) return
    await refreshList()
    openPaperInTabRef.current(meta.id, meta.title, true)
  }

  const handleZoteroImported = useCallback(
    async (res: ZoteroImportResult) => {
      await refreshList()
      openPaperInTabRef.current(res.meta.id, res.meta.title, true)
    },
    [refreshList]
  )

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

  const savedArxivIds = useMemo(() => {
    const s = new Set<string>()
    for (const p of papers) {
      const id = arxivIdOf(p.id)
      if (id) s.add(id.replace(/v\d+$/i, ''))
    }
    for (const it of allZoteroItems) {
      if (it.arxivId) s.add(it.arxivId.replace(/v\d+$/i, ''))
    }
    for (const id of addedZotero) {
      s.add(id.replace(/v\d+$/i, ''))
    }
    return s
  }, [papers, allZoteroItems, addedZotero])

  useEffect(() => setSavedIds(savedArxivIds), [savedArxivIds])
  const openRef = useRef<(card: RefCard) => void>(() => {})
  openRef.current = card =>
    void openHit({ id: card.arxivId!, title: card.title, authors: card.authors, summary: card.summary, published: card.year ? String(card.year) : '', category: '' }, setError)
  useEffect(() => {
    const onRef = (e: Event) => openRef.current((e as CustomEvent<RefCard>).detail)
    window.addEventListener(OPEN_REF_EVENT, onRef)
    return () => window.removeEventListener(OPEN_REF_EVENT, onRef)
  }, [])

  /**
   * A search, AI or roadmap pick. A paper in the library opens here. Otherwise it is fetched and translated
   * in a new tab behind this one, so the list stays on screen and more papers can be started; clicking a
   * paper that is still on its way switches to its tab.
   */
  const openHit = async (hit: Hit, onError: (msg: string) => void) => {
    const bareId = hit.id.replace(/v\d+$/i, '')
    // A saved copy may carry a version (arxiv-2005.14165v4) or live under a zotero-<key> doc id.
    const zMatch = allZoteroItems.find(it => it.arxivId && it.arxivId.replace(/v\d+$/i, '') === bareId)
    const have =
      papers.find(p => arxivIdOf(p.id)?.replace(/v\d+$/i, '') === bareId) ??
      (zMatch ? papers.find(p => p.id === `zotero-${zMatch.key.toLowerCase()}`) : undefined)
    const job = jobsRef.current[hit.id]
    if (job && tabsRef.current.some(x => x.id === job.tab)) return pickTab(job.tab)
    if (have) return void openPaperInTab(have.id, have.title, false)
    if (zMatch) {
      try {
        const res = await api.zoteroImport(zMatch)
        await handleZoteroImported(res)
      } catch (err) {
        onError(errorText(err))
      }
      return
    }
    if (job) return
    const asked = lang
    const tabId = newTab(null, hit.title, true)
    setJobs(j => ({ ...j, [hit.id]: { tab: tabId, docId: null, lang: asked, done: 0, total: 0 } }))
    const drop = () =>
      setJobs(j => {
        const { [hit.id]: _, ...rest } = j
        return rest
      })
    try {
      // Fetches run one at a time, at least ARXIV_GAP apart, to stay polite to arXiv.
      const fetched = arxivQueue.current.then(async () => {
        const wait = lastArxiv.current + ARXIV_GAP - Date.now()
        if (wait > 0) await new Promise(r => setTimeout(r, wait))
        try {
          return await api.openArxiv(hit.id)
        } finally {
          lastArxiv.current = Date.now()
        }
      })
      arxivQueue.current = fetched.catch(() => {})
      const meta = await fetched
      localStorage.setItem(modeKey(meta.id), 'plain')
      await api.translate(meta.id, 'plain', asked)
      setJobs(j => (j[hit.id] ? { ...j, [hit.id]: { ...j[hit.id]!, docId: meta.id } } : j))
      patchTab(tabId, () => ({ docId: meta.id, title: meta.title, view: 'doc' }))
      void refreshList()
      // Already switched to the tab while it was fetching: show the paper now.
      if (activeTab.current === tabId) void open(meta.id, false, 'plain', false)
    } catch (err) {
      drop()
      if (tabsRef.current.some(x => x.id === tabId && !x.docId)) closeTab(tabId)
      onError(errorText(err))
    }
  }

  // Follow the background translations; a finished one leaves its tab and turns its button into Open.
  const runningJobs = Object.entries(jobs)
    .filter(([, j]) => j.docId)
    .map(([id]) => id)
    .join(',')
  useEffect(() => {
    if (!runningJobs) return
    const timer = setInterval(() => {
      for (const [hid, j] of Object.entries(jobsRef.current)) {
        if (!j.docId) continue
        api
          .status(j.docId, 'plain', j.lang)
          .then(s =>
            setJobs(prev => {
              const cur = prev[hid]
              if (!cur) return prev
              if (!s.running) {
                const { [hid]: _, ...rest } = prev
                return rest
              }
              return cur.done === s.done && cur.total === s.total ? prev : { ...prev, [hid]: { ...cur, done: s.done, total: s.total } }
            })
          )
          .catch(() => {})
      }
    }, 1500)
    return () => clearInterval(timer)
  }, [runningJobs])
  const working = useMemo(() => {
    const out: Record<string, { done: number; total: number }> = {}
    for (const [id, j] of Object.entries(jobs)) out[id] = { done: j.done, total: j.total }
    return out
  }, [jobs])
  const busyTabs = new Set(Object.values(jobs).map(j => j.tab))

  const refreshSavedRoadmaps = useCallback(
    (targetLang: Lang = lang) => {
      void api
        .roadmapList(targetLang)
        .then(setSavedRoadmaps)
        .catch(() => {})
    },
    [lang]
  )
  useEffect(() => {
    refreshSavedRoadmaps(lang)
  }, [lang, refreshSavedRoadmaps])

  /** Shows the reading roadmap of a saved paper: the saved one, or a new one built now. */
  const roadmapSeq = useRef(new Map<number, number>())
  const showRoadmap = (docId: string, seedTitle: string, fresh = false, onMade?: () => void) => {
    const asked = lang
    const inTab = activeTab.current
    const curTab = tabsRef.current.find(x => x.id === inTab)
    const inPaperTab = curTab?.view === 'doc' && curTab.docId === docId
    const seq = (roadmapSeq.current.get(inTab) ?? 0) + 1
    roadmapSeq.current.set(inTab, seq)
    if (inPaperTab) {
      patchTab(inTab, () => ({ paperView: 'roadmap', roadmapSeed: { docId, seedTitle } }))
    } else {
      patchTab(inTab, () => ({ view: 'roadmap', roadmapSeed: { docId, seedTitle } }))
    }
    setRoadmapIn(inTab, () => ({ docId, seedTitle, data: null, step: null, error: null }))
    // Only the tab's latest request may update it (another paper, language or a newer build).
    const mine = (r: RoadmapState | null) => seq === roadmapSeq.current.get(inTab) && r?.docId === docId
    const set = (f: (r: RoadmapState) => RoadmapState) => setRoadmapIn(inTab, r => (mine(r) ? f(r!) : r))
    api
      .roadmap(docId, asked, fresh, step => set(r => ({ ...r, step })))
      .then(data => {
        set(r => ({ ...r, data, step: null }))
        refreshSavedRoadmaps(asked)
        onMade?.()
      })
      .catch(err => set(r => ({ ...r, step: null, error: errorText(err) })))
  }

  // Auto-restore saved roadmaps from disk after app restart or tab switch so they never disappear!
  useEffect(() => {
    if (view === 'roadmap' && tab.roadmapSeed) {
      if (!roadmap || (roadmap.docId !== tab.roadmapSeed.docId && !roadmap.step)) {
        showRoadmap(tab.roadmapSeed.docId, tab.roadmapSeed.seedTitle, false)
      }
    } else if (view === 'doc' && doc && paperView === 'roadmap') {
      if (!roadmap || (roadmap.docId !== doc.id && !roadmap.step)) {
        showRoadmap(doc.id, doc.title, false)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, paperView, doc?.id, tab.id, tab.roadmapSeed?.docId])

  /** The AI finder asked for a roadmap: from the paper it named (fetched if needed) or the open one. */
  const roadmapFromChat = async (seed: string) => {
    const say = (text: string, roadmapRef?: { docId: string; title: string }) =>
      setChat(c => ({ messages: [...c.messages, { role: 'assistant', text, picks: [], lang, roadmapRef }], loading: false }))
    // A saved copy may carry a version (arxiv-2005.14165v4); match on the bare ID.
    const saved = seed && seed !== 'this' ? papers.find(p => arxivIdOf(p.id) === seed) : undefined
    let docId = seed === 'this' ? doc?.id ?? null : saved?.id ?? (seed ? arxivDocId(seed) : null)
    if (!docId) return say(t('Which paper should the roadmap start from? Open one or give its arXiv ID'))
    let title = saved?.title ?? (doc?.id === docId ? doc.title : '')
    if (seed !== 'this' && !saved) {
      const meta = await api.openArxiv(seed)
      await refreshList()
      docId = meta.id
      title = meta.title
    }
    setChat(c => ({ ...c, loading: false }))
    const finalDocId = docId
    const finalTitle = title || docId
    showRoadmap(finalDocId, finalTitle, false, () =>
      say(t('Made a reading roadmap from {title}', { title: finalTitle }), { docId: finalDocId, title: finalTitle })
    )
  }

  const ask = async (text: string) => {
    const history = chat.messages
      .filter(m => m.role !== 'error')
      .map(m => ({
        role: m.role,
        text: m.role === 'assistant' && m.picks.length ? `${m.text}\n${m.picks.map(p => `${p.hit.id} ${p.hit.title}`).join('\n')}` : m.text,
      }))
    setChat(c => ({ messages: [...c.messages, { role: 'user', text }], loading: true }))
    const asked = lang
    try {
      const a = await api.recommend(text, history, asked, aiMode)
      if (a.roadmap) return await roadmapFromChat(a.roadmap)
      if (a.roadmap === '' && a.picks.length) {
        // A topic: show the papers found, then build the roadmap from the first one.
        setChat(c => ({ messages: [...c.messages, { role: 'assistant', text: a.reply, picks: a.picks, lang: asked }], loading: true }))
        return await roadmapFromChat(a.picks[0]!.hit.id)
      }
      setChat(c => ({ messages: [...c.messages, { role: 'assistant', text: a.reply, picks: a.picks, lang: asked }], loading: false }))
    } catch (err) {
      setChat(c => ({ messages: [...c.messages, { role: 'error', text: errorText(err) }], loading: false }))
    }
  }
  const chatError = (msg: string) => setChat(c => ({ ...c, messages: [...c.messages, { role: 'error', text: msg }] }))

  const runAddHitToZotero = async (hit: Hit, collections: string[], onError: (msg: string) => void) => {
    setAddingZotero(prev => new Set(prev).add(hit.id))
    try {
      await api.openArxiv(hit.id, null, collections, true)
      setAddedZotero(prev => new Set(prev).add(hit.id))
      await refreshList()
      const freshAll = await api.zoteroAllItems(true).catch(() => null)
      if (freshAll) setAllZoteroItems(freshAll)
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

  const openWeb = (id: string) => void api.openArxivPage(id).catch(err => setError(errorText(err)))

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

  const handleMergedDuplicates = useCallback(
    (primary: ZoteroItem, trashKeys: string[]) => {
      const trashSet = new Set(trashKeys.map(k => k.toUpperCase()))
      const trashDocIds = new Set(trashKeys.map(k => `zotero-${k.toLowerCase()}`))
      const primaryDocId = `zotero-${primary.key.toLowerCase()}`
      setAllZoteroItems(prev => {
        const filtered = prev.filter(it => !trashSet.has(it.key.toUpperCase()))
        const exists = filtered.some(it => it.key === primary.key)
        return exists ? filtered.map(it => (it.key === primary.key ? primary : it)) : [primary, ...filtered]
      })
      // Redirect any open tab that pointed to a merged duplicate onto the surviving primary doc (preserving translations!).
      setTabState(prev => ({
        ...prev,
        tabs: prev.tabs.map(t =>
          t.docId && trashDocIds.has(t.docId) ? { ...t, docId: primaryDocId, title: primary.title } : t
        ),
      }))
      if (doc && trashDocIds.has(doc.id)) {
        void open(primaryDocId, false, mode, true)
      }
      void refreshList()
      setZoteroRefresh(n => n + 1)
    },
    [doc, mode, open, refreshList]
  )

  // Tabs. ⌘T opens an empty one next to the current tab, ⌘W closes the current one (with the last
  // tab left, ⌘W closes the window on macOS as before), ⌃Tab and ⌘1-9 switch, ⌘-click opens a paper in a new tab.
  const [focusSide, setFocusSide] = useState(0)
  // Tabs opened behind the current one since it was picked, so a row of them keeps the order they were started in.
  const backgroundTabs = useRef(new Set<number>())
  /** `background`: add it after the current tab and its other background tabs, and stay where you are. */
  const newTab = useCallback((docId: string | null = null, title = '', background = false): number => {
    // A dialog (model settings, update) keeps the keyboard; ⌘T waits until it closes.
    if (!docId && !background && document.querySelector('.modal-back')) return activeTab.current
    const next = blankTab(docId, title)
    setTabState(s => {
      const tabs = [...s.tabs]
      let at = tabs.findIndex(x => x.id === s.active) + 1
      if (background) while (at < tabs.length && backgroundTabs.current.has(tabs[at]!.id)) at++
      tabs.splice(at, 0, next)
      return { tabs, active: background ? s.active : next.id }
    })
    if (background) backgroundTabs.current.add(next.id)
    else backgroundTabs.current.clear()
    if (docId || background) return next.id
    // Like a browser's address bar: the sidebar search takes the typing.
    setFolded(f => {
      if (f) localStorage.setItem('openpaper.sideFolded', '0')
      return false
    })
    setFocusSide(n => n + 1)
    return next.id
  }, [])
  useEffect(() => {
    if (!focusSide) return
    const box = document.querySelector<HTMLInputElement>('.import input')
    box?.focus()
    box?.select()
  }, [focusSide])
  const closedTabsRef = useRef<Tab[]>([])
  const closeTab = useCallback((id: number) => {
    setTabState(s => {
      if (s.tabs.length < 2) return s
      const i = s.tabs.findIndex(x => x.id === id)
      const closed = i >= 0 ? s.tabs[i] : undefined
      if (closed) {
        closedTabsRef.current = [closed, ...closedTabsRef.current].slice(0, 15)
      }
      const tabs = s.tabs.filter(x => x.id !== id)
      // Closing the current tab moves to the one on its right, or the last one.
      return { tabs, active: s.active === id ? tabs[Math.min(i, tabs.length - 1)]!.id : s.active }
    })
  }, [])
  const reopenClosedTab = useCallback(() => {
    const prev = closedTabsRef.current.shift()
    if (!prev) return
    const fresh: Tab = { ...prev, id: ++tabSeq }
    setTabState(s => ({ tabs: [...s.tabs, fresh], active: fresh.id }))
  }, [])
  const reorderTabs = useCallback((fromId: number, toIndex: number) => {
    setTabState(s => {
      const fromIdx = s.tabs.findIndex(x => x.id === fromId)
      if (fromIdx < 0) return s
      const moved = s.tabs[fromIdx]!
      const rest = s.tabs.filter(x => x.id !== fromId)
      const target = toIndex > fromIdx ? toIndex - 1 : toIndex
      const clamped = Math.max(0, Math.min(rest.length, target))
      if (clamped === fromIdx) return s
      rest.splice(clamped, 0, moved)
      return { ...s, tabs: rest }
    })
  }, [])
  const closeCurrentTab = useCallback(() => {
    if (document.querySelector('.modal-back')) return
    const cur = tabsRef.current.find(x => x.id === activeTab.current)
    if (cur?.pinned && tabsRef.current.length > 1) {
      // A pinned tab is not closed by ⌘W: move to the next tab instead.
      const i = tabsRef.current.indexOf(cur)
      setTabState(s => ({ ...s, active: s.tabs[(i + 1) % s.tabs.length]!.id }))
      return
    }
    if (tabsRef.current.length > 1) closeTab(activeTab.current)
    else if (nativeMenu) void getCurrentWindow().close().catch(() => {})
  }, [closeTab])
  const pickTab = useCallback((id: number) => {
    backgroundTabs.current.clear()
    setTabState(s => (s.tabs.some(x => x.id === id) ? { ...s, active: id } : s))
  }, [])
  const [previewTabs, setPreviewTabs] = useState(() => localStorage.getItem(PREVIEW_TABS_KEY) !== '0')
  const previewTabsRef = useRef(previewTabs)
  previewTabsRef.current = previewTabs
  /** A preview tab becomes a normal one: double-click, pin, notes, reading on, or a split. */
  const keepTab = useCallback((id: number) => {
    setTabState(s => (s.tabs.some(x => x.id === id && x.preview) ? { ...s, tabs: s.tabs.map(x => (x.id === id ? { ...x, preview: false } : x)) } : s))
  }, [])
  const togglePin = useCallback((id: number) => {
    setTabState(s => {
      const target = s.tabs.find(x => x.id === id)
      if (!target) return s
      const next = { ...target, pinned: !target.pinned, preview: false }
      const rest = s.tabs.filter(x => x.id !== id)
      // Pinned tabs sit together at the left, in the order they were pinned.
      const at = next.pinned ? rest.filter(x => x.pinned).length : rest.filter(x => x.pinned).length
      rest.splice(at, 0, next)
      return { ...s, tabs: rest }
    })
  }, [])
  const closeOtherTabs = useCallback((id: number) => {
    setTabState(s => {
      const keep = s.tabs.filter(x => x.id === id || x.pinned)
      const gone = s.tabs.filter(x => !keep.includes(x))
      closedTabsRef.current = [...gone.reverse(), ...closedTabsRef.current].slice(0, 15)
      return { tabs: keep, active: id }
    })
  }, [])
  /** Moves a paper tab into its own window; the tab here closes (or the window does, for the last one in a torn-off window). */
  const detachTab = useCallback(
    (id: number) => {
      const target = tabsRef.current.find(x => x.id === id)
      if (!target?.docId || target.view !== 'doc') return
      void api
        .openPaperWindow(target.docId, target.title)
        .then(() => {
          if (tabsRef.current.length > 1) closeTab(id)
          else if (DETACHED) void getCurrentWindow().close().catch(() => {})
        })
        .catch(err => setError(errorText(err)))
    },
    [closeTab]
  )
  /** Opens a paper in its own tab (or focuses its existing tab) without clobbering other open tabs. */
  const openPaperInTab = useCallback(
    (docId: string, title: string, autoTranslate = true, inBackground = false) => {
      const existing = tabsRef.current.find(x => x.view === 'doc' && x.docId === docId)
      if (existing) {
        if (!inBackground) {
          if (autoTranslate) pendingAutoTranslate.current = docId
          pickTab(existing.id)
          if (existing.id === activeTab.current) {
            pendingAutoTranslate.current = null
            void open(docId, autoTranslate)
          }
        }
        return existing.id
      }
      if (autoTranslate && !inBackground) pendingAutoTranslate.current = docId
      if (!inBackground && previewTabsRef.current) {
        // Like an editor's preview tab: a paper opened this way takes the place of the previous preview.
        const prev = tabsRef.current.find(x => x.preview && !x.pinned && x.view === 'doc')
        const fresh: Tab = { ...blankTab(docId, title), preview: true }
        backgroundTabs.current.clear()
        setTabState(s => {
          const tabs = [...s.tabs]
          const at = prev ? tabs.findIndex(x => x.id === prev.id) : -1
          if (at >= 0) tabs.splice(at, 1, fresh)
          else tabs.splice(tabs.findIndex(x => x.id === s.active) + 1, 0, fresh)
          return { tabs, active: fresh.id }
        })
        return fresh.id
      }
      return newTab(docId, title, inBackground)
    },
    [newTab, pickTab, open]
  )
  openPaperInTabRef.current = openPaperInTab
  togglePinRef.current = togglePin
  detachTabRef.current = detachTab
  keepTabRef.current = keepTab
  /** Activates an existing Zotero library tab (or creates one) without overwriting open paper tabs. */
  const focusZoteroTab = useCallback(() => {
    const existing = tabsRef.current.find(x => x.view === 'zotero')
    if (existing) {
      pickTab(existing.id)
      return
    }
    const next = blankTab(null, '')
    setTabState(s => ({ tabs: [next, ...s.tabs], active: next.id }))
  }, [pickTab])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey) return
      const tabs = tabsRef.current
      if (e.ctrlKey && !e.metaKey && e.key === 'Tab') {
        e.preventDefault()
        const i = tabs.findIndex(x => x.id === activeTab.current)
        return pickTab(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]!.id)
      }
      if (matches(e, 'reopenTab')) {
        e.preventDefault()
        return reopenClosedTab()
      }
      if (matches(e, 'toggleTheme')) {
        e.preventDefault()
        return applyTheme(initialTheme() === 'dark' ? 'light' : 'dark', true)
      }
      if (matches(e, 'commandPalette')) {
        e.preventDefault()
        return setCmdOpen(o => !o)
      }
      if (matches(e, 'quickOpen')) {
        e.preventDefault()
        return setQuickOpen(q => (q ? null : 'files'))
      }
      if (matches(e, 'goToSymbol')) {
        e.preventDefault()
        return setQuickOpen(q => (q ? null : 'symbols'))
      }
      if (matches(e, 'toggleZen')) {
        e.preventDefault()
        return setZen(z => !z)
      }
      if (matches(e, 'toggleBottomPanel')) {
        e.preventDefault()
        return setBottomOpen(o => !o)
      }
      if (matches(e, 'readingBoard')) {
        e.preventDefault()
        return setBoardOpen(o => !o)
      }
      if (matches(e, 'nextKeySentence') || matches(e, 'prevKeySentence')) {
        e.preventDefault()
        return stepKeySentence.current(matches(e, 'nextKeySentence') ? 1 : -1)
      }
      if (matches(e, 'togglePinTab')) {
        e.preventDefault()
        return togglePinRef.current(activeTab.current)
      }
      if (matches(e, 'detachTab')) {
        e.preventDefault()
        return detachTabRef.current(activeTab.current)
      }
      if (matches(e, 'focusAi')) {
        e.preventDefault()
        if (viewRef.current === 'doc') {
          setDockPop(null)
          assistant.setOpen(true)
        } else if (viewRef.current === 'hot' || viewRef.current === 'ranking' || viewRef.current === 'graph' || viewRef.current === 'ai') {
          window.dispatchEvent(new Event('readdikulus-focus-ai'))
        } else {
          setView('ai')
        }
        return
      }
      if (!modKey(e)) return
      if (e.shiftKey) return
      const n = /^Digit([1-9])$/.exec(e.code)?.[1]
      if (n) {
        // ⌘9 is the last tab, as in a browser.
        e.preventDefault()
        const target = n === '9' ? tabs[tabs.length - 1] : tabs[Number(n) - 1]
        if (target) pickTab(target.id)
      } else if (e.key === ',' || e.code === 'Comma') {
        e.preventDefault()
        setSettingsTab(cur => (cur ? null : 'general'))
      } else if (e.key === '/' || e.code === 'Slash') {
        e.preventDefault()
        setShortcutsOpen(o => !o)
      } else if (isLetter(e, 'z')) {
        const target = e.target as HTMLElement | null
        const editable = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
        if (!editable && !document.querySelector('.modal-back') && viewRef.current === 'doc') {
          e.preventDefault()
          void undoAnnotationRef.current()
        }
      } else if (!nativeMenu && isLetter(e, 't')) {
        e.preventDefault()
        newTab()
      } else if (!nativeMenu && isLetter(e, 'w')) {
        e.preventDefault()
        closeCurrentTab()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [newTab, closeCurrentTab, pickTab, reopenClosedTab, assistant.setOpen])
  useEffect(() => {
    if (!nativeMenu) return
    let stop: (() => void) | undefined
    let gone = false
    void listen<string>('menu', e => {
      if (e.payload === 'new-tab') newTab()
      else if (e.payload === 'close-tab') closeCurrentTab()
      else if (e.payload === 'settings') setSettingsTab(cur => (cur ? null : 'general'))
      else if (e.payload === 'shortcuts') setShortcutsOpen(o => !o)
      else if (e.payload === 'undo') {
        const active = document.activeElement as HTMLElement | null
        const editable = !!active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
        if (editable) {
          try {
            document.execCommand('undo')
          } catch {
            /* ignore */
          }
        } else if (!document.querySelector('.modal-back') && viewRef.current === 'doc') {
          void undoAnnotationRef.current()
        }
      }
    })
      .then(un => (gone ? un() : (stop = un)))
      .catch(() => {})
    return () => {
      gone = true
      stop?.()
    }
  }, [newTab, closeCurrentTab])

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

  const openCompareForZoteroItems = useCallback(
    (items: ZoteroItem[]) => {
      const localById = new Set(papers.map(p => p.id))
      const req: CompareRequestPaper[] = items.slice(0, 6).map(it => {
        const zId = `zotero-${it.key.toLowerCase()}`
        const aId = it.arxivId ? arxivDocId(it.arxivId) : null
        const id = localById.has(zId) ? zId : aId && localById.has(aId) ? aId : zId
        return {
          id,
          title: it.title,
          year: it.year,
          authors: it.authors,
          venue: it.publicationTitle ?? '',
          doi: it.doi,
          url: it.url,
        }
      })
      setComparePapers(req)
    },
    [papers]
  )

  // ---- IDE workspace: outline, breadcrumb, reading state, layouts, problems ----
  const outline = useMemo(() => (doc ? buildOutline(doc, tr) : []), [doc, tr])
  const crumbPath = useMemo(() => (activeBlock === null ? [] : sectionPath(outline, activeBlock)), [outline, activeBlock])
  useEffect(() => {
    setActiveBlock(null)
    setJumpTo(null)
  }, [doc?.id])
  const clearJump = useCallback(() => setJumpTo(null), [])
  const openAnnotation = useCallback((id: string) => {
    setSelectedAnnId(id)
    setAnnOpen(true)
  }, [])
  const jumpToBlock = useCallback(
    (blockIndex: number) => {
      if (viewRef.current !== 'doc') return
      showPaper()
      setJumpTo(prev => ({ id: `block:${blockIndex}`, seq: (prev?.seq ?? 0) + 1 }))
    },
    [showPaper]
  )
  const reading = useReading()
  const libraryMode = useLibraryMode()
  const libraryModeRef = useRef(libraryMode)
  libraryModeRef.current = libraryMode
  // A library answer's source chip: open that paper at the cited passage.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const src = (e as CustomEvent<LibrarySource>).detail
      if (!src?.docId) return
      const target = src.unitId != null ? `sentence:${src.unitId}:${src.sentenceIndex ?? 0}` : null
      if (src.docId === loadedRef.current?.id && viewRef.current === 'doc') {
        showPaper()
        if (target) setJumpTo(prev => ({ id: target, seq: (prev?.seq ?? 0) + 1 }))
        return
      }
      if (target) pendingJumpRef.current = { docId: src.docId, target }
      openPaperInTabRef.current(src.docId, src.title, false)
    }
    window.addEventListener(OPEN_SOURCE_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_SOURCE_EVENT, onOpen)
  }, [showPaper])
  useEffect(() => {
    if (doc) noteOpened(doc.id, doc.title)
  }, [doc?.id])
  const onReaderProgress = useCallback((ratio: number) => {
    const id = loadedRef.current?.id
    if (id) noteProgress(id, ratio)
  }, [])
  // Reading on in a preview tab keeps it.
  useEffect(() => {
    if (!tab.preview || view !== 'doc') return
    const main = document.querySelector<HTMLElement>('.main')
    if (!main) return
    let moved = 0
    const id = tab.id
    const onWheel = (e: WheelEvent) => {
      moved += Math.abs(e.deltaY)
      if (moved > 1600) keepTab(id)
    }
    main.addEventListener('wheel', onWheel, { passive: true })
    return () => main.removeEventListener('wheel', onWheel)
  }, [tab.preview, tab.id, view, keepTab])
  useEffect(() => {
    if (tab.preview && (splitOpen || (paperView !== 'reader' && paperView !== 'pdf'))) keepTab(tab.id)
  }, [tab.preview, tab.id, splitOpen, paperView, keepTab])
  useEffect(() => {
    if (!zen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('.modal-back, .sb-pop, .ctx-menu')) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      setZen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zen])
  useEffect(() => {
    try {
      localStorage.setItem(BOTTOM_H_KEY, String(Math.round(bottomH)))
    } catch {
      /* ignore */
    }
  }, [bottomH])
  const allLayouts = useMemo(() => [...BUILTIN_LAYOUTS, ...customLayouts], [customLayouts])
  const applyLayout = useCallback(
    (id: string) => {
      const preset = allLayouts.find(l => l.id === id)
      if (!preset) return
      const st = preset.state
      if (viewRef.current !== 'doc' || !st.inspector) fold(!st.sidebar)
      setBottomOpen(st.bottomPanel)
      setZen(false)
      if (viewRef.current === 'doc') {
        setAnnOpen(st.inspector)
        setSplitOpen(st.split)
        // The built-in ones show the paper in the view it normally opens in.
        setPaperView(preset.builtin && st.paperView === 'reader' ? defaultView() : st.paperView)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allLayouts, setSplitOpen, setPaperView]
  )
  const saveLayout = useCallback(
    (name: string) => {
      const next: LayoutPreset = {
        id: `custom-${Date.now().toString(36)}`,
        name,
        builtin: false,
        state: { sidebar: !folded, inspector: annOpen, split: splitOpen, bottomPanel: bottomOpen, paperView },
      }
      setCustomLayouts(prev => {
        const list = [...prev, next]
        saveCustomLayouts(list)
        return list
      })
    },
    [folded, annOpen, splitOpen, bottomOpen, paperView]
  )
  const deleteLayout = useCallback((id: string) => {
    setCustomLayouts(prev => {
      const list = prev.filter(l => l.id !== id)
      saveCustomLayouts(list)
      return list
    })
  }, [])
  const problems = useMemo<Problem[]>(() => {
    const out: Problem[] = []
    // Two kinds of work on the same backend have the same problem: said once.
    const seen = new Set<string>()
    for (const [role, llm] of Object.entries(llms)) {
      if (!llm?.problem || seen.has(`${llm.label}:${llm.problem}`)) continue
      seen.add(`${llm.label}:${llm.problem}`)
      out.push({
        id: `llm${role}`,
        severity: llm.backup ? 'warning' : 'error',
        message:
          llm.problem === 'missing'
            ? t('The AI agent is not installed')
            : llm.problem === 'logged-out'
              ? t('The AI agent is signed out')
              : llm.problem === 'no-key'
                ? t('No API key is set')
                : llm.problem === 'no-model'
                  ? t('No model is chosen')
                  : t('The model address is not valid'),
        detail: llm.label,
        actionLabel: t('Open settings'),
        onAction: () => setSettingsTab('model'),
      })
    }
    if (doc && status?.error) out.push({ id: 'tr-error', severity: 'error', message: tError(status.error), detail: doc.title })
    if (doc && status && !status.running && status.total > 0 && status.done < status.total) {
      const missing = doc.blocks.reduce((n, b) => (b.kind === 'para' || b.kind === 'heading' ? n + (tr[String(b.unit.id)] ? 0 : 1) : n), 0)
      if (missing > 0)
        out.push({
          id: 'tr-missing',
          severity: 'warning',
          message: t('{n} paragraphs are not translated yet', { n: missing }),
          detail: doc.title,
        })
    }
    if (doc && status?.outdated) out.push({ id: 'tr-outdated', severity: 'info', message: t('The saved translation is in an older style'), detail: doc.title })
    if (offlineQueue.syncError) out.push({ id: 'zotero-sync', severity: 'warning', message: offlineQueue.syncError, actionLabel: t('Sync now'), onAction: () => void offlineQueue.syncNow() })
    else if (offlineQueue.pending > 0 && !offlineQueue.online)
      out.push({ id: 'zotero-offline', severity: 'info', message: t('{n} Zotero changes waiting to sync', { n: offlineQueue.pending }) })
    if (error) out.push({ id: 'error', severity: 'error', message: error })
    return out
  }, [llms, doc, status, tr, offlineQueue.syncError, offlineQueue.pending, offlineQueue.online, error])
  const titleOf = useCallback((id: string) => papers.find(p => p.id === id)?.title ?? reading[id]?.title ?? null, [papers, reading])
  const quickPapers = useMemo(() => {
    const byId = new Map(papers.map(p => [p.id, p]))
    const ordered = [...recentIds.filter(id => byId.has(id)).map(id => byId.get(id)!), ...papers.filter(p => !recentIds.includes(p.id))]
    return ordered.map(p => {
      const r = reading[p.id]
      const pct = r?.progress ? `${Math.round(r.progress * 100)}%` : ''
      return { id: p.id, title: p.title, detail: [r?.status ? t(STATUS_LABEL[r.status]) : '', pct].filter(Boolean).join(' · ') }
    })
  }, [papers, recentIds, reading])

  const handlePaletteAction = useCallback(
    (action: PaletteAction) => {
      setCmdOpen(false)
      if (action.kind === 'open-hit') {
        const hit = action.hit
        const target =
          hit.unitId != null && hit.sentenceIndex != null
            ? `sentence:${hit.unitId}:${hit.sentenceIndex}`
            : null
        if (hit.docId === doc?.id) {
          setPaperView('reader')
          if (hit.matchKind === 'note' || hit.matchKind === 'annotation') setAnnOpen(true)
          if (target) setJumpTo(prev => ({ id: target, seq: (prev?.seq ?? 0) + 1 }))
        } else {
          if (target) pendingJumpRef.current = { docId: hit.docId, target }
          if (hit.matchKind === 'note' || hit.matchKind === 'annotation') setAnnOpen(true)
          openPaperInTab(hit.docId, hit.title, false)
        }
        return
      }
      if (action.kind === 'open-local') {
        openPaperInTab(action.docId, action.title, false)
        return
      }
      if (action.kind === 'open-zotero') {
        const it = action.item
        const zId = `zotero-${it.key.toLowerCase()}`
        const aId = it.arxivId ? arxivDocId(it.arxivId) : null
        const existing =
          papers.find(p => p.id === zId) ?? (aId ? papers.find(p => p.id === aId) : undefined)
        if (existing) {
          openPaperInTab(existing.id, existing.title, false)
        } else {
          setBusy(t('Importing from Zotero…'))
          setError(null)
          void api
            .zoteroImport(it)
            .then(res => handleZoteroImported(res))
            .catch(err => setError(errorText(err)))
            .finally(() => setBusy(null))
        }
        return
      }
      if (action.kind === 'command') {
        if (action.id === 'new-tab') newTab()
        else if (action.id === 'reopen-tab') reopenClosedTab()
        else if (action.id === 'ai-survey') setView('ai')
        else if (action.id === 'hot') setView('hot')
        else if (action.id === 'ranking') setView('ranking')
        else if (ENABLE_RESEARCH_WORKSPACES && action.id === 'matrix') setView('matrix')
        else if (ENABLE_RESEARCH_WORKSPACES && action.id === 'synthesis') setView('synthesis')
        else if (ENABLE_RESEARCH_WORKSPACES && action.id === 'experiment') setView('experiment')
        else if (action.id === 'graph') setView('graph')
        else if (action.id === 'split') toggleSplit()
        else if (action.id === 'dock-ai') {
          openSideChat()
        } else if (action.id === 'guide' || action.id === 'code') {
          openAid(action.id)
        } else if (action.id === 'toggle-theme') {
          applyTheme(initialTheme() === 'dark' ? 'light' : 'dark', true)
        } else if (action.id === 'toggle-reader-light') {
          applyReaderLight(!initialReaderLight(), true)
        } else if (action.id === 'settings') setSettingsTab('general')
        else if (action.id === 'shortcuts') setShortcutsOpen(true)
        else if (action.id === 'about') setSettingsTab('about')
        else if (action.id === 'add-pdf') void pickPdf()
        else if (action.id === 'unfiled') {
          setSelectedZoteroCol(ZOTERO_UNFILED_COL)
          setView('zotero')
        } else if (action.id === 'duplicates') {
          setSelectedZoteroCol(ZOTERO_DUPLICATES_COL)
          setView('zotero')
        } else if (action.id === 'zen') setZen(z => !z)
        else if (action.id === 'bottom-panel') setBottomOpen(o => !o)
        else if (action.id === 'ai-activity') {
          setBottomTab('activity')
          setBottomOpen(true)
        } else if (action.id === 'reading-board') setBoardOpen(true)
        else if (action.id === 'quick-open') setQuickOpen('files')
        else if (action.id === 'go-symbol') setQuickOpen('symbols')
        else if (action.id.startsWith('layout-')) applyLayout(action.id.slice('layout-'.length))
        else if (action.id === 'toggle-preview-tabs') {
          setPreviewTabs(on => {
            localStorage.setItem(PREVIEW_TABS_KEY, on ? '0' : '1')
            if (on) setTabState(s => ({ ...s, tabs: s.tabs.map(x => (x.preview ? { ...x, preview: false } : x)) }))
            return !on
          })
        } else if ((action.id === 'mark-done' || action.id === 'mark-revisit') && doc) {
          const done = action.id === 'mark-done'
          setReadingStatus(doc.id, done ? 'done' : 'revisit', doc.title)
          void api
            .setRead(doc.id, done)
            .then(meta => setPapers(ps => ps.map(p => (p.id === meta.id ? { ...p, read: meta.read } : p))))
            .catch(() => {})
        } else if (action.id === 'new-window') detachTab(activeTab.current)
        else if (action.id === 'toggle-glossary-terms') toggleGlossaryTerms()
        else if (action.id === 'toggle-library-qa') setLibraryMode(!libraryModeRef.current)
      }
    },
    [assistant, doc, handleZoteroImported, newTab, openPaperInTab, papers, reopenClosedTab, applyLayout, detachTab]
  )
  // Debounced persistence of open workspace session (tabs & active tab) for instant restoration on relaunch.
  useEffect(() => {
    // A torn-off window keeps its tabs to itself; the main window's saved workspace stays as it is.
    if (DETACHED) return
    const timer = window.setTimeout(() => {
      try {
        const activeIndex = Math.max(0, tabState.tabs.findIndex(x => x.id === tabState.active))
        localStorage.setItem(
          WORKSPACE_KEY,
          JSON.stringify({
            tabs: tabState.tabs.map(x => ({
              view: x.view,
              docId: x.docId,
              title: x.title,
              paperView: x.paperView,
              splitOpen: !!x.splitOpen,
              splitDocId: x.splitDocId ?? null,
              roadmapSeed: x.roadmapSeed ?? null,
              pinned: !!x.pinned,
            })),
            activeIndex,
          })
        )
      } catch {
        /* ignore quota errors */
      }
    }, 180)
    return () => window.clearTimeout(timer)
  }, [tabState])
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
  // Keyboard shortcuts: Cmd+\ toggles Split Editor, Cmd+. toggles Right Inspector.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'toggleSplit')) {
        e.preventDefault()
        toggleSplit()
      } else if (matches(e, 'toggleInspector')) {
        // Only where the inspector exists; elsewhere the toggle flipped hidden state and the
        // panel then popped open unexpectedly on the next paper.
        if (viewRef.current !== 'doc') return
        e.preventDefault()
        setAnnOpen(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Switching tabs loads that tab's paper, unless it is the one already loaded.
  useEffect(() => {
    openSeq.current++
    opening.current = null
    setError(null)
    const id = tabsRef.current.find(x => x.id === tabState.active)?.docId
    const auto = !!id && pendingAutoTranslate.current === id
    if (auto) pendingAutoTranslate.current = null
    if (id && (loadedRef.current?.id !== id || auto)) void open(id, auto, undefined, true)
  }, [tabState.active, open])
  const tabLabel = (x: Tab) =>
    x.view === 'search' && x.search
      ? t('Search: {query}', { query: x.search.query })
      : x.view === 'ai'
        ? t('AI search')
        : x.view === 'hot'
          ? t('Hot Papers')
          : x.view === 'ranking'
          ? t('AI Ranking')
          : x.view === 'matrix'
          ? t('Literature Matrix')
          : x.view === 'synthesis'
            ? t('Synthesis notes')
            : x.view === 'experiment'
              ? t('Experiments')
              : x.view === 'graph'
              ? t('Citation lineage graph')
              : x.view === 'roadmap'
                ? t('Reading roadmap')
                : x.view === 'zotero'
            ? selectedZoteroCol === ZOTERO_UNFILED_COL
              ? `Zotero · ${t('Unfiled items')}`
              : selectedZoteroCol === ZOTERO_DUPLICATES_COL
                ? `Zotero · ${t('Duplicate items')}`
                : selectedZoteroCol === ZOTERO_LOCAL_COL
                  ? t('Not in Zotero')
                : selectedZoteroCol === ZOTERO_TRASH_COL
                  ? `Zotero · ${t('Trash')}`
                  : selectedZoteroCol?.startsWith(ZOTERO_SAVED_PREFIX)
                    ? `Zotero · ${savedSearches.find(s => `${ZOTERO_SAVED_PREFIX}${s.id}` === selectedZoteroCol)?.name ?? t('Saved searches')}`
                    : selectedColName
                      ? `Zotero · ${selectedColName}`
                      : t('Zotero library')
            : x.title || t('New tab')
  const quickTabs = useMemo(
    () => tabState.tabs.map(x => ({ id: x.id, label: tabLabel(x), detail: x.view === 'doc' ? (x.pinned ? t('Pinned') : x.preview ? t('Preview') : '') : '', active: x.id === tab.id })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabState, tab.id]
  )
  const busyTabIds = useMemo(() => {
    const out = new Set(busyTabs)
    if (activeTranslations.length) {
      const runningDocs = new Set(activeTranslations.map(j => j.id))
      for (const x of tabState.tabs) {
        if (x.docId && runningDocs.has(x.docId)) out.add(x.id)
      }
    }
    return out
  }, [busyTabs, activeTranslations, tabState.tabs])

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
  const langName = langs.find(l => l.code === lang)?.native ?? lang
  // Compact column labels for the dock: the source is English; the translation shows the target code.
  const langCode = (lang.split(/[-_]/)[0] || lang).toUpperCase()
  const remaining = total - translated
  const activeLogo = modelLogo(askLlm?.backup ?? askLlm)
  useEffect(() => setAskLogo(activeLogo), [activeLogo])

  const [theme, setTheme] = useState<Theme>(initialTheme)
  useEffect(() => subscribeTheme(() => setTheme(initialTheme())), [])
  const toggleAppTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    applyTheme(next, true)
    setTheme(next)
  }

  const [railOrder, setRailOrder] = useState<RailItemId[]>(loadRailOrder)
  const [draggingRailId, setDraggingRailId] = useState<RailItemId | null>(null)
  const [dropRailIdx, setDropRailIdx] = useState<number | null>(null)
  const railGroupRef = useRef<HTMLDivElement>(null)
  const didDragRailRef = useRef(false)
  const railOrderRef = useRef(railOrder)
  railOrderRef.current = railOrder

  const startRailDrag = (id: RailItemId, e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    const startY = e.clientY
    let dragging = false
    let latestDrop: number | null = null

    const calcDropIdx = (clientY: number) => {
      const container = railGroupRef.current
      if (!container) return 0
      const btns = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-rail-id]'))
      for (let i = 0; i < btns.length; i++) {
        const r = btns[i]!.getBoundingClientRect()
        if (clientY < r.top + r.height / 2) return i
      }
      return btns.length
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 5) return
      if (!dragging) {
        dragging = true
        didDragRailRef.current = true
        setDraggingRailId(id)
        document.body.classList.add('rail-dragging')
      }
      latestDrop = calcDropIdx(ev.clientY)
      setDropRailIdx(latestDrop)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('rail-dragging')
      if (dragging && latestDrop !== null) {
        const cur = railOrderRef.current
        const fromIdx = cur.indexOf(id)
        if (fromIdx >= 0) {
          const next = cur.filter(x => x !== id)
          const targetIdx = latestDrop > fromIdx ? latestDrop - 1 : latestDrop
          const clamped = Math.max(0, Math.min(next.length, targetIdx))
          next.splice(clamped, 0, id)
          setRailOrder(next)
          try {
            localStorage.setItem(RAIL_ORDER_KEY, JSON.stringify(next))
          } catch {
            /* ignore */
          }
        }
        window.setTimeout(() => {
          didDragRailRef.current = false
        }, 0)
      }
      setDraggingRailId(null)
      setDropRailIdx(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const rightPanelsW = rightShown ? trWShown : 0
  const readerDockMorph = useMorphDockWidth(view === 'doc' && !!doc && assistant.open && (paperView === 'reader' || paperView === 'pdf'))

  const railItems: Record<
    RailItemId,
    {
      active: boolean
      title: string
      label: string
      onClick: () => void
      icon: React.ReactNode
      dot?: boolean
    }
  > = {
    library: {
      active: showSidebar,
      title: showSidebar
        ? folded
          ? t('Show collections sidebar ({shortcut})', { shortcut: shortcut('B') })
          : t('Hide collections sidebar ({shortcut})', { shortcut: shortcut('B') })
        : `${t('Zotero library')} (${shortcut('B')})`,
      label: t('Zotero library'),
      onClick: () => {
        if (showSidebar) {
          fold(!folded)
        } else {
          if (folded) fold(false)
          setView('zotero')
        }
      },
      icon: <BilingualIcon width={17} height={14} />,
    },
    ai: {
      active: view === 'ai',
      title: t('AI Survey'),
      label: t('AI Survey'),
      onClick: () => {
        const q = importText.current.trim()
        setView('ai')
        if (q && !looksLikeArxivId(q) && !looksLikePaperLink(q)) {
          clearImport()
          void ask(q)
        }
      },
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6 8 2.2Z" />
        </svg>
      ),
      dot: chat.loading,
    },
    hot: {
      active: view === 'hot',
      title: t('Hot Papers'),
      label: t('Hot Papers'),
      onClick: () => setView('hot'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </svg>
      ),
    },
    ranking: {
      active: view === 'ranking',
      title: t('AI Ranking'),
      label: t('AI Ranking'),
      onClick: () => setView('ranking'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5.8 13.2V3.9a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v9.3" />
          <path d="M5.8 6.6H3a1 1 0 0 0-1 1v5.6h12V10a1 1 0 0 0-1-1h-2.8" />
        </svg>
      ),
    },
    graph: {
      active: view === 'graph',
      title: t('Citation lineage graph'),
      label: t('Citation lineage graph'),
      onClick: () => setView('graph'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="3.8" cy="8" r="1.7" />
          <circle cx="12" cy="4.2" r="1.7" />
          <circle cx="12" cy="11.8" r="1.7" />
          <path d="M5.4 7.3 10.4 4.9M5.4 8.7l5 2.4" />
        </svg>
      ),
    },
    synthesis: {
      active: view === 'synthesis',
      title: t('Synthesis notes'),
      label: t('Synthesis notes'),
      onClick: () => setView('synthesis'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.2 2.5h6.5l3 3v8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" />
          <path d="M9.5 2.5v3h3M4.8 8h6.2M4.8 10.7h4.2" />
        </svg>
      ),
    },
    matrix: {
      active: view === 'matrix',
      title: t('Literature Matrix'),
      label: t('Literature Matrix'),
      onClick: () => setView('matrix'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.2" y="2.5" width="11.6" height="11" rx="1.8" />
          <path d="M2.2 6.2h11.6M6.2 6.2v7.3M10.2 6.2v7.3" />
        </svg>
      ),
    },
    experiment: {
      active: view === 'experiment',
      title: t('Experiments'),
      label: t('Experiments'),
      onClick: () => setView('experiment'),
      icon: (
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 2.2h4M6.8 2.2v3.6L3.1 12a1.3 1.3 0 0 0 1.1 2h7.6a1.3 1.3 0 0 0 1.1-2L9.2 5.8V2.2" />
          <path d="M4.6 9.8h6.8" />
        </svg>
      ),
    },
  }

  return (
    <div
      className={`app${sideHidden ? ' folded' : ''}${tabState.tabs.length > 1 ? ' has-tabs' : ''}${zen ? ' zen' : ''}${DETACHED ? ' detached' : ''}`}
      ref={app}
      style={
        {
          '--bottom-h': bottomOpen && !zen ? `${bottomH}px` : '0px',
          '--side-w': `${sideWNow}px`,
          '--right-panels-w': `${rightPanelsW}px`,
        } as React.CSSProperties
      }
    >
      <header className="bar tab-bar" data-tauri-drag-region="deep">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <BrandMark size={20} />
            </span>
            <BrandWord />
          </div>
        </div>
        <TabStrip
          tabs={tabState.tabs}
          active={tab.id}
          busy={busyTabIds}
          label={tabLabel}
          splitLabel={x => {
            if (x.view !== 'doc' || !x.splitOpen) return null
            const sid = x.id === tab.id ? (secondary.docId ?? x.splitDocId) : x.splitDocId
            if (!sid) return t('Split')
            return papers.find(p => p.id === sid)?.title ?? (x.id === tab.id ? secondary.doc?.title : null) ?? sid
          }}
          onPick={pickTab}
          onClose={closeTab}
          onNew={() => newTab()}
          onReorder={reorderTabs}
          onKeep={keepTab}
          onPin={togglePin}
          onDetach={inTauri ? detachTab : null}
          onCloseOthers={closeOtherTabs}
        />
        <div className="bar-right">
          {zoomShown && view === 'doc' && doc && (
            <div key={zoomShown.n} className="zoom-badge" role="status" aria-label={t('Text size')}>
              {zoomShown.side ? inPt('side', sideFont) : inPt('html', zoom)} pt
            </div>
          )}
          {!DETACHED && (update.phase === 'available' || update.phase === 'installing') && (
            <button type="button" className="update-pill" onClick={() => setSettingsTab('about')} title={t('A new version is out')}>
              <Glyph name="download" size={13} />
              <span>{update.phase === 'installing' ? `${update.percent}%` : t('Update')}</span>
            </button>
          )}
          <button
            type="button"
            className="bar-cmd-btn"
            onClick={() => setCmdOpen(true)}
            title={t('Full-text search & command palette ({shortcut})', { shortcut: shortcut('K') })}
            aria-label={t('Command palette')}
          >
            <SearchIcon />
            <kbd>{shortcut('K')}</kbd>
          </button>
          <QuickModelMenu status={llm} role={aiRole} onOpenSettings={() => setSettingsTab('model')} onChanged={checkLlm} />
          {view === 'doc' && doc && (
            <button
              type="button"
              className={`side-fold ann-bar-toggle${rightShown ? ' on' : ''}`}
              onClick={() => showRight(!rightShown)}
              aria-pressed={rightShown}
              title={t('Right panel')}
              aria-label={t('Right panel')}
            >
              <RightSidebarIcon />
            </button>
          )}
        </div>
      </header>

      <nav className="activity-rail" aria-label={t('Workspace')}>
        <div className="rail-group rail-top-group" ref={railGroupRef}>
          {railOrder.map((id, idx) => {
            const item = railItems[id]
            const isDragging = draggingRailId === id
            const showLineBefore = draggingRailId !== null && dropRailIdx === idx
            return (
              <div key={id} className="rail-slot">
                {showLineBefore && <span className="rail-drop-line" aria-hidden="true" />}
                <button
                  type="button"
                  data-rail-id={id}
                  className={`rail-btn${item.active ? ' active' : ''}${isDragging ? ' dragging' : ''}`}
                  onPointerDown={e => startRailDrag(id, e)}
                  onClick={() => {
                    if (didDragRailRef.current) return
                    item.onClick()
                  }}
                  title={item.title}
                  aria-label={item.label}
                >
                  {item.icon}
                  {item.dot && <span className="rail-dot" />}
                </button>
              </div>
            )
          })}
          {draggingRailId !== null && dropRailIdx === railOrder.length && (
            <span className="rail-drop-line tail" aria-hidden="true" />
          )}
        </div>
        <div className="rail-group rail-bottom">
          <button
            type="button"
            className="rail-btn"
            onClick={pickPdf}
            disabled={!!busy}
            title={zoteroConnected ? t('Add a PDF file to Zotero and open it') : t('Open a PDF file')}
            aria-label={zoteroConnected ? t('Add a PDF file to Zotero and open it') : t('Open a PDF file')}
          >
            <PdfIcon />
          </button>
          <button
            type="button"
            className="rail-btn"
            onClick={toggleAppTheme}
            aria-pressed={theme === 'dark'}
            title={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
            aria-label={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
          >
            <ThemeToggleSunIcon size={17} />
          </button>
          <button
            type="button"
            className="rail-btn"
            onClick={() => setSettingsTab('general')}
            title={`${t('Settings')} (${shortcut(',')})`}
            aria-label={t('Settings')}
          >
            <GearIcon size={17} />
            {llm?.problem && !llm.backup && <span className="settings-dot warn rail-warn" aria-hidden="true" />}
          </button>
        </div>
      </nav>
      <aside className="side" aria-hidden={sideHidden || undefined} inert={sideHidden || undefined}>
        <ViewBoundary resetKey={`${tab.id}:${view}:${doc?.id ?? ''}:${sideTab === 'info' ? 'notes' : sideTab}`}>
        {view === 'doc' && doc && (
          <PanelTabs label={t('Sidebar')} tabs={SIDE_TABS} open={sideTab} onOpen={pickSideTab} />
        )}
        {doc && (sideTab === 'notes' || sideTab === 'info') ? (
          (() => {
              const zKey = doc.id.startsWith('zotero-') ? doc.id.slice('zotero-'.length).toUpperCase() : null
              const curZoteroItem =
                (zKey && allZoteroItems.find(it => it.key.toUpperCase() === zKey)) ||
                (zoteroLink && allZoteroItems.find(it => it.key === zoteroLink.itemKey)) ||
                null
              return (
              <AnnotationsPanel
                docId={doc.id}
                tab={sideTab === 'info' ? 'info' : 'annotations'}
                annotations={annotations}
                docTitle={doc.title}
                docSource={doc.source}
                zoteroLink={zoteroLink}
                zoteroItem={curZoteroItem}
                zoteroConnected={zoteroConnected}
                collections={zoteroCols}
                syncing={annSyncing}
                syncNotice={annSyncNotice}
                syncError={annSyncError}
                selectedId={selectedAnnId}
                onSelect={setSelectedAnnId}
                onJump={id => {
                  showPaper()
                  setSelectedAnnId(id)
                  setJumpTo(prev => ({ id, seq: (prev?.seq ?? 0) + 1 }))
                }}
                onAddNote={async (comment, color) => void (await createAnnotation({ annotationType: 'note', color, text: '', comment }, true))}
                onUpdate={updateAnnotation}
                onDelete={deleteAnnotation}
                onSaveZoteroItem={updated => {
                  const targetDocId = `zotero-${updated.key.toLowerCase()}`
                  setAllZoteroItems(prev => prev.map(it => (it.key === updated.key ? updated : it)))
                  setPapers(ps => ps.map(p => (p.id === targetDocId || p.id === doc.id ? { ...p, title: updated.title } : p)))
                  if (doc.id === targetDocId || zoteroLink?.itemKey === updated.key) {
                    setDoc(cur => (cur ? { ...cur, title: updated.title } : cur))
                    setTabState(prev => ({
                      ...prev,
                      tabs: prev.tabs.map(t => (t.docId === doc.id ? { ...t, title: updated.title } : t)),
                    }))
                  }
                  setZoteroRefresh(n => n + 1)
                }}
                onSaveDocToZotero={async cols => {
                  const res = await api.zoteroAddExistingDoc(doc.id, cols)
                  setAllZoteroItems(prev => {
                    const has = prev.some(it => it.key === res.item.key)
                    return has ? prev.map(it => (it.key === res.item.key ? res.item : it)) : [res.item, ...prev]
                  })
                  await refreshList()
                  setZoteroRefresh(n => n + 1)
                  if (res.meta.id !== doc.id) {
                    setTabState(prev => ({
                      ...prev,
                      tabs: prev.tabs.map(t => (t.docId === doc.id ? { ...t, docId: res.meta.id, title: res.meta.title } : t)),
                    }))
                    await open(res.meta.id, false, mode, true)
                  }
                }}
                onCopyMarkdown={() => exportStudyNote(doc, 'copy')}
                onExportMarkdown={() => void exportStudyNote(doc, 'save')}
                onSync={async () => void (await syncAnnotations(doc.id, false))}
              />
              )
          })()
        ) : view === 'doc' && doc && sideTab === 'outline' ? (
          <OutlinePanel items={outline} activeBlock={crumbPath.length ? crumbPath[crumbPath.length - 1]!.blockIndex : null} onJump={jumpToBlock} />
        ) : (
        <>
        <form className="import" noValidate onSubmit={submitArxiv}>
          <input
            ref={importField}
            defaultValue={importText.current}
            required
            onChange={e => {
              importText.current = e.target.value
            }}
            placeholder={t('Search arXiv · ID · URL')}
            spellCheck={false}
            disabled={!!busy}
            aria-label={t('arXiv search, ID or URL')}
          />
          <button
            type="submit"
            className="import-search-btn"
            disabled={!!busy}
            title={t('Search')}
            aria-label={t('Search')}
          >
            <SearchIcon />
          </button>
        </form>
        {search && (
          <button className={`search-tab${view === 'search' ? ' active' : ''}`} onClick={() => setView('search')}>
            <span className="t">{t('Search: {query}', { query: search.query })}</span>
            <span className="n">{search.loading && !search.hits.length ? '…' : search.total.toLocaleString()}</span>
          </button>
        )}
        <ZoteroCollectionsNav
          localOnlyCount={localOnly.length}
          config={zoteroConfig}
          collections={zoteroCols}
          allItems={allZoteroItems}
          loading={zoteroColsLoading}
          selectedCol={selectedZoteroCol}
          isZoteroView={view === 'zotero'}
          savedSearches={savedSearches}
          activeTags={activeTags}
          tagColors={tagColors}
          offlinePending={offlineQueue.pending}
          offlineOnline={offlineQueue.online}
          offlineSyncing={offlineQueue.syncing}
          onSelectCol={col => {
            setSelectedZoteroCol(col)
            focusZoteroTab()
          }}
          onRefresh={() => setZoteroRefresh(n => n + 1)}
          onCollectionsMutated={(nextCols, deletedColKeys, deletedDocIds) => {
            setZoteroCols(nextCols)
            try {
              localStorage.setItem('openpaper.zotero.cols.v1', JSON.stringify(nextCols))
            } catch {
              /* ignore */
            }
            if (deletedColKeys?.length && selectedZoteroCol && deletedColKeys.includes(selectedZoteroCol)) {
              setSelectedZoteroCol(null)
            }
            if (deletedDocIds?.length) {
              const delSet = new Set(deletedDocIds)
              setPapers(ps => ps.filter(p => !delSet.has(p.id)))
              setRecentIds(prev => prev.filter(x => !delSet.has(x)))
              setTabState(prev => ({
                ...prev,
                tabs: prev.tabs.map(t => (t.docId && delSet.has(t.docId) ? { ...t, docId: null, title: '', view: 'zotero' } : t)),
              }))
              if (doc && delSet.has(doc.id)) setDoc(null)
              refreshActiveTranslations()
            }
            setZoteroRefresh(n => n + 1)
          }}
          onDeleteSavedSearch={handleDeleteSavedSearch}
          onToggleTag={tag => {
            handleToggleTag(tag)
            focusZoteroTab()
          }}
          onSetTagColor={handleSetTagColor}
          onRenameTag={handleRenameTag}
          onDeleteTag={handleDeleteTag}
          onDropPapers={handleDropPapers}
          onSyncOffline={() => void offlineQueue.syncNow()}
          onOpenSettings={() => setSettingsTab('zotero')}
        />
        </>
        )}
        </ViewBoundary>
      </aside>
      {!sideHidden && (
        <div
          className="side-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Sidebar width')}
          title={t('Drag to resize · double-click to reset')}
          onPointerDown={resizeSide}
          onDoubleClick={() => {
            localStorage.setItem('openpaper.sideWidth', String(SIDE_W))
            setSideW(SIDE_W)
          }}
        />
      )}

      <div className="main-col">
      <main className={`main${inSplit ? ' in-split' : ''}${view === 'ai' || view === 'matrix' || view === 'synthesis' || view === 'experiment' || view === 'graph' || view === 'hot' || view === 'ranking' ? ' in-workspace' : ''}`}>
        <ViewBoundary resetKey={`${tab.id}:${view}:${doc?.id ?? ''}:${paperView}`}>
        {llm?.problem && !llm.backups && <ProblemNotice status={llm} onOpen={() => setSettingsTab('model')} />}
        {(() => {
          const activeStatusErr = status?.error && status.error !== dismissedStatusErr ? status.error : null
          const activeErr = error ?? activeStatusErr
          if (!activeErr) return null
          const low = activeErr.toLowerCase()
          const looksLlm = /(model|key|cli|claude|codex|gemini|openai|antigravity|rate|limit|quota|401|429|api|auth|timeout)/.test(low)
          const looksZotero = /(zotero|webdav|collection|storage|attachment)/.test(low)
          return (
            <div className="error error-recovery" role="alert">
              <div className="error-recovery-text">{activeErr}</div>
              <div className="error-recovery-actions">
                {view === 'doc' && doc && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null)
                        setDismissedStatusErr(null)
                        void open(doc.id, true, mode)
                      }}
                    >
                      {t('Retry')}
                    </button>
                    <button
                      type="button"
                      disabled={reloadingDoc}
                      onClick={() => {
                        setError(null)
                        setDismissedStatusErr(null)
                        void refetchDocSource(doc.id)
                      }}
                    >
                      {t('Re-fetch original paper')}
                    </button>
                  </>
                )}
                {looksLlm && (
                  <button type="button" onClick={() => setSettingsTab('model')}>
                    {t('Model settings')}
                  </button>
                )}
                {looksZotero && (
                  <button type="button" onClick={() => setSettingsTab('zotero')}>
                    {t('Zotero settings')}
                  </button>
                )}
                <button type="button" onClick={() => setSettingsTab('general')}>
                  {t('Diagnostics')}
                </button>
                <button
                  type="button"
                  className="error-dismiss"
                  onClick={() => {
                    if (error) setError(null)
                    if (status?.error) setDismissedStatusErr(status.error)
                  }}
                  aria-label={t('Dismiss')}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            </div>
          )
        })()}
        {busy && <div className="notice">{busy}</div>}
        {view === 'doc' && doc && paperView === 'reader' && !inSplit && isOldPdfReading(doc) && !status?.running && !keptOldReading.has(doc.id) && Object.keys(tr).length > 0 && (
          <div className="notice" role="status">
            {reloadingDoc ? t('Making it again…') : tx('This text was made from the PDF by an older version. {remake} fixes broken words and adds figures; paragraphs that change need translating again. {keep}', {
              remake: (
                <button className="notice-link" onClick={() => void reloadDocComponents(doc.id)}>
                  {t('Make it again')}
                </button>
              ),
              keep: (
                <button className="notice-link ico" onClick={() => setKeptOldReading(prev => new Set(prev).add(doc.id))} title={t('Not now')} aria-label={t('Not now')}><Glyph name="close" /></button>
              ),
            })}
          </div>
        )}
        {!tab.docId && busyTabs.has(tab.id) && <div className="notice">{t('Fetching the paper from arXiv…')}</div>}
        {view === 'zotero' && <ContinueReading papers={papers} onOpen={(id, title) => openPaperInTab(id, title, false)} />}
        {view === 'zotero' ? (
          <ZoteroLibrary
            config={zoteroConfig}
            collections={zoteroCols}
            allItems={allZoteroItems}
            papers={papers}
            recentIds={recentIds}
            selectedCol={selectedZoteroCol}
            collectionName={selectedColName}
            savedSearches={savedSearches}
            activeTags={activeTags}
            tagColors={tagColors}
            refreshToken={zoteroRefresh}
            busyPdf={!!busy}
            onOpenSettings={() => setSettingsTab('zotero')}
            renderLocalOnly={() => (
              <LocalPapers
                papers={localOnly}
                zoteroConnected={zoteroConnected}
                onOpen={(id, inNewTab) =>
                  openPaperInTab(id, papers.find(p => p.id === id)?.title ?? '', true, inNewTab)
                }
                onAddToZotero={async id => {
                  const res = await api.zoteroAddExistingDoc(id, [])
                  setAllZoteroItems(prev =>
                    prev.some(it => it.key === res.item.key) ? prev : [res.item, ...prev]
                  )
                  setTabState(prev => ({
                    ...prev,
                    tabs: prev.tabs.map(x => (x.docId === id ? { ...x, docId: res.meta.id, title: res.meta.title } : x)),
                  }))
                  await refreshList()
                  setZoteroRefresh(n => n + 1)
                }}
                onDelete={async id => {
                  await api.remove(id)
                  setPapers(ps => ps.filter(p => p.id !== id))
                  setRecentIds(prev => prev.filter(x => x !== id))
                  setTabState(prev => ({
                    ...prev,
                    tabs: prev.tabs.map(x => (x.docId === id ? { ...x, docId: null, title: '', view: 'zotero' } : x)),
                  }))
                  if (doc?.id === id) setDoc(null)
                  refreshActiveTranslations()
                }}
              />
            )}
            onAddPdf={() => void pickPdf()}
            onImported={res => void handleZoteroImported(res)}
            onOpenExisting={(id, inNewTab) =>
              openPaperInTab(id, papers.find(p => p.id === id)?.title ?? '', true, !!inNewTab)
            }
            onRead={(id, read) => {
              setPapers(ps => ps.map(p => (p.id === id ? { ...p, read } : p)))
              api.setRead(id, read).catch(err => {
                setPapers(ps => ps.map(p => (p.id === id ? { ...p, read: !read } : p)))
                setError(errorText(err))
              })
            }}
            onItemUpdated={(docId, newTitle, updatedItem) => {
              if (docId && newTitle) {
                setPapers(ps => ps.map(p => (p.id === docId ? { ...p, title: newTitle } : p)))
              }
              if (updatedItem) {
                setAllZoteroItems(prev => prev.map(it => (it.key === updatedItem.key ? updatedItem : it)))
              }
              setZoteroRefresh(n => n + 1)
            }}
            onItemDeleted={docId => {
              setPapers(ps => ps.filter(p => p.id !== docId))
              setRecentIds(prev => prev.filter(x => x !== docId))
              const delKey = docId.startsWith('zotero-') ? docId.slice('zotero-'.length).toUpperCase() : ''
              if (delKey) setAllZoteroItems(prev => prev.filter(it => it.key.toUpperCase() !== delKey))
              setTabState(prev => ({
                ...prev,
                tabs: prev.tabs.map(t => (t.docId === docId ? { ...t, docId: null, title: '', view: 'zotero' } : t)),
              }))
              if (doc?.id === docId) setDoc(null)
              refreshActiveTranslations()
              setZoteroRefresh(n => n + 1)
            }}
            onBatchMutated={updatedList => {
              if (updatedList?.length) {
                const byKey = new Map(updatedList.map(it => [it.key, it]))
                setAllZoteroItems(prev => prev.map(it => byKey.get(it.key) ?? it))
              }
              setZoteroRefresh(n => n + 1)
            }}
            onBatchDeleted={docIds => {
              const delSet = new Set(docIds)
              const delKeys = new Set(
                docIds.filter(d => d.startsWith('zotero-')).map(d => d.slice('zotero-'.length).toUpperCase())
              )
              setPapers(ps => ps.filter(p => !delSet.has(p.id)))
              setRecentIds(prev => prev.filter(x => !delSet.has(x)))
              setAllZoteroItems(prev => prev.filter(it => !delKeys.has(it.key.toUpperCase())))
              setTabState(prev => ({
                ...prev,
                tabs: prev.tabs.map(t => (t.docId && delSet.has(t.docId) ? { ...t, docId: null, title: '', view: 'zotero' } : t)),
              }))
              if (doc && delSet.has(doc.id)) setDoc(null)
              refreshActiveTranslations()
              setZoteroRefresh(n => n + 1)
            }}
            onToggleTag={handleToggleTag}
            onClearTags={() => setActiveTags([])}
            onSaveSearch={handleSaveSearch}
            onDeleteSavedSearch={handleDeleteSavedSearch}
            onComparePapers={openCompareForZoteroItems}
            onForceRefreshAll={forceRefreshAllZoteroItems}
            onMergedDuplicates={handleMergedDuplicates}
          />
        ) : view === 'ai' ? (
          <Suspense fallback={null}>
            <AiChat
            state={chat}
            lang={lang}
            mode={aiMode}
            onMode={setAiMode}
            saved={savedArxivIds}
            working={working}
            savedRoadmaps={savedRoadmaps}
            zoteroConnected={zoteroConnected}
            addingZotero={addingZotero}
            addedZotero={addedZotero}
            onAsk={q => void ask(q)}
            onTranslate={hit => void openHit(hit, chatError)}
            onAddZotero={hit => void addHitToZotero(hit, chatError)}
            onWeb={hit => openWeb(hit.id)}
            onOpenRoadmap={(docId, title) => showRoadmap(docId, title, false)}
            onClearChat={() => setChat({ messages: [], loading: false })}
            onOpenPromptSettings={openPromptSettings}
          />
          </Suspense>
        ) : ENABLE_RESEARCH_WORKSPACES && view === 'matrix' ? (
          <Suspense fallback={null}>
            <MatrixView
              matrixId={selectedZoteroCol && !isSpecialView(selectedZoteroCol) ? `col-${selectedZoteroCol}` : 'library-all'}
              matrixName={
                selectedZoteroCol && !isSpecialView(selectedZoteroCol)
                  ? zoteroCols.find(c => c.key === selectedZoteroCol)?.name ?? t('Literature Matrix')
                  : t('Literature Matrix')
              }
              seedPapers={papers}
              allPapers={papers}
              allZoteroItems={allZoteroItems}
              lang={lang}
              onOpenPaper={(pid, evRef) => {
                const m = papers.find(p => p.id === pid)
                if (evRef) pendingJumpRef.current = { docId: pid, target: `ref:${evRef}` }
                openPaperInTab(pid, m?.title ?? pid, false)
              }}
              onComparePapers={setComparePapers}
              onOpenPromptSettings={openPromptSettings}
            />
          </Suspense>
        ) : ENABLE_RESEARCH_WORKSPACES && view === 'synthesis' ? (
          <Suspense fallback={null}>
            <SynthesisView
              allPapers={papers}
              allZoteroItems={allZoteroItems}
              lang={lang}
              onOpenPaper={(pid, refOrAnn) => {
                const m = papers.find(p => p.id === pid)
                if (refOrAnn) {
                  const target = refOrAnn.startsWith('ann:') ? refOrAnn.slice(4) : `ref:${refOrAnn}`
                  pendingJumpRef.current = { docId: pid, target }
                }
                openPaperInTab(pid, m?.title ?? pid, false)
              }}
              onOpenPromptSettings={openPromptSettings}
            />
          </Suspense>
        ) : ENABLE_RESEARCH_WORKSPACES && view === 'experiment' ? (
          <Suspense fallback={null}>
            <ExperimentView
              allPapers={papers}
              allZoteroItems={allZoteroItems}
              lang={lang}
              onOpenPaper={(pid, refOrAnn) => {
                const m = papers.find(p => p.id === pid)
                if (refOrAnn) {
                  const target = refOrAnn.startsWith('ann:') ? refOrAnn.slice(4) : `ref:${refOrAnn}`
                  pendingJumpRef.current = { docId: pid, target }
                }
                openPaperInTab(pid, m?.title ?? pid, false)
              }}
              onOpenPromptSettings={openPromptSettings}
            />
          </Suspense>
        ) : view === 'ranking' ? (
          <Suspense fallback={null}>
            <RankingView
              lang={lang}
              modelLogoId={activeLogo}
              onOpenWeb={url => void api.openExternalUrl(url).catch(e => setError(errorText(e)))}
            />
          </Suspense>
        ) : view === 'hot' ? (
          <Suspense fallback={null}>
            <HotPapersView
              lang={lang}
              modelLogoId={activeLogo}
              saved={savedArxivIds}
              working={working}
              addingZotero={addingZotero}
              onOpen={item => {
                if (item.arxivId) {
                  void openHit(
                    {
                      id: item.arxivId,
                      title: item.title,
                      authors: item.authors,
                      summary: item.summary,
                      published: item.published,
                      category: item.topics[0] ?? '',
                    },
                    msg => setError(msg)
                  )
                } else {
                  const fallback = item.alphaxivUrl || item.huggingfaceUrl
                  if (fallback) void api.openExternalUrl(fallback).catch(e => setError(errorText(e)))
                }
              }}
              onAddZotero={item => {
                if (!item.arxivId) return
                void addHitToZotero(
                  {
                    id: item.arxivId,
                    title: item.title,
                    authors: item.authors,
                    summary: item.summary,
                    published: item.published,
                    category: item.topics[0] ?? '',
                  },
                  msg => setError(msg)
                )
              }}
              onOpenWeb={url => void api.openExternalUrl(url).catch(e => setError(errorText(e)))}
            />
          </Suspense>
        ) : view === 'graph' ? (
          <Suspense fallback={null}>
            <CitationGraphView
              lang={lang}
              modelLogoId={activeLogo}
              allZoteroItems={allZoteroItems}
              collections={zoteroCols}
              onOpenPaper={async (pid, zoteroKey) => {
                const m = papers.find(p => p.id === pid)
                if (m) {
                  openPaperInTab(pid, m.title, false)
                  return
                }
                const zMatch =
                  (zoteroKey ? allZoteroItems.find(it => it.key === zoteroKey) : undefined) ??
                  allZoteroItems.find(it => `zotero-${it.key.toLowerCase()}` === pid)
                if (zMatch) {
                  try {
                    const res = await api.zoteroImport(zMatch)
                    await handleZoteroImported(res)
                  } catch (e) {
                    setError(errorText(e))
                  }
                  return
                }
                openPaperInTab(pid, pid, false)
              }}
              onBuildRoadmap={(pid, title) => showRoadmap(pid, title, false)}
            />
          </Suspense>
        ) : view === 'roadmap' && roadmap ? (
          <Suspense fallback={null}>
          <RoadmapView
            state={roadmap}
            lang={lang}
            saved={savedArxivIds}
            working={working}
            addingZotero={addingZotero}
            onOpen={item => {
              const inTab = tab.id
              void openHit({ id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' }, msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r)))
            }}
            onAddZotero={item => {
              const inTab = tab.id
              void addHitToZotero({ id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' }, msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r)))
            }}
            onWeb={id => openWeb(id)}
            onRegenerate={() => showRoadmap(roadmap.docId, roadmap.seedTitle, true)}
            onOpenPromptSettings={openPromptSettings}
            onBack={() => void open(roadmap.docId, false)}
          />
          </Suspense>
        ) : view === 'search' && search ? (
          <SearchResults
            state={search}
            saved={new Set(papers.map(p => arxivIdOf(p.id)).filter((x): x is string => !!x))}
            working={working}
            zoteroConnected={zoteroConnected}
            addingZotero={addingZotero}
            addedZotero={addedZotero}
            onOpen={hit => {
              const inTab = tab.id
              void openHit(hit, msg => setSearchIn(inTab, prev => (prev ? { ...prev, error: msg } : prev)))
            }}
            onAddZotero={hit => {
              const inTab = tab.id
              void addHitToZotero(hit, msg => setSearchIn(inTab, prev => (prev ? { ...prev, error: msg } : prev)))
            }}
            onWeb={hit => openWeb(hit.id)}
            onMore={() => void runSearch(search.query, search.hits.length)}
          />
        ) : doc ? (
          <div className={`reader-shell${rightShown ? ' with-tr' : ''}${inSplit ? ' with-split' : ''}`}>
            {inSplit ? (
              <div
                className="split-stage"
                ref={splitStageRef}
                style={{ '--split-pct': `${splitPct}%` } as React.CSSProperties}
              >
                <div className="split-pane-col split-left-col">
                  <header className="split-sec-head">
                    <select
                      className="split-paper-select"
                      value={doc.id}
                      onChange={e => {
                        const nextId = e.target.value
                        if (!nextId || nextId === doc.id) return
                        const meta = papers.find(p => p.id === nextId)
                        patchTab(activeTab.current, () => ({ docId: nextId, title: meta?.title ?? nextId }))
                        void open(nextId, false)
                      }}
                      aria-label={t('Left paper')}
                    >
                      {papers.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                    <DockScroll className="split-bar">
                      {pdfPane.left ? <span className="dock-pdf" ref={setPdfControls} /> : textPane.left ? textPens : null}
                      <span className="split-tools" ref={setPaneTools} />
                    </DockScroll>
                    <button
                      type="button"
                      className="ann-icon-btn"
                      onClick={() => {
                        const d = secondary.doc
                        if (d) {
                          patchTab(activeTab.current, () => ({ docId: d.id, title: d.title, splitOpen: false, splitDocId: null }))
                          void open(d.id, false)
                        } else {
                          setSplitOpen(false)
                        }
                      }}
                      title={t('Close split view')}
                      aria-label={t('Close')}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </header>
                  <div className={`split-scroll-pane${pdfPane.left ? ' is-pdf' : ''}`}>
                    {paperView === 'roadmap' && roadmap ? (
                      <Suspense fallback={null}>
                        <RoadmapView
                          state={roadmap}
                          lang={lang}
                          saved={savedArxivIds}
                          working={working}
                          addingZotero={addingZotero}
                          onOpen={item => {
                            const inTab = tab.id
                            void openHit(
                              { id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' },
                              msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r))
                            )
                          }}
                          onAddZotero={item => {
                            const inTab = tab.id
                            void addHitToZotero(
                              { id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' },
                              msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r))
                            )
                          }}
                          onWeb={id => openWeb(id)}
                          onFeedbackRebuild={() => showRoadmap(roadmap.docId, roadmap.seedTitle, true)}
                          onOpenPromptSettings={openPromptSettings}
                        />
                      </Suspense>
                    ) : pdfPane.left ? (
                      <Suspense fallback={null}>
                        <PdfViewer
                          split
                          doc={doc}
                          tr={tr}
                          lang={lang}
                          annotations={annotations}
                          tocDepth={tocDepth}
                          jumpTo={jumpTo}
                          linked={false}
                          controls={pdfControls}
                          reloadKey={pdfReload}
                          onJumped={clearJump}
                          onProgress={onReaderProgress}
                          onActiveBlock={setActiveBlock}
                          onOpenAnnotationSidebar={openAnnotation}
                          onCreateAnnotation={(input, id) => createAnnotation(input, false, false, id)}
                          onUpdateAnnotation={updateAnnotation}
                          onDeleteAnnotation={deleteAnnotation}
                          onUnavailable={() => setNoPdf(prev => new Set(prev).add(doc.id))}
                          onReadText={() => setNoPdf(prev => new Set(prev).add(doc.id))}
                        />
                      </Suspense>
                    ) : (
                      <Reader
                        doc={doc}
                        tr={tr}
                        lang={lang}
                        swapped={false}
                        cols={splitHasPdf.left ? 'tr' : splitColsL}
                        zoom={zoom}
                        trLabel={mode === 'easy' ? t('{language} · easy', { language: langName }) : langName}
                        annotations={annotations}
                        tocDepth={tocDepth}
                        jumpTo={jumpTo}
                        resources={docResources}
                        pane="left"
                        onProgress={onReaderProgress}
                        onActiveBlock={setActiveBlock}
                        onOpenAnnotationSidebar={id => {
                          setSelectedAnnId(id)
                          setAnnOpen(true)
                        }}
                        onUpdateAnnotation={updateAnnotation}
                        onDeleteAnnotation={deleteAnnotation}
                        onRetryUnit={status?.running ? undefined : retryTranslationUnit}
                      />
                    )}
                  </div>
                </div>
                <div
                  className="split-center-handle"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t('Split width')}
                  title={t('Drag to resize · double-click to reset')}
                  onPointerDown={resizeSplitCenter}
                  onDoubleClick={() => {
                    localStorage.setItem('readdikulus.splitPct', '50')
                    setSplitPct(50)
                  }}
                />
                <div className="split-pane-col split-right-col">
                  <header className="split-sec-head">
                    <select
                      className="split-paper-select"
                      value={secondary.docId ?? ''}
                      onChange={e => secondary.setDocId(e.target.value || null)}
                      aria-label={t('Compare with paper')}
                    >
                      {papers.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                    <DockScroll className="split-bar">
                      {pdfPane.right ? <span className="dock-pdf" ref={setPdfControlsR} /> : textPane.right ? textPens : null}
                      <span className="split-tools" ref={setPaneToolsR} />
                    </DockScroll>
                    <button
                      type="button"
                      className="ann-icon-btn"
                      onClick={() => setSplitOpen(false)}
                      title={t('Close split view')}
                      aria-label={t('Close')}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </header>
                  <div className={`split-scroll-pane${pdfPane.right ? ' is-pdf' : ''}`}>
                    {secondary.error && <div className="error">{secondary.error}</div>}
                    {paperView === 'roadmap' ? (
                      secondary.roadmap ? (
                        <Suspense fallback={null}>
                          <RoadmapView
                            state={secondary.roadmap}
                            lang={lang}
                            saved={savedArxivIds}
                            working={working}
                            addingZotero={addingZotero}
                            onOpen={item => {
                              const inTab = tab.id
                              void openHit(
                                { id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' },
                                msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r))
                              )
                            }}
                            onAddZotero={item => {
                              const inTab = tab.id
                              void addHitToZotero(
                                { id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' },
                                msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r))
                              )
                            }}
                            onWeb={id => openWeb(id)}
                            onFeedbackRebuild={() => void secondary.loadRoadmap(true)}
                            onOpenPromptSettings={openPromptSettings}
                          />
                        </Suspense>
                      ) : (
                        <div className="split-empty-state muted">{t('Loading…')}</div>
                      )
                    ) : secondary.loading && !secondary.doc ? (
                      <div className="split-empty-state muted">{t('Loading…')}</div>
                    ) : secondary.doc && pdfPane.right ? (
                      <Suspense fallback={null}>
                        <PdfViewer
                          split
                          doc={secondary.doc}
                          tr={secondary.tr}
                          lang={lang}
                          annotations={secondary.annotations}
                          tocDepth={tocDepth}
                          jumpTo={null}
                          linked={false}
                          controls={pdfControlsR}
                          reloadKey={pdfReloadR}
                          onJumped={nothing}
                          onProgress={nothing}
                          onActiveBlock={nothing}
                          onCreateAnnotation={secondary.createAnnotation}
                          onUpdateAnnotation={secondary.updateAnnotation}
                          onDeleteAnnotation={secondary.deleteAnnotation}
                          onUnavailable={() => setNoPdf(prev => new Set(prev).add(secondary.doc!.id))}
                          onReadText={() => setNoPdf(prev => new Set(prev).add(secondary.doc!.id))}
                        />
                      </Suspense>
                    ) : secondary.doc ? (
                      <Reader
                        doc={secondary.doc}
                        tr={secondary.tr}
                        lang={lang}
                        swapped={false}
                        cols={splitHasPdf.right ? 'tr' : secondary.cols}
                        zoom={zoom}
                        trLabel={secondary.mode === 'easy' ? t('{language} · easy', { language: langName }) : langName}
                        annotations={secondary.annotations}
                        tocDepth={tocDepth}
                        resources={secondary.resources}
                        pane="right"
                        onUpdateAnnotation={secondary.updateAnnotation}
                        onDeleteAnnotation={secondary.deleteAnnotation}
                        onRetryUnit={secondary.status?.running ? undefined : secondary.retryUnit}
                      />
                    ) : (
                      <div className="split-empty-state muted">{t('Select a paper above to read side by side.')}</div>
                    )}
                  </div>
                </div>
              </div>
            ) : paperView === 'roadmap' ? (
              roadmap?.docId === doc.id ? (
              <Suspense fallback={null}>
              <RoadmapView
                state={roadmap}
                lang={lang}
                saved={savedArxivIds}
                working={working}
                addingZotero={addingZotero}
                onOpen={item => {
                  const inTab = tab.id
                  void openHit({ id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' }, msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r)))
                }}
                onAddZotero={item => {
                  const inTab = tab.id
                  void addHitToZotero({ id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' }, msg => setRoadmapIn(inTab, r => (r ? { ...r, error: msg } : r)))
                }}
                onWeb={id => openWeb(id)}
                onFeedbackRebuild={() => showRoadmap(roadmap.docId, roadmap.seedTitle, true)}
                onOpenPromptSettings={openPromptSettings}
              />
              </Suspense>
              ) : <div />
            ) : paperView === 'pdf' ? (
              <Suspense fallback={null}>
              <PdfViewer
                doc={doc}
                tr={tr}
                lang={lang}
                annotations={annotations}
                tocDepth={tocDepth}
                jumpTo={jumpTo}
                linked={trSide}
                controls={pdfControls}
                reloadKey={pdfReload}
                onJumped={clearJump}
                onProgress={onReaderProgress}
                onActiveBlock={setActiveBlock}
                onOpenAnnotationSidebar={openAnnotation}
                onCreateAnnotation={(input, id) => createAnnotation(input, false, false, id)}
                onUpdateAnnotation={updateAnnotation}
                onDeleteAnnotation={deleteAnnotation}
                onUnavailable={() => {
                  if (!askedForPdf.current.has(doc.id)) setNoPdf(prev => new Set(prev).add(doc.id))
                }}
                onReadText={() => setPaperView('reader')}
              />
              </Suspense>
            ) : (
              <Reader
                doc={doc}
                tr={tr}
                lang={lang}
                swapped={swapped}
                cols={cols}
                zoom={zoom}
                trLabel={mode === 'easy' ? t('{language} · easy', { language: langName }) : langName}
                annotations={annotations}
                tocDepth={tocDepth}
                jumpTo={jumpTo}
                resources={docResources}
                pane="single"
                onProgress={onReaderProgress}
                onActiveBlock={setActiveBlock}
                onSwap={toggleSwap}
                onOpenAnnotationSidebar={openAnnotation}
                onUpdateAnnotation={updateAnnotation}
                onDeleteAnnotation={deleteAnnotation}
                onRetryUnit={status?.running ? undefined : retryTranslationUnit}
              />
            )}
            {rightShown && (
              <div className={`tr-shell on-${rightTabNow}`}>
                <div
                  className="ide-pane-resize"
                  role="separator"
                  aria-orientation="vertical"
                  title={t('Drag to resize · double-click to reset')}
                  onPointerDown={resizeTranslation}
                  onDoubleClick={() => {
                    localStorage.setItem(TR_SIDE_KEY, String(TR_SIDE_W))
                    setTrSideW(TR_SIDE_W)
                  }}
                />
                <div className="tr-shell-head">
                  <PanelTabs label={t('Right panel')} tabs={rightTabs.map(m => ({ id: m, name: m === 'ai' || m === 'note' ? RIGHT_TAB_LABEL[m] : t(RIGHT_TAB_LABEL[m]), icon: RIGHT_TAB_ICON[m] }))} open={rightTabNow} onOpen={setRightTab} />
                  <button type="button" className="ann-card-icon-btn" onClick={() => showRight(false)} title={t('Close')} aria-label={t('Close')}>
                    <CloseIcon size={12} />
                  </button>
                </div>
                <ViewBoundary resetKey={`${doc.id}:${rightTabNow}`}>
                {rightTabNow === 'ai' ? (
                  <DockedAssistantPane
                    ask={assistant}
                    keeper={keeper}
                    docTitle={doc.title}
                    modelLogoId={modelLogo(askLlm?.backup ?? askLlm)}
                    onJumpRef={refLabel => {
                      showPaper()
                      setJumpTo(prev => ({ id: `ref:${refLabel}`, seq: (prev?.seq ?? 0) + 1 }))
                    }}
                  />
                ) : rightTabNow === 'guide' ? (
                  <GuidePanel doc={doc} lang={lang} onJump={jumpInPaper} />
                ) : rightTabNow === 'code' ? (
                  <CodePanel doc={doc} lang={lang} resources={docResources} onJump={jumpInPaper} />
                ) : rightTabNow === 'note' ? (
                  <NotesPanel
                    key={doc.id}
                    docId={doc.id}
                    docTitle={doc.title}
                    notes={paperNotes}
                    error={annSyncError}
                    showNote={showNote}
                    onNoteShown={noteShown}
                    onSave={savePaperNote}
                    onRest={docId => sendNotes(docId, 300)}
                    onDelete={deletePaperNote}
                    onOrganize={
                      annotations.length > 0
                        ? () => {
                            openSideChat()
                            assistant.send(
                              t('Organize my saved highlights and notes on this paper into a clean, structured Markdown study note with key takeaways, equations, and citation chips.'),
                              null
                            )
                          }
                        : undefined
                    }
                    onCopy={() => exportStudyNote(doc, 'copy')}
                    onExport={() => void exportStudyNote(doc, 'save')}
                  />
                ) : (
                <>
                {(translated > 0 || status?.running || otherHas) && (
                  <div className="tr-bar">
                    <span>{langName}</span>
                    {translated > 0 && !status?.running && (status?.outdated || remaining > 0) && (
                      <button
                        type="button"
                        className="tr-easy tr-more"
                        onClick={() => void open(doc.id, status?.outdated && mode === 'plain' ? 'redo' : true, mode)}
                        title={status?.outdated ? t('Translates again from the start in a more readable style. The current translation stays until it finishes') : undefined}
                      >
                        {status?.outdated ? t('Retranslate in the new style') : t('Continue ({n} left)', { n: remaining })}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`tr-easy${mode === 'easy' ? ' on' : ''}`}
                      aria-pressed={mode === 'easy'}
                      onClick={() => void open(doc.id, true, mode === 'easy' ? 'plain' : 'easy')}
                      title={mode === 'easy' ? t('Faithful translation') : t('Easy explanation with hard terms in plain words')}
                    >
                      {t('Easy')}
                    </button>
                  </div>
                )}
                <TranslationPanel
                  doc={doc}
                  tr={tr}
                  lang={lang}
                  zoom={sideFont}
                  trLabel={mode === 'easy' ? t('{language} · easy', { language: langName }) : langName}
                  translated={translated}
                  running={!!status?.running}
                  annotations={annotations}
                  action={
                    <button type="button" className="ui-btn primary" onClick={() => void open(doc.id, true, mode, true)}>
                      {mode === 'easy' && otherHas ? t('Make easy version') : t('Translate')}
                    </button>
                  }
                  onJump={target => setJumpTo(prev => ({ id: target, seq: (prev?.seq ?? 0) + 1 }))}
                  onOpenAnnotationSidebar={openAnnotation}
                  onUpdateAnnotation={updateAnnotation}
                  onDeleteAnnotation={deleteAnnotation}
                  onRetryUnit={status?.running ? undefined : retryTranslationUnit}
                />
                </>
                )}
                </ViewBoundary>
              </div>
            )}
          </div>
        ) : (
          // A tab whose paper is still loading stays blank instead of flashing the welcome page.
          !busy && !tab.docId && !busyTabs.has(tab.id) && (
            <div className="welcome">
              <h1>{t('Read papers side by side with a translation')}</h1>
              <p>
                {tx('In the sidebar, type {search} or {id}, or open a PDF.', {
                  search: <span className="nowrap">{t('a search (e.g. flash attention)')}</span>,
                  id: <span className="nowrap">{t('an arXiv ID (e.g. 1706.03762)')}</span>,
                })}
              </p>
              <p className="sub">{t('Translation runs on your connected AI agent, and results stay on this computer.')}</p>
            </div>
          )
        )}
        </ViewBoundary>
      </main>
      {view === 'doc' && doc && (() => {
        const inReader = paperView === 'reader'
        /** The paper itself, as PDF or text: it can be translated and asked about. */
        const inPaper = inReader || paperView === 'pdf'
        const hasRefreshMenu = paperView !== 'roadmap'
        const refreshSpinningL =
          reloadingDoc || annSyncing || (inPaper && !!status?.running) || (paperView === 'roadmap' && !!roadmap?.step)
        const refreshSpinningR =
          secondary.reloading || (inPaper && !!secondary.status?.running) || (paperView === 'roadmap' && !!secondary.roadmap?.step)
        const refreshTitleL =
          paperView === 'roadmap'
            ? t('Rebuild roadmap with current model')
            : inSplit && !pdfPane.left
                ? t('Left paper: refresh components or retranslate')
                : t('Refresh the paper, sync annotations or retranslate')
        const refreshTitleR =
          paperView === 'roadmap'
            ? t('Right paper: rebuild roadmap')
            : pdfPane.right
              ? t('Refresh the paper, sync annotations or retranslate')
              : t('Right paper: refresh components or retranslate')

        const handleRefreshClick = (side: 'left' | 'right', btn: HTMLElement) => {
          if (side === 'right') {
            if (!secondary.doc) return
            if (paperView === 'roadmap') {
              setDockPop(null)
              void secondary.loadRoadmap(true)
            } else {
              toggleDockPop('refresh', 'right', btn)
            }
            return
          }
          if (paperView === 'roadmap') {
            setDockPop(null)
            showRoadmap(doc.id, doc.title, true)
          } else {
            toggleDockPop('refresh', 'left', btn)
          }
        }

        const switchPaperView = (next: PaperView) => {
          setDockPop(null)
          if (next === 'roadmap') {
            if (roadmap?.docId === doc.id && (roadmap.data || roadmap.step)) {
              setPaperView('roadmap')
            } else {
              showRoadmap(doc.id, doc.title, false)
            }
            if (inSplit && secondary.docId && secondary.roadmap?.docId !== secondary.docId) {
              void secondary.loadRoadmap(false)
            }
          } else {
            // The PDF and the text open where the other one was.
            if (inPaper && (next === 'pdf' || next === 'reader')) handoff.docId = doc.id
            setJumpTo(null)
            if (next === 'pdf') {
              askedForPdf.current.add(doc.id)
              setNoPdf(prev => new Set([...prev].filter(id => id !== doc.id)))
            }
            setPaperView(next)
          }
          if (next !== 'reader' && next !== 'pdf' && assistant.open) assistant.setOpen(false)
        }

        const renderRefreshPop = (side: 'left' | 'right') => {
          const isRight = side === 'right'
          const busy = isRight ? secondary.reloading : reloadingDoc
          return (
            <div className="dock-refresh-pop dock-floating-pop" role="menu">
              <button
                type="button"
                role="menuitem"
                disabled={annSyncing || (!isRight && !zoteroLink)}
                onClick={() => {
                  setDockPop(null)
                  const id = isRight ? secondary.docId : doc.id
                  if (id) void syncAnnotations(id, false).then(flashAnnUndo)
                }}
              >
                <b>{annSyncing ? t('Syncing annotations…') : t('Sync annotations')}</b>
                <span>
                  {!isRight && !zoteroLink
                    ? t('Add this paper to Zotero to sync its highlights and notes')
                    : t('Sends highlights and notes to Zotero and brings in what changed there')}
                </span>
              </button>
              {inPdf || pdfPane[side] ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDockPop(null)
                    if (isRight) setPdfReloadR(n => n + 1)
                    else setPdfReload(n => n + 1)
                  }}
                >
                  <b>{t('Reload PDF')}</b>
                  <span>{t('Opens the PDF file again at this spot')}</span>
                </button>
              ) : (
                // These rebuild the text view; the PDF shows the file itself.
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => {
                      setDockPop(null)
                      if (isRight) void secondary.reloadComponents()
                      else void reloadDocComponents(doc.id)
                    }}
                  >
                    <b>{t('Reload components')}</b>
                    <span>{t('Refreshes figures, math, and formatting while keeping translations')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => {
                      setDockPop(null)
                      if (isRight) void secondary.refetchSource()
                      else void refetchDocSource(doc.id)
                    }}
                  >
                    <b>{t('Re-fetch original paper')}</b>
                    <span>{t('Syncs annotations first, then downloads the original paper fresh from source')}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setDockPop(null)
                  if (isRight) {
                    void secondary.retranslate()
                  } else {
                    void (async () => {
                      if (zoteroLink) await syncAnnotations(doc.id, true)
                      await open(doc.id, 'redo', mode)
                    })()
                  }
                }}
              >
                <b>{t('Retranslate with current model')}</b>
                <span>{t('Reloads components first, then retranslates from scratch')}</span>
              </button>
              <div className="dock-refresh-sep" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setDockPop(null)
                  setGlossaryTarget(side)
                }}
              >
                <b>{t('Paper glossary…')}</b>
                <span>{t('Lock consistent translations for domain terms')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setDockPop(null)
                  setPromptFeedbackTarget(side)
                }}
              >
                <b>{t('Prompt feedback…')}</b>
                <span>{t('Tune translation style & rules')}</span>
              </button>
            </div>
          )
        }

        const renderCitePop = (side: 'left' | 'right') => {
          const targetDoc = side === 'right' ? secondary.doc : doc
          if (!targetDoc) return null
          const targetArxivId = arxivIdOf(targetDoc.id)
          const zKey = targetDoc.id.startsWith('zotero-') ? targetDoc.id.slice('zotero-'.length).toUpperCase() : null
          const zItem =
            (zKey && allZoteroItems.find(it => it.key.toUpperCase() === zKey)) ||
            (side === 'left' && zoteroLink && allZoteroItems.find(it => it.key === zoteroLink.itemKey)) ||
            null
          const effectiveArxiv = targetArxivId ?? zItem?.arxivId ?? null
          const shareUrl = effectiveArxiv
            ? `https://arxiv.org/abs/${effectiveArxiv}`
            : zItem?.url || (zItem?.doi ? `https://doi.org/${zItem.doi}` : targetDoc.source.startsWith('http') ? targetDoc.source : null)
          return (
            <div className="dock-refresh-pop dock-cite-pop dock-floating-pop" role="menu">
              <button
                type="button"
                role="menuitem"
                className={`dock-refresh-link${bibtexState === 'copied' ? ' copied' : ''}`}
                disabled={bibtexState === 'copying'}
                onClick={() => void copyBibtex(targetDoc.id)}
              >
                <span className="dock-refresh-link-left">
                  <BibtexIcon size={14} />
                  <span>
                    {bibtexState === 'copied'
                      ? t('BibTeX copied')
                      : bibtexState === 'copying'
                        ? t('Copying BibTeX…')
                        : t('Copy BibTeX')}
                  </span>
                </span>
                <span aria-hidden="true">{bibtexState === 'copied' ? <CheckIcon size={13} /> : null}</span>
              </button>
              <div className="dock-cite-styles" role="group" aria-label={t('Copy citation')}>
                {(['apa', 'ieee', 'chicago', 'mla'] as const).map(st => (
                  <button
                    key={st}
                    type="button"
                    className={copiedCiteStyle === st ? 'copied' : ''}
                    onClick={() => void copyFormattedCitation(targetDoc, st)}
                  >
                    {copiedCiteStyle === st ? <CheckIcon size={13} /> : st.toUpperCase()}
                  </button>
                ))}
              </div>
              {(inPdf || pdfPane[side]) && (
                <>
                  <div className="dock-refresh-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="dock-refresh-link"
                    onClick={() => {
                      setDockPop(null)
                      void api.paperPdfOpenExternal(targetDoc.id).catch(e => flashAnnUndo(errorText(e)))
                    }}
                  >
                    <span className="dock-refresh-link-left">
                      <PaperViewIcon view="pdf" />
                      <span>{t('Open in Preview')}</span>
                    </span>
                    <ExternalIcon />
                  </button>
                </>
              )}
              {(effectiveArxiv || shareUrl) && (
                <>
                  <div className="dock-refresh-sep" />
                  {effectiveArxiv && (
                    <button
                      type="button"
                      role="menuitem"
                      className="dock-refresh-link"
                      onClick={() => {
                        setDockPop(null)
                        openWeb(effectiveArxiv)
                      }}
                    >
                      <span className="dock-refresh-link-left">
                        <ArxivIcon size={14} />
                        <span>{t('Open on arXiv')}</span>
                      </span>
                      <ExternalIcon />
                    </button>
                  )}
                  {shareUrl && (
                    <button
                      type="button"
                      role="menuitem"
                      className={`dock-refresh-link${linkCopied ? ' copied' : ''}`}
                      onClick={() => {
                        void copyToClipboard(shareUrl).then(() => {
                          setLinkCopied(true)
                          window.setTimeout(() => setLinkCopied(false), 1800)
                        })
                      }}
                    >
                      <span className="dock-refresh-link-left">
                        <ArxivIcon size={14} />
                        <span>
                          {linkCopied
                            ? t('Link copied')
                            : effectiveArxiv
                              ? t('Copy arXiv link')
                              : t('Copy paper link')}
                        </span>
                      </span>
                      <span aria-hidden="true">{linkCopied ? <CheckIcon size={13} /> : null}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )
        }

        // Split view: each paper's own tools, in the header above it.
        const leftState: 'en' | 'plain' | 'easy' = (splitHasPdf.left ? splitPdf.left : splitColsL === 'en') ? 'en' : mode === 'easy' ? 'easy' : 'plain'
        const rightState: 'en' | 'plain' | 'easy' = (splitHasPdf.right ? splitPdf.right : secondary.cols === 'en') ? 'en' : secondary.mode === 'easy' ? 'easy' : 'plain'
        // Each side cycles EN → <target> → Easy → EN on one button.
        const showPdf = (side: 'left' | 'right', on: boolean) => {
          if (!splitHasPdf[side]) return
          handoff.docId = side === 'left' ? doc.id : secondary.docId
          setSplitPdf(prev => ({ ...prev, [side]: on }))
        }
        const cycleLeft = () => {
          showPdf('left', leftState === 'easy')
          if (leftState === 'en') {
            setSplitColsL('tr')
            if (mode !== 'plain' || (translated === 0 && !status?.running)) void open(doc.id, true, 'plain')
          } else if (leftState === 'plain') {
            setSplitColsL('tr')
            void open(doc.id, true, 'easy')
          } else {
            setSplitColsL('en')
          }
        }
        const cycleRight = () => {
          if (!secondary.doc) return
          showPdf('right', rightState === 'easy')
          if (rightState === 'en') {
            secondary.setCols('tr')
            void secondary.switchMode('plain', true)
          } else if (rightState === 'plain') {
            secondary.setCols('tr')
            void secondary.switchMode('easy', true)
          } else {
            secondary.setCols('en')
          }
        }
        const stateLabel = (s: 'en' | 'plain' | 'easy', side: 'left' | 'right') => (s === 'en' ? (splitHasPdf[side] ? 'PDF' : 'EN') : s === 'plain' ? langCode : t('Easy'))
        /** Below the right end of a pane's bar, as far as the window has room for it. */
        const underBar = (tools: HTMLElement | null): React.CSSProperties => {
          const r = tools?.closest('.split-sec-head')?.getBoundingClientRect()
          return r ? { top: r.bottom + 4, right: Math.max(8, Math.min(window.innerWidth - r.right + 10, window.innerWidth - 300)) } : {}
        }
        const sideTools = (side: 'left' | 'right') => {
          const state = side === 'left' ? leftState : rightState
          const missing = side === 'right' && !secondary.doc
          const spinning = side === 'left' ? refreshSpinningL : refreshSpinningR
          const refreshTitle = side === 'left' ? refreshTitleL : refreshTitleR
          const citeTitle = side === 'left' ? t('Left paper: copy citation') : t('Right paper: copy citation')
          return (
            <>
              {inPaper && (
                <button
                  type="button"
                  disabled={missing}
                  className={`dock-side-state st-${state}`}
                  onClick={side === 'left' ? cycleLeft : cycleRight}
                  title={side === 'left' ? t('Left panel: Original → Translation → Easy') : t('Right panel: Original → Translation → Easy')}
                >
                  {stateLabel(state, side)}
                </button>
              )}
              <button
                type="button"
                disabled={missing}
                className={`ann-icon-btn dock-refresh-btn dock-pop-trigger${spinning ? ' spinning' : ''}${dockPop?.kind === 'refresh' && dockPop.side === side ? ' active' : ''}`}
                onClick={e => handleRefreshClick(side, e.currentTarget)}
                aria-expanded={hasRefreshMenu ? dockPop?.kind === 'refresh' && dockPop.side === side : undefined}
                title={refreshTitle}
                aria-label={refreshTitle}
              >
                <RefreshIcon size={14} />
              </button>
              <button
                type="button"
                disabled={missing}
                className={`ann-icon-btn dock-cite-btn dock-pop-trigger${dockPop?.kind === 'cite' && dockPop.side === side ? ' active' : ''}`}
                onClick={e => toggleDockPop('cite', side, e.currentTarget)}
                aria-expanded={dockPop?.kind === 'cite' && dockPop.side === side}
                title={citeTitle}
                aria-label={citeTitle}
              >
                <BibtexIcon size={15} />
              </button>
              {/* Outside the bar, which scrolls and would cut it off. */}
              {dockPop?.side === side &&
                createPortal(
                  <div ref={dockPopRef} className="split-pop" style={underBar(side === 'left' ? paneTools : paneToolsR)}>
                    {dockPop.kind === 'refresh' ? renderRefreshPop(side) : renderCitePop(side)}
                  </div>,
                  document.body
                )}
            </>
          )
        }

        const chatTitle =
          inSplit && secondary.doc ? `${doc.title} + ${secondary.doc.title}` : doc.title

        // Both docks start alike: how the paper is shown, and one paper or two.
        const viewSwitch = (
          <>
            <div className="view-switch view-switch-icons dock-seg" role="group" aria-label={t('Paper view')} style={{ '--i': DOCK_VIEWS.indexOf(paperView) } as React.CSSProperties}>
              {DOCK_VIEWS.map(pv => {
                const label = pv === 'reader' ? t('Body') : pv === 'roadmap' ? t('Roadmap') : 'PDF'
                return (
                  <button
                    key={pv}
                    type="button"
                    className={`icon${paperView === pv ? ' on' : ''}`}
                    aria-pressed={paperView === pv}
                    aria-label={label}
                    title={label}
                    onClick={() => {
                      if (inSplit && pv === 'pdf') setSplitPdf({ left: true, right: true })
                      switchPaperView(pv)
                    }}
                  >
                    <PaperViewIcon view={pv} />
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              className={`dock-btn dock-icon-btn dock-split-btn${inSplit ? ' on' : ''}`}
              aria-pressed={inSplit}
              onClick={toggleSplit}
              title={inSplit ? t('Close split view ({shortcut})', { shortcut: shortcut('\\') }) : t('Split view: compare two papers ({shortcut})', { shortcut: shortcut('\\') })}
              aria-label={t('Toggle split view')}
            >
              <SplitPaneIcon />
            </button>
          </>
        )
        return (
        <div className="reader-dock-wrap" ref={dockWrapRef}>
          {inSplit && paneTools && createPortal(sideTools('left'), paneTools)}
          {inSplit && paneToolsR && createPortal(sideTools('right'), paneToolsR)}
          {inPaper && (
            <DockAssistantChat
              ask={assistant}
              docTitle={chatTitle}
              modelLogoId={activeLogo}
              onJumpRef={refLabel => {
                showPaper()
                setJumpTo(prev => ({ id: `ref:${refLabel}`, seq: (prev?.seq ?? 0) + 1 }))
              }}
              onDockSide={openSideChat}
              keeper={keeper}
            />
          )}
          {dockPop && !inSplit && !assistant.open && (
            <div
              ref={dockPopRef}
              className="dock-pop-anchor"
              style={{ left: `${dockPop.anchorX}px` }}
            >
              {dockPop.kind === 'refresh'
                ? renderRefreshPop(dockPop.side)
                : renderCitePop(dockPop.side)}
            </div>
          )}
          <div
            ref={readerDockMorph.dockRef}
            style={readerDockMorph.style}
            className={`reader-dock${assistant.open && inPaper ? ' is-ask' : ''}${inSplit ? ' is-split' : ''}${paperW - rightPanelsW < DOCK_ROOM ? ' is-tight' : ''}`}
            role="toolbar"
            aria-label={t('Columns')}
          >
            {assistant.open && inPaper ? (
              <DockAssistantBar ask={assistant} docTitle={chatTitle} modelLogoId={activeLogo} />
            ) : inSplit ? (
              <DockScroll className="dock-tools">
                {viewSwitch}
                <span className="dock-sep" aria-hidden="true" />
                <button
                  type="button"
                  disabled={!secondary.doc}
                  className="dock-btn dock-icon-btn"
                  onClick={() => {
                    if (!secondary.doc) return
                    setDockPop(null)
                    setComparePapers([
                      { id: doc.id, title: doc.title, authors: [], year: '', venue: '', doi: '', url: doc.source },
                      { id: secondary.doc.id, title: secondary.doc.title, authors: [], year: '', venue: '', doi: '', url: secondary.doc.source },
                    ])
                  }}
                  title={t('Compare both papers with AI')}
                  aria-label={t('Compare')}
                >
                  <CompareIcon size={16} />
                </button>
                {inPaper && (
                  <button
                    type="button"
                    className={`dock-ai-trigger${assistant.messages.length > 0 ? ' has-chat' : ''}`}
                    onClick={() => {
                      setDockPop(null)
                      assistant.setOpen(true)
                    }}
                    title={t('Ask about both papers')}
                    aria-label={t('Ask about both papers')}
                  >
                    <Logo id={activeLogo} size={15} />
                    {assistant.loading && <span className="dock-ai-dot" />}
                  </button>
                )}
              </DockScroll>
            ) : (
              <DockScroll className="dock-tools">
                {viewSwitch}
                <span className="dock-sep" aria-hidden="true" />
                {inPdf ? (
                  <>
                    <span className="dock-pdf" ref={setPdfControls} />
                    <span className="dock-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className={`dock-btn dock-icon-btn${trSide ? ' active' : ''}`}
                      aria-pressed={trSide}
                      aria-label={t('Translation')}
                      title={trSide ? t('Show only the PDF') : t('Show the translation beside the PDF')}
                      onClick={toggleTranslationSide}
                    >
                      <TranslateIcon size={16} />
                    </button>
                  </>
                ) : inReader ? (
                <>
                {textPens}
                <span className="dock-sep" aria-hidden="true" />
                <div className="cols-switch" role="group" aria-label={t('Columns')}>
                  {(['en', 'both', 'tr'] as const).map(c => (
                    <button
                      key={c}
                      aria-pressed={cols === c}
                      onClick={() => setCols(c)}
                      title={c === 'en' ? t('Show only the original') : c === 'tr' ? t('Show only the translation') : t('Show the original and the translation side by side')}
                      aria-label={c === 'both' ? t('Show the original and the translation side by side') : undefined}
                      className={`${cols === c ? 'on' : ''}${c === 'both' ? ' icon' : ''}`}
                    >
                      {c === 'en' ? 'EN' : c === 'tr' ? langCode : <BilingualIcon />}
                    </button>
                  ))}
                </div>
                </>
                ) : null}
                <div className="progress dock-progress">
                  {/* Beside the PDF, this is in the translation's sidebar. */}
                  {inReader && (translated > 0 || status?.running || otherHas) && (
                    <button
                      type="button"
                      className={`dock-easy-toggle${mode === 'easy' ? ' on' : ''}`}
                      aria-pressed={mode === 'easy'}
                      onClick={() => void open(doc.id, true, mode === 'easy' ? 'plain' : 'easy')}
                      title={mode === 'easy' ? t('Faithful translation') : t('Easy explanation with hard terms in plain words')}
                    >
                      {t('Easy')}
                    </button>
                  )}
                  {inReader && !status?.running && (
                    translated === 0 && !otherHas ? (
                      <StartMenu label={t('Translate')} onPick={m => void open(doc.id, true, m)} />
                    ) : remaining > 0 && !status?.outdated ? (
                      <button className="primary" onClick={() => void open(doc.id, true, mode)}>
                        {translated > 0 ? t('Continue ({n} left)', { n: remaining }) : mode === 'easy' ? t('Make easy version') : t('Translate')}
                      </button>
                    ) : status?.outdated ? (
                      <StartMenu
                        label={t('Retranslate in the new style')}
                        title={t('Translates again from the start in a more readable style. The current translation stays until it finishes')}
                        onPick={m => void (m === 'plain' ? open(doc.id, 'redo', 'plain') : open(doc.id, true, 'easy'))}
                      />
                    ) : null
                  )}
                  {inReader && <span className="dock-sep" aria-hidden="true" />}
                  <button
                    type="button"
                    className={`dock-btn dock-icon-btn dock-refresh-btn dock-pop-trigger${refreshSpinningL ? ' spinning' : ''}${dockPop?.kind === 'refresh' && dockPop.side === 'left' ? ' active' : ''}`}
                    onClick={e => handleRefreshClick('left', e.currentTarget)}
                    aria-expanded={hasRefreshMenu ? dockPop?.kind === 'refresh' && dockPop.side === 'left' : undefined}
                    title={refreshTitleL}
                    aria-label={refreshTitleL}
                  >
                    <RefreshIcon size={14} />
                  </button>
                  <button
                    type="button"
                    className={`dock-btn dock-icon-btn dock-cite-btn dock-pop-trigger${dockPop?.kind === 'cite' && dockPop.side === 'left' ? ' active' : ''}${bibtexState === 'copied' || copiedCiteStyle ? ' copied' : ''}`}
                    onClick={e => toggleDockPop('cite', 'left', e.currentTarget)}
                    aria-expanded={dockPop?.kind === 'cite' && dockPop.side === 'left'}
                    title={t('Copy citation')}
                    aria-label={t('Copy citation')}
                  >
                    <BibtexIcon size={16} />
                  </button>
                </div>
                {inPaper && (
                  <button
                    type="button"
                    className={`dock-ai-trigger${assistant.messages.length > 0 ? ' has-chat' : ''}`}
                    onClick={() => {
                      setDockPop(null)
                      assistant.setOpen(true)
                    }}
                    title={t('Ask or summarize this paper')}
                    aria-label={t('Ask or summarize this paper')}
                  >
                    <Logo id={activeLogo} size={15} />
                    {assistant.loading && <span className="dock-ai-dot" />}
                  </button>
                )}
              </DockScroll>
            )}
          </div>
        </div>
        )
      })()}
      {bottomOpen && !zen && (
        <ViewBoundary resetKey={bottomTab}>
        <BottomPanel
          tab={bottomTab}
          onTab={setBottomTab}
          onClose={() => setBottomOpen(false)}
          height={bottomH}
          onResize={setBottomH}
          problems={problems}
          docId={view === 'doc' ? (doc?.id ?? null) : null}
          docTitle={view === 'doc' ? (doc?.title ?? null) : null}
          titleOf={titleOf}
          offline={{ ...offlineQueue, syncNow: () => void offlineQueue.syncNow() }}
          onOpenDoc={id => openPaperInTab(id, titleOf(id) ?? id, false)}
        />
        </ViewBoundary>
      )}
      </div>
      {!zen && (
        <StatusBar
          paper={view === 'doc' && doc ? { title: doc.title, outline, path: crumbPath } : null}
          onJumpBlock={jumpToBlock}
          translation={view === 'doc' && status ? { done: status.done, total: status.total, running: status.running, error: status.error } : null}
          modelLabel={llm ? (llm.model ? `${llm.label} · ${llm.model}` : llm.label) : ''}
          zotero={{ connected: zoteroConnected, syncing: offlineQueue.syncing, error: offlineQueue.syncError, pending: offlineQueue.pending }}
          problems={problems.length}
          panelOpen={bottomOpen}
          onTogglePanel={() => {
            if (bottomOpen && bottomTab === 'problems') setBottomOpen(false)
            else {
              setBottomTab('problems')
              setBottomOpen(true)
            }
          }}
          onOpenActivity={() => {
            setBottomTab('activity')
            setBottomOpen(true)
          }}
          zen={zen}
          onToggleZen={() => setZen(z => !z)}
          layouts={allLayouts}
          onApplyLayout={applyLayout}
          onSaveLayout={saveLayout}
          onDeleteLayout={deleteLayout}
          readingStatusLabel={view === 'doc' && doc && reading[doc.id]?.status ? t(STATUS_LABEL[reading[doc.id]!.status!]) : null}
          onOpenReadingBoard={() => setBoardOpen(true)}
          libraryMode={libraryMode}
          onToggleLibraryMode={() => {
            const next = !libraryMode
            setLibraryMode(next)
            if (next && view === 'doc') {
              setDockPop(null)
              assistant.setOpen(true)
            }
          }}
        />
      )}
      {zen && (
        <button type="button" className="zen-exit ico" onClick={() => setZen(false)} title={t('Exit focus mode (Esc)')} aria-label={t('Exit focus mode')}><Glyph name="shrink" /></button>
      )}
      <Suspense fallback={null}>
      {quickOpen && (
        <QuickOpen
          initialMode={quickOpen}
          tabs={quickTabs}
          papers={quickPapers}
          outline={view === 'doc' && doc ? outline : null}
          onPickTab={pickTab}
          onOpenPaper={(id, title) => openPaperInTab(id, title, false)}
          onJumpBlock={jumpToBlock}
          onClose={() => setQuickOpen(null)}
        />
      )}
      {boardOpen && (
        <ReadingBoard
          papers={papers}
          onOpen={(id, title) => openPaperInTab(id, title, false)}
          onClose={() => setBoardOpen(false)}
          onMarkRead={(id, read) =>
            void api
              .setRead(id, read)
              .then(meta => setPapers(ps => ps.map(p => (p.id === id ? { ...p, read: meta.read } : p))))
              .catch(() => {})
          }
        />
      )}
      {settingsTab && (
        <SettingsDialog
          initialTab={settingsTab}
          initialPrompt={settingsPrompt}
          langs={langs}
          lang={lang}
          tocDepth={tocDepth}
          textSize={zoom}
          onChangeTextSize={size => setZoom(() => size)}
          onChangeLang={changeLang}
          onChangeTocDepth={changeTocDepth}
          onExportClientPrefs={() => ({
            lang,
            theme: initialTheme(),
            readerLight: initialReaderLight(),
            tocDepth,
            cols,
            swapped,
            textSize: zoom,
            appearance: appearance(),
            savedSearches,
            tagColors,
          })}
          onImportClientPrefs={prefs => {
            if (typeof prefs.lang === 'string' && langs.some(l => l.code === prefs.lang)) {
              changeLang(prefs.lang)
            }
            if (prefs.theme === 'light' || prefs.theme === 'dark') {
              applyTheme(prefs.theme as Theme, true)
            }
            if (typeof prefs.readerLight === 'boolean') {
              applyReaderLight(prefs.readerLight, true)
            }
            if (typeof prefs.tocDepth === 'number' && prefs.tocDepth >= 1 && prefs.tocDepth <= 3) {
              changeTocDepth(prefs.tocDepth)
            }
            if (prefs.cols === 'both' || prefs.cols === 'en' || prefs.cols === 'tr') {
              setCols(prefs.cols)
            }
            if (typeof prefs.swapped === 'boolean') {
              localStorage.setItem('openpaper.swapped', prefs.swapped ? '1' : '0')
              setSwapped(prefs.swapped)
            }
            if (typeof prefs.textSize === 'number') {
              const size = prefs.textSize
              setZoom(() => size)
            }
            if (prefs.appearance && typeof prefs.appearance === 'object') setAppearance(prefs.appearance)
            if (Array.isArray(prefs.savedSearches)) {
              const next = prefs.savedSearches as SavedSearch[]
              setSavedSearches(next)
              saveSavedSearches(next)
            }
            if (prefs.tagColors && typeof prefs.tagColors === 'object' && !Array.isArray(prefs.tagColors)) {
              const next = prefs.tagColors as Record<string, string>
              setTagColors(next)
              saveTagColors(next)
            }
          }}
          onOpenOnboarding={() => setOnboardingOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onModelChanged={checkLlm}
          onZoteroChanged={refreshZotero}
          onStorageChanged={clearedZotero => {
            restoredFigsRef.current.clear()
            void api.list().then(setPapers).catch(() => {})
            refreshActiveTranslations()
            if (clearedZotero) {
              clearZoteroClientCache()
              setZoteroRefresh(n => n + 1)
            }
            if (doc && view === 'doc') {
              void Promise.all([api.get(doc.id), api.status(doc.id, mode, lang)])
                .then(([d, s]) => {
                  setDoc(d)
                  setStatus(s)
                  setTr(s.units)
                })
                .catch(() => {
                  // Paper itself was removed from local cache; switch back to library.
                  setDoc(null)
                  patchTab(tab.id, () => ({ view: 'zotero', docId: null, title: '' }))
                })
            }
          }}
          onClose={() => setSettingsTab(null)}
        />
      )}
      {cmdOpen && (
        <CommandPalette
          lang={lang}
          papers={papers}
          allZoteroItems={allZoteroItems}
          onSelect={handlePaletteAction}
          onClose={() => setCmdOpen(false)}
        />
      )}
      {comparePapers && (
        <CompareDialog
          papers={comparePapers}
          lang={lang}
          onClose={() => setComparePapers(null)}
        />
      )}
      {glossaryTarget && (glossaryTarget === 'right' ? secondary.doc : doc) && (
        <GlossaryDialog
          docId={(glossaryTarget === 'right' ? secondary.doc! : doc!).id}
          lang={lang}
          onRetranslate={() => {
            const side = glossaryTarget
            setGlossaryTarget(null)
            if (side === 'right') void secondary.retranslate()
            else if (doc) void open(doc.id, 'redo', mode)
          }}
          onClose={() => setGlossaryTarget(null)}
        />
      )}
      {promptFeedbackTarget && (promptFeedbackTarget === 'right' ? secondary.doc : doc) && (
        <PromptFeedbackModal
          initialId={(promptFeedbackTarget === 'right' ? secondary.mode : mode) === 'easy' ? 'translation_easy' : 'translation'}
          lang={lang}
          onRetranslate={target => {
            const nextMode: Mode = target === 'translation_easy' ? 'easy' : 'plain'
            if (promptFeedbackTarget === 'right') {
              void secondary.switchMode(nextMode, false).then(() => secondary.retranslate())
            } else if (doc) {
              void open(doc.id, 'redo', nextMode)
            }
          }}
          onOpenSettings={openPromptSettings}
          onClose={() => setPromptFeedbackTarget(null)}
        />
      )}
      {addZoteroReq && (
        <AddToZoteroDialog
          title={
            addZoteroReq.kind === 'pdf'
              ? t('Add PDF to Zotero')
              : t('Add to Zotero')
          }
          subtitle={
            addZoteroReq.kind === 'hit'
              ? addZoteroReq.hit.title
              : addZoteroReq.kind === 'input'
                ? addZoteroReq.raw
                : t('Choose Zotero collections, then select a PDF file.')
          }
          collections={zoteroCols}
          initialSelected={realSelectedCol ? [realSelectedCol] : []}
          confirmLabel={addZoteroReq.kind === 'pdf' ? t('Choose PDF…') : t('Add to Zotero')}
          onConfirm={cols => {
            const req = addZoteroReq
            setAddZoteroReq(null)
            if (req.kind === 'hit') void runAddHitToZotero(req.hit, cols, req.onError)
            else if (req.kind === 'input') void runSubmitArxiv(req.raw, cols, true)
            else void runPickPdf(cols)
          }}
          onClose={() => setAddZoteroReq(null)}
        />
      )}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {onboardingOpen && (
        <OnboardingDialog
          langs={langs}
          lang={lang}
          tocDepth={tocDepth}
          onChangeLang={changeLang}
          onChangeTocDepth={changeTocDepth}
          onOpenModelSettings={() => setSettingsTab('model')}
          onModelChanged={checkLlm}
          onZoteroChanged={refreshZotero}
          onDone={() => setOnboardingOpen(false)}
        />
      )}
      </Suspense>
      {annUndoToast && (
        <div className="ann-undo-toast" role="status" aria-live="polite">
          {annUndoToast}
        </div>
      )}
      <PatchNotes />
      <TranslationProgressPopup
        jobs={activeTranslations}
        activeDocId={view === 'doc' ? (doc?.id ?? null) : null}
        shifted={rightShown}
        onOpen={(id, m) => {
          const title = papers.find(p => p.id === id)?.title ?? ''
          openPaperInTab(id, title, false)
          void open(id, false, m)
        }}
        onCancel={job => {
          void api.cancel(job.id, job.mode, job.lang).finally(refreshActiveTranslations)
        }}
      />
      {view !== 'ai' && view !== 'zotero' && (
        <>
          {/* The hot-papers, ranking and graph docks have their own AI button; a second one floating beside it only confuses. */}
          {view !== 'doc' && (assistant.open || (view !== 'hot' && view !== 'ranking' && view !== 'graph')) && (
            <FloatingAssistant
              ask={assistant}
              docTitle={shownDoc?.title ?? null}
              modelLogoId={modelLogo(askLlm?.backup ?? askLlm)}
              onJumpRef={
                shownDoc
                  ? refLabel => {
                      setView('doc')
                      setPaperView('reader')
                      setJumpTo(prev => ({ id: `ref:${refLabel}`, seq: (prev?.seq ?? 0) + 1 }))
                    }
                  : undefined
              }
            />
          )}
          <SelectionAsk
            busy={assistant.loading}
            resetKey={`${tab.id}:${view}:${doc?.id ?? ''}`}
            lang={lang}
            onAsk={(q, quote, at, right) => {
              const docId = right ? secondary.docId : shownDoc?.id
              assistant.send(q, quote, undefined, docId ? { ...at, docId } : undefined)
            }}
            onAnnotate={shownDoc ? (input, openPanel, right) => void createAnnotation(input, openPanel, right) : undefined}
            onFindCode={shownDoc && !inSplit && codeLinked ? key => findCode(shownDoc.id, lang, key) : undefined}
          />
        </>
      )}
    </div>
  )
}

// Compact glyphs for the reader dock's PDF | Body | Roadmap switch.
function PaperViewIcon({ view }: { view: PaperView }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (view === 'reader')
    return (
      <svg {...common}>
        <path d="M3 3.5h10M3 6.5h10M3 9.5h10M3 12.5h6" />
      </svg>
    )
  if (view === 'roadmap')
    return (
      <svg {...common}>
        <circle cx="4" cy="3.8" r="1.6" />
        <circle cx="12" cy="12.2" r="1.6" />
        <path d="M5.6 3.8H10a2.2 2.2 0 0 1 0 4.4H6a2.2 2.2 0 0 0 0 4.4h4.4" />
      </svg>
    )
  return (
    <svg {...common}>
      <path d="M4 1.8h5.2L12.5 5v9.2H4z" />
      <path d="M9 1.8V5.2h3.5" />
      <path d="M6 9.5h4.5M6 11.8h3" />
    </svg>
  )
}
