import { AnnotationsPanel } from './Annotations'
import { SearchIcon } from './AppIcons'
import type { GlyphName } from './Glyph'
import { OutlinePanel } from './Outline'
import { PanelTabs } from './PanelTabs'
import { ViewBoundary } from './ViewBoundary'
import { ZoteroCollectionsNav } from './Zotero'
import { api } from './api'
import { t } from './i18n'
import type { AnnotationsState } from './useAnnotations'
import type { DialogsState } from './useDialogs'
import type { ImportsState } from './useImports'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PapersState } from './usePapers'
import { SIDE_W, type SideTab, type SidebarsState } from './useSidebars'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

const SIDE_TABS: { id: SideTab; name: string; icon: GlyphName }[] = [
  { id: 'library', name: 'Library', icon: 'library' },
  { id: 'outline', name: 'Outline', icon: 'outline' },
  { id: 'notes', name: 'Annotation', icon: 'marker' },
  { id: 'info', name: 'Info', icon: 'info' },
]

/** The left sidebar: the paper’s annotations, info or outline, or the library’s collections. */
export function SideBar({
  notices,
  library,
  tabs,
  paper,
  sides,
  dialogs,
  zotero,
  marks,
  loader,
  imports,
}: {
  notices: NoticesState
  library: PapersState
  tabs: TabsState
  paper: PaperState
  sides: SidebarsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  marks: AnnotationsState
  loader: PaperLoaderState
  imports: ImportsState
}) {
  const { annSyncError, annSyncNotice, annSyncing, busy } = notices
  const { refreshList, setPapers, setRecentIds } = library
  const { focusZoteroTab, search, setTabState, setView, showPaper, tab, view } = tabs
  const { crumbPath, doc, jumpToBlock, mode, outline, refreshActiveTranslations, setDoc, setJumpTo } = paper
  const { pickSideTab, resizeSide, setSideW, sideHidden, sideTab } = sides
  const { setSettingsTab } = dialogs
  const {
    activeTags, allZoteroItems, handleDeleteSavedSearch, handleDeleteTag, handleDropPapers, handleRenameTag,
    handleSetTagColor, handleToggleTag, localOnly, offlineQueue, savedSearches, selectedZoteroCol,
    setAllZoteroItems, setSelectedZoteroCol, setZoteroCols, setZoteroRefresh, tagColors, zoteroCols,
    zoteroColsLoading, zoteroConfig, zoteroConnected,
  } = zotero
  const {
    annotations, createAnnotation, deleteAnnotation, exportStudyNote, selectedAnnId, setSelectedAnnId,
    syncAnnotations, updateAnnotation, zoteroLink,
  } = marks
  const { open } = loader
  const { importField, importText, submitArxiv } = imports

  return (
    <>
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
    </>
  )
}
