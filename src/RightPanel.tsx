import { ContextPanel } from './ContextPanel'
import { lazy, Suspense } from 'react'
import { DockedAssistantPane } from './Assistant'
import { DistillPanel } from './Distill'
import type { GlyphName } from './Glyph'
import { CloseIcon } from './Icons'
import { modelLogo } from './Model'
import { NotesPanel } from './Notes'
import { PanelTabs } from './PanelTabs'
import { TranslationPanel } from './TranslationPanel'
import { ViewBoundary } from './ViewBoundary'
import { t } from './i18n'
import type { AnnotationsState } from './useAnnotations'
import type { AssistantChatState } from './useAssistantChat'
import type { LanguageState } from './useLanguage'
import type { MarkingState } from './useMarking'
import type { ModelsState } from './useModels'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PaperNotesState } from './usePaperNotes'
import { type RightTab, type SidebarsState, TR_SIDE_KEY, TR_SIDE_W } from './useSidebars'
import type { TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'

const CodePanel = lazy(() => import('./CodePanel').then(m => ({ default: m.CodePanel })))
const RIGHT_TAB_ICON: Record<RightTab, GlyphName> = { translation: 'translate', context: 'context', ai: 'spark', code: 'code', note: 'note', distill: 'distill' }
const RIGHT_TAB_LABEL: Record<RightTab, string> = { translation: 'Translation', context: 'Context', ai: 'AI', code: 'Code', note: 'Note', distill: 'Distill' }

/** The panel to the right of the paper: translation, AI chat, code, note and Distill. */
export function RightPanel({
  notices,
  tabs,
  language,
  paper,
  textLook,
  assist,
  sides,
  models,
  noteStore,
  marks,
  marking,
  loader,
}: {
  notices: NoticesState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  textLook: TextSettingsState
  assist: AssistantChatState
  sides: SidebarsState
  models: ModelsState
  noteStore: PaperNotesState
  marks: AnnotationsState
  marking: MarkingState
  loader: PaperLoaderState
}) {
  const { annSyncError } = notices
  const { showPaper } = tabs
  const { lang, langName } = language
  const { crumbPath, doc, docResources, jumpInPaper, mode, otherHas, remaining, setJumpTo, status, tr, translated } = paper
  const { sideFont } = textLook
  const { assistant } = assist
  const { resizeTranslation, rightShown, rightTabNow, rightTabs, setRightTab, setTrSideW, showRight } = sides
  const { askLlm } = models
  const { deletePaperNote, paperNotes, savePaperNote, sendNotes } = noteStore
  const { annotations, deleteAnnotation, exportStudyNote, openAnnotation, updateAnnotation } = marks
  const { keeper, noteShown, organize, organizing, showNote } = marking
  const { open, readingText, retryTranslationUnit } = loader
  if (!doc || !rightShown) return null

  return (
    <>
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
      <div className={`tr-shell on-${rightTabNow}`}>
        <div className="tr-shell-head">
          <PanelTabs label={t('Right panel')} tabs={rightTabs.map(m => ({ id: m, name: m === 'ai' || m === 'context' || m === 'note' || m === 'distill' ? RIGHT_TAB_LABEL[m] : t(RIGHT_TAB_LABEL[m]), icon: RIGHT_TAB_ICON[m] }))} open={rightTabNow} onOpen={setRightTab} />
          <button type="button" className="ann-card-icon-btn" onClick={() => showRight(false)} title={t('Close')} aria-label={t('Close')}>
            <CloseIcon size={12} />
          </button>
        </div>
        <ViewBoundary resetKey={`${doc.id}:${rightTabNow}`}>
        {rightTabNow === 'context' ? (
          <ContextPanel key={doc.id} doc={doc} activeBlock={crumbPath.length ? crumbPath[crumbPath.length - 1]!.blockIndex : null} onJump={jumpInPaper} />
        ) : rightTabNow === 'ai' ? (
          <DockedAssistantPane
            ask={assistant}
            doc={doc}
            keeper={keeper}
            docTitle={doc.title}
            modelLogoId={modelLogo(askLlm?.backup ?? askLlm)}
            onJumpRef={refLabel => {
              showPaper()
              setJumpTo(prev => ({ id: `ref:${refLabel}`, seq: (prev?.seq ?? 0) + 1 }))
            }}
          />
        ) : rightTabNow === 'code' ? (
          <Suspense>
            <CodePanel doc={doc} lang={lang} resources={docResources} onJump={jumpInPaper} />
          </Suspense>
        ) : rightTabNow === 'distill' ? (
          <DistillPanel key={doc.id} doc={doc} lang={lang} onJump={jumpInPaper} />
        ) : rightTabNow === 'note' ? (
          <NotesPanel
            key={doc.id}
            docId={doc.id}
            doc={doc}
            docTitle={doc.title}
            notes={paperNotes}
            error={annSyncError}
            showNote={showNote}
            onNoteShown={noteShown}
            onSave={savePaperNote}
            onRest={docId => sendNotes(docId, 300)}
            onDelete={deletePaperNote}
            onDistill={() => setRightTab('distill')}
            onOrganize={
              annotations.length > 0
                ? () => void organize(doc.id, lang)
                : undefined
            }
            organizing={organizing.has(doc.id)}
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
              onClick={() => void open(doc.id, false, mode === 'easy' ? 'plain' : 'easy', true)}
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
            <button type="button" className="ui-btn primary" disabled={readingText.has(doc.id)} onClick={() => void open(doc.id, true, mode, true)}>
              {readingText.has(doc.id) ? t('Reading the paper…') : mode === 'easy' ? t('Make easy version') : t('Start translating')}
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
    </>
  )
}
