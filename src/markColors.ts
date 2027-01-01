// The colour each marking tool of the PDF view was last used with. The next mark gets it too.

import { useSyncExternalStore } from 'react'
import type { Annotation } from './api'
import { ROLE_COLOR, ROLES, type Role } from './roles'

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
const roleKey = (kind: MarkTool) => `readdikulus.boxRole.${kind}`
/** The role a pen marks with, when one was picked with it. */
export const lastRole = (kind: MarkTool): Role | null => ROLES.find(r => r === localStorage.getItem(roleKey(kind))) ?? null
/** The tags of what a pen marks. */
export const penTags = (kind: MarkTool): string[] => [lastRole(kind)].filter(r => r !== null)

/** A colour picked by itself puts the pen's role down. */
export function keepColor(kind: MarkTool, hex: string, role: Role | null = null) {
  localStorage.setItem(key(kind), hex)
  if (role) localStorage.setItem(roleKey(kind), role)
  else localStorage.removeItem(roleKey(kind))
  for (const f of watching) f()
}
const watch = (f: () => void) => {
  watching.add(f)
  return () => void watching.delete(f)
}
export const useLastColor = (kind: MarkTool) => useSyncExternalStore(watch, () => lastColor(kind))
export const useLastRole = (kind: MarkTool) => useSyncExternalStore(watch, () => lastRole(kind))
export const keepPenRole = (kind: MarkTool, role: Role | null) => keepColor(kind, role ? ROLE_COLOR[role] : lastColor(kind), role)

/** A box given another colour in its card: the next one gets it too. */
export function keepBoxColor(ann: Annotation | undefined, color?: string) {
  if (color && (ann?.annotationType === 'text' || ann?.annotationType === 'image')) keepColor(ann.annotationType, color)
}
