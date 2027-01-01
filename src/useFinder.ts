import { useCallback, useMemo, useRef } from 'react'
import { newIdea, newQuestion } from './research'
import { openResearch, saveEntry } from './researchStore'
import type { Problem } from './BottomPanel'
import type { PaletteAction } from './CommandPalette'
import { toggleGlossaryTerms } from './GlossaryTerms'
import { STATUS_LABEL } from './ReadingBoard'
import { ZOTERO_DUPLICATES_COL, ZOTERO_LOCAL_COL, ZOTERO_SAVED_PREFIX, ZOTERO_TRASH_COL, ZOTERO_UNFILED_COL } from './Zotero'
import { api, arxivDocId, errorText } from './api'
import { t, tError } from './i18n'
import { setLibraryMode, useLibraryMode } from './libraryMode'
import { setReadingStatus, useReading } from './readingState'
import { applyReaderLight, applyTheme, initialReaderLight, initialTheme } from './theme'
import type { ArxivJobsState } from './useArxivJobs'
import type { AssistantChatState } from './useAssistantChat'
import type { DialogsState } from './useDialogs'
import type { ImportsState } from './useImports'
import type { ModelsState } from './useModels'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import { PREVIEW_TABS_KEY, type Tab, type TabsState } from './useTabs'
import type { WorkspaceState } from './useWorkspace'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** What the command palette, quick open, the tab strip and the status bar list, and what choosing it does. */
export function useFinder({
  notices,
  library,
  tabs,
  paper,
  split,
  assist,
  sides,
  models,
  dialogs,
  zotero,
  arxiv,
  opener,
  imports,
  workspace,
}: {
  notices: NoticesState
  library: PapersState
  tabs: TabsState
  paper: PaperState
  split: SplitViewState
  assist: AssistantChatState
  sides: SidebarsState
  models: ModelsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  arxiv: ArxivJobsState
  opener: OpenPapersState
  imports: ImportsState
  workspace: WorkspaceState
}) {
  const { error, setBusy, setError } = notices
  const { papers, recentIds, setPapers } = library
  const { activeTab, detachTab, reopenClosedTab, setPaperView, setPreviewTabs, setTabState, setView, tab, tabState } = tabs
  const { activeTranslations, doc, pendingJumpRef, setJumpTo, status, tr } = paper
  const { toggleSplit } = split
  const { assistant } = assist
  const { openAid, openSideChat, setAnnOpen } = sides
  const { llms } = models
  const { setBoardOpen, setCmdOpen, setQuickOpen, setSettingsTab, setShortcutsOpen } = dialogs
  const { offlineQueue, savedSearches, selectedColName, selectedZoteroCol, setSelectedZoteroCol } = zotero
  const { busyTabs } = arxiv
  const { handleZoteroImported, newTab, openPaperInTab } = opener
  const { pickPdf } = imports
  const { applyLayout, setBottomOpen, setBottomTab, setZen } = workspace

  const reading = useReading()
  const libraryMode = useLibraryMode()
  const libraryModeRef = useRef(libraryMode)
  libraryModeRef.current = libraryMode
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
  const tabLabel = (x: Tab) =>
    x.view === 'arxiv'
      ? 'arXiv'
      : x.view === 'ai'
        ? t('AI search')
        : x.view === 'hot'
          ? t('Hot Papers')
          : x.view === 'ranking'
          ? t('AI Ranking')
          : x.view === 'research'
              ? 'Research'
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
          openPaperInTab(hit.docId, hit.title)
        }
        return
      }
      if (action.kind === 'open-local') {
        openPaperInTab(action.docId, action.title)
        return
      }
      if (action.kind === 'open-zotero') {
        const it = action.item
        const zId = `zotero-${it.key.toLowerCase()}`
        const aId = it.arxivId ? arxivDocId(it.arxivId) : null
        const existing =
          papers.find(p => p.id === zId) ?? (aId ? papers.find(p => p.id === aId) : undefined)
        if (existing) {
          openPaperInTab(existing.id, existing.title)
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
        else if (action.id === 'arxiv') setView('arxiv')
        else if (action.id === 'hot') setView('hot')
        else if (action.id === 'ranking') setView('ranking')
        else if (action.id === 'research') openResearch()
        else if (action.id === 'new-question' || action.id === 'new-idea')
          void saveEntry(null, action.id === 'new-idea' ? newIdea(t('New Idea')) : newQuestion(t('New Question'))).then(e => openResearch(e.id))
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

  return { busyTabIds, handlePaletteAction, libraryMode, problems, quickPapers, quickTabs, reading, tabLabel, titleOf }
}
export type FinderState = ReturnType<typeof useFinder>
