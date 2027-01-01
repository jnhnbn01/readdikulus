import { useEffect } from 'react'
import { RightSidebarIcon, SearchIcon } from './AppIcons'
import { Glyph } from './Glyph'
import { QuickModelMenu } from './Model'
import { TabStrip } from './TabStrip'
import { DETACHED, inTauri } from './appWindow'
import { inPt } from './appearance'
import { t } from './i18n'
import { BrandMark, BrandWord } from './logos/BrandMark'
import { shortcut } from './platform'
import { useUpdate, watchForUpdates } from './update'
import { useNoteCalls } from './PaperCard'
import type { DialogsState } from './useDialogs'
import type { FinderState } from './useFinder'
import type { ModelsState } from './useModels'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { PapersState } from './usePapers'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'

/** The bar at the top: the brand, the tabs, the text size badge, updates, search and the model menu. */
export function TopBar({
  library,
  tabs,
  paper,
  textLook,
  split,
  sides,
  models,
  dialogs,
  opener,
  finder,
  loader,
}: {
  library: PapersState
  tabs: TabsState
  paper: PaperState
  textLook: TextSettingsState
  split: SplitViewState
  sides: SidebarsState
  models: ModelsState
  dialogs: DialogsState
  opener: OpenPapersState
  finder: FinderState
  loader: PaperLoaderState
}) {
  const { open } = loader
  const { papers } = library
  const { closeOtherTabs, closeTab, detachTab, keepTab, patchTab, pickTab, reorderTabs, tab, tabState, togglePin, view } = tabs
  const { doc } = paper
  const { sideFont, zoom, zoomShown } = textLook
  const { secondary } = split
  const { rightShown, showRight } = sides
  const noteCalls = useNoteCalls()
  const { aiRole, checkLlm, llm } = models
  const { setCmdOpen, setSettingsTab } = dialogs
  const { newTab } = opener
  const { busyTabIds, tabLabel } = finder

  const update = useUpdate()
  useEffect(() => (DETACHED ? undefined : watchForUpdates()), [])

  return (
    <header className="bar tab-bar" data-tauri-drag-region="deep">
      <div className="topbar-left">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <BrandMark size={20} />
          </span>
          <BrandWord />
        </div>
      </div>
      <TabStrip
        tabs={tabState.tabs}
        active={tab.id}
        busy={busyTabIds}
        label={tabLabel}
        splitLabel={x => {
          if (x.view !== 'doc' || !x.splitOpen) return null
          const sid = x.id === tab.id ? (secondary.docId ?? x.splitDocId) : x.splitDocId
          if (!sid) return t('Split')
          return papers.find(p => p.id === sid)?.title ?? (x.id === tab.id ? secondary.doc?.title : null) ?? sid
        }}
        onPick={pickTab}
        onClose={closeTab}
        onCloseHalf={(id, side) => {
          const x = tabState.tabs.find(y => y.id === id)
          if (!x) return
          const rest = id === tab.id ? (secondary.docId ?? x.splitDocId) : x.splitDocId
          if (side === 'right' || !rest) return patchTab(id, () => ({ splitOpen: false }))
          const title = papers.find(p => p.id === rest)?.title ?? (id === tab.id ? secondary.doc?.title : null) ?? rest
          patchTab(id, () => ({ docId: rest, title, splitOpen: false, splitDocId: null }))
          if (id === tab.id) void open(rest, false)
        }}
        onNew={() => newTab()}
        onReorder={reorderTabs}
        onKeep={keepTab}
        onPin={togglePin}
        onDetach={inTauri ? detachTab : null}
        onCloseOthers={closeOtherTabs}
      />
      <div className="bar-right">
        {zoomShown && view === 'doc' && doc && (
          <div key={zoomShown.n} className="zoom-badge" role="status" aria-label={t('Text size')}>
            {zoomShown.side ? inPt('side', sideFont) : inPt('html', zoom)} pt
          </div>
        )}
        {!DETACHED && (update.phase === 'available' || update.phase === 'installing') && (
          <button type="button" className="update-pill" onClick={() => setSettingsTab('about')} title={t('A new version is out')}>
            <Glyph name="download" size={13} />
            <span>{update.phase === 'installing' ? `${update.percent}%` : t('Update')}</span>
          </button>
        )}
        <button
          type="button"
          className="bar-cmd-btn"
          onClick={() => setCmdOpen(true)}
          title={t('Full-text search & command palette ({shortcut})', { shortcut: shortcut('K') })}
          aria-label={t('Command palette')}
        >
          <SearchIcon />
          <kbd>{shortcut('K')}</kbd>
        </button>
        <QuickModelMenu status={llm} role={aiRole} onOpenSettings={() => setSettingsTab('model')} onChanged={checkLlm} />
        {view === 'doc' && doc && (
          <button
            type="button"
            className={`side-fold ann-bar-toggle${rightShown ? ' on' : ''}`}
            onClick={() => showRight(!rightShown)}
            aria-pressed={rightShown}
            title={t('Right panel')}
            aria-label={t('Right panel')}
          >
            <RightSidebarIcon />
            {noteCalls && <span className="tab-dot" aria-hidden="true" />}
          </button>
        )}
      </div>
    </header>
  )
}
