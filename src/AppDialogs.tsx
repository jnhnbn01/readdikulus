import { Suspense, lazy } from 'react'
import { ReadingBoard } from './ReadingBoard'
import { AddToZoteroDialog, clearZoteroClientCache } from './Zotero'
import { type Mode, api } from './api'
import { appearance, setAppearance } from './appearance'
import { t } from './i18n'
import { type Theme, applyReaderLight, applyTheme, initialReaderLight, initialTheme } from './theme'
import type { DialogsState } from './useDialogs'
import type { FinderState } from './useFinder'
import type { ImportsState } from './useImports'
import type { LanguageState } from './useLanguage'
import type { ModelsState } from './useModels'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PapersState } from './usePapers'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { type SavedSearch, saveSavedSearches, saveTagColors } from './zoteroSmart'

const SettingsDialog = lazy(() => import('./Settings').then(m => ({ default: m.SettingsDialog })))
const OnboardingDialog = lazy(() => import('./Onboarding').then(m => ({ default: m.OnboardingDialog })))
const ShortcutsDialog = lazy(() => import('./Shortcuts').then(m => ({ default: m.ShortcutsDialog })))
const CommandPalette = lazy(() => import('./CommandPalette').then(m => ({ default: m.CommandPalette })))
const CompareDialog = lazy(() => import('./Compare').then(m => ({ default: m.CompareDialog })))
const GlossaryDialog = lazy(() => import('./Glossary').then(m => ({ default: m.GlossaryDialog })))
const PromptFeedbackModal = lazy(() => import('./PromptHarness').then(m => ({ default: m.PromptFeedbackModal })))
const QuickOpen = lazy(() => import('./QuickOpen').then(m => ({ default: m.QuickOpen })))

/** Every dialog of the window. Each one loads when it first opens. */
export function AppDialogs({
  library,
  tabs,
  language,
  paper,
  textLook,
  split,
  models,
  dialogs,
  zotero,
  loader,
  opener,
  imports,
  finder,
}: {
  library: PapersState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  textLook: TextSettingsState
  split: SplitViewState
  models: ModelsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  loader: PaperLoaderState
  opener: OpenPapersState
  imports: ImportsState
  finder: FinderState
}) {
  const { papers, setPapers } = library
  const { patchTab, pickTab, tab, view } = tabs
  const { changeLang, lang, langs } = language
  const { doc, jumpToBlock, mode, outline, refreshActiveTranslations, setDoc, setStatus, setTr } = paper
  const { changeTocDepth, cols, setCols, setSwapped, setZoom, swapped, tocDepth, zoom } = textLook
  const { secondary } = split
  const { checkLlm } = models
  const {
    boardOpen, cmdOpen, comparePapers, glossaryTarget, onboardingOpen, openPromptSettings, promptFeedbackTarget,
    quickOpen, setBoardOpen, setCmdOpen, setComparePapers, setGlossaryTarget, setOnboardingOpen,
    setPromptFeedbackTarget, setQuickOpen, setSettingsTab, setShortcutsOpen, settingsPrompt, settingsTab,
    shortcutsOpen,
  } = dialogs
  const {
    addZoteroReq, allZoteroItems, realSelectedCol, refreshZotero, runAddHitToZotero, savedSearches,
    setAddZoteroReq, setSavedSearches, setTagColors, setZoteroRefresh, tagColors, zoteroCols,
  } = zotero
  const { open, restoredFigsRef } = loader
  const { openPaperInTab } = opener
  const { runPickPdf, runSubmitArxiv } = imports
  const { handlePaletteAction, quickPapers, quickTabs } = finder

  return (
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
  )
}
