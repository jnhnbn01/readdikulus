// Questions and Ideas, with the marks and Cards of all papers they are made of: read once, shared by every view, and
// brought together with Zotero as the notes of a paper are.

import { useSyncExternalStore } from 'react'
import { api, errorText, RESEARCH, type PaperNote, type ResearchMark, type ResearchOverview, type ResearchSource } from './api'
import { noteDrafts } from './noteDrafts'
import { problemsChanged, syncSoon } from './offlineQueue'
import { placeUrl, readCard, readItem, readPlace, writeItem, type CardText, type Evidence, type Item, type Side } from './research'
import type { Role } from './roles'

export type Entry = { id: string; note: PaperNote; item: Item }
export type PaperCard = { docId: string; title: string; date: string; text: CardText }
type State = { loaded: boolean; entries: Entry[]; overview: ResearchOverview; cards: PaperCard[]; /** What is open in the Research tab. */ open: string | null; error: string | null }

let state: State = { loaded: false, entries: [], overview: { marks: [], cards: [], sources: [] }, cards: [], open: null, error: null }
const listeners = new Set<() => void>()
const set = (part: Partial<State>) => {
  state = { ...state, ...part }
  for (const f of listeners) f()
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const useResearch = () => useSyncExternalStore(subscribe, () => state)
export const research = () => state

// ---- Reading ----
/** Counts what was saved: a list read before that is out of date. */
let edits = 0
const entriesOf = (notes: PaperNote[]): Entry[] =>
  // One that did not change keeps its identity, so that what shows it is not drawn again.
  notes.map(n => state.entries.find(e => e.id === n.id && e.note.markdown === n.markdown && e.note.syncState === n.syncState && e.note.problem === n.problem) ?? { id: n.id, note: n, item: readItem(n.markdown) })

async function readEntries() {
  for (let seen = -1; seen !== edits; ) {
    seen = edits
    const notes = await api.paperNotesList(RESEARCH)
    if (seen === edits) set({ entries: entriesOf(notes), loaded: true })
  }
}
/** The marks and Cards of all papers, after one of them changed. */
export async function readOverview() {
  const overview = await api.researchOverview()
  const title = new Map(overview.sources.map(s => [s.docId, s.title]))
  const cards = new Map<string, PaperCard>()
  // The newest one, should a paper have two.
  for (const c of overview.cards) {
    if ((cards.get(c.docId)?.date ?? '') < c.date) cards.set(c.docId, { docId: c.docId, title: title.get(c.docId) ?? '', date: c.date, text: readCard(c.markdown) })
  }
  set({ overview, cards: [...cards.values()] })
}
let started = false
/** Reads everything the first time it is needed. */
export function loadResearch() {
  if (started) return
  started = true
  void readEntries().catch(e => {
    started = false
    set({ error: errorText(e) })
  })
  void readOverview().catch(() => {})
  noteDrafts.onOtherWindow(id => {
    if (id === RESEARCH) void readEntries().catch(() => {})
    else overviewSoon()
  })
}
let overviewTimer = 0
/** Once changes to marks and Cards have come to rest. */
export function overviewSoon() {
  if (!started) return
  window.clearTimeout(overviewTimer)
  overviewTimer = window.setTimeout(() => void readOverview().catch(() => {}), 600)
}

// ---- Writing ----
let syncTimer = 0
export function sendResearch(delay = 4000) {
  window.clearTimeout(syncTimer)
  syncTimer = window.setTimeout(async () => {
    try {
      const done = await api.paperNotesSync(RESEARCH)
      await readEntries()
      noteDrafts.tellOthers(RESEARCH)
      // Without Zotero they are only kept here, and nothing waits.
      if (done.waiting && done.notes.some(n => n.syncState.startsWith('pending'))) syncSoon()
      problemsChanged()
    } catch {
      syncSoon()
    }
  }, delay)
}

/** Saves one on this Mac; Zotero gets it a little later. `was`: the text that was edited. */
export async function saveEntry(id: string | null, item: Item, was: string | null = null): Promise<Entry> {
  edits++
  try {
    const note = await api.paperNoteSave(RESEARCH, id, writeItem(item), was)
    const entry: Entry = { id: note.id, note, item: readItem(note.markdown) }
    set({ entries: state.entries.some(e => e.id === note.id) ? state.entries.map(e => (e.id === note.id ? entry : e)) : [entry, ...state.entries] })
    noteDrafts.tellOthers(RESEARCH)
    sendResearch()
    return entry
  } finally {
    edits++
  }
}
/** Changes one as it is by now. */
export async function changeEntry(id: string, change: (item: Item) => Item): Promise<void> {
  const e = state.entries.find(e => e.id === id)
  if (e) await saveEntry(e.id, change(e.item), e.note.markdown)
}
export async function deleteEntry(id: string): Promise<void> {
  edits++
  try {
    await api.paperNoteDelete(RESEARCH, id)
    set({ entries: state.entries.filter(e => e.id !== id), open: state.open === id ? null : state.open })
    noteDrafts.tellOthers(RESEARCH)
    sendResearch(300)
  } finally {
    edits++
  }
}

// ---- What a mark or a Card says for a Question or an Idea ----
const SIDE_OF: Record<Role, Side> = { Key: 'For', Doubt: 'Gap', Use: 'Method', Idea: 'Gap' }
const place = (docId: string): ResearchSource => state.overview.sources.find(s => s.docId === docId) ?? { docId, title: '', itemKey: null, attachmentKey: null }

export const evidenceOfMark = (m: ResearchMark, side: Side | null = m.role ? SIDE_OF[m.role] : 'For', why = m.comment): Evidence => {
  const from = place(m.docId)
  return { side, text: why, quote: m.text.length > 400 ? `${m.text.slice(0, 400)}…` : m.text, paper: from.title, url: placeUrl(from, m.id) }
}
export const evidenceOfCard = (docId: string, title: string, text: string, side: Side | null): Evidence => ({ side, text, quote: '', paper: title || place(docId).title, url: placeUrl(place(docId)) })

/** The marks that no Question or Idea has yet, though they are for one. */
export function looseMarks(s: State): ResearchMark[] {
  const used = new Set(s.entries.flatMap(e => (e.item.kind === 'question' ? e.item.evidence : e.item.from).map(x => readPlace(x.url)?.mark)))
  return s.overview.marks.filter(m => (m.role === 'Doubt' || m.role === 'Idea') && !used.has(m.id)).sort((a, b) => b.date.localeCompare(a.date))
}

// ---- Going there ----
/** Opens the Research tab, at one of them if it is named. */
export const OPEN_RESEARCH_EVENT = 'readdikulus-open-research'
export function openResearch(id: string | null = state.open) {
  loadResearch()
  set({ open: id })
  window.dispatchEvent(new CustomEvent(OPEN_RESEARCH_EVENT))
}
export const pickEntry = (id: string | null) => set({ open: id })

/** Opens a paper at one of its marks. `key`: of its item or PDF in Zotero, when it was not opened here yet. */
export type PlaceToOpen = { docId: string | null; title: string; key?: string | null; arxiv?: string | null; mark?: string | null }
export const OPEN_PLACE_EVENT = 'readdikulus-open-place'
export const openPlace = (detail: PlaceToOpen) => window.dispatchEvent(new CustomEvent(OPEN_PLACE_EVENT, { detail }))
export function openEvidence(e: { url: string; paper: string }) {
  const to = readPlace(e.url)
  if (!to) return void (/^https:/.test(e.url) && api.openExternalUrl(e.url).catch(() => {}))
  const known = state.overview.sources.find(s => (to.key ? s.itemKey === to.key || s.attachmentKey === to.key : to.docId ? s.docId === to.docId : s.docId === `arxiv-${to.arxiv}`))
  openPlace({ docId: known?.docId ?? to.docId, title: known?.title ?? e.paper, key: to.key, arxiv: to.arxiv, mark: to.mark })
}
