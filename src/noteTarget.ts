import { useSyncExternalStore } from 'react'

/** The note that is open beside the paper, for its figures, tables and equations to be put into. */
export type NoteTarget = {
  /** Puts Markdown after the line the text cursor was last in. False when the note was closed meanwhile. */
  insert: (markdown: string) => boolean
}
let open: NoteTarget | null = null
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
export const useNoteTarget = () =>
  useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    () => open
  )
