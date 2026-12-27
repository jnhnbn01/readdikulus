import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BottomTab } from './BottomPanel'
import { defaultView } from './defaultView'
import { BUILTIN_LAYOUTS, type LayoutPreset, loadCustomLayouts, saveCustomLayouts } from './layouts'
import { stored } from './resize'
import type { SidebarsState } from './useSidebars'
import type { TabsState } from './useTabs'

const BOTTOM_H_KEY = 'readdikulus.bottomH'

/** Focus mode, the bottom panel and layout presets. */
export function useWorkspace({ tabs, sides }: { tabs: TabsState; sides: SidebarsState }) {
  const { paperView, setPaperView, setSplitOpen, splitOpen, viewRef } = tabs
  const { annOpen, fold, folded, setAnnOpen } = sides

  // IDE workspace chrome: focus mode, quick open, bottom panel, reading board, outline explorer.
  const [zen, setZen] = useState(false)
  const [bottomOpen, setBottomOpen] = useState(false)
  const [bottomTab, setBottomTab] = useState<BottomTab>('problems')
  const [bottomH, setBottomH] = useState(() => stored(BOTTOM_H_KEY, 240, 140, 640))
  const [customLayouts, setCustomLayouts] = useState<LayoutPreset[]>(loadCustomLayouts)
  useEffect(() => {
    if (!zen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('.modal-back, .sb-pop, .ctx-menu')) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      setZen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zen])
  useEffect(() => {
    try {
      localStorage.setItem(BOTTOM_H_KEY, String(Math.round(bottomH)))
    } catch {
      /* ignore */
    }
  }, [bottomH])
  const allLayouts = useMemo(() => [...BUILTIN_LAYOUTS, ...customLayouts], [customLayouts])
  const applyLayout = useCallback(
    (id: string) => {
      const preset = allLayouts.find(l => l.id === id)
      if (!preset) return
      const st = preset.state
      if (viewRef.current !== 'doc' || !st.inspector) fold(!st.sidebar)
      setBottomOpen(st.bottomPanel)
      setZen(false)
      if (viewRef.current === 'doc') {
        setAnnOpen(st.inspector)
        setSplitOpen(st.split)
        // The built-in ones show the paper in the view it normally opens in.
        setPaperView(preset.builtin && st.paperView === 'reader' ? defaultView() : st.paperView)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allLayouts, setSplitOpen, setPaperView]
  )
  const saveLayout = useCallback(
    (name: string) => {
      const next: LayoutPreset = {
        id: `custom-${Date.now().toString(36)}`,
        name,
        builtin: false,
        state: { sidebar: !folded, inspector: annOpen, split: splitOpen, bottomPanel: bottomOpen, paperView },
      }
      setCustomLayouts(prev => {
        const list = [...prev, next]
        saveCustomLayouts(list)
        return list
      })
    },
    [folded, annOpen, splitOpen, bottomOpen, paperView]
  )
  const deleteLayout = useCallback((id: string) => {
    setCustomLayouts(prev => {
      const list = prev.filter(l => l.id !== id)
      saveCustomLayouts(list)
      return list
    })
  }, [])

  return {
    allLayouts, applyLayout, bottomH, bottomOpen, bottomTab, deleteLayout, saveLayout, setBottomH, setBottomOpen,
    setBottomTab, setZen, zen,
  }
}
export type WorkspaceState = ReturnType<typeof useWorkspace>
