// Keeps the reader and the PDF view on the same passage when switching between them.
// Reader → PDF: phrases from the paragraph at the top of the reader are searched for in the PDF.
// PDF → reader: the text at the top of the visible PDF page is matched to a paragraph by shared word runs.

import type { Block, Doc } from './api'

const WORD = /[\p{L}\p{N}]+/gu

function words(s: string): string[] {
  return (s.replace(/⟦M\d+⟧/g, ' ').toLowerCase().match(WORD) ?? []).filter(w => w.length > 0)
}

function blockText(b: Block): string {
  if (b.kind === 'para' || b.kind === 'heading') return b.unit.sentences.join(' ')
  if ((b.kind === 'figure' || b.kind === 'table') && b.caption) return b.caption.sentences.join(' ')
  return ''
}

/** Display text of a sentence, without inline math placeholders and markdown marks. */
function plain(s: string): string {
  return s.replace(/⟦M\d+⟧/g, ' ').replace(/[*`_]/g, '').replace(/\s+/g, ' ').trim()
}

/** Phrases worth searching the PDF for, best first: short runs of plain words from the block's sentences. */
export function needlesForBlock(doc: Doc, blockIndex: number): string[] {
  const out: string[] = []
  for (let i = blockIndex; i < Math.min(doc.blocks.length, blockIndex + 4) && out.length < 8; i++) {
    const b = doc.blocks[i]!
    const sentences = b.kind === 'para' || b.kind === 'heading' ? b.unit.sentences : (b.kind === 'figure' || b.kind === 'table') && b.caption ? b.caption.sentences : []
    for (const s of sentences.slice(0, 3)) {
      // Runs between math placeholders, so a phrase never spans a formula the PDF writes differently.
      for (const run of s.split(/⟦M\d+⟧/)) {
        const ws = plain(run).split(' ').filter(w => /[\p{L}]/u.test(w))
        if (ws.length < 4) continue
        // Hyphenation at a line end breaks a phrase in the PDF text, so try a few short windows.
        for (const start of [0, 3, 6]) {
          const slice = ws.slice(start, start + 6)
          if (slice.length >= 4) out.push(slice.join(' ').replace(/[,.;:]+$/, ''))
        }
        if (out.length >= 8) break
      }
    }
  }
  return Array.from(new Set(out)).slice(0, 10)
}

const N = 4
const cache = new WeakMap<Doc, Map<string, number>>()

/** Every run of N consecutive words in the paper, mapped to the first block it occurs in. */
function gramIndex(doc: Doc): Map<string, number> {
  const hit = cache.get(doc)
  if (hit) return hit
  const map = new Map<string, number>()
  doc.blocks.forEach((b, i) => {
    const ws = words(blockText(b))
    for (let k = 0; k + N <= ws.length; k++) {
      const g = ws.slice(k, k + N).join(' ')
      if (!map.has(g)) map.set(g, i)
    }
  })
  cache.set(doc, map)
  return map
}

/** The block where the given PDF text starts, or null. Earlier matches in the text win, and a block needs two matching runs. */
export function blockForPdfText(doc: Doc, text: string): number | null {
  const idx = gramIndex(doc)
  const ws = words(text.replace(/-\s*\n\s*/g, ''))
  const votes = new Map<number, number>()
  for (let k = 0; k + N <= Math.min(ws.length, 260); k++) {
    const b = idx.get(ws.slice(k, k + N).join(' '))
    if (b === undefined) continue
    const v = (votes.get(b) ?? 0) + 1
    votes.set(b, v)
    if (v >= 2) return b
  }
  let best: number | null = null
  for (const [b] of votes) if (best === null || b < best) best = b
  return best
}

/** The first block whose row is visible below the top of the reader's scroll area. */
export function firstVisibleBlock(): number | null {
  const main = document.querySelector<HTMLElement>('.main')
  const reader = main?.querySelector<HTMLElement>('.reader')
  if (!main || !reader) return null
  const top = main.getBoundingClientRect().top + 40
  const rows = reader.querySelectorAll<HTMLElement>('[data-block-index]')
  for (const row of rows) {
    const r = row.getBoundingClientRect()
    if (r.bottom > top && r.height > 0) {
      const n = Number(row.dataset.blockIndex)
      if (Number.isFinite(n)) return n
    }
  }
  return null
}
