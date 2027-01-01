import { useEffect, useRef } from 'react'
import { ActivityRail } from './ActivityRail'
import { AppDialogs } from './AppDialogs'
import { FloatingAssistant, SelectionAsk } from './Assistant'
import { BottomPanel } from './BottomPanel'
import { Glyph } from './Glyph'
import { usePaperWindows } from './floatPieces'
import { MainView } from './MainView'
import { modelLogo } from './Model'
import { PaperDock } from './PaperDock'
import { PatchNotes } from './PatchNotes'
import { STATUS_LABEL } from './ReadingBoard'
import { SideBar } from './SideBar'
import { StatusBar } from './StatusBar'
import { TopBar } from './TopBar'
import { ViewBoundary } from './ViewBoundary'
import { findCode } from './aids'
import { api, RESEARCH } from './api'
import { DETACHED, inTauri } from './appWindow'
import { t, useT } from './i18n'
import { setLibraryMode } from './libraryMode'
import { setNotePaper } from './noteTarget'
import { lookForNew } from './newPapers'
import { loadResearch, OPEN_RESEARCH_EVENT, openResearch } from './researchStore'
import { initialTheme } from './theme'
import { useAnnotations } from './useAnnotations'
import { useAppShortcuts } from './useAppShortcuts'
import { useArxivJobs } from './useArxivJobs'
import { useAssistantChat } from './useAssistantChat'
import { useDialogs } from './useDialogs'
import { useDockMenus } from './useDockMenus'
import { useFinder } from './useFinder'
import { useImports } from './useImports'
import { useLanguage } from './useLanguage'
import { useMarking } from './useMarking'
import { useModels } from './useModels'
import { useNotices } from './useNotices'
import { useOpenPapers } from './useOpenPapers'
import { usePaper } from './usePaper'
import { usePaperLoader } from './usePaperLoader'
import { usePaperNotes } from './usePaperNotes'
import { usePapers } from './usePapers'
import { useSidebars } from './useSidebars'
import { useSplitView } from './useSplitView'
import { useSurvey } from './useSurvey'
import { useTabs } from './useTabs'
import { useTextSettings } from './useTextSettings'
import { useWorkspace } from './useWorkspace'
import { useZoteroLibrary } from './useZoteroLibrary'

export function App() {
  useT()
  const notices = useNotices()
  const library = usePapers()
  const tabs = useTabs({ notices })
  const language = useLanguage()
  const paper = usePaper({ tabs, language })
  const textLook = useTextSettings({ tabs, paper })
  const split = useSplitView({ library, tabs, language, paper, textLook })
  const assist = useAssistantChat({ language, paper, split })
  const sides = useSidebars({ tabs, language, paper, split, assist })
  const models = useModels({ tabs, sides })
  const dialogs = useDialogs()
  const zotero = useZoteroLibrary({ library, dialogs })
  const noteStore = usePaperNotes({ notices, paper })
  const marks = useAnnotations({ notices, tabs, paper, split, sides, zotero, noteStore })
  const marking = useMarking({ notices, tabs, paper, split, assist, sides, noteStore, marks })
  const arxiv = useArxivJobs()
  const loader = usePaperLoader({ notices, library, tabs, language, paper, noteStore, marks, zotero })
  const dock = useDockMenus({ notices, tabs, paper, split, assist, zotero })
  const opener = useOpenPapers({ notices, library, tabs, paper, split, sides, dialogs, zotero, arxiv, loader })
  const imports = useImports({ notices, zotero, opener })
  const survey = useSurvey({ library, tabs, language, paper, zotero })
  const workspace = useWorkspace({ tabs, sides })
  const finder = useFinder({ notices, library, tabs, paper, split, assist, sides, models, dialogs, zotero, arxiv, opener, imports, workspace })
  useAppShortcuts({ tabs, paper, split, assist, sides, dialogs, marks, dock, opener, workspace })
  const { annUndoToast } = notices
  const { papers } = library
  const { setPaperView, setView, tab, tabState, view } = tabs
  const { lang } = language
  const { activeTranslations, crumbPath, doc, jumpToBlock, outline, refreshActiveTranslations, setJumpTo, shownDoc, status } = paper
  const { inSplit, secondary } = split
  const { assistant } = assist
  const { app, codeLinked, rightPanelsW, sideHidden, sideWNow } = sides
  const { askLlm, llm } = models
  const { setBoardOpen } = dialogs
  const { offlineQueue, zoteroConnected } = zotero
  const refusedByZotero = offlineQueue.failed.length + offlineQueue.problems.length
  const { createAnnotation, updateAnnotation } = marks
  const { open } = loader
  const { setDockPop } = dock
  const { openPaperInTab } = opener
  const {
    allLayouts, applyLayout, bottomH, bottomOpen, bottomTab, deleteLayout, saveLayout, setBottomH, setBottomOpen,
    setBottomTab, setZen, zen,
  } = workspace
  const { libraryMode, problems, reading, titleOf } = finder
  const setViewRef = useRef(setView)
  setViewRef.current = setView
  useEffect(() => {
    const show = () => setViewRef.current('research')
    window.addEventListener(OPEN_RESEARCH_EVENT, show)
    return () => window.removeEventListener(OPEN_RESEARCH_EVENT, show)
  }, [])
  // New papers that fit a Question or an Idea: looked for once a day, also in an app that is never closed.
  useEffect(() => {
    if (DETACHED) return
    loadResearch()
    const first = window.setTimeout(() => void lookForNew(), 20_000)
    const later = window.setInterval(() => void lookForNew(), 3_600_000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(later)
    }
  }, [])
  useEffect(() => {
    if (!inTauri) return
    void api.setWindowAppearance(initialTheme() === 'dark').catch(() => {})
  }, [])

  const paperOpen = view === 'doc' ? (doc?.id ?? null) : null
  useEffect(() => setNotePaper(paperOpen), [paperOpen])

  const pickedRight = split.side === 'right' ? split.secondary.docId : null
  const pieces = {
    docId: pickedRight ?? doc?.id ?? '',
    onGoTo: (id: string, from: string) => (id === pickedRight ? split.goInRight(from) : opener.goToPiece(id, from)),
  }

  usePaperWindows(
    tabState.tabs.flatMap(x => [x.docId, x.splitDocId ?? null]).filter(id => id !== null),
    tab.view === 'doc' ? [tab.docId, tab.splitOpen ? tab.splitDocId : null].filter(id => !!id).map(String) : [],
    opener.goToPiece
  )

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
      <TopBar
        library={library}
        tabs={tabs}
        paper={paper}
        textLook={textLook}
        split={split}
        sides={sides}
        models={models}
        dialogs={dialogs}
        opener={opener}
        finder={finder}
        loader={loader}
      />

      <ActivityRail
        notices={notices}
        tabs={tabs}
        sides={sides}
        models={models}
        dialogs={dialogs}
        zotero={zotero}
        imports={imports}
        survey={survey}
      />
      <SideBar
        notices={notices}
        library={library}
        tabs={tabs}
        paper={paper}
        sides={sides}
        dialogs={dialogs}
        zotero={zotero}
        marks={marks}
        besidePages={split.inPdf || split.pdfPane.left || split.pdfPane.right}
        lang={language.lang}
        pieces={pieces}
      />

      <div className="main-col">
      <MainView
        notices={notices}
        library={library}
        tabs={tabs}
        language={language}
        paper={paper}
        textLook={textLook}
        split={split}
        assist={assist}
        sides={sides}
        models={models}
        dialogs={dialogs}
        zotero={zotero}
        noteStore={noteStore}
        marks={marks}
        marking={marking}
        arxiv={arxiv}
        loader={loader}
        opener={opener}
        imports={imports}
        survey={survey}
      />
      <PaperDock
        notices={notices}
        tabs={tabs}
        language={language}
        paper={paper}
        textLook={textLook}
        split={split}
        assist={assist}
        sides={sides}
        models={models}
        dialogs={dialogs}
        zotero={zotero}
        marks={marks}
        marking={marking}
        loader={loader}
        dock={dock}
        opener={opener}
        survey={survey}
          pieces={pieces}
          jobs={{
            jobs: activeTranslations,
            activeDocId: view === 'doc' ? (doc?.id ?? null) : null,
            onOpen: (id, m) => {
              openPaperInTab(id, papers.find(p => p.id === id)?.title ?? '')
              void open(id, false, m)
            },
            onCancel: job => void api.cancel(job.id, job.mode, job.lang).finally(refreshActiveTranslations),
          }}
        />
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
          onOpenDoc={(id, at) => (id === RESEARCH ? openResearch(at) : openPaperInTab(id, titleOf(id) ?? id))}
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
          zotero={{ connected: zoteroConnected, syncing: offlineQueue.syncing, error: offlineQueue.syncError ?? (refusedByZotero ? t("{n} changes Zotero didn't take", { n: refusedByZotero }) : null), pending: offlineQueue.pending }}
          onOpenTasks={() => {
            setBottomTab('tasks')
            setBottomOpen(true)
          }}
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
      <AppDialogs
        library={library}
        tabs={tabs}
        language={language}
        paper={paper}
        textLook={textLook}
        split={split}
        models={models}
        dialogs={dialogs}
        zotero={zotero}
        loader={loader}
        opener={opener}
        imports={imports}
        finder={finder}
      />
      {annUndoToast && (
        <div className="ann-undo-toast" role="status" aria-live="polite">
          {annUndoToast}
        </div>
      )}
      <PatchNotes />
      {view !== 'ai' && view !== 'zotero' && (
        <>
          {/* The arXiv, hot-papers, ranking and graph docks have their own AI button; a second one floating beside it only confuses. */}
          {view !== 'doc' && (assistant.open || (view !== 'arxiv' && view !== 'hot' && view !== 'ranking' && view !== 'graph' && view !== 'research')) && (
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
            onAnnotate={shownDoc ? (input, openPanel, right) => createAnnotation(input, openPanel, right) : undefined}
            onRemark={(id, comment, right) => void (right ? secondary.updateAnnotation(id, { comment }) : updateAnnotation(id, { comment }))}
            onFindCode={shownDoc && !inSplit && codeLinked ? key => findCode(shownDoc.id, lang, key) : undefined}
          />
        </>
      )}
    </div>
  )
}
