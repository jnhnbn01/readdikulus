// A paper's navigable structure: sections, figures, tables and equations, each tied to the block
// it lives in. Feeds the outline explorer, the breadcrumb, and "go to symbol" (⌘⇧O).

import type { Doc } from './api'
import { stripFormatting } from './bookmarks'

export type OutlineKind = 'section' | 'figure' | 'table' | 'equation'

export type OutlineItem = {
  kind: OutlineKind
  blockIndex: number
  /** Section depth starting at 1; 0 for figures, tables and equations. */
  depth: number
  /** Original label, e.g. "3.2 Loss" or "Figure 3". */
  label: string
  /** Translated heading or caption snippet, when there is one. */
  sub: string
  /** Index of this item's section in the list, or -1 before the first section. */
  section: number
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function numberFrom(caption: string, kind: 'figure' | 'table'): string | null {
  const re = kind === 'figure' ? /^\s*(?:Figure|Fig\.?)\s*([A-Z]?\d+[a-z]?)/i : /^\s*Table\s*([A-Z]?\d+[a-z]?)/i
  return re.exec(caption)?.[1] ?? null
}

export function buildOutline(doc: Doc, tr: Record<string, string[]>): OutlineItem[] {
  const out: OutlineItem[] = []
  let section = -1
  let fig = 0
  let tab = 0
  let eq = 0
  doc.blocks.forEach((b, blockIndex) => {
    if (b.kind === 'heading') {
      if (b.level <= 1) return
      const label = stripFormatting(b.unit.sentences.join(' '))
      const t = tr[String(b.unit.id)]
      section = out.length
      out.push({
        kind: 'section',
        blockIndex,
        depth: Math.min(4, b.level - 1),
        label: clip(label, 90),
        sub: t ? clip(stripFormatting(t.join(' ')), 90) : '',
        section,
      })
    } else if (b.kind === 'figure' || b.kind === 'table') {
      const cap = b.caption ? stripFormatting(b.caption.sentences.join(' ')) : ''
      const n = b.kind === 'figure' ? ++fig : ++tab
      const num = numberFrom(cap, b.kind) ?? String(n)
      const t = b.caption ? tr[String(b.caption.id)] : undefined
      const rest = cap.replace(b.kind === 'figure' ? /^\s*(?:Figure|Fig\.?)\s*[A-Z]?\d+[a-z]?\s*[:.]?\s*/i : /^\s*Table\s*[A-Z]?\d+[a-z]?\s*[:.]?\s*/i, '')
      out.push({
        kind: b.kind,
        blockIndex,
        depth: 0,
        label: `${b.kind === 'figure' ? 'Figure' : 'Table'} ${num}`,
        sub: clip(t ? stripFormatting(t.join(' ')) : rest, 110),
        section,
      })
    } else if (b.kind === 'equation') {
      eq++
      out.push({
        kind: 'equation',
        blockIndex,
        depth: 0,
        label: `Equation ${eq}`,
        sub: clip(b.tex.join(' ').replace(/\s+/g, ' '), 110),
        section,
      })
    }
  })
  return out
}

/** The section chain (outermost first) that contains `blockIndex`. */
export function sectionPath(items: OutlineItem[], blockIndex: number): OutlineItem[] {
  let current = -1
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (it.kind !== 'section') continue
    if (it.blockIndex > blockIndex) break
    current = i
  }
  if (current < 0) return []
  const chain: OutlineItem[] = [items[current]!]
  let depth = items[current]!.depth
  for (let i = current - 1; i >= 0 && depth > 1; i--) {
    const it = items[i]!
    if (it.kind === 'section' && it.depth < depth) {
      chain.unshift(it)
      depth = it.depth
    }
  }
  return chain
}

/** Sections at the same level under the same parent as `item`, for the breadcrumb menus. */
export function siblingsOf(items: OutlineItem[], item: OutlineItem): OutlineItem[] {
  const sections = items.filter(x => x.kind === 'section')
  const idx = sections.indexOf(item)
  if (idx < 0) return []
  let start = idx
  while (start > 0 && sections[start - 1]!.depth >= item.depth) start--
  let end = idx
  while (end < sections.length - 1 && sections[end + 1]!.depth >= item.depth) end++
  return sections.slice(start, end + 1).filter(x => x.depth === item.depth)
}
