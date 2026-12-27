import { Suspense } from 'react'
import { DockScroll } from './DockScroll'
import { CloseIcon } from './Icons'
import { Reader } from './Reader'
import type { Mode } from './api'
import { t } from './i18n'
import { PdfViewer } from './lazyViews'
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

const nothing = () => {}

/** In place of a translation that was never made: it starts when the reader says so. */
function StartTranslation({ mode, onStart }: { mode: Mode; onStart: () => void }) {
  return (
    <div className="split-empty-state">
      <button type="button" className="ui-btn primary" onClick={onStart}>
        {mode === 'easy' ? t('Make easy version') : t('Start translating')}
      </button>
    </div>
  )
}

/** Two papers side by side, each with its own bar. */
export function SplitStage({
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
  const { papers } = library
  const { activeTab, paperView, patchTab, roadmap, setNoPdf, setSplitOpen } = tabs
  const { lang, langName } = language
  const { clearJump, doc, docResources, jumpTo, mode, onReaderProgress, pdfReload, pdfReloadR, setActiveBlock, status, tr, translated } = paper
  const { tocDepth, zoom } = textLook
  const { pdfPane, resizeSplitCenter, secondary, setSplitPct, splitColsL, splitHasPdf, splitPct, splitStageRef, textPane } = split
  const { pdfControls, pdfControlsR, setAnnOpen, setPaneTools, setPaneToolsR, setPdfControls, setPdfControlsR } = sides
  const { annotations, createAnnotation, deleteAnnotation, openAnnotation, setSelectedAnnId, updateAnnotation } = marks
  const { textPens } = marking
  const { open, retryTranslationUnit } = loader
  const { showRoadmap } = survey
  if (!doc) return null

  return (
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
          ) : (splitHasPdf.left || splitColsL === 'tr') && translated === 0 && !status?.running ? (
            <StartTranslation mode={mode} onStart={() => void open(doc.id, true, mode, true)} />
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
              <PaperRoadmap
                state={secondary.roadmap}
                tabs={tabs}
                language={language}
                dialogs={dialogs}
                zotero={zotero}
                arxiv={arxiv}
                opener={opener}
                onBuild={() => void secondary.loadRoadmap(false)}
                onFeedbackRebuild={() => void secondary.loadRoadmap(true)}
              />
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
          ) : secondary.doc && !secondary.loading && (splitHasPdf.right || secondary.cols === 'tr') && Object.keys(secondary.tr).length === 0 && !secondary.status?.running ? (
            <StartTranslation mode={secondary.mode} onStart={() => void secondary.switchMode(secondary.mode, true)} />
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
  )
}
