import { useSyncExternalStore } from 'react'
import { noteWindows } from './noteWindows'

/** The note that is open beside the paper, for its figures, tables and equations to be put into. */
export type NoteTarget = {
  /** Puts Markdown after the line the text cursor was last in. False when the note was closed meanwhile. */
  insert: (markdown: string) => boolean
}
let open: NoteTarget | null = null
let paper: string | null = null
/** With no note open here, one of the same paper in a window of its own takes them. */
const remote: NoteTarget = { insert: markdown => !!paper && noteWindows.insert(paper, markdown) }
const listeners = new Set<() => void>()
const set = (next: NoteTarget | null) => {
  if (next === open) return
  open = next
  for (const f of listeners) f()
}
/** Makes `target` the open note, until the function this returns is called. */
export function openNoteTarget(target: NoteTarget): () => void {
  set(target)
  return () => {
    if (open === target) set(null)
  }
}
/** The paper that is being read in this window. */
export function setNotePaper(docId: string | null) {
  paper = docId
  for (const f of listeners) f()
}
export const noteTarget = () => open ?? (paper && noteWindows.has(paper) ? remote : null)
export const useNoteTarget = () =>
  useSyncExternalStore(f => {
    listeners.add(f)
    const off = noteWindows.watch(f)
    return () => {
      listeners.delete(f)
      off()
    }
  }, noteTarget)
