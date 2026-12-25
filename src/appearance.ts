import { useSyncExternalStore } from 'react'
import { isMac } from './platform'
import { stored } from './resize'

/**
 * How large the app's own text is and how much of the desktop shows through its frame. The paper's
 * text has a size of its own (⌘+ / ⌘−, `--zoom`); the sheet the paper is on is never see-through.
 */
export type Appearance = {
  /** Bars, menus, dialogs and workspace views. */
  uiFont: number
  /** Both sidebars, with the translation beside a PDF. */
  sideFont: number
  /** 0 is solid, 100 shows only the window's glass. */
  glass: number
}

export const APPEARANCE: Record<keyof Appearance, { key: string; def: number; min: number; max: number }> = {
  uiFont: { key: 'readdikulus.uiFont', def: 1, min: 10 / 13, max: 18 / 13 },
  sideFont: { key: 'readdikulus.sideFont', def: 1, min: 9 / 13, max: 21 / 13 },
  glass: { key: 'readdikulus.glass', def: 45, min: 0, max: 90 },
}

/**
 * Sizes are chosen in points, as in other Mac apps (one point is one CSS pixel), and kept as a factor
 * of the size the styles are written for: the translation's text in the HTML view (`--tr-size`), and
 * the ordinary text (`--fs-3`) of the sidebars and the app.
 */
export type TextArea = 'html' | 'side' | 'ui'
const BASE_PT: Record<TextArea, number> = { html: 15, side: 13, ui: 13 }
export const inPt = (area: TextArea, factor: number) => Math.round(factor * BASE_PT[area] * 10) / 10
/** Smallest and largest text of the HTML view. */
export const ZOOM_MIN = 10 / 15
export const ZOOM_MAX = 24 / 15
/** One point larger or smaller; a size between two points goes to the next whole one. */
export function stepPt(area: TextArea, factor: number, by: 1 | -1): number {
  const pt = inPt(area, factor)
  return (by > 0 ? Math.floor(pt) + 1 : Math.ceil(pt) - 1) / BASE_PT[area]
}

const NAMES = Object.keys(APPEARANCE) as (keyof Appearance)[]

/** Only the app's own window has glass behind it; a browser has nothing to show. */
export const hasGlass = isMac && '__TAURI_INTERNALS__' in window

const load = (n: keyof Appearance) => stored(APPEARANCE[n].key, APPEARANCE[n].def, APPEARANCE[n].min, APPEARANCE[n].max)
let current: Appearance = { uiFont: load('uiFont'), sideFont: load('sideFont'), glass: load('glass') }
const listeners = new Set<() => void>()

export function applyAppearance() {
  const root = document.documentElement
  root.style.setProperty('--ui-font', String(current.uiFont))
  root.style.setProperty('--side-font', String(current.sideFont))
  root.style.setProperty('--glass', `${current.glass}%`)
  root.classList.toggle('glass', hasGlass && current.glass > 0)
}

export function setAppearance(patch: Partial<Appearance>) {
  const next = { ...current }
  for (const n of NAMES) {
    const v = patch[n]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    const { key, min, max } = APPEARANCE[n]
    next[n] = Math.round(Math.min(max, Math.max(min, v)) * 1e4) / 1e4
    localStorage.setItem(key, String(next[n]))
  }
  current = next
  applyAppearance()
  listeners.forEach(f => f())
}

export const appearance = () => current

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    () => current
  )
}

// Another window of the app changed it.
window.addEventListener('storage', e => {
  if (!NAMES.some(n => APPEARANCE[n].key === e.key)) return
  current = { uiFont: load('uiFont'), sideFont: load('sideFont'), glass: load('glass') }
  applyAppearance()
  listeners.forEach(f => f())
})
