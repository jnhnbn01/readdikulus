// The colour each marking tool of the PDF view was last used with. The next mark gets it too.

import { useSyncExternalStore } from 'react'
import type { Annotation } from './api'

export type MarkTool = 'highlight' | 'underline' | 'text' | 'image'

export const BLACK = '#000000'
export const ZOTERO_COLORS: { hex: string; name: string }[] = [
  { hex: '#ffd400', name: 'Yellow' },
  { hex: '#ff6666', name: 'Red' },
  { hex: '#5fb236', name: 'Green' },
  { hex: '#2ea8e5', name: 'Blue' },
  { hex: '#a28ae5', name: 'Purple' },
  { hex: '#e56eee', name: 'Magenta' },
  { hex: '#f19837', name: 'Orange' },
  { hex: '#aaaaaa', name: 'Gray' },
]
/** Zotero has black as well, for text. */
const TEXT_COLORS = [{ hex: BLACK, name: 'Black' }, ...ZOTERO_COLORS]
export const colorsFor = (kind: Annotation['annotationType']) => (kind === 'text' ? TEXT_COLORS : ZOTERO_COLORS)

const key = (kind: MarkTool) => `readdikulus.boxColor.${kind}`
/** Yellow letters and lines on white paper can hardly be seen, so text and underlines start red. */
const FIRST: Record<MarkTool, string> = { highlight: '#ffd400', underline: '#ff6666', text: '#ff6666', image: '#ffd400' }
export const lastColor = (kind: MarkTool) => localStorage.getItem(key(kind)) ?? FIRST[kind]

const watching = new Set<() => void>()
export function keepColor(kind: MarkTool, hex: string) {
  localStorage.setItem(key(kind), hex)
  for (const f of watching) f()
}
const watch = (f: () => void) => {
  watching.add(f)
  return () => void watching.delete(f)
}
export const useLastColor = (kind: MarkTool) => useSyncExternalStore(watch, () => lastColor(kind))

/** A box given another colour in its card: the next one gets it too. */
export function keepBoxColor(ann: Annotation | undefined, color?: string) {
  if (color && (ann?.annotationType === 'text' || ann?.annotationType === 'image')) keepColor(ann.annotationType, color)
}

/** The two that go over words share one button in the dock; the one taken up last is on it. */
export type Pen = 'highlight' | 'underline'
export const isPen = (kind: string | null): kind is Pen => kind === 'highlight' || kind === 'underline'
const PEN_KEY = 'readdikulus.pen'
export const lastPen = (): Pen => (localStorage.getItem(PEN_KEY) === 'underline' ? 'underline' : 'highlight')
export function keepPen(pen: Pen) {
  localStorage.setItem(PEN_KEY, pen)
  for (const f of watching) f()
}
export const useLastPen = () => useSyncExternalStore(watch, lastPen)
