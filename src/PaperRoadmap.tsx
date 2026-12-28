import { Suspense, type ComponentProps } from 'react'
import type { RoadmapItem } from './api'
import { RoadmapView } from './lazyViews'
import type { ArxivJobsState } from './useArxivJobs'
import type { DialogsState } from './useDialogs'
import type { LanguageState } from './useLanguage'
import type { OpenPapersState } from './useOpenPapers'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

type ViewProps = ComponentProps<typeof RoadmapView>

const asHit = (item: RoadmapItem) => ({ id: item.id, title: item.title, authors: [], summary: '', published: '', category: '' })

/** A reading roadmap and what its cards do: open a paper, add it to Zotero, or show it on arXiv. */
export function PaperRoadmap({
  state,
  tabs,
  language,
  dialogs,
  zotero,
  arxiv,
  opener,
  onBuild,
  onRegenerate,
  onFeedbackRebuild,
  onBack,
}: {
  tabs: TabsState
  language: LanguageState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  arxiv: ArxivJobsState
  opener: OpenPapersState
} & Pick<ViewProps, 'state' | 'onBuild' | 'onRegenerate' | 'onFeedbackRebuild' | 'onBack'>) {
  const { setRoadmapIn, tab } = tabs
  const { addHitToZotero, addingZotero, zoteroArxivIds } = zotero
  const { openHit, openWeb } = opener
  /** Shows what went wrong in the tab the card was in, even if another tab is open by then. */
  const failIn = (tabId: number) => (msg: string | null) => setRoadmapIn(tabId, r => (r ? { ...r, error: msg } : r))

  return (
    <Suspense fallback={null}>
      <RoadmapView
        state={state}
        lang={language.lang}
        inZotero={zoteroArxivIds}
        working={arxiv.working}
        addingZotero={addingZotero}
        onOpen={item => void openHit(asHit(item), failIn(tab.id))}
        onAddZotero={item => void addHitToZotero(asHit(item), failIn(tab.id))}
        onWeb={id => openWeb(id)}
        onBuild={onBuild}
        onRegenerate={onRegenerate}
        onFeedbackRebuild={onFeedbackRebuild}
        onOpenPromptSettings={dialogs.openPromptSettings}
        onBack={onBack}
      />
    </Suspense>
  )
}
