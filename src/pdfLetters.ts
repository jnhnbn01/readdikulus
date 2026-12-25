// Puts the PDF's invisible, selectable text exactly on the printed letters. pdf.js sets that text in a system font
// and stretches each line to the right length, so the letters inside a line drift by one to several places. Here
// each line gets a font without shapes that has the widths of the PDF's own font, so what is dragged is what is seen.

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import type { Core } from './pdfjs'

const UNITS = 1000
const SPACE = 250

/** A TrueType font whose letters are all empty, each as wide as asked (in thousandths of the size). */
function blankFont(widths: Map<string, number>): ArrayBuffer {
  const letters = [...widths].map(([c, w]) => [c.codePointAt(0)!, Math.round(w)] as const).sort((a, b) => a[0] - b[0])
  const count = letters.length + 1
  const table = (size: number, fill: (v: DataView) => void) => {
    const v = new DataView(new ArrayBuffer(size))
    fill(v)
    return v
  }
  const groups = letters.length
  const mapAt = 12
  const tables: [string, DataView][] = [
    ['OS/2', table(78, v => {
      v.setInt16(2, 500)
      v.setUint16(4, 400)
      v.setUint16(6, 5)
      v.setUint16(62, 0x40)
      v.setUint16(64, Math.min(letters[0]?.[0] ?? 0, 0xffff))
      v.setUint16(66, Math.min(letters.at(-1)?.[0] ?? 0, 0xffff))
      v.setInt16(68, 800)
      v.setInt16(70, -200)
      v.setUint16(74, 800)
      v.setUint16(76, 200)
    })],
    ['cmap', table(mapAt + 16 + groups * 12, v => {
      v.setUint16(2, 1)
      v.setUint16(4, 3)
      v.setUint16(6, 10)
      v.setUint32(8, mapAt)
      v.setUint16(mapAt, 12)
      v.setUint32(mapAt + 4, 16 + groups * 12)
      v.setUint32(mapAt + 12, groups)
      letters.forEach(([code], i) => {
        const at = mapAt + 16 + i * 12
        v.setUint32(at, code)
        v.setUint32(at + 4, code)
        v.setUint32(at + 8, i + 1)
      })
    })],
    ['glyf', table(4, () => {})],
    ['head', table(54, v => {
      v.setUint32(0, 0x10000)
      v.setUint32(12, 0x5f0f3cf5)
      v.setUint16(18, UNITS)
      v.setInt16(38, -200)
      v.setInt16(40, UNITS)
      v.setInt16(42, 800)
      v.setUint16(46, 3)
      v.setInt16(48, 2)
      v.setInt16(50, 1)
    })],
    ['hhea', table(36, v => {
      v.setUint32(0, 0x10000)
      v.setInt16(4, 800)
      v.setInt16(6, -200)
      v.setUint16(10, Math.max(500, ...letters.map(l => l[1])))
      v.setInt16(18, 1)
      v.setUint16(34, count)
    })],
    ['hmtx', table(count * 4, v => {
      v.setUint16(0, 500)
      letters.forEach(([, w], i) => v.setUint16((i + 1) * 4, w))
    })],
    ['loca', table((count + 1) * 4, () => {})],
    ['maxp', table(32, v => {
      v.setUint32(0, 0x10000)
      v.setUint16(4, count)
      v.setUint16(14, 2)
    })],
    ['name', table(6, v => v.setUint16(4, 6))],
    ['post', table(32, v => v.setUint32(0, 0x30000))],
  ]
  const pad = (n: number) => (n + 3) & ~3
  const start = 12 + tables.length * 16
  const out = new DataView(new ArrayBuffer(start + tables.reduce((n, [, t]) => n + pad(t.byteLength), 0)))
  const bytes = new Uint8Array(out.buffer)
  const power = Math.floor(Math.log2(tables.length))
  out.setUint32(0, 0x10000)
  out.setUint16(4, tables.length)
  out.setUint16(6, 16 << power)
  out.setUint16(8, power)
  out.setUint16(10, tables.length * 16 - (16 << power))
  const sum = (from: number, length: number) => {
    let n = 0
    for (let i = from; i < from + pad(length); i += 4) n = (n + out.getUint32(i)) >>> 0
    return n
  }
  let at = start
  let head = 0
  tables.forEach(([tag, t], i) => {
    const entry = 12 + i * 16
    bytes.set(new Uint8Array(t.buffer), at)
    for (let c = 0; c < 4; c++) out.setUint8(entry + c, tag.charCodeAt(c))
    out.setUint32(entry + 4, sum(at, t.byteLength))
    out.setUint32(entry + 8, at)
    out.setUint32(entry + 12, t.byteLength)
    if (tag === 'head') head = at
    at += pad(t.byteLength)
  })
  out.setUint32(head + 8, (0xb1b0afba - sum(0, at)) >>> 0)
  return out.buffer
}

type Font = { widths: Map<string, number>; face: FontFace; family: string; loaded: Promise<unknown> }
const fonts = new WeakMap<PDFDocumentProxy, Map<string, Font>>()
let made = 0

type Operators = { fnArray: number[]; argsArray: unknown[][] }
type Glyph = { unicode?: string; width?: number }

/** The drawing commands pdf.js keeps for a page it has drawn. Not part of its public interface. */
function operatorsOf(page: PDFPageProxy): Operators | null {
  const states = (page as unknown as { _intentStates?: Map<string, { operatorList?: Operators }> })._intentStates
  for (const s of states?.values() ?? []) if (s.operatorList?.fnArray.length) return s.operatorList
  return null
}

/** The width of every letter the page prints, by font. */
function widthsOn(page: PDFPageProxy, core: Core): Map<string, Map<string, number>> {
  const all = new Map<string, Map<string, number>>()
  const ops = operatorsOf(page)
  let font: Map<string, number> | null = null
  ops?.fnArray.forEach((fn, i) => {
    const args = ops.argsArray[i]
    if (fn === core.OPS.setFont) {
      const name = String(args?.[0])
      font = all.get(name) ?? new Map()
      all.set(name, font)
    } else if (fn === core.OPS.showText && font) {
      for (const g of (args?.[0] ?? []) as (Glyph | number | null)[]) {
        if (!g || typeof g !== 'object' || !g.unicode || !g.width || g.width < 0 || g.width > 8000) continue
        const letters = [...g.unicode]
        // One drawn shape can stand for several letters ("ffi"), which then share its width.
        for (const c of letters) if (letters.length === 1 || !font.has(c)) font.set(c, g.width / letters.length)
      }
    }
  })
  return all
}

/** The page's blank font for `name`, with at least these letters. */
function fontFor(kept: Map<string, Font>, name: string, widths: Map<string, number>): Font {
  const old = kept.get(name)
  if (old && [...widths.keys()].every(c => old.widths.has(c))) return old
  const all = new Map([[' ', SPACE], ...widths, ...(old?.widths ?? [])])
  all.set(' ', SPACE)
  const family = `rd-letters-${++made}`
  const face = new FontFace(family, blankFont(all))
  document.fonts.add(face)
  const font = { widths: all, face, family, loaded: face.load() }
  // The font it replaces stays: lines on other pages are set in it.
  if (old) kept.set(`${name}#${made}`, old)
  kept.set(name, font)
  return font
}

/** The pieces of lines in a text layer, in the order pdf.js read them. */
export const TEXT_PIECES = ':is(.textLayer, .markedContent) > span:not(.markedContent, [role="img"])'

/**
 * How low and how high each upright piece's letters reach on the page, in points. pdf.js places the pieces by the
 * height of a font of the system's, so that most sit too high: a line under one would run through the letters.
 */
const reach = new WeakMap<Element, [low: number, high: number]>()
export const lettersReach = (piece: Element) => reach.get(piece)

/** Lines the text layer of a drawn page up with its letters. */
export async function alignLetters(core: Core, pdf: PDFDocumentProxy, page: PDFPageProxy, layer: HTMLElement) {
  if (layer.dataset.letters) return
  layer.dataset.letters = 'on'
  const byFont = widthsOn(page, core)
  if (!byFont.size) return
  const { items, styles } = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true })
  const lines = items.filter((it): it is TextItem => 'str' in it && it.str !== '')
  const spans = layer.querySelectorAll<HTMLElement>(TEXT_PIECES)
  if (spans.length !== lines.length) return
  const kept = fonts.get(pdf) ?? new Map<string, Font>()
  fonts.set(pdf, kept)
  const used = new Map<string, Font>()
  for (const [name, widths] of byFont) if (widths.size && !styles[name]?.vertical) used.set(name, fontFor(kept, name, widths))
  await Promise.all([...used.values()].map(f => f.loaded))
  lines.forEach((it, i) => {
    const font = used.get(it.fontName)
    const span = spans[i]!
    const [, slant, lean, tall, , base] = it.transform as number[]
    if (tall! > 0 && Math.abs(slant!) < 0.01 && Math.abs(lean!) < tall! && span.textContent === it.str) reach.set(span, [base! - 0.22 * tall!, base! + 0.78 * tall!])
    if (!font || it.dir === 'rtl' || span.textContent !== it.str || !(it.width > 0)) return
    const [a, b, c, d] = it.transform as number[]
    const size = Math.hypot(a!, b!)
    const height = Math.hypot(c!, d!)
    let spaces = 0
    let letters = 0
    for (const ch of it.str) {
      if (ch === ' ') spaces++
      else {
        const w = font.widths.get(ch)
        if (w === undefined) return
        letters += w
      }
    }
    const natural = (letters / UNITS) * size
    if (!(natural > 0) || !(height > 0)) return
    // Whatever the letters leave of the line is what its spaces take, as in justified text.
    const gap = spaces ? (it.width - natural) / spaces / size : 0
    const even = spaces > 0 && gap > 0.05 && gap < 1.2
    const own = even ? it.width : natural + ((spaces * SPACE) / UNITS) * size
    span.style.fontFamily = `${font.family}, sans-serif`
    span.style.wordSpacing = even ? `${(gap - SPACE / UNITS).toFixed(4)}em` : ''
    span.style.setProperty('--scale-x', String((size / height) * (it.width / own)))
  })
}

/** Lets go of a closed PDF's fonts. */
export function dropLetters(pdf: PDFDocumentProxy) {
  for (const f of fonts.get(pdf)?.values() ?? []) document.fonts.delete(f.face)
  fonts.delete(pdf)
}
