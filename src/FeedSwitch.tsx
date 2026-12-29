import { useEffect } from 'react'
import { ArxivIcon } from './AppIcons'
import { DockSeg } from './DockSeg'
import { FlameMiniIcon } from './Icons'
import type { Feed } from './useTabs'

const FEEDS = [
  { id: 'arxiv' as const, name: 'arXiv', icon: <ArxivIcon size={14} /> },
  { id: 'hot' as const, name: 'Hot Papers', icon: <FlameMiniIcon size={14} /> },
]

/** arXiv or Hot Papers, at the start of the dock both have. */
export function FeedSwitch({ feed, onFeed }: { feed: Feed; onFeed: (feed: Feed) => void }) {
  // The other one is there at once when it is picked.
  useEffect(() => void (feed === 'arxiv' ? import('./HotPapersView') : import('./ArxivView')).catch(() => {}), [feed])
  return (
    <>
      <DockSeg label="arXiv · Hot Papers" items={FEEDS} value={feed} onPick={onFeed} />
      <span className="dock-sep" aria-hidden="true" />
    </>
  )
}
