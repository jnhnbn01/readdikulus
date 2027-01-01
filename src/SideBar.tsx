import { stripFormatting } from './bookmarks'
import { lastColor } from './markColors'
import { useEffect, useState } from 'react'
import { AnnotationsPanel } from './Annotations'
import { SearchIcon } from './AppIcons'
import type { GlyphName } from './Glyph'
import { CloseIcon } from './Icons'
import { OutlinePanel } from './Outline'
import { PanelTabs } from './PanelTabs'
import { PiecesPanel } from './PiecesPanel'
import { ViewBoundary } from './ViewBoundary'
import { ZoteroCollectionsNav } from './Zotero'
import { type Lang, api } from './api'
import { t } from './i18n'
import type { AnnotationsState } from './useAnnotations'
import type { DialogsState } from './useDialogs'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PapersState } from './usePapers'
import { SIDE_W, type SideTab, type SidebarsState } from './useSidebars'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

const SIDE_TABS: { id: SideTab; name: string; icon: GlyphName }[] = [
  { id: 'library', name: 'Library', icon: 'library' },
  { id: 'outline', name: 'Outline', icon: 'outline' },
  { id: 'notes', name: 'Annotation', icon: 'marker' },
  { id: 'pieces', name: 'Float View List', icon: 'float' },
  { id: 'info', name: 'Info', icon: 'info' },
]

/** Searches the Zotero library. It keeps its own text: typing in it must not redraw the whole window. */
function LibrarySearch({ search, onSearch }: { search: string; onSearch: (query: string) => void }) {
  const [text, setText] = useState(search)
  useEffect(() => setText(search), [search])
  const sent = !!search && text.trim() === search
  return (
    <form
      className="import"
      onSubmit={e => {
        e.preventDefault()
        onSearch(text.trim())
      }}
    >
      <input
        value={text}
        onChange={e => {
          setText(e.target.value)
          if (!e.target.value.trim() && search) onSearch('')
        }}
        placeholder={t('Search Zotero library')}
        aria-label={t('Search Zotero library')}
        spellCheck={false}
      />
      {sent ? (
        <button type="button" className="import-search-btn" onClick={() => onSearch('')} title={t('Clear')} aria-label={t('Clear')}>
          <CloseIcon size={11} />
        </button>
      ) : (
        <button type="submit" className="import-search-btn" title={t('Search')} aria-label={t('Search')}>
          <SearchIcon />
        </button>
      )}
    </form>
  )
}

/** The left sidebar: the paper’s annotations, popups, info or outline, or the library’s collections. */
export function SideBar({
  notices,
  library,
  tabs,
  paper,
  sides,
  dialogs,
  zotero,
  marks,
  besidePages,
  lang,
  pieces,
}: {
  notices: NoticesState
  library: PapersState
  tabs: TabsState
  paper: PaperState
  sides: SidebarsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  marks: AnnotationsState
  /** A PDF is on screen, beside whose pages memos can be shown. */
  besidePages: boolean
  lang: Lang
  /** The paper whose popups are listed, and how to show a place in it. */
  pieces: { docId: string; onGoTo: (docId: string, from: string) => void }
}) {
  const { annSyncError, annSyncNotice, annSyncing } = notices
  const { refreshList, setPapers, setRecentIds } = library
  const { focusZoteroTab, setTabState, showPaper, tab, view } = tabs
  const { crumbPath, doc, jumpInPaper, jumpToBlock, outline, refreshActiveTranslations, setDoc, setJumpTo } = paper
  const { pickSideTab, resizeSide, setSideW, sideHidden, sideTab } = sides
  const { setSettingsTab } = dialogs
  const {
    activeTags, allZoteroItems, handleDeleteSavedSearch, handleDeleteTag, handleDropPapers, handleRenameTag,
    handleSetTagColor, handleToggleTag, localOnly, offlineQueue, savedSearches, selectedZoteroCol,
    setAllZoteroItems, setSelectedZoteroCol, setZoteroCols, setZoteroRefresh, setZoteroSearch, tagColors, zoteroCols,
    zoteroColsLoading, zoteroConfig, zoteroConnected, zoteroSearch,
  } = zotero
  const {
    annotations, createAnnotation, deleteAnnotation, exportStudyNote, selectedAnnId, setSelectedAnnId,
    syncAnnotations, updateAnnotation, zoteroLink,
  } = marks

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
                doc={doc}
                lang={lang}
                onGoTo={jumpInPaper}
                onKeep={point => {
                  const [unitId = 0, sentenceIndex = 0] = point.at.key.split(':').map(Number)
                  const text = point.at.text
                  void createAnnotation({ annotationType: 'highlight', color: lastColor('highlight'), text: stripFormatting(text), comment: '', anchor: { unitId, sentenceIndex, startOffset: 0, endOffset: text.length } })
                }}
                besidePages={besidePages}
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
                  const { item } = await api.zoteroAddExistingDoc(doc.id, cols)
                  if (item) setAllZoteroItems(prev => (prev.some(it => it.key === item.key) ? prev.map(it => (it.key === item.key ? item : it)) : [item, ...prev]))
                  await refreshList()
                  setZoteroRefresh(n => n + 1)
                }}
                onCopyMarkdown={() => exportStudyNote(doc, 'copy')}
                onExportMarkdown={() => void exportStudyNote(doc, 'save')}
                onSync={async () => void (await syncAnnotations(doc.id, false))}
              />
              )
          })()
        ) : view === 'doc' && doc && sideTab === 'outline' ? (
          <OutlinePanel doc={doc} items={outline} activeBlock={crumbPath.length ? crumbPath[crumbPath.length - 1]!.blockIndex : null} onJump={jumpToBlock} />
        ) : view === 'doc' && doc && sideTab === 'pieces' ? (
          <PiecesPanel key={pieces.docId} docId={pieces.docId} lang={lang} onGoTo={pieces.onGoTo} />
        ) : (
        <>
        {zoteroConnected && (
          <LibrarySearch
            search={zoteroSearch}
            onSearch={query => {
              setZoteroSearch(query)
              // The whole library is searched; picking a collection afterwards narrows it.
              if (query) {
                setSelectedZoteroCol(null)
                focusZoteroTab()
              }
            }}
          />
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
