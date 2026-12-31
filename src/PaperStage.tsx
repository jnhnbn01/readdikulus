import { Suspense, type ComponentProps } from 'react'
import { Glyph } from './Glyph'
import { CloseIcon } from './Icons'
import { Reader } from './Reader'
import { SplitStage } from './SplitStage'
import { t } from './i18n'
import { PdfViewer } from './lazyViews'
import { useMarginNotes } from './marginNotes'
import { isUnread } from './api'
import type { AnnotationsState } from './useAnnotations'
import type { ArxivJobsState } from './useArxivJobs'
import type { DialogsState } from './useDialogs'
import type { LanguageState } from './useLanguage'
import type { MarkingState } from './useMarking'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { SurveyState } from './useSurvey'
import type { TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { PaperRoadmap } from './PaperRoadmap'

/** The paper as its PDF, its text or its roadmap, or two papers in split view. */
export function PaperStage({
  library,
  tabs,
  language,
  paper,
  textLook,
  split,
  sides,
  dialogs,
  zotero,
  marks,
  marking,
  arxiv,
  loader,
  opener,
  survey,
}: {
  library: PapersState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  textLook: TextSettingsState
  split: SplitViewState
  sides: SidebarsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  marks: AnnotationsState
  marking: MarkingState
  arxiv: ArxivJobsState
  loader: PaperLoaderState
  opener: OpenPapersState
  survey: SurveyState
}) {
  const { askedForPdf, paperView, roadmap, setNoPdf, setPaperView } = tabs
  const { lang, langName } = language
  const { clearJump, doc, docResources, jumpTo, mode, onReaderProgress, pdfReload, setActiveBlock, setJumpTo, status, tr } = paper
  const { cols, swapped, tocDepth, toggleSwap, zoom } = textLook
  const { anchorLink, anchorTool, anchored, endAnchor, inSplit, resizeSplitCenter, setAnchorTool, setSplitPct, splitPct, splitStageRef, startAnchor } = split
  const margins = useMarginNotes()
  const { cutSlot, pdfControls, trSide } = sides
  const { annotations, createAnnotation, deleteAnnotation, openAnnotation, updateAnnotation } = marks
  const { readingText, retryTranslationUnit } = loader
  const { showRoadmap } = survey
  if (!doc) return null
  const pdf: Omit<ComponentProps<typeof PdfViewer>, 'jumpTo' | 'linked'> = {
    doc,
    tr,
    lang,
    annotations,
    tocDepth,
    margins,
    controls: pdfControls,
    cutSlot,
    anchor: anchorLink,
    sharedTool: anchored ? { tool: anchorTool, set: setAnchorTool } : undefined,
    reloadKey: pdfReload,
    onJumped: clearJump,
    onProgress: onReaderProgress,
    onActiveBlock: setActiveBlock,
    onOpenAnnotationSidebar: openAnnotation,
    onCreateAnnotation: (input, id) => createAnnotation(input, false, false, id),
    onUpdateAnnotation: updateAnnotation,
    onDeleteAnnotation: deleteAnnotation,
    onUnavailable: () => {
      if (!askedForPdf.current.has(doc.id)) setNoPdf(prev => new Set(prev).add(doc.id))
    },
    onReadText: () => setPaperView('reader'),
  }

  const besideHere = (jump: string) => {
    if (!anchored) startAnchor()
    setJumpTo(prev => ({ id: jump, seq: (prev?.seq ?? 0) + 1 }))
  }

  return inSplit ? (
    <SplitStage
      library={library}
      tabs={tabs}
      language={language}
      paper={paper}
      textLook={textLook}
      split={split}
      sides={sides}
      dialogs={dialogs}
      zotero={zotero}
      marks={marks}
      arxiv={arxiv}
      loader={loader}
      opener={opener}
      survey={survey}
    />
  ) : paperView === 'roadmap' ? (
    roadmap?.docId === doc.id ? (
    <PaperRoadmap
      state={roadmap}
      tabs={tabs}
      language={language}
      dialogs={dialogs}
      zotero={zotero}
      arxiv={arxiv}
      opener={opener}
      onBuild={() => showRoadmap(roadmap.docId, roadmap.seedTitle)}
      onFeedbackRebuild={() => showRoadmap(roadmap.docId, roadmap.seedTitle, true)}
    />
    ) : (
      <div />
    )
  ) : paperView === 'pdf' ? (
    // The viewer that was there stays, whether it is alone or held: it must not load again.
    <div className={`anchor-stage${anchored ? ' on' : ''}`} ref={anchored ? splitStageRef : undefined} style={{ '--split-pct': `${splitPct}%` } as React.CSSProperties}>
      <div className="anchor-pane split-left-col">
        <Suspense fallback={null}>
          <PdfViewer {...pdf} onBeside={besideHere} held={anchored} jumpTo={anchored ? null : jumpTo} linked={!anchored && trSide} />
        </Suspense>
      </div>
      {anchored && (
        <>
          <div
            className="split-center-handle"
            role="separator"
            aria-orientation="vertical"
            onPointerDown={resizeSplitCenter}
            onDoubleClick={() => {
              localStorage.setItem('readdikulus.splitPct', '50')
              setSplitPct(50)
            }}
          />
          <div className="anchor-pane split-right-col">
            <Suspense fallback={null}>
              <PdfViewer {...pdf} split roaming jumpTo={jumpTo} linked={trSide} />
            </Suspense>
          </div>
          <div className="jump-back-bar anchor-bar">
            <button type="button" className="jump-back-btn" onClick={() => endAnchor('held')} title={t('Close Anchor View and go on at the place held on the left')}>
              <Glyph name="pin" size={14} />
              {t('Back to where I was reading')}
            </button>
            <button type="button" className="jump-back-btn anchor-stay" onClick={() => endAnchor('free')} title={t('Close Anchor View and stay at the place on the right')} aria-label={t('Close Anchor View and stay at the place on the right')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </>
      )}
    </div>
  ) : isUnread(doc) && readingText.has(doc.id) ? (
    <div className="split-empty-state" role="status">{t('Reading the paper…')}</div>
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
  )
}
