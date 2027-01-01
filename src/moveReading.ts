import type { Doc } from './api'
import { loadBookmarks, saveBookmarks } from './bookmarks'
import { loadPos, posKey } from './position'
import { moveTrail } from './trail'

const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function sentences(doc: Doc): { at: string; text: string }[] {
  const out: { at: string; text: string }[] = []
  for (const b of doc.blocks) {
    const unit = 'unit' in b ? b.unit : 'caption' in b ? b.caption : null
    unit?.sentences.forEach((s, i) => out.push({ at: `${unit.id}:${i}`, text: key(s) }))
  }
  return out
}

/** Keeps bookmarks and the reading place at the same words after a paper's text was made again. */
export function moveReading(old: Doc, fresh: Doc) {
  const marks = loadBookmarks(old.id)
  const pos = loadPos(old.id)
  if (!marks.length && !pos) return
  const from = new Map(sentences(old).map(s => [s.at, s.text]))
  const to = sentences(fresh)
  const move = (at: string): string | null => {
    const text = from.get(at)
    if (!text) return null
    const hit = to.find(s => s.text === text) ?? (text.length >= 24 ? to.find(s => s.text.includes(text) || (s.text.length >= 24 && text.includes(s.text))) : null)
    return hit?.at ?? null
  }
  // A bookmark whose sentence can't be found stays as it is rather than being lost.
  if (marks.length) saveBookmarks(old.id, marks.map(m => ({ ...m, key: move(m.key) ?? m.key })))
  const s = pos && move(pos.s)
  if (!pos || !s || s === pos.s) return
  localStorage.setItem(posKey(old.id), JSON.stringify({ ...pos, s }))
  // The place in the PDF counts only while it names the same sentence.
  const pdfKey = `readdikulus.pdfpos.${old.id}`
  try {
    const place = JSON.parse(localStorage.getItem(pdfKey) ?? 'null') as { s?: string } | null
    if (place?.s === pos.s) localStorage.setItem(pdfKey, JSON.stringify({ ...place, s }))
  } catch {
    /* unreadable: the text's place is used */
  }
}

/** What this window keeps per paper outside the library: its places, bookmarks, language level and questions. */
const KEPT = ['openpaper.pos.', 'readdikulus.pdfpos.', 'readdikulus.bookmarks.v1:', 'openpaper.mode.', 'readdikulus.ask.v1.', 'readdikulus.distillDraft.']

/** Hands all of that over when a paper goes on under another ID; what the other one already has stays. */
export function movePaperState(from: string, to: string) {
  moveTrail(from, to)
  for (const prefix of KEPT) {
    const had = localStorage.getItem(prefix + from)
    if (had === null) continue
    if (localStorage.getItem(prefix + to) === null) localStorage.setItem(prefix + to, had)
    localStorage.removeItem(prefix + from)
  }
}
