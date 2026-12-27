import { useCallback, useEffect, useRef, useState } from 'react'
import type { Cols } from './Reader'
import { ZOOM_MAX, ZOOM_MIN, appearance, setAppearance, stepPt, useAppearance } from './appearance'
import { PDF_ZOOM_EVENT } from './pdfLink'
import { modKey } from './platform'
import { stored } from './resize'
import type { PaperState } from './usePaper'
import type { TabsState } from './useTabs'

/** The paper's text size (⌘+ / ⌘−), as a factor of the default, stored per app. */
const ZOOM_KEY = 'openpaper.textSize'

/** How the text view looks: columns, sides, text size and the depth of its contents list. */
export function useTextSettings({ tabs, paper }: { tabs: TabsState; paper: PaperState }) {
  const { view } = tabs
  const { doc } = paper

  // Which columns the reader shows: both side by side, or only one of them.
  const [cols, setColsState] = useState<Cols>(() => {
    const v = localStorage.getItem('openpaper.cols')
    return v === 'en' || v === 'tr' ? v : 'both'
  })
  const setCols = (c: Cols) => {
    localStorage.setItem('openpaper.cols', c)
    setColsState(c)
  }
  // Text size of the paper (⌘+ / ⌘− / ⌘0, Ctrl on Windows): one point at a time.
  const [zoom, setZoomState] = useState(() => stored(ZOOM_KEY, 1, ZOOM_MIN, ZOOM_MAX))
  const { sideFont } = useAppearance()
  /** Which size the badge in the top bar tells, after a zoom key. */
  const [zoomShown, setZoomShown] = useState<{ n: number; side: boolean } | null>(null)
  const setZoom = (f: (z: number) => number) =>
    setZoomState(z => {
      const next = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, f(z))) * 1e4) / 1e4
      localStorage.setItem(ZOOM_KEY, String(next))
      return next
    })
  const [swapped, setSwapped] = useState(() => localStorage.getItem('openpaper.swapped') === '1')
  const toggleSwap = useCallback(
    () =>
      setSwapped(s => {
        localStorage.setItem('openpaper.swapped', s ? '0' : '1')
        return !s
      }),
    []
  )
  const zoomable = useRef(false)
  zoomable.current = view === 'doc' && !!doc
  /** A PDF is on screen, alone or in split view, for the zoom keys. */
  const pdfZooms = useRef(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!modKey(e) || e.altKey || !zoomable.current) return
      // By physical key, so ⌘+ works with or without Shift and with any input source; the numpad too.
      const step = e.code === 'Equal' || e.code === 'NumpadAdd' ? 1 : e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1 : e.code === 'Digit0' || e.code === 'Numpad0' ? 0 : null
      if (step === null) return
      e.preventDefault()
      // In the PDF view they zoom the pages, or the text of a sidebar while the pointer is over it.
      const side = !!document.querySelector('.tr-shell:hover, .side:hover')
      if (side) {
        setAppearance({ sideFont: step === 0 ? 1 : stepPt('side', appearance().sideFont, step) })
        setZoomShown(z => ({ n: (z?.n ?? 0) + 1, side }))
        return
      }
      if (pdfZooms.current && !document.querySelector('.split-scroll-pane:not(.is-pdf):hover')) {
        window.dispatchEvent(new CustomEvent(PDF_ZOOM_EVENT, { detail: step }))
        return
      }
      setZoom(z => (step === 0 ? 1 : stepPt('html', z, step)))
      setZoomShown(z => ({ n: (z?.n ?? 0) + 1, side }))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const [tocDepth, setTocDepth] = useState<number>(() => {
    const v = Number(localStorage.getItem('readdikulus.tocDepth'))
    return v === 1 || v === 2 || v === 3 ? v : 3
  })
  const changeTocDepth = useCallback((d: number) => {
    const clamped = d === 1 || d === 2 || d === 3 ? d : 3
    setTocDepth(clamped)
    localStorage.setItem('readdikulus.tocDepth', String(clamped))
  }, [])

  return {
    changeTocDepth, cols, pdfZooms, setCols, setSwapped, setZoom, sideFont, swapped, tocDepth, toggleSwap, zoom,
    zoomShown,
  }
}
export type TextSettingsState = ReturnType<typeof useTextSettings>
