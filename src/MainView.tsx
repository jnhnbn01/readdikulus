import { Suspense, lazy } from 'react'
import { ErrorNotice } from './ErrorNotice'
import { Glyph } from './Glyph'
import { LocalPapers } from './LocalPapers'
import { ProblemNotice } from './Model'
import { PaperStage } from './PaperStage'
import { ContinueReading } from './ReadingBoard'
import { RightPanel } from './RightPanel'
import { ViewBoundary } from './ViewBoundary'
import { ZoteroLibrary } from './Zotero'
import { api, errorText, isOldPdfReading } from './api'
import { t, tx } from './i18n'
import type { AnnotationsState } from './useAnnotations'
import type { ArxivJobsState } from './useArxivJobs'
import type { AssistantChatState } from './useAssistantChat'
import type { DialogsState } from './useDialogs'
import type { ImportsState } from './useImports'
import type { LanguageState } from './useLanguage'
import type { MarkingState } from './useMarking'
import type { ModelsState } from './useModels'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PaperNotesState } from './usePaperNotes'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { SurveyState } from './useSurvey'
import type { TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { MindMapView } from './MindMap'
import { PaperRoadmap } from './PaperRoadmap'

const AiChat = lazy(() => import('./Ai').then(m => ({ default: m.AiChat })))
const CitationGraphView = lazy(() => import('./CitationGraph').then(m => ({ default: m.CitationGraphView })))
const RankingView = lazy(() => import('./RankingView').then(m => ({ default: m.RankingView })))
const ArxivView = lazy(() => import('./ArxivView').then(m => ({ default: m.ArxivView })))
const HotPapersView = lazy(() => import('./HotPapersView').then(m => ({ default: m.HotPapersView })))

/** The main area: the library, the AI finder, the other workspaces, or the open paper. */
export function MainView({
  notices,
  library,
  tabs,
  language,
  paper,
  textLook,
  split,
  assist,
  sides,
  models,
  dialogs,
  zotero,
  noteStore,
  marks,
  marking,
  arxiv,
  loader,
  opener,
  imports,
  survey,
}: {
  notices: NoticesState
  library: PapersState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  textLook: TextSettingsState
  split: SplitViewState
  assist: AssistantChatState
  sides: SidebarsState
  models: ModelsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  noteStore: PaperNotesState
  marks: AnnotationsState
  marking: MarkingState
  arxiv: ArxivJobsState
  loader: PaperLoaderState
  opener: OpenPapersState
  imports: ImportsState
  survey: SurveyState
}) {
  const { busy, setError } = notices
  const { papers, recentIds, refreshList, setPapers, setRecentIds } = library
  const { paperView, roadmap, setTabState, setView, tab, view } = tabs
  const { lang } = language
  const { doc, refreshActiveTranslations, setDoc, status, tr } = paper
  const { inSplit } = split
  const { openDistill, rightShown } = sides
  const { activeLogo, llm } = models
  const { openPromptSettings, setSettingsTab } = dialogs
  const {
    activeTags, addHitToZotero, addingZotero, allZoteroItems, forceRefreshAllZoteroItems,
    handleDeleteSavedSearch, handleSaveSearch, handleToggleTag, localOnly, savedSearches, selectedColName,
    selectedZoteroCol, setActiveTags, setAllZoteroItems, setZoteroRefresh, setZoteroSearch, tagColors, zoteroCols, zoteroConfig,
    zoteroArxivIds, zoteroConnected, zoteroRefresh, zoteroSearch,
  } = zotero
  const { busyTabs, working } = arxiv
  const { keptOldReading, open, reloadDocComponents, reloadingDoc, setKeptOldReading } = loader
  const {
    handleMergedDuplicates, handleZoteroImported, openCompareForZoteroItems, openHit, openPaperInTab, openWeb,
  } = opener
  const { openLink, pickPdf } = imports
  const { ask, chat, chatError, setChat, showRoadmap } = survey

  return (
    <main className={`main${inSplit ? ' in-split' : ''}${view === 'ai' || view === 'graph' || view === 'mindmap' || view === 'arxiv' || view === 'hot' || view === 'ranking' ? ' in-workspace' : ''}`}>
      <ViewBoundary resetKey={`${tab.id}:${view}:${doc?.id ?? ''}:${paperView}`}>
      {llm?.problem && !llm.backups && <ProblemNotice status={llm} onOpen={() => setSettingsTab('model')} />}
      <ErrorNotice notices={notices} tabs={tabs} paper={paper} dialogs={dialogs} loader={loader} />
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
      {/* In a collection one looks for a paper: the list has the whole height there. */}
      {view === 'zotero' && !selectedZoteroCol && !zoteroSearch && <ContinueReading papers={papers} onOpen={(id, title) => openPaperInTab(id, title)} />}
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
                openPaperInTab(id, papers.find(p => p.id === id)?.title ?? '', inNewTab)
              }
              onAddToZotero={async id => {
                const { item } = await api.zoteroAddExistingDoc(id, [])
                if (item) setAllZoteroItems(prev => (prev.some(it => it.key === item.key) ? prev : [item, ...prev]))
                await refreshList()
                setZoteroRefresh(n => n + 1)
              }}
              onDelete={async id => {
                await api.remove(id)
              }}
            />
          )}
          onAddPdf={() => void pickPdf()}
          onImported={res => void handleZoteroImported(res)}
          onOpenExisting={(id, inNewTab) =>
            openPaperInTab(id, papers.find(p => p.id === id)?.title ?? '', !!inNewTab)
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
          search={zoteroSearch}
          onSearch={setZoteroSearch}
          onForceRefreshAll={forceRefreshAllZoteroItems}
          onMergedDuplicates={handleMergedDuplicates}
        />
      ) : view === 'ai' ? (
        <Suspense fallback={null}>
          <AiChat
          state={chat}
          lang={lang}
          inZotero={zoteroArxivIds}
          working={working}
          zoteroConnected={zoteroConnected}
          addingZotero={addingZotero}
          onAsk={q => void ask(q)}
          onTranslate={hit => void openHit(hit, chatError)}
          onAddZotero={hit => void addHitToZotero(hit, chatError)}
          onWeb={hit => openWeb(hit.id)}
          onClearChat={() => setChat({ messages: [], loading: false })}
          onOpenPromptSettings={openPromptSettings}
        />
        </Suspense>
      ) : view === 'arxiv' ? (
        <Suspense fallback={null}>
          <ArxivView
            lang={lang}
            modelLogoId={activeLogo}
            busy={!!busy}
            inZotero={zoteroArxivIds}
            working={working}
            zoteroConnected={zoteroConnected}
            addingZotero={addingZotero}
            onOpen={(hit, onError) => void openHit(hit, onError)}
            onOpenLink={openLink}
            onFeed={setView}
            onAddZotero={(hit, onError) => void addHitToZotero(hit, onError)}
            onWeb={hit => openWeb(hit.id)}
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
            onFeed={setView}
            modelLogoId={activeLogo}
            inZotero={zoteroArxivIds}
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
            onMap={setView}
            lang={lang}
            modelLogoId={activeLogo}
            allZoteroItems={allZoteroItems}
            collections={zoteroCols}
            onOpenPaper={async (pid, zoteroKey) => {
              const m = papers.find(p => p.id === pid)
              if (m) {
                openPaperInTab(pid, m.title)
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
              openPaperInTab(pid, pid)
            }}
            onBuildRoadmap={(pid, title) => showRoadmap(pid, title, false)}
          />
        </Suspense>
      ) : view === 'mindmap' ? (
        <MindMapView
          onMap={setView}
          lang={lang}
          zoteroItems={allZoteroItems}
          onOpenZotero={item => void api.zoteroImport(item).then(handleZoteroImported).catch(e => setError(errorText(e)))}
          onOpen={openPaperInTab}
          onFind={n =>
            n.arxiv
              ? void openHit({ id: n.arxiv, title: n.title, authors: [], summary: '', published: n.year ? String(n.year) : '', category: '' }, setError)
              : void api.openExternalUrl(`https://scholar.google.com/scholar?q=${encodeURIComponent(n.title)}`).catch(e => setError(errorText(e)))
          }
          onDistill={(docId, title) => {
            openPaperInTab(docId, title)
            openDistill()
          }}
          onRoadmap={(docId, title) => showRoadmap(docId, title, 'saved')}
        />
      ) : view === 'roadmap' && roadmap ? (
        <PaperRoadmap
          state={roadmap}
          tabs={tabs}
          language={language}
          dialogs={dialogs}
          zotero={zotero}
          arxiv={arxiv}
          opener={opener}
          onBuild={() => showRoadmap(roadmap.docId, roadmap.seedTitle)}
          onRegenerate={() => showRoadmap(roadmap.docId, roadmap.seedTitle, true)}
          onBack={() => void open(roadmap.docId, false)}
        />
      ) : doc ? (
        <div className={`reader-shell${rightShown ? ' with-tr' : ''}${inSplit ? ' with-split' : ''}`}>
          <PaperStage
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
          <RightPanel
            notices={notices}
            tabs={tabs}
            language={language}
            paper={paper}
            textLook={textLook}
            assist={assist}
            sides={sides}
            models={models}
            noteStore={noteStore}
            marks={marks}
            marking={marking}
            loader={loader}
          />
        </div>
      ) : (
        // A tab whose paper is still loading stays blank instead of flashing the welcome page.
        !busy && !tab.docId && !busyTabs.has(tab.id) && (
          <div className="welcome">
            <h1>{t('Read papers side by side with a translation')}</h1>
            <p>
              {tx('On the arXiv screen, type {search} or {id}, or open a PDF.', {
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
  )
}
