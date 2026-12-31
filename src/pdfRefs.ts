// Which entry of the bibliography a link of the PDF leads to, told by the words printed there. The entries' own places
// are not enough: one whose authors the text shortens may not have been found on the page, and then its neighbour is nearest.

import type { ReferenceIndex } from './references'
import type { Rect } from './pdfGeometry'

/** A piece of a page's text as pdf.js gives it: `transform[4]`, `transform[5]` are where its baseline starts. */
export type TextBit = { str: string; transform: number[]; width: number; height: number }

type Row = { x: number; right: number; y: number; h: number; text: string }
export type PrintedEntry = { text: string; rect: Rect }

/** The lines around `y`, each ending where a gap as between two columns begins, and starting near `x` if that is known. */
function rowsAround(bits: TextBit[], x: number | null, y: number): Row[] {
  const near = bits.filter(b => b.str.trim() && b.transform[5]! < y + 4 && b.transform[5]! > y - 150)
  near.sort((a, b) => b.transform[5]! - a.transform[5]!)
  const parts: Row[] = []
  let line: TextBit[] = []
  const done = () => {
    line.sort((a, b) => a.transform[4]! - b.transform[4]!)
    const from = parts.length
    for (const b of line) {
      const left = b.transform[4]!
      const last = parts.length > from ? parts[parts.length - 1] : undefined
      if (last && left - last.right < 13) {
        last.text += (left - last.right > 1 ? ' ' : '') + b.str
        last.right = Math.max(last.right, left + b.width)
      } else parts.push({ x: left, right: left + b.width, y: b.transform[5]!, h: b.height || 9, text: b.str })
    }
    line = []
  }
  for (const b of near) {
    if (line.length && line[0]!.transform[5]! - b.transform[5]! > 3) done()
    line.push(b)
  }
  done()
  return x === null ? parts : parts.filter(p => p.x > x - 30 && p.x < x + 50)
}

const NUMBER = /^\s*(?:\[[^\]]{1,40}\]|\d{1,3}\.\s)/

/** The lines from `rows[at]` that belong together as one entry. */
function entryFrom(rows: Row[], at: number): PrintedEntry {
  const first = rows[at]!
  const taken = [first]
  // Of its own column.
  const rest = rows.slice(at + 1).filter(r => Math.abs(r.x - first.x) < 45)
  for (const r of rest) {
    const last = taken[taken.length - 1]!
    const step = last.y - r.y
    if (step < 4) continue
    if (taken.length >= 8 || step > first.h * 2.2 || NUMBER.test(r.text)) break
    if (taken.length > 1) {
      // Entries stand farther apart than their lines, or start farther left.
      if (step > (taken[taken.length - 2]!.y - last.y) * 1.25 + 0.5) break
      if (taken[1]!.x > first.x + 4 && r.x < first.x + 2) break
    }
    taken.push(r)
  }
  let text = ''
  for (const r of taken) text = /\p{Ll}[-\u2010]$/u.test(text) && /^\p{Ll}/u.test(r.text) ? text.slice(0, -1) + r.text : `${text} ${r.text}`
  return {
    text: text.normalize('NFKC').replace(/\s+/g, ' ').trim(),
    rect: [Math.min(...taken.map(r => r.x)), taken[taken.length - 1]!.y - 3, Math.max(...taken.map(r => r.right)), first.y + first.h],
  }
}

const words = (s: string) => s.normalize('NFKD').replace(/\s?[\u0300-\u036f\u00b4\u00a8\u02c6]\s?/g, '').toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []
type Known = { num: number; all: Set<string>; head: string[] }[]
const known = new WeakMap<ReferenceIndex, { entries: Known; count: Map<string, number> }>()
function wordsOf(refs: ReferenceIndex) {
  let k = known.get(refs)
  if (!k) {
    const entries = [...refs.byNum.values()].map(e => {
      const own = words(e.body)
      return { num: e.num, all: new Set(own), head: own.slice(0, 14) }
    })
    const count = new Map<string, number>()
    for (const e of entries) for (const w of e.all) count.set(w, (count.get(w) ?? 0) + 1)
    known.set(refs, (k = { entries, count }))
  }
  return k
}

/** How well each entry of the bibliography goes with the printed one, 0 to 1. */
function scores(text: string, refs: ReferenceIndex): Map<number, number> {
  const { entries, count } = wordsOf(refs)
  const printed = words(text.replace(NUMBER, ''))
  const has = new Set(printed)
  const start = new Set(printed.slice(0, 6))
  const weight = (w: string) => Math.log(1 + entries.length / (count.get(w) ?? 1))
  // First names that the paper's text leaves out, and the like, say nothing.
  const told = [...has].filter(w => count.has(w))
  const share = (of: string[], inside: Set<string>) => {
    const all = of.reduce((n, w) => n + weight(w), 0)
    return all ? of.reduce((n, w) => n + (inside.has(w) ? weight(w) : 0), 0) / all : 0
  }
  return new Map(entries.map(e => [e.num, (share(told, e.all) + share(e.head, has)) / 2 - (e.head.slice(0, 2).some(w => start.has(w)) ? 0 : 0.25)]))
}

/**
 * The entry printed at the place a link leads to. `near`: the one whose own place is nearest, which is kept unless
 * another one goes clearly better with the words. `num` is null when the bibliography of the text doesn't have it.
 */
export function entryAt(bits: TextBit[], x: number | null, y: number, refs: ReferenceIndex, near?: number): (PrintedEntry & { num: number | null }) | null {
  const rows = rowsAround(bits, x, y)
  // The link leads to a little above the line: it may be the first or the second one here.
  const starts = rows.flatMap((r, i) => (y - r.y < 26 ? [i] : []))
  let best: { entry: PrintedEntry; num: number; score: number } | null = null
  let kept: { entry: PrintedEntry; score: number } | null = null
  for (const i of starts) {
    const entry = entryFrom(rows, i)
    for (const [num, score] of scores(entry.text, refs)) {
      if (!best || score > best.score) best = { entry, num, score }
      if (num === near && (!kept || score > kept.score)) kept = { entry, score }
    }
  }
  if (near !== undefined && kept && kept.score > 0.35 && best!.score - kept.score < 0.2) return { ...kept.entry, num: near }
  if (best && best.score > 0.5) return { ...best.entry, num: best.num }
  const own = starts.find(i => NUMBER.test(rows[i]!.text)) ?? starts.find(i => y - rows[i]!.y > 2)
  return own === undefined ? null : { ...entryFrom(rows, own), num: null }
}
