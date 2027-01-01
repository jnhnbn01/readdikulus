import { useEffect } from 'react'
import { DockSeg } from './DockSeg'
import { Glyph } from './Glyph'
import type { MapKind } from './useTabs'

const MAPS = [
  { id: 'mindmap' as const, name: 'Mind Map', icon: <Glyph name="mindmap" size={15} /> },
  { id: 'graph' as const, name: 'Citation', icon: <Glyph name="graph" size={15} /> },
]

/** The links a reader and the AI draw, or the citations: at the start of the dock both have. */
export function MapSwitch({ map, onMap }: { map: MapKind; onMap: (map: MapKind) => void }) {
  // The other one is there at once when it is picked.
  useEffect(() => void (map === 'mindmap' ? import('./CitationGraph') : Promise.resolve()).catch(() => {}), [map])
  return (
    <>
      <DockSeg label="Mind Map · Citation" items={MAPS} value={map} onPick={onMap} />
      <span className="dock-sep" aria-hidden="true" />
    </>
  )
}

/** The dock while there is no more to do in one of them: it is loading, or could not be read. */
export function MapDock({ map, onMap }: { map: MapKind; onMap: (map: MapKind) => void }) {
  return (
    <div className="ws-dock-wrap">
      <div className="reader-dock" role="toolbar" aria-label="Mind Map · Citation">
        <DockSeg label="Mind Map · Citation" items={MAPS} value={map} onPick={onMap} />
      </div>
    </div>
  )
}
