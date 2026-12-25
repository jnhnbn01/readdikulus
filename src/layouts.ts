// Workspace layout presets: which panels are open and which paper view is shown, switched in one
// go from the status bar or the command palette. Users can save the current arrangement.

export type PaperViewKind = 'reader' | 'roadmap' | 'pdf'

export type LayoutState = {
  sidebar: boolean
  inspector: boolean
  split: boolean
  bottomPanel: boolean
  paperView: PaperViewKind
}

export type LayoutPreset = { id: string; name: string; builtin: boolean; state: LayoutState }

/** Names go through `t()` where shown. */
export const BUILTIN_LAYOUTS: LayoutPreset[] = [
  { id: 'reading', name: 'Reading', builtin: true, state: { sidebar: false, inspector: false, split: false, bottomPanel: false, paperView: 'reader' } },
  { id: 'notes', name: 'Note-taking', builtin: true, state: { sidebar: false, inspector: true, split: false, bottomPanel: false, paperView: 'reader' } },
  { id: 'compare', name: 'Compare', builtin: true, state: { sidebar: false, inspector: false, split: true, bottomPanel: false, paperView: 'reader' } },
  { id: 'review', name: 'Review (PDF + notes)', builtin: true, state: { sidebar: false, inspector: true, split: false, bottomPanel: false, paperView: 'pdf' } },
  { id: 'explore', name: 'Explore (library + outline)', builtin: true, state: { sidebar: true, inspector: false, split: false, bottomPanel: false, paperView: 'reader' } },
]

const KEY = 'readdikulus.layouts.v1'

export function loadCustomLayouts(): LayoutPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (x): x is LayoutPreset =>
        !!x && typeof x === 'object' && typeof (x as LayoutPreset).id === 'string' && typeof (x as LayoutPreset).name === 'string' && !!(x as LayoutPreset).state
    ).map(x => {
      // An earlier version had an `artifact` view as well.
      const known = (['reader', 'roadmap', 'pdf'] as string[]).includes(x.state.paperView)
      return { ...x, builtin: false, state: known ? x.state : { ...x.state, paperView: 'reader' as const } }
    })
  } catch {
    return []
  }
}

export function saveCustomLayouts(list: LayoutPreset[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.filter(x => !x.builtin)))
  } catch {
    /* ignore quota errors */
  }
}
