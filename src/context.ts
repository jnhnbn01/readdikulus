import type { Block, Doc } from './api'
import type { RefEntry, ReferenceIndex } from './references'

export type Mentioned = { kind: 'figure' | 'table' | 'equation'; label: string; block: number; /** The sentences that name it. */ from: string[] }
export type Around = { things: Mentioned[]; cited: { entry: RefEntry; from: string[] }[] }

/** About what a page holds. */
const PAGE = 5600

const sentencesOf = (b: Block): [string, string][] => {
  const unit = b.kind === 'para' || b.kind === 'heading' ? b.unit : b.kind === 'figure' || b.kind === 'table' ? b.caption : null
  return unit ? unit.sentences.map((s, i) => [`${unit.id}:${i}`, s]) : []
}

const NAMES: [Mentioned['kind'], RegExp, string][] = [
  ['figure', /\b(?:Figures?|Figs?\.?)\s*([A-Z]?\d+)[a-z]?(?:\s*(?:,|and|&|–|-)\s*([A-Z]?\d+)[a-z]?)?/g, 'Figure'],
  ['table', /\b(?:Tables?|Tabs?\.)\s*([A-Z]?\d+)(?:\s*(?:,|and|&|–|-)\s*([A-Z]?\d+))?/g, 'Table'],
  ['equation', /\b(?:Equations?|Eqs?\.?|Eqns?\.?)\s*\(?(\d+(?:\.\d+)?)\)?(?:\s*(?:,|and|&)\s*\(?(\d+)\)?)?/g, 'Equation'],
]

/**
 * What the text from a sentence on, for about a page, speaks of: figures, tables and equations, and the papers it cites.
 */
export function around(doc: Doc, index: ReferenceIndex, key: string | null, blockAt: number | null): Around {
  const unit = Number(key?.split(':')[0])
  let from = key ? doc.blocks.findIndex(b => sentencesOf(b)[0]?.[0].split(':')[0] === String(unit)) : -1
  if (from < 0) from = blockAt ?? 0
  const firstSentence = key && from >= 0 ? Number(key.split(':')[1]) || 0 : 0
  const things = new Map<string, Mentioned>()
  const cited = new Map<number, { entry: RefEntry; from: string[] }>()
  let seen = 0
  let to = from
  for (; to < doc.blocks.length && seen < PAGE; to++) {
    const b = doc.blocks[to]!
    if (index.byBlockIndex.has(to)) break
    // A figure takes the room of a few paragraphs.
    if (b.kind === 'figure' || b.kind === 'table') seen += 600
    sentencesOf(b).forEach(([id, raw], i) => {
      if (to === from && i < firstSentence) return
      seen += raw.length
      const text = raw.replace(/\[([^\]]*)\]\(#[^)]*\)/g, '$1')
      for (const [kind, name, word] of NAMES)
        for (const m of text.matchAll(name))
          for (const n of [m[1], m[2]]) {
            if (!n) continue
            const block = (kind === 'figure' ? index.byFigure : kind === 'table' ? index.byTable : index.byEquation).get(n.toLowerCase())
            if (block === undefined) continue
            const label = `${word} ${n}`
            const had = things.get(label)
            if (had) had.from.push(id)
            else things.set(label, { kind, label, block, from: [id] })
          }
      for (const m of text.matchAll(/\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\]/g)) {
        for (const part of m[1]!.split(',')) {
          const [a, z] = part.split(/[–-]/).map(x => Number(x.trim()))
          for (let n = a!; n <= (z ?? a!) && n - a! < 12; n++) {
            const entry = index.byNum.get(n)
            if (!entry) continue
            const had = cited.get(n)
            if (had) had.from.push(id)
            else cited.set(n, { entry, from: [id] })
          }
        }
      }
    })
  }
  // Where a figure stands in the text says little about the page it is printed on: each that is named is shown.
  return { things: [...things.values()], cited: [...cited.values()] }
}

/** The title in an entry of the references and who wrote it, as well as they can be told apart. */
export function titleOf(entry: string): { title: string; rest: string } {
  const body = entry.replace(/\s+/g, ' ').trim()
  // A title ends where the venue begins: it is set in italics, or begins with In or arXiv.
  const upTo = (s: string) => s.split(/\s*(?:\*|\bIn (?=[A-Z*])|\barXiv\b|\bCoRR\b)/)[0]!.replace(/[\s.,“”"]+$/g, '').replace(/^[“"]/, '')
  // "J. Ho" goes on, "Hao Su." ends.
  const parts = body.split(/(?<=[A-Za-z\d)]{2}[.?!])\s+(?=[A-Z\d“"*])/)
  const at = parts.findIndex((p, i) => i > 0 && upTo(p).split(' ').length > 1)
  if (at > 0) return { title: upTo(parts.slice(at).join(' ')).split(/(?<=[a-z\d)]{2})\.\s/)[0]!, rest: parts.slice(0, at).join(' ').replace(/\.$/, '') }
  return { title: body.replace(/\*/g, ''), rest: '' }
}
