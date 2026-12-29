import { DockedAssistantPane } from './Assistant'
import { CodePanel } from './CodePanel'
import type { GlyphName } from './Glyph'
import { GuidePanel } from './GuidePanel'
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

const RIGHT_TAB_ICON: Record<RightTab, GlyphName> = { translation: 'translate', ai: 'spark', guide: 'guide', code: 'code', note: 'file' }
const RIGHT_TAB_LABEL: Record<RightTab, string> = { translation: 'Translation', ai: 'AI', guide: 'Auto Highlight', code: 'Code', note: 'Note' }

/** The panel to the right of the paper: translation, AI chat, Auto Highlight, code and note. */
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
  const { doc, docResources, jumpInPaper, mode, otherHas, remaining, setJumpTo, status, tr, translated } = paper
  const { sideFont } = textLook
  const { assistant } = assist
  const { openSideChat, resizeTranslation, rightShown, rightTabNow, rightTabs, setRightTab, setTrSideW, showRight } = sides
  const { askLlm } = models
  const { deletePaperNote, paperNotes, savePaperNote, sendNotes } = noteStore
  const { annotations, deleteAnnotation, exportStudyNote, openAnnotation, updateAnnotation } = marks
  const { keeper, noteShown, showNote } = marking
  const { open, readingText, retryTranslationUnit } = loader
  if (!doc || !rightShown) return null

  return (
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
  )
}
