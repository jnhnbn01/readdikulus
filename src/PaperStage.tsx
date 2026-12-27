import { Suspense } from 'react'
import { Reader } from './Reader'
import { SplitStage } from './SplitStage'
import { t } from './i18n'
import { PdfViewer } from './lazyViews'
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
  const { clearJump, doc, docResources, jumpTo, mode, onReaderProgress, pdfReload, setActiveBlock, status, tr } = paper
  const { cols, swapped, tocDepth, toggleSwap, zoom } = textLook
  const { inSplit } = split
  const { pdfControls, trSide } = sides
  const { annotations, createAnnotation, deleteAnnotation, openAnnotation, updateAnnotation } = marks
  const { readingText, retryTranslationUnit } = loader
  const { showRoadmap } = survey
  if (!doc) return null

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
      marking={marking}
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
