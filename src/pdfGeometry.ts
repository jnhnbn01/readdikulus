// Where things are on the PDF's pages: which sentence, figure, table or equation is at a point.
// All coordinates are PDF user space (origin at the page's bottom left): [left, bottom, right, top].

import type { Block, Doc, PdfAligned, PdfAreas } from './api'
import type { ReferenceIndex } from './references'

export type Rect = [number, number, number, number]
export type PageBox = { width: number; height: number; left: number; bottom: number }
export type Spot = { pageIndex: number; rects: Rect[] }

/** A figure, table or run of equations on a page. */
export type Region = { blocks: number[]; kind: 'figure' | 'table' | 'equation'; pageIndex: number; rect: Rect }

type Placed = { key: string; block: number; order: number; spans: Spot[] }

export type PdfIndex = {
  /** Every matched passage, by key: `unit:sentence`, `ref:12`, `static:blockIndex`. */
  byKey: Map<string, Placed>
  /** The same, by page, in reading order. */
  onPage: Map<number, { key: string; order: number; rects: Rect[] }[]>
  regions: Region[]
  /** Block index of a matched passage. */
  sentenceKeys: Set<string>
  /** The figures and tables the PDF itself shows, with their numbers: also those the paper's text doesn't have. */
  floats: Float[]
}

/** `name`: "f3" for Figure 3, as `floatName` has it. */
export type Float = { name: string; label: string; pageIndex: number; rect: Rect }

export type AlignInput = { key: string; text: string; block: number }

/** The passages to look for in the PDF, in reading order. */
export function alignInputs(doc: Doc, refIndex: ReferenceIndex): AlignInput[] {
  const out: AlignInput[] = []
  doc.blocks.forEach((b, i) => {
    const refs = refIndex.byBlockIndex.get(i)
    if (refs) {
      for (const e of refs.entries) out.push({ key: `ref:${e.num}`, text: e.body, block: i })
      return
    }
    if (b.kind === 'static') {
      if (!b.code) out.push({ key: `static:${i}`, text: b.text, block: i })
      return
    }
    const unit = b.kind === 'heading' || b.kind === 'para' ? b.unit : b.kind === 'figure' || b.kind === 'table' ? b.caption : null
    unit?.sentences.forEach((s, k) => out.push({ key: `${unit.id}:${k}`, text: s, block: i }))
  })
  return out
}

/** `r` as a box in a pdf.js viewport (origin at the top left): [left, top, right, bottom]. */
export function boxIn(vp: { convertToViewportPoint: (x: number, y: number) => number[] }, r: Rect): Rect {
  const [ax, ay] = vp.convertToViewportPoint(r[0], r[1]) as [number, number]
  const [bx, by] = vp.convertToViewportPoint(r[2], r[3]) as [number, number]
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]
}

const width = (r: Rect) => r[2] - r[0]
const overlapX = (a: Rect, b: Rect) => Math.min(a[2], b[2]) - Math.max(a[0], b[0])

function union(rects: Rect[]): Rect {
  return rects.reduce<Rect>(
    (u, r) => [Math.min(u[0], r[0]), Math.min(u[1], r[1]), Math.max(u[2], r[2]), Math.max(u[3], r[3])],
    [Infinity, Infinity, -Infinity, -Infinity]
  )
}

/**
 * A bibliography entry often matches only in part, since the text shortens the authors' names. Its lines
 * are widened to the entry's own margins, column by column.
 */
function wholeLines(rects: Rect[]): Rect[] {
  const out: Rect[] = []
  for (let i = 0; i < rects.length; ) {
    let end = i + 1
    while (end < rects.length && rects[end]![3] < rects[end - 1]![3] + 2) end++
    const u = union(rects.slice(i, end))
    for (let k = i; k < end; k++) out.push([u[0], rects[k]![1], k === end - 1 ? rects[k]![2] : u[2], rects[k]![3]])
    i = end
  }
  return out
}

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))] ?? 0
}

/** The area the paper's text fills on its pages, and whether it is set in two columns. */
type Layout = { left: number; right: number; bottom: number; top: number; mid: number; two: boolean }

function layoutOf(rects: Rect[]): Layout {
  const lines = rects.filter(r => width(r) > 60)
  const use = lines.length ? lines : rects
  const left = percentile(use.map(r => r[0]), 0.02)
  const right = percentile(use.map(r => r[2]), 0.98)
  const mid = (left + right) / 2
  const oneSide = use.filter(r => r[2] < mid + 6 || r[0] > mid - 6).length
  return {
    left,
    right,
    bottom: percentile(rects.map(r => r[1]), 0.005),
    top: percentile(rects.map(r => r[3]), 0.995),
    mid,
    two: use.length > 0 && oneSide / use.length > 0.7,
  }
}

/** Left and right edge of the column (or both columns) that `r` sits in. */
function columnOf(r: Rect, l: Layout): [number, number] {
  if (!l.two) return [Math.min(l.left, r[0]), Math.max(l.right, r[2])]
  if (r[2] < l.mid + 8) return [l.left, l.mid - 4]
  if (r[0] > l.mid - 8) return [l.mid + 4, l.right]
  return [l.left, l.right]
}

/** Smallest gap in the text that can hold a figure or a table, and an equation, in points. */
const MIN_FLOAT = 26
const MIN_EQUATION = 11

/** "f3" for "Figure 3" and "Fig. 3", "t12" for "Table 12": what a caption is about, however it is written. */
export function floatName(caption: string): string | null {
  const m = /^[\s*]*(?:supplementary |extended data |supp\. )?(fig|tab)(?:ure|le)?\.?\s*((?:[A-Z]\.?)?\d+(?:[.-]\d+)*[a-z]?|[IVX]+)(?![A-Za-z\d])/i.exec(caption)
  return m && m[1]![0]!.toLowerCase() + m[2]!.toUpperCase().replace(/^([A-Z])\./, '$1')
}

/** `areas`: the figures and tables as the PDF's own drawings and labels tell them; null while they are not known. */
export function buildPdfIndex(doc: Doc, inputs: AlignInput[], aligned: PdfAligned[], pages: PageBox[], areas: PdfAreas[] | null = null): PdfIndex {
  const meta = new Map(inputs.map((x, i) => [x.key, { block: x.block, order: i }]))
  const byKey = new Map<string, Placed>()
  const onPage: PdfIndex['onPage'] = new Map()
  const textOn = new Map<number, Rect[]>()
  for (const a of aligned) {
    const m = meta.get(a.key)
    if (!m || !a.spans.length) continue
    const spans = a.key.startsWith('ref:') ? a.spans.map(s => ({ ...s, rects: wholeLines(s.rects) })) : a.spans
    byKey.set(a.key, { key: a.key, block: m.block, order: m.order, spans })
    for (const s of spans) {
      const list = onPage.get(s.pageIndex) ?? []
      list.push({ key: a.key, order: m.order, rects: s.rects })
      onPage.set(s.pageIndex, list)
      const text = textOn.get(s.pageIndex) ?? []
      text.push(...s.rects)
      textOn.set(s.pageIndex, text)
    }
  }
  for (const list of onPage.values()) list.sort((a, b) => a.order - b.order)

  const layout = layoutOf([...textOn.values()].flat())
  const regions: Region[] = []
  const areasOn = new Map((areas ?? []).map(p => [p.pageIndex, p]))

  /**
   * Free space above or below `from` inside x-range `cols`, up to the nearest matched text or the text area's edge.
   * `text`: what else it may not reach over.
   */
  const gap = (pageIndex: number, from: Rect, cols: [number, number], dir: 'above' | 'below', text: Rect[] = []): Rect | null => {
    const page = pages[pageIndex]
    if (!page) return null
    const band: Rect = [cols[0], 0, cols[1], 0]
    const near = [...(textOn.get(pageIndex) ?? []), ...text].filter(r => overlapX(r, band) > 4)
    if (dir === 'above') {
      const y0 = from[3] + 1
      const next = near.filter(r => r[1] >= from[3] - 2).map(r => r[1])
      const y1 = Math.min(page.bottom + page.height - 18, ...(next.length ? next : [Math.max(layout.top, from[3])])) - 1
      return y1 > y0 ? [cols[0], y0, cols[1], y1] : null
    }
    const y1 = from[1] - 1
    const next = near.filter(r => r[3] <= from[1] + 2).map(r => r[3])
    const y0 = Math.max(page.bottom + 18, ...(next.length ? next : [Math.min(layout.bottom, from[1])])) + 1
    return y1 > y0 ? [cols[0], y0, cols[1], y1] : null
  }
  const tall = (r: Rect | null) => (r ? r[3] - r[1] : 0)

  doc.blocks.forEach((b: Block, i) => {
    if ((b.kind !== 'figure' && b.kind !== 'table') || !b.caption) return
    const spots = b.caption.sentences.map((_, k) => byKey.get(`${b.caption!.id}:${k}`)?.spans[0]).filter((s): s is Spot => !!s)
    const name = floatName(b.caption.sentences[0] ?? '')
    const first = spots[0]
    if (!first) {
      // The words of the caption were not found, but its number stands under one figure only.
      const all = name ? (areas ?? []).flatMap(p => p.floats.filter(f => floatName(f.caption) === name).map(f => ({ pageIndex: p.pageIndex, rect: f.rect }))) : []
      if (all.length === 1) regions.push({ blocks: [i], kind: b.kind, ...all[0]! })
      return
    }
    const cap = union(spots.filter(s => s.pageIndex === first.pageIndex).flatMap(s => s.rects))
    // The one with this caption's number, on this page.
    const onPage = areasOn.get(first.pageIndex)
    const known = name && onPage?.floats.find(f => floatName(f.caption) === name)
    if (known) {
      regions.push({ blocks: [i], kind: b.kind, pageIndex: first.pageIndex, rect: known.rect })
      return
    }
    // Its own caption is no edge, nor are the others' figures free space.
    const taken = [...(onPage?.text ?? []).filter(r => !overlaps(r, cap)), ...(onPage?.floats ?? []).map(f => f.rect)]
    const pick = (cols: [number, number]): Rect | null => {
      const above = gap(first.pageIndex, cap, cols, 'above', taken)
      const below = gap(first.pageIndex, cap, cols, 'below', taken)
      // Figures stand on their caption; tables usually hang under it.
      if (b.kind === 'figure') return tall(above) >= MIN_FLOAT ? above : below
      return tall(below) >= MIN_FLOAT && tall(below) * 2.5 > tall(above) ? below : above
    }
    let rect = pick(columnOf(cap, layout))
    // Text running beside the float leaves no gap across the whole column: use the caption's own width.
    if (tall(rect) < MIN_FLOAT) rect = pick([cap[0] - 2, cap[2] + 2])
    if (rect && tall(rect) >= MIN_FLOAT) regions.push({ blocks: [i], kind: b.kind, pageIndex: first.pageIndex, rect })
  })

  // Equations have no text of their own to match: they fill the gap between what comes before and after.
  const seq = [...byKey.values()].filter(p => !p.key.startsWith('ref:')).sort((a, b) => a.order - b.order)
  for (let i = 0; i < doc.blocks.length; i++) {
    if (doc.blocks[i]!.kind !== 'equation') continue
    const run = [i]
    while (doc.blocks[i + 1]?.kind === 'equation') run.push(++i)
    // A float's caption is not beside the equation on the page, wherever it is in the text.
    const isText = (p: Placed) => {
      const kind = doc.blocks[p.block]!.kind
      return kind === 'para' || kind === 'heading' || kind === 'static'
    }
    const prev = seq.filter(p => p.block < run[0]! && isText(p)).pop()
    const next = seq.find(p => p.block > run[run.length - 1]! && isText(p))
    const last = prev?.spans[prev.spans.length - 1]
    const from = last?.rects[last.rects.length - 1]
    const to = next?.spans[0]?.rects[0]
    const options: { pageIndex: number; rect: Rect | null }[] = []
    if (last && from) options.push({ pageIndex: last.pageIndex, rect: gap(last.pageIndex, from, columnOf(from, layout), 'below') })
    if (next && to) options.push({ pageIndex: next.spans[0]!.pageIndex, rect: gap(next.spans[0]!.pageIndex, to, columnOf(to, layout), 'above') })
    // Both name the same gap unless the equation is at a column or page break.
    const best = options.find(o => tall(o.rect) >= MIN_EQUATION && tall(o.rect) < 260)
    if (best?.rect && !regions.some(r => r.pageIndex === best.pageIndex && overlaps(r.rect, best.rect!))) {
      regions.push({ blocks: run, kind: 'equation', pageIndex: best.pageIndex, rect: best.rect })
    }
  }

  const sentenceKeys = new Set([...byKey.keys()].filter(k => /^\d+:\d+$/.test(k)))
  const floats = (areas ?? []).flatMap(p =>
    p.floats.flatMap(f => {
      const name = floatName(f.caption)
      return name ? [{ name, label: /^[\s*]*([A-Za-z. ]*?[A-Za-z]+\.?\s*[\w.-]*\d[a-z]?|[A-Za-z]+\.?\s+[IVX]+)/.exec(f.caption)?.[1]?.trim() ?? '', pageIndex: p.pageIndex, rect: f.rect }] : []
    })
  )
  return { byKey, onPage, regions, sentenceKeys, floats }
}

function overlaps(a: Rect, b: Rect): boolean {
  const w = overlapX(a, b)
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  return w > 0 && h > 0 && w * h > 0.3 * Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))
}

export const inside = (r: Rect, x: number, y: number, pad = 0) =>
  x >= r[0] - pad && x <= r[2] + pad && y >= r[1] - pad && y <= r[3] + pad

/** The matched passage at a point; between two lines, the nearer one. */
export function passageAt(index: PdfIndex, pageIndex: number, x: number, y: number): string | null {
  let best: string | null = null
  let bestGap = 5
  for (const p of index.onPage.get(pageIndex) ?? []) {
    for (const r of p.rects) {
      if (x < r[0] - 2 || x > r[2] + 2) continue
      const d = y < r[1] ? r[1] - y : y > r[3] ? y - r[3] : 0
      if (d === 0) return p.key
      if (d < bestGap) {
        bestGap = d
        best = p.key
      }
    }
  }
  return best
}

export function regionAt(index: PdfIndex, pageIndex: number, x: number, y: number): Region | null {
  return index.regions.find(r => r.pageIndex === pageIndex && inside(r.rect, x, y)) ?? null
}

/** The first sentence, in reading order, still showing below height `y` of a page. */
export function firstSentenceBelow(index: PdfIndex, pageIndex: number, y: number): string | null {
  for (const p of index.onPage.get(pageIndex) ?? []) {
    if (index.sentenceKeys.has(p.key) && p.rects.some(r => (r[1] + r[3]) / 2 < y)) return p.key
  }
  return null
}

/** What a link inside the PDF points at: a bibliography entry, or a block of the paper. */
export type LinkTarget = { ref?: number; block?: number; float?: Float }

/** The figure or table with this name, when there is just one. */
export function floatNamed(index: PdfIndex, name: string | null): Float | undefined {
  const all = name ? index.floats.filter(f => f.name === name) : []
  return all.length === 1 ? all[0] : undefined
}

export function targetAt(index: PdfIndex, doc: Doc, pageIndex: number, x: number | null, y: number | null, name: string | null): LinkTarget {
  // "table.3" names Table 3 itself, wherever its caption was found.
  const named = name ? /^(figure|table)\.([A-Z]?\d+)$/.exec(name) : null
  if (named) {
    const label = new RegExp(`^\\W*(?:${named[1] === 'figure' ? 'fig(?:ure)?' : 'tab(?:le)?'})\\.?\\s*${named[2]}(?![\\d.]*\\d)`, 'i')
    const block = doc.blocks.findIndex(b => (b.kind === 'figure' || b.kind === 'table') && b.kind === named[1] && label.test(b.caption?.sentences[0] ?? ''))
    if (block >= 0) return { block }
    const float = floatNamed(index, named[1]![0] + named[2]!)
    if (float) return { float }
  }
  if (y === null) return {}
  const kind = name ? /^(cite|bib|figure|table|equation|section|subsection|subsubsection|appendix)/i.exec(name)?.[1]?.toLowerCase() : undefined
  const wantsRef = !kind || kind === 'cite' || kind === 'bib'
  const wantsBlock = !kind || !wantsRef
  let best: LinkTarget = {}
  let score = 26
  const consider = (r: Rect, target: LinkTarget) => {
    // LaTeX puts the anchor a little above the line it marks.
    const right = x === null ? 0 : r[0] - x
    // In the other column of the page, the same height means nothing.
    const d = Math.abs(y - r[3]) + (right < -40 || right > 160 ? 60 : 0)
    if (d < score) {
      score = d
      best = target
    }
  }
  for (const p of index.onPage.get(pageIndex) ?? []) {
    const first = index.byKey.get(p.key)
    if (!first || first.spans[0]!.pageIndex !== pageIndex) continue
    if (p.key.startsWith('ref:')) {
      if (wantsRef) consider(p.rects[0]!, { ref: Number(p.key.slice(4)) })
    } else if (wantsBlock && p.key.endsWith(':0') && doc.blocks[first.block]!.kind !== 'para') {
      const k = doc.blocks[first.block]!.kind
      if (!kind || k === kind || (k === 'heading' && /section|appendix/.test(kind))) consider(p.rects[0]!, { block: first.block })
    }
  }
  if (wantsBlock) {
    for (const r of index.regions) {
      if (r.pageIndex !== pageIndex || (kind && r.kind !== kind)) continue
      consider(r.rect, { block: r.blocks[0] })
      if (inside(r.rect, x === null ? r.rect[0] : Math.min(Math.max(x, r.rect[0]), r.rect[2]), y, 12) && score > 6) {
        score = 6
        best = { block: r.blocks[0] }
      }
    }
  }
  if (best.block === undefined && (kind === 'figure' || kind === 'table')) {
    // The text has no such figure, but the page does: the one the link is at.
    const gap = (r: Rect) => (y > r[3] ? y - r[3] : y < r[1] ? r[1] - y : 0) + (x !== null && (x < r[0] - 60 || x > r[2] + 20) ? 60 : 0)
    const near = index.floats.filter(f => f.pageIndex === pageIndex && f.name[0] === kind[0]).sort((a, b) => gap(a.rect) - gap(b.rect))[0]
    if (near && gap(near.rect) < 60) return { float: near }
  }
  return best
}

/** Where a block is: its figure, table or equation with the caption, else its first lines. */
export function blockSpot(index: PdfIndex, doc: Doc, block: number): { pageIndex: number; rect: Rect } | null {
  const region = index.regions.find(r => r.blocks.includes(block))
  const b = doc.blocks[block]
  if (!b) return null
  const unit = b.kind === 'heading' || b.kind === 'para' ? b.unit : b.kind === 'figure' || b.kind === 'table' ? b.caption : null
  const spots = (unit?.sentences ?? []).map((_, k) => index.byKey.get(`${unit!.id}:${k}`)).filter((p): p is Placed => !!p)
  const still = index.byKey.get(`static:${block}`)
  if (still) spots.push(still)
  if (!spots.length) {
    // The passages of a reference list are its entries.
    const entry = [...index.byKey.values()].find(p => p.block === block)
    if (entry) spots.push(entry)
  }
  const pageIndex = region?.pageIndex ?? spots[0]?.spans[0]?.pageIndex
  if (pageIndex === undefined) return null
  const rects = spots.flatMap(p => p.spans.filter(s => s.pageIndex === pageIndex).flatMap(s => s.rects))
  return { pageIndex, rect: union(region ? [region.rect, ...rects] : rects) }
}

/** Joins the pieces of a selection that sit on one line, so a highlight is one bar per line. */
export function mergeLines(rects: Rect[]): Rect[] {
  const out: Rect[] = []
  for (const r of rects) {
    const last = out[out.length - 1]
    if (last) {
      const share = Math.min(last[3], r[3]) - Math.max(last[1], r[1])
      const h = Math.min(last[3] - last[1], r[3] - r[1])
      // A jump sideways on the same height is the other column, not the same line.
      if (share > h * 0.5 && r[0] - last[2] < 24 && r[2] > last[0] - 2) {
        out[out.length - 1] = [Math.min(last[0], r[0]), Math.min(last[1], r[1]), Math.max(last[2], r[2]), Math.max(last[3], r[3])]
        continue
      }
    }
    out.push([...r])
  }
  return out
}

/** Text selected in a PDF: line breaks and end-of-line hyphens belong to the page, not to the text. */
export function cleanPdfText(raw: string): string {
  return raw
    .replace(/[\ufb00-\ufb06]/g, c => c.normalize('NFKC'))
    .replace(/\u00ad/g, '')
    .replace(/(\p{Ll})[-\u2010]\s*\n\s*(?=\p{Ll})/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
