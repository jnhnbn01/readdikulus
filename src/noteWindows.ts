// Notes that are open in windows of their own. Every window knows of all of them, so that a note is written in one place only.

import { useSyncExternalStore } from 'react'
import { api } from './api'
import { NOTE_WINDOW } from './appWindow'

type Own = { win: string; docId: string; id: string | null }
type Message =
  | ({ type: 'here' } & Own)
  | { type: 'gone'; win: string }
  | { type: 'who' }
  | { type: 'focus'; win: string }
  | { type: 'insert'; win: string; markdown: string }

const LOCK = 'readdikulus.noteWindow.'
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('readdikulus.noteWindows') : null
const post = (m: Message) => channel?.postMessage(m)
/** The one used last is the last. */
let all: Own[] = []
const watching = new Set<() => void>()
const leaving = new Set<(docId: string) => void>()
const set = (next: Own[]) => {
  all = next
  watching.forEach(f => f())
}
const forget = (win: string) => {
  const was = all.find(w => w.win === win)
  if (!was) return
  set(all.filter(w => w !== was))
  leaving.forEach(f => f(was.docId))
}

if (!NOTE_WINDOW) {
  channel?.addEventListener('message', (e: MessageEvent<Message>) => {
    const m = e.data
    if (m.type === 'gone') forget(m.win)
    if (m.type !== 'here') return
    const known = all.some(w => w.win === m.win)
    set([...all.filter(w => w.win !== m.win), { win: m.win, docId: m.docId, id: m.id }])
    // A window that is closed or stopped may not get to say so, but its lock is let go.
    if (!known) void navigator.locks?.request(LOCK + m.win, () => forget(m.win))
  })
  post({ type: 'who' })
}

export const noteWindows = {
  /** The window that has this note open. */
  of: (docId: string, id: string): Own | undefined => all.find(w => w.docId === docId && w.id === id),
  focus: (w: Own) => post({ type: 'focus', win: w.win }),
  insert(docId: string, markdown: string): boolean {
    const w = all.filter(w => w.docId === docId).at(-1)
    if (w) post({ type: 'insert', win: w.win, markdown })
    return !!w
  },
  has: (docId: string) => all.some(w => w.docId === docId),
  /** Calls `f` with the paper of a note window that was closed. */
  onGone(f: (docId: string) => void): () => void {
    leaving.add(f)
    return () => void leaving.delete(f)
  },
  watch(f: () => void): () => void {
    watching.add(f)
    return () => void watching.delete(f)
  },
}
export const useNoteWindows = () => useSyncExternalStore(noteWindows.watch, () => all)

/** In a note's own window: says which note it has, and does what the others ask of it. */
export function beNoteWindow(paper: string, insert: (markdown: string) => void) {
  let docId = paper
  const win = Math.random().toString(36).slice(2, 10)
  let id: string | null = null
  const tell = () => post({ type: 'here', win, docId, id })
  const ready = new Promise<void>(done => {
    if (!navigator.locks) return done()
    void navigator.locks.request(LOCK + win, () => {
      done()
      return new Promise(() => {})
    })
  })
  void ready.then(tell)
  channel?.addEventListener('message', (e: MessageEvent<Message>) => {
    const m = e.data
    if (m.type === 'who') void ready.then(tell)
    else if (m.type === 'focus' && m.win === win) void api.focusWindow().catch(() => {})
    else if (m.type === 'insert' && m.win === win) insert(m.markdown)
  })
  window.addEventListener('focus', () => void ready.then(tell))
  window.addEventListener('pagehide', () => post({ type: 'gone', win }))
  return {
    /** The note has this id now: a new one gets it when it is first saved. */
    shows(next: string | null) {
      if (next === id) return
      id = next
      void ready.then(tell)
    },
    /** Its paper goes on under another ID. */
    moved(to: string) {
      docId = to
      void ready.then(tell)
    },
  }
}
